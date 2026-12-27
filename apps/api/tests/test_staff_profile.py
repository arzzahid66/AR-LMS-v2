"""M2 staff profile: email/address, masking matrix, /staff/me, flag row (0027).

Masking is always on (not flag-gated): staff.view without staff.manage in the person's
branch sees CNIC/phone/email masked and no address, in list and profile. The
`staff_profile` flag gates the profile pages in the UI; the API (incl. /staff/me)
answers the same with the flag off, like the registration wizard.
"""

from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_students_api import S, _h, _setup, _user

pytestmark = pytest.mark.anyio

PERSON = {
    "name": "Nadia Iqbal",
    "designation": "Teacher",
    "cnic": "35202-1234567-1",
    "phone": "0300-1112223",
    "email": "nadia@example.com",
    "address": "12 Canal Road, Faisalabad",
}


async def _role(owner: AsyncEngine, school: School, key: str, permissions: list[str]) -> None:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(text("INSERT INTO roles (key, name) VALUES (:k, :k)"), {"k": key})
        for perm in permissions:
            await conn.execute(
                text(
                    "INSERT INTO role_permissions (role_id, permission_key)"
                    " SELECT id, :p FROM roles WHERE key = :k"
                ),
                {"p": perm, "k": key},
            )


async def _make(
    client: httpx.AsyncClient, school: School, branch: int = 0, **extra: object
) -> dict[str, Any]:
    r = await client.post(
        f"{S}/staff",
        headers=_h(school),
        json={"branch_id": str(school.branch_ids[branch]), **PERSON, **extra},
    )
    assert r.status_code == 201, r.text
    body: dict[str, Any] = r.json()
    return body


