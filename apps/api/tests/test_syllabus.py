"""Phase 2 class syllabus: topics per class + subject, coverage per section.

The office writes anywhere in branch scope; a subject teacher only their
class + subject and marks only their section; the class teacher any subject
of their class. Parents read their linked child's section coverage.
"""

from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _flags_on, _h, _one, _user

pytestmark = pytest.mark.anyio

N = "/api/v1/syllabus"
FLAGS = ("class_syllabus", "parent_portal")


@dataclass
class World:
    school: School
    cls: str  # branch 0, sections A + B
    far_cls: str  # branch 1
    sec_a: str
    sec_b: str
    far_sec: str
    math: str
    english: str
    science: str  # exists, but not taught in either class
    child_a: str
    child_b: str
    sara: dict[str, str]  # subject teacher: section A + Math
    nadia: dict[str, str]  # class teacher of section A
    bilal: dict[str, str]  # teacher of nothing
    parent_a: dict[str, str]
    parent_b: dict[str, str]
    accountant: dict[str, str]  # no syllabus permissions
    principal_far: dict[str, str]  # all permissions, branch 1 only
    today: date


async def _world(owner: AsyncEngine, school: School, *, module: bool = True) -> World:
    b0, b1 = school.branch_ids
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        if module:
            await conn.execute(
                text(
                    "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                    " VALUES (:t, 'syllabus', true) ON CONFLICT DO NOTHING"
                ),
                {"t": school.id},
            )
        today = await _one(
            conn,
            "SELECT (now() AT TIME ZONE timezone)::date FROM tenants WHERE id = :t",
            t=school.id,
        )
        cls = await _one(
            conn, "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 5') RETURNING id", b=b0
        )
        far_cls = await _one(
            conn, "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 5') RETURNING id", b=b1
        )
        math = await _one(conn, "INSERT INTO subjects (name) VALUES ('Math') RETURNING id")
        english = await _one(conn, "INSERT INTO subjects (name) VALUES ('English') RETURNING id")
        science = await _one(conn, "INSERT INTO subjects (name) VALUES ('Science') RETURNING id")
        for class_id in (cls, far_cls):
            for subject_id in (math, english):
                await conn.execute(
                    text("INSERT INTO class_subjects (class_id, subject_id) VALUES (:c, :s)"),
                    {"c": class_id, "s": subject_id},
                )

        async def staff_user(role: str, branch: UUID, name: str) -> tuple[UUID, UUID]:
            uid = await _user(conn, role)
            staff = await _one(
                conn,
                "INSERT INTO staff (user_id, branch_id, employee_no, name)"
                " VALUES (:u, :b, :no, :n) RETURNING id",
                u=uid,
                b=branch,
                no=f"E-{name}",
                n=name,
            )
            return uid, staff

        nadia_id, nadia_staff = await staff_user("teacher", b0, "Nadia")
        sara_id, sara_staff = await staff_user("teacher", b0, "Sara")
        bilal_id, _ = await staff_user("teacher", b0, "Bilal")
        sec_a = await _one(
            conn,
            "INSERT INTO sections (class_id, name, class_teacher_id) VALUES (:c, 'A', :t)"
            " RETURNING id",
            c=cls,
            t=nadia_staff,
        )
        sec_b = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'B') RETURNING id", c=cls
        )
        far_sec = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'A') RETURNING id", c=far_cls
        )
        await conn.execute(
            text(
                "INSERT INTO teaching_assignments (staff_id, section_id, subject_id)"
                " VALUES (:st, :sec, :sub)"
            ),
            {"st": sara_staff, "sec": sec_a, "sub": math},
        )

        async def child(branch: UUID, section: UUID, no: str) -> str:
            family = await _one(
                conn, "INSERT INTO families (family_no) VALUES (:n) RETURNING id", n=f"F-{no}"
            )
            student = await _one(
                conn,
                "INSERT INTO students (branch_id, admission_no, family_id, first_name)"
                " VALUES (:b, :no, :f, 'Ali') RETURNING id",
                b=branch,
                no=no,
                f=family,
            )
            await conn.execute(
                text(
                    "INSERT INTO enrollments (student_id, session_id, section_id)"
                    " SELECT :s, id, :sec FROM academic_sessions WHERE is_current"
                ),
                {"s": student, "sec": section},
            )
            return str(student)

        child_a = await child(b0, sec_a, "A-1")
        child_b = await child(b0, sec_b, "B-1")

        async def parent(child_id: str) -> dict[str, str]:
            uid = await _user(conn, "parent")
            guardian = await _one(
                conn,
                "INSERT INTO guardians (family_id, user_id, first_name, relation)"
                " SELECT family_id, :u, 'Aslam', 'father' FROM students WHERE id = :s"
                " RETURNING id",
                u=uid,
                s=child_id,
            )
            await conn.execute(
                text("INSERT INTO student_guardians (student_id, guardian_id) VALUES (:s, :g)"),
                {"s": child_id, "g": guardian},
            )
            return _h(school, uid)

        accountant_id = await _user(conn, "accountant")
        principal_far_id = await _user(conn, "principal", b1)
        return World(
            school=school,
            cls=str(cls),
            far_cls=str(far_cls),
            sec_a=str(sec_a),
            sec_b=str(sec_b),
            far_sec=str(far_sec),
            math=str(math),
            english=str(english),
            science=str(science),
            child_a=child_a,
            child_b=child_b,
            sara=_h(school, sara_id),
            nadia=_h(school, nadia_id),
            bilal=_h(school, bilal_id),
            parent_a=await parent(child_a),
            parent_b=await parent(child_b),
            accountant=_h(school, accountant_id),
            principal_far=_h(school, principal_far_id),
            today=today,
        )


