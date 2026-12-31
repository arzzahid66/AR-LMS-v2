"""Phase 2 certificates: templates, issuing with serials, QR verification."""

from dataclasses import dataclass
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _flags_on, _h, _one, _user

pytestmark = pytest.mark.anyio

N = "/api/v1/certificates"
FLAG = "student_certificates"
BODY = (
    "This is to certify that {student_name} (admission no. {admission_no})"
    " of {class} at {school_name} {reason}. Serial {serial}, dated {date}."
)


@dataclass
class World:
    school: School
    b0: str
    b1: str
    child_a: str
    child_b: str
    far_child: str
    admin: dict[str, str]
    accountant: dict[str, str]  # no certificates permissions
    principal_far: dict[str, str]  # all permissions, branch 1 only
    parent: dict[str, str]  # guardian of child_a only


async def _world(owner: AsyncEngine, school: School, *, module_on: bool = True) -> World:
    b0, b1 = school.branch_ids
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        if module_on:
            await conn.execute(
                text(
                    "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                    " VALUES (:t, 'certificates', true) ON CONFLICT DO NOTHING"
                ),
                {"t": school.id},
            )
        cls = await _one(
            conn, "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 5') RETURNING id", b=b0
        )
        far_cls = await _one(
            conn, "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 5') RETURNING id", b=b1
        )
        section = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'A') RETURNING id", c=cls
        )
        far_section = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'A') RETURNING id", c=far_cls
        )

        families: dict[str, str] = {}

        async def child(branch: UUID, sec: UUID, no: str, name: str) -> str:
            family = await _one(
                conn, "INSERT INTO families (family_no) VALUES (:n) RETURNING id", n=f"F-{no}"
            )
            student = await _one(
                conn,
                "INSERT INTO students (branch_id, admission_no, family_id, first_name)"
                " VALUES (:b, :no, :f, :name) RETURNING id",
                b=branch,
                no=no,
                f=family,
                name=name,
            )
            await conn.execute(
                text(
                    "INSERT INTO enrollments (student_id, session_id, section_id)"
                    " SELECT :s, id, :sec FROM academic_sessions WHERE is_current"
                ),
                {"s": student, "sec": sec},
            )
            families[str(student)] = str(family)
            return str(student)

        child_a = await child(b0, section, "A-1", "Ali")
        child_b = await child(b0, section, "A-2", "Bilal")
        far_child = await child(b1, far_section, "B-1", "Farhan")
        parent_id = await _user(conn, "parent")
        guardian = await _one(
            conn,
            "INSERT INTO guardians (family_id, user_id, first_name, relation)"
            " VALUES (:f, :u, 'Parent', 'father') RETURNING id",
            f=families[child_a],
            u=parent_id,
        )
        await conn.execute(
            text("INSERT INTO student_guardians (student_id, guardian_id) VALUES (:s, :g)"),
            {"s": child_a, "g": guardian},
        )
        accountant_id = await _user(conn, "accountant")
        principal_far_id = await _user(conn, "principal", b1)
        return World(
            school=school,
            b0=str(b0),
            b1=str(b1),
            child_a=child_a,
            child_b=child_b,
            far_child=far_child,
            admin=school.headers(),
            accountant=_h(school, accountant_id),
            principal_far=_h(school, principal_far_id),
            parent=_h(school, parent_id),
        )


async def _template(client: httpx.AsyncClient, w: World, **extra: Any) -> dict[str, Any]:
    r = await client.post(
        f"{N}/templates",
        headers=w.admin,
        json={
            "name": "Character certificate",
            "kind": "character",
            "title": "Character Certificate",
            "body": BODY,
            "orientation": "landscape",
            **extra,
        },
    )
    assert r.status_code == 201, r.text
    return r.json()  # type: ignore[no-any-return]


async def _issue(
    client: httpx.AsyncClient, w: World, template_id: str, student_id: str, **extra: Any
) -> dict[str, Any]:
    r = await client.post(
        f"{N}/issue",
        headers=w.admin,
        json={"template_id": template_id, "student_id": student_id, **extra},
    )
    assert r.status_code == 201, r.text
    return r.json()  # type: ignore[no-any-return]


