"""Phase 3 LMS basics: lessons with video/PDF links per class + subject.

Teachers author lessons only for a class + subject they teach; the
office writes anywhere in branch scope; draft -> published ->
archived, and only published lessons reach the parent (guardian
link) and student (own record) views.
"""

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

L = "/api/v1/lms"
FLAGS = ("lms_basics", "parent_portal")


@dataclass
class World:
    school: School
    cls: str  # branch 0 Grade 5
    far_cls: str  # branch 1 Grade 5
    math: str
    english: str  # not taught in Grade 5
    child: str  # enrolled in Grade 5 A, with a student login
    sara: dict[str, str]  # Math subject teacher, section A
    bilal: dict[str, str]  # teacher of nothing
    principal: dict[str, str]  # office, all branches
    principal_far: dict[str, str]  # office, branch 1 only
    accountant: dict[str, str]
    parent: dict[str, str]  # guardian of child
    stranger_parent: dict[str, str]  # parent role, no guardian link
    student: dict[str, str]  # child's own login


async def _world(owner: AsyncEngine, school: School, *, module: bool = True) -> World:
    b0, b1 = school.branch_ids
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        if module:
            await conn.execute(
                text(
                    "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                    " VALUES (:t, 'lms', true) ON CONFLICT DO NOTHING"
                ),
                {"t": school.id},
            )
        cls = await _one(
            conn, "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 5') RETURNING id", b=b0
        )
        far_cls = await _one(
            conn, "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 5') RETURNING id", b=b1
        )
        math = await _one(conn, "INSERT INTO subjects (name) VALUES ('Math') RETURNING id")
        english = await _one(conn, "INSERT INTO subjects (name) VALUES ('English') RETURNING id")
        for class_id in (cls, far_cls):
            await conn.execute(
                text("INSERT INTO class_subjects (class_id, subject_id) VALUES (:c, :s)"),
                {"c": class_id, "s": math},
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

        sara_id, sara_staff = await staff_user("teacher", b0, "Sara")
        bilal_id, _ = await staff_user("teacher", b0, "Bilal")
        sec_a = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'A') RETURNING id", c=cls
        )
        await conn.execute(
            text(
                "INSERT INTO teaching_assignments (staff_id, section_id, subject_id)"
                " VALUES (:st, :sec, :sub)"
            ),
            {"st": sara_staff, "sec": sec_a, "sub": math},
        )
        principal_id = await _user(conn, "principal")
        principal_far_id = await _user(conn, "principal", b1)
        accountant_id = await _user(conn, "accountant")

        family = await _one(conn, "INSERT INTO families (family_no) VALUES ('F-1') RETURNING id")
        student_login = await _user(conn, "student")
        child = await _one(
            conn,
            "INSERT INTO students (branch_id, admission_no, family_id, first_name, user_id)"
            " VALUES (:b, 'A-1', :f, 'Ali', :u) RETURNING id",
            b=b0,
            f=family,
            u=student_login,
        )
        await conn.execute(
            text(
                "INSERT INTO enrollments (student_id, session_id, section_id)"
                " SELECT :s, id, :sec FROM academic_sessions WHERE is_current"
            ),
            {"s": child, "sec": sec_a},
        )
        parent_id = await _user(conn, "parent")
        guardian = await _one(
            conn,
            "INSERT INTO guardians (family_id, user_id, first_name, relation)"
            " VALUES (:f, :u, 'Aslam', 'father') RETURNING id",
            f=family,
            u=parent_id,
        )
        await conn.execute(
            text("INSERT INTO student_guardians (student_id, guardian_id) VALUES (:s, :g)"),
            {"s": child, "g": guardian},
        )
        stranger_id = await _user(conn, "parent")
    return World(
        school=school,
        cls=str(cls),
        far_cls=str(far_cls),
        math=str(math),
        english=str(english),
        child=str(child),
        sara=_h(school, sara_id),
        bilal=_h(school, bilal_id),
        principal=_h(school, principal_id),
        principal_far=_h(school, principal_far_id),
        accountant=_h(school, accountant_id),
        parent=_h(school, parent_id),
        stranger_parent=_h(school, stranger_id),
        student=_h(school, student_login),
    )


def _lesson(w: World, **over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "class_id": w.cls,
        "subject_id": w.math,
        "title_en": "Fractions intro",
        "video_url": "https://www.youtube.com/watch?v=abc123",
        "pdf_url": "https://drive.google.com/file/d/xyz/view",
    }
    body.update(over)
    return body