async def _create(
    client: httpx.AsyncClient,
    h: dict[str, str],
    w: World,
    title: str,
    subject: str | None = None,
    class_id: str | None = None,
    **extra: Any,
) -> httpx.Response:
    return await client.post(
        f"{N}/topics",
        headers=h,
        json={
            "class_id": class_id or w.cls,
            "subject_id": subject or w.math,
            "title": title,
            **extra,
        },
    )


async def _topics(
    client: httpx.AsyncClient, h: dict[str, str], w: World, **params: Any
) -> httpx.Response:
    return await client.get(
        f"{N}/topics",
        headers=h,
        params={"class_id": w.cls, "subject_id": w.math, **params},
    )


async def _clear_flag_tenants(owner: AsyncEngine, school: School) -> None:
    """_flags_on restores stages but leaves pilot rows; clear them between phases."""
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(text("DELETE FROM feature_flag_tenants"))


async def test_module_and_flag_gating(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a, module=False)
    admin = a.headers()
    # Module off: every route refuses, even with the flags on.
    async with _flags_on(owner_engine, a, *FLAGS):
        assert (await _topics(client, admin, w)).status_code == 403
        parent = await client.get(
            f"/api/v1/parent/children/{w.child_a}/syllabus", headers=w.parent_a
        )
        assert parent.status_code == 403
    await _clear_flag_tenants(owner_engine, a)
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'syllabus', true)"
            ),
            {"t": a.id},
        )
    # Module on, flags off (seeded off): still refused.
    assert (await _topics(client, admin, w)).status_code == 403
    async with _flags_on(owner_engine, a, "class_syllabus"):
        assert (await _topics(client, admin, w)).status_code == 200
        # Parent route additionally needs parent_portal.
        parent = await client.get(
            f"/api/v1/parent/children/{w.child_a}/syllabus", headers=w.parent_a
        )
        assert parent.status_code == 403
    await _clear_flag_tenants(owner_engine, a)
    async with _flags_on(owner_engine, a, *FLAGS):
        parent = await client.get(
            f"/api/v1/parent/children/{w.child_a}/syllabus", headers=w.parent_a
        )
        assert parent.status_code == 200