async def test_module_and_flag_gating(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    w = await _world(owner_engine, a, module_on=False)
    assert (await client.get(N, headers=w.admin)).status_code == 403  # module off
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'certificates', true)"
            ),
            {"t": a.id},
        )
    r = await client.get(N, headers=w.admin)
    assert r.status_code == 403 and r.json()["detail"] == "feature not enabled"  # flag off
    # public verification is gated the same way, without a login
    r = await client.post(f"{N}/verify", headers={"Host": a.host}, json={"code": "x.y"})
    assert r.status_code == 403
    await _world(owner_engine, b)  # module on, but the pilot flag names only a
    async with _flags_on(owner_engine, a, FLAG):
        assert (await client.get(N, headers=w.admin)).status_code == 200
        assert (await client.get(N, headers=b.headers())).status_code == 403


async def test_template_issue_serial_snapshot_verify_revoke(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, FLAG):
        # unknown placeholder and duplicate name are refused plainly
        r = await client.post(
            f"{N}/templates",
            headers=w.admin,
            json={"name": "Bad", "kind": "custom", "title": "T", "body": "Hi {father_name}"},
        )
        assert r.status_code == 422 and "father_name" in r.json()["detail"]
        template = await _template(client, w)
        r = await client.post(
            f"{N}/templates",
            headers=w.admin,
            json={
                "name": "character CERTIFICATE",
                "kind": "character",
                "title": "T",
                "body": BODY,
            },
        )
        assert r.status_code == 409

        cert = await _issue(client, w, template["id"], w.child_a, reason="has good character")
        assert cert["serial_no"].endswith("-000001")
        assert cert["student_name"] == "Ali" and cert["class_label"] == "Grade 5 - A"
        assert "Ali (admission no. A-1) of Grade 5 - A" in cert["body"]
        assert cert["serial_no"] in cert["body"] and "{reason}" not in cert["body"]
        second = await _issue(client, w, template["id"], w.child_b, reason="has good character")
        assert second["serial_no"].endswith("-000002")

        # editing the template never changes an issued snapshot
        r = await client.patch(
            f"{N}/templates/{template['id']}",
            headers=w.admin,
            json={
                "name": "Character certificate",
                "kind": "character",
                "title": "New Title",
                "body": "Changed {student_name}",
                "orientation": "portrait",
            },
        )
        assert r.status_code == 200
        again = (await client.get(f"{N}/issued/{cert['id']}", headers=w.admin)).json()
        assert again["title"] == "Character Certificate" and again["orientation"] == "landscape"
        assert again["verify_code"] == cert["verify_code"]  # reprint recomputes the same code

        # public verification, no login, only printed facts
        r = await client.post(
            f"{N}/verify", headers={"Host": a.host}, json={"code": cert["verify_code"]}
        )
        assert r.status_code == 200, r.text
        out = r.json()
        assert out["valid"] is True and out["status"] == "issued"
        assert out["student_name"] == "Ali" and out["serial_no"] == cert["serial_no"]
        assert set(out) == {
            "valid",
            "status",
            "school_name",
            "kind",
            "title",
            "student_name",
            "serial_no",
            "issued_on",
        }
        # tampered / malformed codes: one uniform not-valid
        for code in ("x.y", cert["verify_code"][:-2] + "zz", ""):
            if not code:
                continue
            r = await client.post(f"{N}/verify", headers={"Host": a.host}, json={"code": code})
            assert r.json() == {
                "valid": False,
                "status": "not_found",
                "school_name": None,
                "kind": None,
                "title": None,
                "student_name": None,
                "serial_no": None,
                "issued_on": None,
            }

        # revoke needs a reason, then verification says revoked; idempotent
        r = await client.post(
            f"{N}/issued/{cert['id']}/revoke", headers=w.admin, json={"reason": " "}
        )
        assert r.status_code == 422
        r = await client.post(
            f"{N}/issued/{cert['id']}/revoke",
            headers=w.admin,
            json={"reason": "Issued by mistake"},
        )
        assert r.json()["status"] == "revoked"
        r = await client.post(
            f"{N}/issued/{cert['id']}/revoke", headers=w.admin, json={"reason": "again"}
        )
        assert r.json()["revoke_reason"] == "Issued by mistake"
        r = await client.post(
            f"{N}/verify", headers={"Host": a.host}, json={"code": cert["verify_code"]}
        )
        assert r.json()["valid"] is False and r.json()["status"] == "revoked"

        # switched-off template cannot issue; future date refused
        await client.post(f"{N}/templates/{template['id']}/active?active=false", headers=w.admin)
        r = await client.post(
            f"{N}/issue",
            headers=w.admin,
            json={"template_id": template["id"], "student_id": w.child_a},
        )
        assert r.status_code == 422
        await client.post(f"{N}/templates/{template['id']}/active?active=true", headers=w.admin)
        r = await client.post(
            f"{N}/issue",
            headers=w.admin,
            json={
                "template_id": template["id"],
                "student_id": w.child_a,
                "issued_on": "2999-01-01",
            },
        )
        assert r.status_code == 422