async def test_module_and_flag_gating(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school, module=False)
    # Module off: staff, parent and student routes all refuse.
    assert (await client.get(f"{L}/lessons", headers=w.sara)).status_code == 403
    async with _flags_on(owner_engine, school, *FLAGS):
        assert (await client.get(f"{L}/lessons", headers=w.sara)).status_code == 403
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                    " VALUES (:t, 'lms', true) ON CONFLICT DO NOTHING"
                ),
                {"t": school.id},
            )
        assert (await client.get(f"{L}/lessons", headers=w.sara)).status_code == 200
    # Flag back off: refused again even with the module on.
    assert (await client.get(f"{L}/lessons", headers=w.sara)).status_code == 403
    assert (await client.get(f"{L}/my-lessons", headers=w.student)).status_code == 403


async def test_authoring_validation_and_teacher_pen(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)
    async with _flags_on(owner_engine, school, *FLAGS):
        # Sara teaches Math in Grade 5: draft created, sort appends.
        r = await client.post(f"{L}/lessons", headers=w.sara, json=_lesson(w))
        assert r.status_code == 201, r.text
        first = r.json()
        assert first["status"] == "draft" and first["published_at"] is None
        r = await client.post(
            f"{L}/lessons", headers=w.sara, json=_lesson(w, title_en="Fractions part 2")
        )
        assert r.json()["sort_order"] == first["sort_order"] + 1
        # Urdu-only title + PDF-only is fine.
        r = await client.post(
            f"{L}/lessons",
            headers=w.sara,
            json=_lesson(w, title_en=None, title_ur="کسور", video_url=None),
        )
        assert r.status_code == 201, r.text
        # Bad shapes: no title, no link, http/javascript/credential links,
        # and links a browser reads differently or that point at the
        # family's own network (IP literals in any spelling, bad port,
        # backslash, empty host labels, control characters).
        for over in (
            {"title_en": None},
            {"video_url": None, "pdf_url": None},
            {"video_url": "http://www.youtube.com/watch?v=x"},
            {"video_url": "javascript:alert(1)"},
            {"pdf_url": "https://user:pass@example.com/x.pdf"},
            {"video_url": "https://nodot/x"},
            {"video_url": "https://127.0.0.1/admin"},
            {"video_url": "https://0x7f.1/admin"},
            {"video_url": "https://0177.0.0.1/admin"},
            {"video_url": "https://[::1]/admin"},
            {"video_url": "https://www.youtube.com:99999/watch?v=x"},
            {"video_url": "https://www.youtube.com:badport/watch?v=x"},
            {"video_url": r"https://www.youtube.com\@evil.example/"},
            {"video_url": "https://.youtube.com/x"},
            {"video_url": "https://youtube..com/x"},
            {"video_url": "https://youtube.com\x01.evil.example/"},
        ):
            r = await client.post(f"{L}/lessons", headers=w.sara, json=_lesson(w, **over))
            assert r.status_code == 422, (over, r.text)
        # An uppercase scheme is stored in the one spelling the DB check
        # and every reader agree on, not a 500.
        r = await client.post(
            f"{L}/lessons",
            headers=w.sara,
            json=_lesson(w, title_en="Upper", video_url="HTTPS://www.youtube.com/watch?v=x"),
        )
        assert r.status_code == 201, r.text
        assert r.json()["video_url"] == "https://www.youtube.com/watch?v=x"
        # Drafts never sit in a browser/proxy cache.
        r = await client.get(f"{L}/lessons", headers=w.sara)
        assert r.headers.get("cache-control") == "no-store"
        # Teacher pen: Bilal teaches nothing; Sara cannot write the far
        # branch or a subject not taught in the class.
        assert (
            await client.post(f"{L}/lessons", headers=w.bilal, json=_lesson(w))
        ).status_code == 404
        assert (
            await client.post(f"{L}/lessons", headers=w.sara, json=_lesson(w, class_id=w.far_cls))
        ).status_code == 404
        assert (
            await client.post(f"{L}/lessons", headers=w.sara, json=_lesson(w, subject_id=w.english))
        ).status_code in (404, 422)
        # Office writes anywhere in scope, but not-taught is still 422.
        assert (
            await client.post(
                f"{L}/lessons", headers=w.principal, json=_lesson(w, class_id=w.far_cls)
            )
        ).status_code == 201
        assert (
            await client.post(
                f"{L}/lessons", headers=w.principal, json=_lesson(w, subject_id=w.english)
            )
        ).status_code == 422
        assert (
            await client.post(f"{L}/lessons", headers=w.principal_far, json=_lesson(w))
        ).status_code == 404
        # Accountant/parent/student hold no staff permission.
        for h in (w.accountant, w.parent, w.student):
            assert (await client.get(f"{L}/lessons", headers=h)).status_code == 403
            assert (
                await client.post(f"{L}/lessons", headers=h, json=_lesson(w))
            ).status_code == 403


