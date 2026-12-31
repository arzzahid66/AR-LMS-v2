"""M2 teaching assignments: one subject teacher per section + subject, teacher My classes."""

from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.passwords import hash_password
from app.core.rbac import grant_role
from app.core.tokens import create_access_token
from tests.conftest import TEST_USER_ID, School, set_context

pytestmark = pytest.mark.anyio

S = "/api/v1/students"
TA = f"{S}/teaching-assignments"


def _h(school: School, user_id: UUID | None = None) -> dict[str, str]:
    token, _ = create_access_token(user_id or school.user_id, school.id, 0)
    return {"Host": school.host, "Authorization": f"Bearer {token}"}


async def _user(
    owner: AsyncEngine, school: School, role_key: str, branch: UUID | None = None
) -> UUID:
    uid = uuid4()
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text("INSERT INTO users (id, username, password_hash) VALUES (:id, :u, :h)"),
            {"id": uid, "u": f"{role_key}-{uid.hex[:8]}", "h": hash_password("pw-for-test-1")},
        )
        await grant_role(conn, uid, role_key, branch)
    return uid


async def _setup(c: httpx.AsyncClient, school: School, branch: int = 0) -> dict[str, str]:
    """Grade 5 (section A) in one branch, teaching Maths + English; Urdu exists but is
    not taught in the class. Returns ids by name."""
    h = _h(school)
    cls = await c.post(
        f"{S}/classes",
        headers=h,
        json={"branch_id": str(school.branch_ids[branch]), "name": "Grade 5", "level_order": 5},
    )
    assert cls.status_code == 201, cls.text
    sec = await c.post(f"{S}/sections", headers=h, json={"class_id": cls.json()["id"], "name": "A"})
    assert sec.status_code == 201, sec.text
    ids = {"class": cls.json()["id"], "section": sec.json()["id"]}
    for name in ("Maths", "English", "Urdu"):
        sub = await c.post(f"{S}/subjects", headers=h, json={"name": name})
        assert sub.status_code == 201, sub.text
        ids[name.lower()] = sub.json()["id"]
    put = await c.put(
        f"{S}/classes/{ids['class']}/subjects",
        headers=h,
        json={"subject_ids": [ids["maths"], ids["english"]], "expected_subject_ids": []},
    )
    assert put.status_code == 200, put.text
    return ids


async def _staff(
    c: httpx.AsyncClient,
    school: School,
    name: str,
    branch: int = 0,
    user_id: UUID | None = None,
) -> str:
    body: dict[str, object] = {
        "branch_id": str(school.branch_ids[branch]),
        "name": name,
        "designation": "Teacher",
    }
    if user_id is not None:
        body["user_id"] = str(user_id)
    r = await c.post(f"{S}/staff", headers=_h(school), json=body)
    assert r.status_code == 201, r.text
    return str(r.json()["id"])


async def _assign(
    c: httpx.AsyncClient, school: School, staff: str, section: str, subject: str
) -> httpx.Response:
    return await c.post(
        TA,
        headers=_h(school),
        json={"staff_id": staff, "section_id": section, "subject_id": subject},
    )