async def test_email_address_create_patch_clear_and_lengths(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    made = await _make(client, a)
    assert made["email"] == PERSON["email"] and made["address"] == PERSON["address"]

    url = f"{S}/staff/{made['id']}"
    upd = await client.patch(
        url, headers=_h(a), json={"email": "n.iqbal@example.com", "address": "New home"}
    )
    assert upd.json()["email"] == "n.iqbal@example.com" and upd.json()["address"] == "New home"
    cleared = await client.patch(url, headers=_h(a), json={"email": None, "address": None})
    assert cleared.json()["email"] is None and cleared.json()["address"] is None

    for body in ({"email": "x" * 255}, {"address": "x" * 501}):
        assert (await client.patch(url, headers=_h(a), json=body)).status_code == 422
        bad = {"branch_id": str(a.branch_ids[0]), "name": "Too Long", **body}
        assert (await client.post(f"{S}/staff", headers=_h(a), json=bad)).status_code == 422

    # the edit is in the audit log (existing trigger covers the new columns)
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        n = (
            await conn.execute(text("SELECT count(*) FROM audit_log WHERE table_name = 'staff'"))
        ).scalar_one()
    assert n >= 3  # insert + two patches


async def test_masked_values_cannot_be_saved_back(
    client: httpx.AsyncClient, two_schools: tuple[School, School]
) -> None:
    """Security: a manage caller pasting a view-only (masked) response into a PATCH or
    create gets 422, and the real record is untouched."""
    a, _ = two_schools
    made = await _make(client, a)
    url = f"{S}/staff/{made['id']}"
    for body in (
        {"cnic": "*****-*******-1"},
        {"phone": "****-****223"},
        {"email": "n***@example.com"},
    ):
        assert (await client.patch(url, headers=_h(a), json=body)).status_code == 422
        bad = {"branch_id": str(a.branch_ids[0]), "name": "Masked Copy", **body}
        assert (await client.post(f"{S}/staff", headers=_h(a), json=bad)).status_code == 422
    seen = (await client.get(url, headers=_h(a))).json()
    assert seen["cnic"] == PERSON["cnic"] and seen["phone"] == PERSON["phone"]
    assert seen["email"] == PERSON["email"]


async def test_profile_shape_and_class_teacher_summary(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    _, section_id = await _setup(client, a)
    login = await _user(owner_engine, a, "teacher", a.branch_ids[0])
    made = await _make(client, a, user_id=str(login))
    ct = await client.put(
        f"{S}/sections/{section_id}/class-teacher", headers=_h(a), json={"staff_id": made["id"]}
    )
    assert ct.status_code == 200, ct.text

    profile = (await client.get(f"{S}/staff/{made['id']}", headers=_h(a))).json()
    assert profile["branch_name"] == f"{a.slug} branch 0"
    assert profile["username"].startswith("teacher-")
    assert profile["address"] == PERSON["address"]
    assert profile["class_teacher_of"] == [
        {"section_id": section_id, "section_name": "A", "class_name": "Grade 5"}
    ]
    # no login linked -> username null, empty summary
    plain = await _make(client, a, name="No Login")
    seen = (await client.get(f"{S}/staff/{plain['id']}", headers=_h(a))).json()
    assert seen["username"] is None and seen["class_teacher_of"] == []


async def test_masking_matrix_list_and_profile(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    login = await _user(owner_engine, a, "teacher", a.branch_ids[0])
    made = await _make(client, a, user_id=str(login))
    far = await _make(client, a, branch=1, name="Far Person", phone="0321-9998887")

    # manage in the branch (admin): full values everywhere
    full = (await client.get(f"{S}/staff/{made['id']}", headers=_h(a))).json()
    assert full["cnic"] == PERSON["cnic"] and full["phone"] == PERSON["phone"]
    assert full["email"] == PERSON["email"] and full["address"] == PERSON["address"]

    # view-only (all branches): masked in list and profile, address/username hidden
    await _role(owner_engine, a, "staff_viewer", ["staff.view"])
    viewer = _h(a, await _user(owner_engine, a, "staff_viewer"))
    seen = (await client.get(f"{S}/staff/{made['id']}", headers=viewer)).json()
    assert seen["cnic"] == "*****-*******-1"
    assert seen["phone"] == "****-****223"
    assert seen["email"] == "n***@example.com"
    assert seen["address"] is None and seen["username"] is None
    assert seen["name"] == PERSON["name"] and seen["branch_name"]
    rows = (await client.get(f"{S}/staff", headers=viewer)).json()["items"]
    row = next(r for r in rows if r["id"] == made["id"])
    assert row["cnic"] == "*****-*******-1" and row["phone"] == "****-****223"
    assert row["email"] == "n***@example.com"
    assert "address" not in row and "class_teacher_of" not in row  # list stays lean

    # manage in the OTHER branch only (+ view everywhere): masked here, full there
    await _role(owner_engine, a, "staff_mixed", ["staff.view", "staff.manage"])
    mixed_user = await _user(owner_engine, a, "staff_mixed", a.branch_ids[1])
    # a second, view-only all-branches grant so branch 0 is visible but not manageable
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO user_roles (user_id, role_id, branch_id)"
                " SELECT :u, id, NULL FROM roles WHERE key = 'staff_viewer'"
            ),
            {"u": mixed_user},
        )
    mixed = _h(a, mixed_user)
    assert (await client.get(f"{S}/staff/{made['id']}", headers=mixed)).json()["phone"] == (
        "****-****223"
    )
    assert (await client.get(f"{S}/staff/{far['id']}", headers=mixed)).json()["phone"] == (
        "0321-9998887"
    )

    # phone search: only where the caller has staff.manage (no probing masked phones)
    assert (await client.get(f"{S}/staff", headers=viewer, params={"q": "1112223"})).json()[
        "total"
    ] == 0
    assert (await client.get(f"{S}/staff", headers=mixed, params={"q": "1112223"})).json()[
        "total"
    ] == 0
    assert (await client.get(f"{S}/staff", headers=mixed, params={"q": "9998887"})).json()[
        "total"
    ] == 1
    assert (await client.get(f"{S}/staff", headers=_h(a), params={"q": "1112223"})).json()[
        "total"
    ] == 1
    # name / employee_no search still works for viewers
    assert (await client.get(f"{S}/staff", headers=viewer, params={"q": "nadia"})).json()[
        "total"
    ] == 1


async def test_branch_and_school_scoping_404(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    made = await _make(client, a)
    await _role(owner_engine, a, "staff_viewer", ["staff.view"])
    branch1_only = _h(a, await _user(owner_engine, a, "staff_viewer", a.branch_ids[1]))
    assert (await client.get(f"{S}/staff/{made['id']}", headers=branch1_only)).status_code == 404
    assert (await client.get(f"{S}/staff", headers=branch1_only)).json()["total"] == 0
    # another school: the id does not exist there
    assert (await client.get(f"{S}/staff/{made['id']}", headers=_h(b))).status_code == 404
    assert (await client.get(f"{S}/staff", headers=_h(b))).json()["total"] == 0
    assert (await client.get(f"{S}/staff/me", headers=_h(b))).status_code == 403


async def test_my_profile_own_only_unmasked(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    login = await _user(owner_engine, a, "teacher", a.branch_ids[0])
    made = await _make(client, a, user_id=str(login))
    await _make(client, a, name="Someone Else")

    mine = await client.get(f"{S}/staff/me", headers=_h(a, login))
    assert mine.status_code == 200, mine.text
    body = mine.json()
    assert body["id"] == made["id"]
    assert body["cnic"] == PERSON["cnic"] and body["address"] == PERSON["address"]
    assert body["username"].startswith("teacher-") and body["class_teacher_of"] == []
    # read-only: no write route on /me, and the teacher has no staff.manage for PATCH
    assert (await client.patch(f"{S}/staff/me", headers=_h(a, login), json={})).status_code in (
        403,
        404,
        405,
        422,
    )
    edit = await client.patch(
        f"{S}/staff/{made['id']}", headers=_h(a, login), json={"phone": "0300-0000000"}
    )
    assert edit.status_code == 403

    # unlinked logins and parents get nothing
    unlinked = _h(a, await _user(owner_engine, a, "teacher", a.branch_ids[0]))
    assert (await client.get(f"{S}/staff/me", headers=unlinked)).status_code == 403
    parent = _h(a, await _user(owner_engine, a, "parent"))
    assert (await client.get(f"{S}/staff/me", headers=parent)).status_code == 403


async def _flags(client: httpx.AsyncClient, school: School) -> list[str]:
    resp = await client.get("/api/v1/tenant", headers={"Host": school.host})
    assert resp.status_code == 200
    flags: list[str] = resp.json()["feature_flags"]
    return flags


async def test_staff_profile_flag_row_and_stages(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    """Migration 0027 seeds `staff_profile`; off hides it, pilot shows it to one school.

    The stage is saved and restored (mirror of the wizard test) so this still passes
    after the owner starts the pilot rollout in a shared database. With the flag off
    the API still answers /staff/me for the own record (UI pages are gated, not data).
    """
    a, b = two_schools
    key = "staff_profile"
    login = await _user(owner_engine, a, "teacher", a.branch_ids[0])
    await _make(client, a, user_id=str(login))
    async with owner_engine.begin() as conn:
        await set_context(conn, None, TEST_USER_ID)
        before = (
            await conn.execute(text("SELECT stage FROM feature_flags WHERE key = :k"), {"k": key})
        ).scalar_one()  # the row comes from migration 0027
        await conn.execute(
            text("UPDATE feature_flags SET stage = 'off' WHERE key = :k"), {"k": key}
        )
    try:
        assert key not in await _flags(client, a)
        assert key not in await _flags(client, b)
        assert (await client.get(f"{S}/staff/me", headers=_h(a, login))).status_code == 200

        async with owner_engine.begin() as conn:
            await set_context(conn, None, TEST_USER_ID)
            await conn.execute(
                text("UPDATE feature_flags SET stage = 'pilot' WHERE key = :k"), {"k": key}
            )
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "INSERT INTO feature_flag_tenants (tenant_id, flag_key)"
                    " VALUES (:t, :k) ON CONFLICT DO NOTHING"
                ),
                {"t": a.id, "k": key},
            )
        assert key in await _flags(client, a)
        assert key not in await _flags(client, b)
    finally:
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("DELETE FROM feature_flag_tenants WHERE flag_key = :k"), {"k": key}
            )
        async with owner_engine.begin() as conn:
            await set_context(conn, None, TEST_USER_ID)
            await conn.execute(
                text("UPDATE feature_flags SET stage = :s WHERE key = :k"),
                {"s": before, "k": key},
            )