async def test_publish_visibility_parent_student(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)
    async with _flags_on(owner_engine, school, *FLAGS):
        lesson = (await client.post(f"{L}/lessons", headers=w.sara, json=_lesson(w))).json()
        lid = lesson["id"]
        # Draft: author + office see it; another teacher, parent, student do not.
        assert (await client.get(f"{L}/lessons/{lid}", headers=w.bilal)).status_code == 404
        assert (await client.get(f"{L}/lessons/{lid}", headers=w.principal)).status_code == 200
        mine = (await client.get(f"{L}/my-lessons", headers=w.student)).json()
        assert mine["subjects"] == []
        child = (
            await client.get(f"/api/v1/parent/children/{w.child}/lessons", headers=w.parent)
        ).json()
        assert child["subjects"] == []
        # Another teacher cannot publish Sara's lesson; Sara can.
        assert (await client.post(f"{L}/lessons/{lid}/publish", headers=w.bilal)).status_code == 404
        r = await client.post(f"{L}/lessons/{lid}/publish", headers=w.sara)
        assert r.status_code == 200 and r.json()["published_at"] is not None
        # Double publish is a state error.
        assert (await client.post(f"{L}/lessons/{lid}/publish", headers=w.sara)).status_code == 409
        # Published: staff in branch, parent and student all see it grouped.
        assert (await client.get(f"{L}/lessons/{lid}", headers=w.bilal)).status_code == 200
        assert (await client.get(f"{L}/lessons/{lid}", headers=w.principal_far)).status_code == 404
        mine = (await client.get(f"{L}/my-lessons", headers=w.student)).json()
        assert mine["class_name"] == "Grade 5"
        assert [s["subject_name"] for s in mine["subjects"]] == ["Math"]
        assert mine["subjects"][0]["lessons"][0]["video_url"].startswith("https://")
        child = (
            await client.get(f"/api/v1/parent/children/{w.child}/lessons", headers=w.parent)
        ).json()
        assert child["subjects"][0]["lessons"][0]["id"] == lid
        # A parent without the guardian link gets 404, staff get 403 on my-lessons.
        assert (
            await client.get(
                f"/api/v1/parent/children/{w.child}/lessons", headers=w.stranger_parent
            )
        ).status_code == 404
        assert (await client.get(f"{L}/my-lessons", headers=w.sara)).status_code == 403
        # Unpublish hides it again; archive locks edits.
        assert (
            await client.post(f"{L}/lessons/{lid}/unpublish", headers=w.sara)
        ).status_code == 200
        mine = (await client.get(f"{L}/my-lessons", headers=w.student)).json()
        assert mine["subjects"] == []
        assert (
            await client.post(f"{L}/lessons/{lid}/archive", headers=w.principal)
        ).status_code == 200
        body = {k: v for k, v in _lesson(w).items() if k not in ("class_id", "subject_id")}
        assert (
            await client.patch(f"{L}/lessons/{lid}", headers=w.sara, json=body)
        ).status_code == 409
        assert (await client.post(f"{L}/lessons/{lid}/publish", headers=w.sara)).status_code == 409
        # A login linked to two student records fails closed (403, not 500).
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "INSERT INTO students (branch_id, admission_no, family_id, first_name, user_id)"
                    " SELECT branch_id, 'A-2', family_id, 'Bilal', user_id FROM students"
                    " WHERE id = :c"
                ),
                {"c": w.child},
            )
        assert (await client.get(f"{L}/my-lessons", headers=w.student)).status_code == 403


async def test_cross_tenant_isolation(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    a, b = two_schools
    wa = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, *FLAGS):
        lesson = (await client.post(f"{L}/lessons", headers=wa.sara, json=_lesson(wa))).json()
        # School B's admin cannot see school A's lesson by id.
        assert (await client.get(f"{L}/lessons/{lesson['id']}", headers=_h(b))).status_code in (
            403,
            404,
        )