async def test_assign_list_replace_remove(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    h = _h(a)
    ids = await _setup(client, a)
    nadia = await _staff(client, a, "Nadia Iqbal")
    bilal = await _staff(client, a, "Bilal Ahmed")

    created = await _assign(client, a, nadia, ids["section"], ids["maths"])
    assert created.status_code == 201, created.text
    row = created.json()
    assert row["staff_name"] == "Nadia Iqbal" and row["staff_designation"] == "Teacher"
    assert row["section_name"] == "A" and row["class_name"] == "Grade 5"
    assert row["subject_name"] == "Maths" and row["branch_id"] == str(a.branch_ids[0])

    for params in ({}, {"section_id": ids["section"]}, {"staff_id": nadia}):
        listed = await client.get(TA, headers=h, params=params)
        assert [r["id"] for r in listed.json()] == [row["id"]], params
    assert (await client.get(TA, headers=h, params={"staff_id": bilal})).json() == []

    dup = await _assign(client, a, bilal, ids["section"], ids["maths"])
    assert dup.status_code == 409 and "Nadia Iqbal" in dup.json()["detail"]

    replaced = await client.put(f"{TA}/{row['id']}", headers=h, json={"staff_id": bilal})
    assert replaced.status_code == 200, replaced.text
    assert replaced.json()["id"] == row["id"] and replaced.json()["staff_name"] == "Bilal Ahmed"
    dup = await _assign(client, a, nadia, ids["section"], ids["maths"])
    assert dup.status_code == 409 and "Bilal Ahmed" in dup.json()["detail"]

    assert (await client.delete(f"{TA}/{row['id']}", headers=h)).status_code == 204
    assert (await client.get(TA, headers=h)).json() == []
    assert (await client.delete(f"{TA}/{row['id']}", headers=h)).status_code == 404
    gone = await client.put(f"{TA}/{row['id']}", headers=h, json={"staff_id": nadia})
    assert gone.status_code == 404

    # assign / replace / remove all land in audit_log with the actor (read as owner)
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id)
        log = (
            await conn.execute(
                text(
                    "SELECT action, actor_user_id FROM audit_log"
                    " WHERE table_name = 'teaching_assignments' AND row_id = :id"
                    " ORDER BY id"  # uuidv7: time-ordered
                ),
                {"id": row["id"]},
            )
        ).all()
    assert [(r.action, r.actor_user_id) for r in log] == [
        ("INSERT", a.user_id),
        ("UPDATE", a.user_id),
        ("DELETE", a.user_id),
    ]