async def test_permissions_and_branch_scope(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, FLAG):
        template = await _template(client, w)
        cert = await _issue(client, w, template["id"], w.child_a, reason="has good character")
        far = await _issue(client, w, template["id"], w.far_child, reason="has good character")
        # accountant has no certificates permissions
        assert (await client.get(f"{N}/templates", headers=w.accountant)).status_code == 403
        assert (await client.get(f"{N}/issued", headers=w.accountant)).status_code == 403
        # branch-1 principal: templates are school-wide to write (403 for a
        # branch-scoped manager), lists show only branch 1, branch 0 = 404
        r = await client.post(
            f"{N}/templates",
            headers=w.principal_far,
            json={"name": "Sneaky", "kind": "custom", "title": "T", "body": BODY},
        )
        assert r.status_code == 403
        items = (await client.get(f"{N}/issued", headers=w.principal_far)).json()["items"]
        assert [i["id"] for i in items] == [far["id"]]
        assert (
            await client.get(f"{N}/issued/{cert['id']}", headers=w.principal_far)
        ).status_code == 404
        r = await client.post(
            f"{N}/issue",
            headers=w.principal_far,
            json={"template_id": template["id"], "student_id": w.child_a},
        )
        assert r.status_code == 404
        # picker stays inside manage scope
        picks = (
            await client.get(f"{N}/students", headers=w.principal_far, params={"search": "Ali"})
        ).json()
        assert picks == []
        picks = (
            await client.get(f"{N}/students", headers=w.admin, params={"search": "A-1"})
        ).json()
        assert [p["admission_no"] for p in picks] == ["A-1"]


async def test_parent_sees_only_own_child_issued(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, FLAG, "parent_portal"):
        template = await _template(client, w)
        mine = await _issue(client, w, template["id"], w.child_a, reason="has good character")
        await _issue(client, w, template["id"], w.child_b, reason="has good character")
        r = await client.get(f"/api/v1/parent/children/{w.child_a}/certificates", headers=w.parent)
        assert r.status_code == 200, r.text
        assert [c["id"] for c in r.json()] == [mine["id"]]
        # sibling / unlinked child: 404, and staff cannot use the parent route
        assert (
            await client.get(f"/api/v1/parent/children/{w.child_b}/certificates", headers=w.parent)
        ).status_code == 404
        assert (
            await client.get(f"/api/v1/parent/children/{w.child_a}/certificates", headers=w.admin)
        ).status_code == 403
        # revoked certificates disappear for the parent
        await client.post(
            f"{N}/issued/{mine['id']}/revoke", headers=w.admin, json={"reason": "mistake"}
        )
        r = await client.get(f"/api/v1/parent/children/{w.child_a}/certificates", headers=w.parent)
        assert r.json() == []


async def test_cross_tenant_verify_and_invisible(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    wa = await _world(owner_engine, a)
    wb = await _world(owner_engine, b)
    async with _flags_on(owner_engine, a, FLAG), _flags_on(owner_engine, b, FLAG):
        template = await _template(client, wa)
        cert = await _issue(client, wa, template["id"], wa.child_a, reason="has good character")
        # the same code on the other school's host: uniform not-valid
        r = await client.post(
            f"{N}/verify", headers={"Host": b.host}, json={"code": cert["verify_code"]}
        )
        assert r.json()["valid"] is False and r.json()["status"] == "not_found"
        # other school's office sees nothing
        assert (await client.get(f"{N}/issued", headers=wb.admin)).json()["total"] == 0
        assert (await client.get(f"{N}/issued/{cert['id']}", headers=wb.admin)).status_code == 404


async def test_issue_date_speaks_school_default_language(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """The {date} baked into the snapshot follows tenant_branding.default_locale
    (fee-PDF precedent), not hard-coded English strftime."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, FLAG):
        template = await _template(client, w)
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE tenant_branding SET default_locale = 'ur' WHERE tenant_id = :t"),
                {"t": a.id},
            )
        cert = await _issue(
            client, w, template["id"], w.child_a, reason="x", issued_on="2026-01-05"
        )
        assert "dated 5 جنوری 2026." in cert["body"]
        assert "January" not in cert["body"]