async def test_crud_reorder_coverage_and_progress(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    admin = a.headers()
    async with _flags_on(owner_engine, a, *FLAGS):
        created = []
        for title in ("Numbers", "Fractions", "Decimals", "Geometry"):
            resp = await _create(client, admin, w, title, chapter="Unit 1", term="First Term")
            assert resp.status_code == 201, resp.text
            created.append(resp.json())
        assert [t["sort_order"] for t in created] == [0, 10, 20, 30]  # appended in order
        assert created[0]["covered_on"] is None  # no section asked about

        # Subject not taught in the class, and a blank title, are refused.
        assert (await _create(client, admin, w, "Atoms", subject=w.science)).status_code == 422
        assert (await _create(client, admin, w, "  ")).status_code == 422

        # Edit + reorder (full list required).
        patched = await client.patch(
            f"{N}/topics/{created[0]['id']}",
            headers=admin,
            json={"title": "Whole Numbers", "target_date": str(w.today + timedelta(days=7))},
        )
        assert patched.status_code == 200 and patched.json()["title"] == "Whole Numbers"
        ids = [t["id"] for t in created]
        partial = await client.post(
            f"{N}/topics/reorder",
            headers=admin,
            json={"class_id": w.cls, "subject_id": w.math, "topic_ids": ids[:2]},
        )
        assert partial.status_code == 422
        reordered = await client.post(
            f"{N}/topics/reorder",
            headers=admin,
            json={"class_id": w.cls, "subject_id": w.math, "topic_ids": list(reversed(ids))},
        )
        assert reordered.status_code == 200
        assert [t["id"] for t in reordered.json()] == list(reversed(ids))

        # Teacher marks coverage in her section; progress is per section.
        mark = await client.post(
            f"{N}/topics/{ids[0]}/mark-covered",
            headers=w.sara,
            json={"section_id": w.sec_a, "note": "Done in class"},
        )
        assert mark.status_code == 200, mark.text
        assert mark.json()["covered_on"] == str(w.today)
        assert mark.json()["covered_by_name"] == "Sara"
        future = await client.post(
            f"{N}/topics/{ids[1]}/mark-covered",
            headers=w.sara,
            json={"section_id": w.sec_a, "covered_on": str(w.today + timedelta(days=1))},
        )
        assert future.status_code == 422

        progress = await client.get(
            f"{N}/progress",
            headers=admin,
            params={"class_id": w.cls, "subject_id": w.math},
        )
        assert progress.status_code == 200
        body = progress.json()
        assert body["total_topics"] == 4
        by_section = {s["section_id"]: s for s in body["sections"]}
        assert by_section[w.sec_a]["covered_topics"] == 1
        assert by_section[w.sec_a]["percent"] == 25.0
        assert by_section[w.sec_b]["percent"] == 0.0

        # List with a section annotates coverage; without, it stays null.
        listed = (await _topics(client, admin, w, section_id=w.sec_a)).json()
        covered = {t["id"]: t["covered_on"] for t in listed}
        assert covered[ids[0]] == str(w.today) and covered[ids[1]] is None

        # Unmark (idempotent), then deactivate: progress denominator drops.
        for _ in range(2):
            unmark = await client.post(
                f"{N}/topics/{ids[0]}/unmark-covered",
                headers=w.sara,
                json={"section_id": w.sec_a},
            )
            assert unmark.status_code == 200 and unmark.json()["covered_on"] is None
        off = await client.post(
            f"{N}/topics/{ids[3]}/active", headers=admin, params={"active": False}
        )
        assert off.status_code == 200 and off.json()["is_active"] is False
        assert len((await _topics(client, admin, w)).json()) == 3
        assert len((await _topics(client, admin, w, include_inactive=True)).json()) == 4
        # A switched-off topic cannot be marked covered.
        mark_off = await client.post(
            f"{N}/topics/{ids[3]}/mark-covered", headers=admin, json={"section_id": w.sec_a}
        )
        assert mark_off.status_code == 422


async def test_teacher_and_branch_scope(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, *FLAGS):
        # Subject teacher: own class + subject yes, other subject no.
        assert (await _create(client, w.sara, w, "Fractions")).status_code == 201
        assert (await _create(client, w.sara, w, "Grammar", subject=w.english)).status_code == 404
        # Class teacher: any subject of her class.
        assert (await _create(client, w.nadia, w, "Grammar", subject=w.english)).status_code == 201
        # Teacher of nothing: no view, no write. Accountant: no permission at all.
        assert (await _topics(client, w.bilal, w)).status_code == 404
        assert (await _create(client, w.bilal, w, "Nope")).status_code == 404
        assert (await _topics(client, w.accountant, w)).status_code == 403
        assert (await _create(client, w.accountant, w, "Nope")).status_code == 403

        topic = (await _topics(client, w.sara, w)).json()[0]
        # Sara marks her own section, never the parallel one.
        ok = await client.post(
            f"{N}/topics/{topic['id']}/mark-covered", headers=w.sara, json={"section_id": w.sec_a}
        )
        assert ok.status_code == 200
        other = await client.post(
            f"{N}/topics/{topic['id']}/mark-covered", headers=w.sara, json={"section_id": w.sec_b}
        )
        assert other.status_code == 404
        assert (await _topics(client, w.sara, w, section_id=w.sec_b)).status_code == 404
        # Her progress view holds only her section.
        progress = await client.get(
            f"{N}/progress", headers=w.sara, params={"class_id": w.cls, "subject_id": w.math}
        )
        assert [s["section_id"] for s in progress.json()["sections"]] == [w.sec_a]

        # Branch-scoped principal: branch 0 is invisible, branch 1 works.
        assert (await _topics(client, w.principal_far, w)).status_code == 404
        far = await _create(client, w.principal_far, w, "Fractions", class_id=w.far_cls)
        assert far.status_code == 201
        marked = await client.post(
            f"{N}/topics/{far.json()['id']}/mark-covered",
            headers=w.principal_far,
            json={"section_id": w.far_sec},
        )
        assert marked.status_code == 200


async def test_parent_sees_own_child_section_only(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    admin = a.headers()
    async with _flags_on(owner_engine, a, *FLAGS):
        first = (await _create(client, admin, w, "Fractions")).json()
        await _create(client, admin, w, "Decimals")
        await client.post(
            f"{N}/topics/{first['id']}/mark-covered",
            headers=w.sara,
            json={"section_id": w.sec_a},
        )

        resp = await client.get(f"/api/v1/parent/children/{w.child_a}/syllabus", headers=w.parent_a)
        assert resp.status_code == 200
        assert resp.headers["cache-control"] == "no-store"
        body = resp.json()
        assert body["class_name"] == "Grade 5" and body["section_name"] == "A"
        math = next(s for s in body["subjects"] if s["subject_name"] == "Math")
        assert (math["total_topics"], math["covered_topics"], math["percent"]) == (2, 1, 50.0)
        assert math["topics"][0]["covered_on"] == str(w.today)
        assert math["topics"][1]["covered_on"] is None

        # Section B's parent sees the same plan, none of section A's coverage.
        resp_b = await client.get(
            f"/api/v1/parent/children/{w.child_b}/syllabus", headers=w.parent_b
        )
        math_b = next(s for s in resp_b.json()["subjects"] if s["subject_name"] == "Math")
        assert math_b["covered_topics"] == 0 and math_b["percent"] == 0.0

        # Someone else's child, and staff on the parent route.
        other = await client.get(
            f"/api/v1/parent/children/{w.child_b}/syllabus", headers=w.parent_a
        )
        assert other.status_code == 404
        staff = await client.get(f"/api/v1/parent/children/{w.child_a}/syllabus", headers=admin)
        assert staff.status_code == 403


async def test_cross_tenant_invisible(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    w = await _world(owner_engine, a)
    await _world(owner_engine, b)  # module on for B too: invisibility, not gating
    async with _flags_on(owner_engine, a, *FLAGS):
        async with owner_engine.begin() as conn:
            await set_context(conn, b.id, TEST_USER_ID)
            for key in FLAGS:  # pilot stage is global; B joins the pilot
                await conn.execute(
                    text(
                        "INSERT INTO feature_flag_tenants (tenant_id, flag_key)"
                        " VALUES (:t, :k) ON CONFLICT DO NOTHING"
                    ),
                    {"t": b.id, "k": key},
                )
        topic = (await _create(client, a.headers(), w, "Fractions")).json()
        # B's admin cannot see or touch A's class, topic or progress.
        assert (await _topics(client, b.headers(), w)).status_code == 404
        mark = await client.post(
            f"{N}/topics/{topic['id']}/mark-covered",
            headers=b.headers(),
            json={"section_id": w.sec_a},
        )
        assert mark.status_code == 404
        progress = await client.get(
            f"{N}/progress",
            headers=b.headers(),
            params={"class_id": w.cls, "subject_id": w.math},
        )
        assert progress.status_code == 404