async def test_validation_matrix(
    client: httpx.AsyncClient, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    h = _h(a)
    ids = await _setup(client, a)
    nadia = await _staff(client, a, "Nadia Iqbal")
    far = await _staff(client, a, "Far Away", branch=1)
    inactive = await _staff(client, a, "Left Already")
    patched = await client.patch(f"{S}/staff/{inactive}", headers=h, json={"status": "inactive"})
    assert patched.status_code == 200, patched.text

    # visible teacher, but cannot take it: 422
    assert (await _assign(client, a, far, ids["section"], ids["maths"])).status_code == 422
    assert (await _assign(client, a, inactive, ids["section"], ids["maths"])).status_code == 422
    # subject exists school-wide but the class does not teach it: 422
    assert (await _assign(client, a, nadia, ids["section"], ids["urdu"])).status_code == 422
    # unknown ids: 404, no existence leak
    ghost = str(uuid4())
    assert (await _assign(client, a, ghost, ids["section"], ids["maths"])).status_code == 404
    assert (await _assign(client, a, nadia, ghost, ids["maths"])).status_code == 404
    assert (await _assign(client, a, nadia, ids["section"], ghost)).status_code == 404

    created = await _assign(client, a, nadia, ids["section"], ids["maths"])
    assert created.status_code == 201, created.text
    assignment = created.json()["id"]
    # another school: every id is invisible
    hb = _h(b)
    cross = await client.post(
        TA,
        headers=hb,
        json={"staff_id": nadia, "section_id": ids["section"], "subject_id": ids["maths"]},
    )
    assert cross.status_code == 404
    assert (await client.get(TA, headers=hb)).json() == []
    for params in ({"section_id": ids["section"]}, {"staff_id": nadia}):
        assert (await client.get(TA, headers=hb, params=params)).status_code == 404, params
    assert (await client.delete(f"{TA}/{assignment}", headers=hb)).status_code == 404
    assert (
        await client.put(f"{TA}/{assignment}", headers=hb, json={"staff_id": nadia})
    ).status_code == 404


async def test_branch_scope_and_permissions(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    ids = await _setup(client, a, branch=1)
    far_teacher = await _staff(client, a, "Far Teacher", branch=1)
    other = await _staff(client, a, "Other Teacher", branch=1)
    created = await _assign(client, a, far_teacher, ids["section"], ids["maths"])
    assert created.status_code == 201, created.text
    assignment = created.json()["id"]

    # a principal only for branch 0: branch 1 is invisible, ids answer 404
    principal = _h(a, await _user(owner_engine, a, "principal", a.branch_ids[0]))
    assert (await client.get(TA, headers=principal)).json() == []
    for params in ({"section_id": ids["section"]}, {"staff_id": far_teacher}):
        assert (await client.get(TA, headers=principal, params=params)).status_code == 404
    assert (
        await client.post(
            TA,
            headers=principal,
            json={
                "staff_id": other,
                "section_id": ids["section"],
                "subject_id": ids["english"],
            },
        )
    ).status_code == 404
    assert (await client.delete(f"{TA}/{assignment}", headers=principal)).status_code == 404
    assert (
        await client.put(f"{TA}/{assignment}", headers=principal, json={"staff_id": other})
    ).status_code == 404

    # teacher / accountant hold academics.view only: read yes, write 403
    for role in ("teacher", "accountant"):
        viewer = _h(a, await _user(owner_engine, a, role))
        assert len((await client.get(TA, headers=viewer)).json()) == 1, role
        assert (
            await client.post(
                TA,
                headers=viewer,
                json={
                    "staff_id": other,
                    "section_id": ids["section"],
                    "subject_id": ids["english"],
                },
            )
        ).status_code == 403, role
        assert (await client.delete(f"{TA}/{assignment}", headers=viewer)).status_code == 403
    parent = _h(a, await _user(owner_engine, a, "parent"))
    assert (await client.get(TA, headers=parent)).status_code == 403


async def test_duplicate_409_names_teacher_only_with_view(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    ids = await _setup(client, a)
    nadia = await _staff(client, a, "Nadia Iqbal")
    bilal = await _staff(client, a, "Bilal Ahmed")
    assert (await _assign(client, a, nadia, ids["section"], ids["maths"])).status_code == 201

    # a custom role with academics.manage but no academics.view, branch 0 only
    uid = uuid4()
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text("INSERT INTO users (id, username, password_hash) VALUES (:id, :u, :h)"),
            {"id": uid, "u": f"assigner-{uid.hex[:8]}", "h": hash_password("pw-for-test-1")},
        )
        role_id = (
            await conn.execute(
                text("INSERT INTO roles (key, name) VALUES ('assigner', 'Assigner') RETURNING id")
            )
        ).scalar_one()
        await conn.execute(
            text(
                "INSERT INTO role_permissions (role_id, permission_key)"
                " VALUES (:r, 'academics.manage')"
            ),
            {"r": role_id},
        )
        await conn.execute(
            text("INSERT INTO user_roles (user_id, role_id, branch_id) VALUES (:u, :r, :b)"),
            {"u": uid, "r": role_id, "b": a.branch_ids[0]},
        )
    manage_only = _h(a, uid)
    dup = await client.post(
        TA,
        headers=manage_only,
        json={"staff_id": bilal, "section_id": ids["section"], "subject_id": ids["maths"]},
    )
    assert dup.status_code == 409
    assert "Nadia" not in dup.json()["detail"]  # no view in the branch: no name leak
    assert (await client.get(TA, headers=manage_only)).status_code == 403


async def test_my_classes_and_staff_profile(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    h = _h(a)
    ids = await _setup(client, a)
    sec_b = await client.post(
        f"{S}/sections", headers=h, json={"class_id": ids["class"], "name": "B"}
    )
    assert sec_b.status_code == 201, sec_b.text

    teacher_user = await _user(owner_engine, a, "teacher", a.branch_ids[0])
    nadia = await _staff(client, a, "Nadia Iqbal", user_id=teacher_user)
    bilal = await _staff(client, a, "Bilal Ahmed")
    ct = await client.put(
        f"{S}/sections/{ids['section']}/class-teacher", headers=h, json={"staff_id": nadia}
    )
    assert ct.status_code == 200, ct.text
    assert (await _assign(client, a, nadia, ids["section"], ids["maths"])).status_code == 201
    assert (await _assign(client, a, nadia, sec_b.json()["id"], ids["english"])).status_code == 201
    assert (await _assign(client, a, bilal, sec_b.json()["id"], ids["maths"])).status_code == 201

    mine = await client.get(f"{TA}/me", headers=_h(a, teacher_user))
    assert mine.status_code == 200, mine.text
    body = mine.json()
    assert [
        (s["class_name"], s["section_name"], s["student_count"]) for s in body["class_teacher_of"]
    ] == [("Grade 5", "A", 0)]
    assert {(t["section_name"], t["subject_name"]) for t in body["teaching"]} == {
        ("A", "Maths"),
        ("B", "English"),
    }  # Bilal's assignment is not hers

    profile = await client.get(f"{S}/staff/{nadia}", headers=h)
    assert profile.status_code == 200, profile.text
    assert {(t["section_name"], t["subject_name"]) for t in profile.json()["teaching"]} == {
        ("A", "Maths"),
        ("B", "English"),
    }
    assert len(profile.json()["class_teacher_of"]) == 1
    own = await client.get(f"{S}/staff/me", headers=_h(a, teacher_user))
    assert own.json()["teaching"] == profile.json()["teaching"]
    empty = await client.get(f"{S}/staff/{bilal}", headers=h)
    assert [(t["section_name"], t["subject_name"]) for t in empty.json()["teaching"]] == [
        ("B", "Maths")
    ]

    # unlinked logins and parents get nothing
    unlinked = _h(a, await _user(owner_engine, a, "teacher", a.branch_ids[0]))
    assert (await client.get(f"{TA}/me", headers=unlinked)).status_code == 403
    parent = _h(a, await _user(owner_engine, a, "parent"))
    assert (await client.get(f"{TA}/me", headers=parent)).status_code == 403


async def test_class_subjects_removal_blocked_while_assigned(
    client: httpx.AsyncClient, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    h = _h(a)
    ids = await _setup(client, a)
    nadia = await _staff(client, a, "Nadia Iqbal")
    created = await _assign(client, a, nadia, ids["section"], ids["maths"])
    assert created.status_code == 201, created.text

    blocked = await client.put(
        f"{S}/classes/{ids['class']}/subjects",
        headers=h,
        json={
            "subject_ids": [ids["english"]],
            "expected_subject_ids": [ids["maths"], ids["english"]],
        },
    )
    assert blocked.status_code == 409 and "Maths" in blocked.json()["detail"]
    cls = await client.get(f"{S}/classes/{ids['class']}", headers=h)
    assert sorted(cls.json()["subject_ids"]) == sorted([ids["maths"], ids["english"]])

    # the section and the subject are in use too
    section = await client.delete(f"{S}/sections/{ids['section']}", headers=h)
    assert section.status_code == 409 and "subject teachers" in section.json()["detail"]
    assert (await client.delete(f"{S}/subjects/{ids['maths']}", headers=h)).status_code == 409

    # unassign first, then the subject can leave the class
    assert (await client.delete(f"{TA}/{created.json()['id']}", headers=h)).status_code == 204
    freed = await client.put(
        f"{S}/classes/{ids['class']}/subjects",
        headers=h,
        json={
            "subject_ids": [ids["english"]],
            "expected_subject_ids": [ids["maths"], ids["english"]],
        },
    )
    assert freed.status_code == 200 and freed.json()["subject_ids"] == [ids["english"]]


async def test_teaching_assignments_flag_row_and_stages(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    """Migration 0028 seeds `teaching_assignments`; off hides it, pilot shows one school.

    The stage is saved and restored so this still passes after the owner starts the
    pilot rollout in a shared database.
    """
    a, b = two_schools
    key = "teaching_assignments"

    async def flags(school: School) -> list[str]:
        resp = await client.get("/api/v1/tenant", headers={"Host": school.host})
        assert resp.status_code == 200
        result: list[str] = resp.json()["feature_flags"]
        return result

    async with owner_engine.begin() as conn:
        await set_context(conn, None, TEST_USER_ID)
        before = (
            await conn.execute(text("SELECT stage FROM feature_flags WHERE key = :k"), {"k": key})
        ).scalar_one()  # the row comes from migration 0028
        await conn.execute(
            text("UPDATE feature_flags SET stage = 'off' WHERE key = :k"), {"k": key}
        )
    try:
        assert key not in await flags(a)
        assert key not in await flags(b)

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
        assert key in await flags(a)
        assert key not in await flags(b)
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
