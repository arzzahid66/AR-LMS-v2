"""Phase 2 exams & result cards: date sheets, marks, publish-locked results.

The office (exams.manage) builds an exam and its date sheet; subject teachers
(exams.marks) enter marks only for their assigned section + subject; publishing
locks every edit and is the only state parents can read.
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

N = "/api/v1/exams"

DEFAULT_BANDS = [
    {"min_percent": 90, "label": "A+"},
    {"min_percent": 80, "label": "A"},
    {"min_percent": 70, "label": "B"},
    {"min_percent": 60, "label": "C"},
    {"min_percent": 50, "label": "D"},
    {"min_percent": 0, "label": "F"},
]
CUSTOM_BANDS = [
    {"min_percent": 85, "label": "Distinction"},
    {"min_percent": 40, "label": "Pass"},
    {"min_percent": 0, "label": "Fail"},
]


@dataclass
class World:
    school: School
    session: str
    sec_a: str  # branch 0, class teacher Omar
    sec_b: str  # branch 0
    far_sec: str  # branch 1
    math: str
    english: str
    science: str  # exists, but not in class_subjects
    students: dict[str, str]  # name -> student id, section A rolls 1-4
    enrollments: dict[str, str]  # name -> enrollment id
    child_b: str  # section B student
    sara: dict[str, str]  # teacher assigned A + Math
    nadia: dict[str, str]  # teacher assigned A + English
    omar: dict[str, str]  # class teacher of A, no subject assignment
    parent_ali: dict[str, str]
    parent_bilal: dict[str, str]
    accountant: dict[str, str]  # no exams permissions
    principal_far: dict[str, str]  # all permissions, branch 1 only


async def _world(owner: AsyncEngine, school: School) -> World:
    b0, b1 = school.branch_ids
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'exams', true) ON CONFLICT DO NOTHING"
            ),
            {"t": school.id},
        )
        session = await _one(conn, "SELECT id FROM academic_sessions WHERE is_current")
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

        async def teacher(name: str) -> tuple[UUID, UUID]:
            uid = await _user(conn, "teacher")
            staff = await _one(
                conn,
                "INSERT INTO staff (user_id, branch_id, employee_no, name)"
                " VALUES (:u, :b, :no, :n) RETURNING id",
                u=uid,
                b=b0,
                no=f"E-{name}",
                n=name,
            )
            return uid, staff

        sara_id, sara_staff = await teacher("Sara")
        nadia_id, nadia_staff = await teacher("Nadia")
        omar_id, omar_staff = await teacher("Omar")
        sec_a = await _one(
            conn,
            "INSERT INTO sections (class_id, name, class_teacher_id) VALUES (:c, 'A', :t)"
            " RETURNING id",
            c=cls,
            t=omar_staff,
        )
        sec_b = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'B') RETURNING id", c=cls
        )
        far_sec = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'A') RETURNING id", c=far_cls
        )
        for staff, subject in ((sara_staff, math), (nadia_staff, english)):
            await conn.execute(
                text(
                    "INSERT INTO teaching_assignments (staff_id, section_id, subject_id)"
                    " VALUES (:stf, :sec, :sub)"
                ),
                {"stf": staff, "sec": sec_a, "sub": subject},
            )

        async def child(branch: UUID, section: UUID, name: str, roll: int) -> tuple[str, str]:
            family = await _one(
                conn, "INSERT INTO families (family_no) VALUES (:n) RETURNING id", n=f"F-{name}"
            )
            student = await _one(
                conn,
                "INSERT INTO students (branch_id, admission_no, family_id, first_name)"
                " VALUES (:b, :no, :f, :n) RETURNING id",
                b=branch,
                no=f"ADM-{name}",
                f=family,
                n=name,
            )
            enrollment = await _one(
                conn,
                "INSERT INTO enrollments (student_id, session_id, section_id, roll_no)"
                " VALUES (:s, :ses, :sec, :r) RETURNING id",
                s=student,
                ses=session,
                sec=section,
                r=roll,
            )
            return str(student), str(enrollment)

        students: dict[str, str] = {}
        enrollments: dict[str, str] = {}
        for roll, name in enumerate(("Ali", "Bilal", "Chen", "Dana"), start=1):
            students[name], enrollments[name] = await child(b0, sec_a, name, roll)
        child_b, _ = await child(b0, sec_b, "Esha", 1)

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

        return World(
            school=school,
            session=str(session),
            sec_a=str(sec_a),
            sec_b=str(sec_b),
            far_sec=str(far_sec),
            math=str(math),
            english=str(english),
            science=str(science),
            students=students,
            enrollments=enrollments,
            child_b=child_b,
            sara=_h(school, sara_id),
            nadia=_h(school, nadia_id),
            omar=_h(school, omar_id),
            parent_ali=await parent(students["Ali"]),
            parent_bilal=await parent(students["Bilal"]),
            accountant=_h(school, await _user(conn, "accountant")),
            principal_far=_h(school, await _user(conn, "principal", b1)),
        )


async def _exam(
    client: httpx.AsyncClient, h: dict[str, str], w: World, **over: Any
) -> httpx.Response:
    return await client.post(
        N, headers=h, json={"session_id": w.session, "name": "First Term", **over}
    )


async def _paper(
    client: httpx.AsyncClient, h: dict[str, str], w: World, exam_id: str, **over: Any
) -> httpx.Response:
    body = {
        "section_id": w.sec_a,
        "subject_id": w.math,
        "exam_date": "2026-12-10",
        "start_time": "09:00",
        "end_time": "12:00",
        "total_marks": 100,
        "pass_marks": 40,
        **over,
    }
    return await client.post(f"{N}/{exam_id}/papers", headers=h, json=body)


def _loaded_fields(paper: dict[str, Any]) -> dict[str, Any]:
    """The paper fields an edit page loaded, as its save names them back."""
    return {
        k: paper[k]
        for k in (
            "section_id",
            "subject_id",
            "exam_date",
            "start_time",
            "end_time",
            "total_marks",
            "pass_marks",
        )
    }


def _exam_fields(session: str, name: str, position: bool) -> dict[str, Any]:
    """The exam fields an edit page loaded, as its save names them back."""
    return {"session_id": session, "name": name, "position_enabled": position}


async def _marks(
    client: httpx.AsyncClient,
    h: dict[str, str],
    exam_id: str,
    paper_id: str,
    entries: list[dict[str, Any]],
    expected: list[dict[str, Any]] | None = None,
) -> httpx.Response:
    """Save marks naming the loaded sheet, as the page does. By default the
    sheet is read fresh first (a just-loaded page); pass `expected` to save
    from an older load. A caller who cannot read the sheet (unassigned
    teacher, another school) sends never-entered expected values — the save
    itself is still refused before any compare."""
    url = f"{N}/{exam_id}/papers/{paper_id}/marks"
    if expected is None:
        sheet = await client.get(url, headers=h)
        loaded = (
            {e["enrollment_id"]: e for e in sheet.json()["entries"]}
            if sheet.status_code == 200
            else {}
        )
        expected = [
            {
                "enrollment_id": e["enrollment_id"],
                "obtained_marks": loaded.get(e["enrollment_id"], {}).get("obtained_marks"),
                "is_absent": loaded.get(e["enrollment_id"], {}).get("is_absent", False),
            }
            for e in entries
        ]
    return await client.put(url, headers=h, json={"entries": entries, "expected_entries": expected})


def _entry(w: World, name: str, obtained: float | None, absent: bool = False) -> dict[str, Any]:
    return {
        "enrollment_id": w.enrollments[name],
        "obtained_marks": obtained,
        "is_absent": absent,
    }


async def test_flag_and_module_gating(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    w = await _world(owner_engine, a)
    parent_url = f"/api/v1/parent/children/{w.students['Ali']}/exams"
    # module on, flag off (migration default): everything 403
    assert (await client.get(N, headers=_h(a))).status_code == 403
    assert (await _exam(client, _h(a), w)).status_code == 403
    assert (await client.get(parent_url, headers=w.parent_ali)).status_code == 403
    assert (await client.get(N, headers={"Host": a.host})).status_code == 401

    async with _flags_on(owner_engine, a, "exams_results", "parent_portal"):
        assert (await client.get(N, headers=_h(a))).status_code == 200
        assert (await client.get(parent_url, headers=w.parent_ali)).json() == []
        # the other school is not piloted and has no module row: still 403
        assert (await client.get(N, headers=_h(b))).status_code == 403
        # module off beats flag on
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE tenant_modules SET enabled = false WHERE module_key = 'exams'")
            )
        assert (await client.get(N, headers=_h(a))).status_code == 403
        assert (await client.get(parent_url, headers=w.parent_ali)).status_code == 403


async def test_exam_crud_bands_and_publish_lock(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "exams_results", "parent_portal"):
        r = await _exam(client, _h(a), w)
        assert r.status_code == 201, r.text
        exam = r.json()
        assert exam["is_published"] is False and exam["paper_count"] == 0
        assert [b["label"] for b in exam["grade_bands"]] == ["A+", "A", "B", "C", "D", "F"]
        exam_id = exam["id"]
        # duplicate name in the session; bad bands; branch-scoped manage cannot set up
        assert (await _exam(client, _h(a), w)).status_code == 409
        r = await _exam(
            client,
            _h(a),
            w,
            name="Final",
            grade_bands=[{"min_percent": 50, "label": "Pass"}],
        )
        assert r.status_code == 422, r.text  # lowest band must start at 0
        assert (await _exam(client, w.principal_far, w, name="Final")).status_code == 403
        assert (await _exam(client, w.sara, w, name="Final")).status_code == 403
        # publish needs a paper first
        assert (await client.post(f"{N}/{exam_id}/publish", headers=_h(a))).status_code == 422
        # rename + custom bands while unpublished
        r = await client.put(
            f"{N}/{exam_id}",
            headers=_h(a),
            json={
                "session_id": w.session,
                "name": "Mid Term",
                "position_enabled": True,
                "expected_fields": _exam_fields(w.session, "First Term", True),
            },
        )
        assert r.status_code == 200 and r.json()["name"] == "Mid Term", r.text
        r = await client.put(
            f"{N}/{exam_id}/grade-bands",
            headers=_h(a),
            json={"grade_bands": CUSTOM_BANDS, "expected_grade_bands": DEFAULT_BANDS},
        )
        assert r.status_code == 200, r.text
        assert [b["label"] for b in r.json()["grade_bands"]] == ["Distinction", "Pass", "Fail"]

        paper_id = (await _paper(client, _h(a), w, exam_id)).json()["id"]
        r = await client.post(f"{N}/{exam_id}/publish", headers=_h(a))
        assert r.status_code == 200 and r.json()["is_published"] is True, r.text
        assert r.json()["published_at"] is not None
        # publishing again is a no-op; every edit now locks with 409
        assert (await client.post(f"{N}/{exam_id}/publish", headers=_h(a))).status_code == 200
        assert (
            await client.put(
                f"{N}/{exam_id}",
                headers=_h(a),
                json={
                    "session_id": w.session,
                    "name": "X",
                    "position_enabled": True,
                    "expected_fields": _exam_fields(w.session, "Mid Term", True),
                },
            )
        ).status_code == 409
        assert (
            await client.put(
                f"{N}/{exam_id}/grade-bands",
                headers=_h(a),
                json={
                    "grade_bands": [{"min_percent": 0, "label": "F"}],
                    "expected_grade_bands": CUSTOM_BANDS,
                },
            )
        ).status_code == 409
        assert (await _paper(client, _h(a), w, exam_id, subject_id=w.english)).status_code == 409
        assert (
            await client.delete(f"{N}/{exam_id}/papers/{paper_id}", headers=_h(a))
        ).status_code == 409
        assert (
            await _marks(client, w.sara, exam_id, paper_id, [_entry(w, "Ali", 90)])
        ).status_code == 409
        assert (await client.delete(f"{N}/{exam_id}", headers=_h(a))).status_code == 409
        # unpublish unlocks; delete then removes exam + papers + bands
        r = await client.post(f"{N}/{exam_id}/unpublish", headers=_h(a))
        assert r.status_code == 200 and r.json()["is_published"] is False
        assert r.json()["published_at"] is None
        assert (
            await _marks(client, w.sara, exam_id, paper_id, [_entry(w, "Ali", 90)])
        ).status_code == 200
        assert (await client.delete(f"{N}/{exam_id}", headers=_h(a))).status_code == 204
        assert (await client.get(f"{N}/{exam_id}", headers=_h(a))).status_code == 404
        assert (await client.get(N, headers=_h(a))).json() == []


async def test_stale_grade_bands_page_cannot_restore_a_removed_band(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "exams_results"):
        exam_id = (await _exam(client, _h(a), w)).json()["id"]
        # another admin replaces the default bands while the first page is open
        r = await client.put(
            f"{N}/{exam_id}/grade-bands",
            headers=_h(a),
            json={"grade_bands": CUSTOM_BANDS, "expected_grade_bands": DEFAULT_BANDS},
        )
        assert r.status_code == 200, r.text
        # the stale page saves its whole loaded list: refused, nothing written
        stale = await client.put(
            f"{N}/{exam_id}/grade-bands",
            headers=_h(a),
            json={"grade_bands": DEFAULT_BANDS, "expected_grade_bands": DEFAULT_BANDS},
        )
        assert stale.status_code == 409, stale.text
        assert "reload the page" in stale.json()["detail"]
        exam = (await client.get(f"{N}/{exam_id}", headers=_h(a))).json()
        assert exam["grade_bands"] == CUSTOM_BANDS
        # the combined edit form: a stale bands list refuses the exam fields too
        stale_edit = await client.put(
            f"{N}/{exam_id}",
            headers=_h(a),
            json={
                "session_id": w.session,
                "name": "Stale Name",
                "position_enabled": False,
                "grade_bands": DEFAULT_BANDS,
                "expected_grade_bands": DEFAULT_BANDS,
                "expected_fields": _exam_fields(w.session, "First Term", True),
            },
        )
        assert stale_edit.status_code == 409, stale_edit.text
        exam = (await client.get(f"{N}/{exam_id}", headers=_h(a))).json()
        assert exam["name"] == "First Term" and exam["position_enabled"] is True
        assert exam["grade_bands"] == CUSTOM_BANDS
        # a reloaded page saves exam fields and bands together
        fresh_bands = [{"min_percent": 90, "label": "A"}, {"min_percent": 0, "label": "F"}]
        fresh = await client.put(
            f"{N}/{exam_id}",
            headers=_h(a),
            json={
                "session_id": w.session,
                "name": "Mid Term",
                "position_enabled": False,
                "grade_bands": fresh_bands,
                "expected_grade_bands": CUSTOM_BANDS,
                "expected_fields": _exam_fields(w.session, "First Term", True),
            },
        )
        assert fresh.status_code == 200, fresh.text
        assert fresh.json()["name"] == "Mid Term"
        assert fresh.json()["grade_bands"] == fresh_bands
        # no loaded list = no blind save (a page cached from before the guard)
        blind = await client.put(
            f"{N}/{exam_id}/grade-bands", headers=_h(a), json={"grade_bands": DEFAULT_BANDS}
        )
        assert blind.status_code == 422, blind.text
        half = await client.put(
            f"{N}/{exam_id}",
            headers=_h(a),
            json={
                "session_id": w.session,
                "name": "Blind Name",
                "grade_bands": DEFAULT_BANDS,
                "expected_fields": _exam_fields(w.session, "Mid Term", False),
            },
        )
        assert half.status_code == 422, half.text
        # branch-scoped manage and a teacher are refused before any compare
        for headers in (w.principal_far, w.sara):
            denied = await client.put(
                f"{N}/{exam_id}/grade-bands",
                headers=headers,
                json={"grade_bands": DEFAULT_BANDS, "expected_grade_bands": fresh_bands},
            )
            assert denied.status_code == 403, denied.text
        exam = (await client.get(f"{N}/{exam_id}", headers=_h(a))).json()
        assert exam["name"] == "Mid Term" and exam["grade_bands"] == fresh_bands
        # another school (exams on there too) cannot see or save this exam
        await _world(owner_engine, b)
        async with _flags_on(owner_engine, b, "exams_results"):
            cross = await client.put(
                f"{N}/{exam_id}/grade-bands",
                headers=_h(b),
                json={"grade_bands": DEFAULT_BANDS, "expected_grade_bands": fresh_bands},
            )
            assert cross.status_code == 404, cross.text
        exam = (await client.get(f"{N}/{exam_id}", headers=_h(a))).json()
        assert exam["grade_bands"] == fresh_bands


async def test_stale_exam_page_cannot_put_back_old_session_name_and_position(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "exams_results"):
        exam_id = (await _exam(client, _h(a), w)).json()["id"]
        loaded = _exam_fields(w.session, "First Term", True)
        url = f"{N}/{exam_id}"
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            old_session = str(
                await _one(
                    conn,
                    "INSERT INTO academic_sessions (name, starts_on, ends_on, is_current)"
                    " VALUES ('2025-26', '2025-04-01', '2026-03-31', false) RETURNING id",
                )
            )
        # another admin moves the exam to the old session, renames it and
        # switches positions off while the first page is open (no papers yet)
        r = await client.put(
            url,
            headers=_h(a),
            json={
                "session_id": old_session,
                "name": "First Term (revised)",
                "position_enabled": False,
                "expected_fields": loaded,
            },
        )
        assert r.status_code == 200, r.text
        # the stale page only meant to change the bands, but its form still
        # carries the old session/name/position: refused whole, bands too
        stale_body = {
            **loaded,
            "grade_bands": CUSTOM_BANDS,
            "expected_grade_bands": DEFAULT_BANDS,
            "expected_fields": loaded,
        }
        stale = await client.put(url, headers=_h(a), json=stale_body)
        assert stale.status_code == 409, stale.text
        assert "reload the page" in stale.json()["detail"]
        # a repeat Save from the same stale page refuses again
        repeat = await client.put(url, headers=_h(a), json=stale_body)
        assert repeat.status_code == 409, repeat.text
        exam = (await client.get(url, headers=_h(a))).json()
        assert exam["session_id"] == old_session
        assert exam["name"] == "First Term (revised)"
        assert exam["position_enabled"] is False
        assert exam["grade_bands"] == DEFAULT_BANDS  # the typed bands not written
        # no loaded fields = no blind save (a page cached from before the guard)
        blind = await client.put(url, headers=_h(a), json={**loaded, "name": "Blind Name"})
        assert blind.status_code == 422, blind.text
        exam = (await client.get(url, headers=_h(a))).json()
        assert exam["name"] == "First Term (revised)" and exam["session_id"] == old_session
        # permission order unchanged: branch-scoped manage and a teacher are
        # refused before any compare, even naming the current fields
        current = _exam_fields(old_session, "First Term (revised)", False)
        for headers in (w.principal_far, w.sara):
            denied = await client.put(
                url,
                headers=headers,
                json={**current, "name": "Nope", "expected_fields": current},
            )
            assert denied.status_code == 403, denied.text
        # a reloaded page saves on top of the correction
        r = await client.put(
            url,
            headers=_h(a),
            json={
                "session_id": w.session,
                "name": "Mid Term",
                "position_enabled": False,
                "expected_fields": current,
            },
        )
        assert r.status_code == 200, r.text
        assert r.json()["session_id"] == w.session and r.json()["name"] == "Mid Term"


async def test_stale_paper_page_cannot_put_back_old_total_and_pass(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "exams_results"):
        exam_id = (await _exam(client, _h(a), w)).json()["id"]
        paper = (await _paper(client, _h(a), w, exam_id)).json()
        loaded = _loaded_fields(paper)  # total 100, pass 40, date 2026-12-10
        url = f"{N}/{exam_id}/papers/{paper['id']}"
        # another admin corrects total/pass while the first page is open
        corrected = {**loaded, "total_marks": 50, "pass_marks": 20}
        r = await client.put(url, headers=_h(a), json={**corrected, "expected_fields": loaded})
        assert r.status_code == 200, r.text
        # the stale page only meant to move the date, but its form still
        # carries total 100 / pass 40: refused whole, nothing written
        stale_body = {**loaded, "exam_date": "2026-12-12", "expected_fields": loaded}
        stale = await client.put(url, headers=_h(a), json=stale_body)
        assert stale.status_code == 409, stale.text
        assert "reload the page" in stale.json()["detail"]
        # a repeat Save from the same stale page refuses again
        repeat = await client.put(url, headers=_h(a), json=stale_body)
        assert repeat.status_code == 409, repeat.text
        now = (await client.get(url, headers=_h(a))).json()
        assert now["total_marks"] == 50 and now["pass_marks"] == 20
        assert now["exam_date"] == "2026-12-10"  # the typed date was not written
        # no loaded fields = no blind save (a page cached from before the guard)
        blind = await client.put(url, headers=_h(a), json={**loaded, "exam_date": "2026-12-12"})
        assert blind.status_code == 422, blind.text
        now = (await client.get(url, headers=_h(a))).json()
        assert now["total_marks"] == 50 and now["exam_date"] == "2026-12-10"
        # scope/permission order unchanged: far-branch manage and a teacher
        # are refused before any compare, even naming the current fields
        fresh = _loaded_fields(now)
        for headers, status in ((w.principal_far, 404), (w.sara, 403)):
            denied = await client.put(
                url,
                headers=headers,
                json={**fresh, "exam_date": "2026-12-12", "expected_fields": fresh},
            )
            assert denied.status_code == status, denied.text
        # a reloaded page saves the date move on top of the correction
        r = await client.put(
            url,
            headers=_h(a),
            json={**fresh, "exam_date": "2026-12-12", "expected_fields": fresh},
        )
        assert r.status_code == 200, r.text
        assert r.json()["exam_date"] == "2026-12-12"
        assert r.json()["total_marks"] == 50 and r.json()["pass_marks"] == 20


async def test_papers_validation_and_scope(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "exams_results", "parent_portal"):
        exam_id = (await _exam(client, _h(a), w)).json()["id"]
        r = await _paper(client, _h(a), w, exam_id)
        assert r.status_code == 201, r.text
        math_paper = r.json()
        assert math_paper["subject_name"] == "Math" and math_paper["total_marks"] == 100
        assert math_paper["section_name"] == "A" and math_paper["class_name"] == "Grade 5"
        # duplicate section+subject; untaught subject; bad marks/times/date
        assert (await _paper(client, _h(a), w, exam_id)).status_code == 409
        assert (await _paper(client, _h(a), w, exam_id, subject_id=w.science)).status_code == 422
        assert (
            await _paper(client, _h(a), w, exam_id, subject_id=w.english, pass_marks=101)
        ).status_code == 422
        assert (
            await _paper(client, _h(a), w, exam_id, subject_id=w.english, end_time="09:00")
        ).status_code == 422
        assert (
            await _paper(client, _h(a), w, exam_id, subject_id=w.english, exam_date="2027-05-01")
        ).status_code == 422  # outside the 2026-27 session
        english_id = (
            await _paper(
                client,
                _h(a),
                w,
                exam_id,
                subject_id=w.english,
                exam_date="2026-12-11",
                total_marks=50,
                pass_marks=20,
            )
        ).json()["id"]
        # branch scope: far principal cannot touch branch 0, can build branch 1
        assert (
            await _paper(client, w.principal_far, w, exam_id, section_id=w.sec_b)
        ).status_code == 404
        assert (
            await client.get(f"{N}/{exam_id}/papers/{math_paper['id']}", headers=w.principal_far)
        ).status_code == 404
        assert (await client.get(f"{N}/{exam_id}/papers", headers=w.principal_far)).json() == []
        assert (
            await _paper(client, w.principal_far, w, exam_id, section_id=w.far_sec)
        ).status_code == 201
        far_papers = (await client.get(f"{N}/{exam_id}/papers", headers=w.principal_far)).json()
        assert {p["section_id"] for p in far_papers} == {w.far_sec}
        # teachers list only their assigned papers; accountant has no access
        sara_papers = (await client.get(f"{N}/{exam_id}/papers", headers=w.sara)).json()
        assert [p["id"] for p in sara_papers] == [math_paper["id"]]
        nadia_papers = (await client.get(f"{N}/{exam_id}/papers", headers=w.nadia)).json()
        assert [p["id"] for p in nadia_papers] == [english_id]
        assert (await client.get(f"{N}/{exam_id}/papers", headers=w.accountant)).status_code == 403
        assert (await _paper(client, w.sara, w, exam_id, section_id=w.sec_b)).status_code == 403
        # update date/total; total cannot drop below entered marks
        assert (
            await _marks(client, w.sara, exam_id, math_paper["id"], [_entry(w, "Ali", 90)])
        ).status_code == 200
        body = {
            "section_id": w.sec_a,
            "subject_id": w.math,
            "exam_date": "2026-12-12",
            "start_time": "09:00",
            "end_time": "12:00",
            "total_marks": 80,
            "pass_marks": 32,
            "expected_fields": _loaded_fields(math_paper),
        }
        assert (
            await client.put(f"{N}/{exam_id}/papers/{math_paper['id']}", headers=_h(a), json=body)
        ).status_code == 422
        body["total_marks"] = 100
        body["section_id"] = w.sec_b
        assert (
            await client.put(f"{N}/{exam_id}/papers/{math_paper['id']}", headers=_h(a), json=body)
        ).status_code == 409  # section locked once marks exist
        body["section_id"] = w.sec_a
        r = await client.put(f"{N}/{exam_id}/papers/{math_paper['id']}", headers=_h(a), json=body)
        assert r.status_code == 200 and r.json()["exam_date"] == "2026-12-12", r.text
        # delete frees the slot
        assert (
            await client.delete(f"{N}/{exam_id}/papers/{english_id}", headers=_h(a))
        ).status_code == 204
        assert (
            await client.get(f"{N}/{exam_id}/papers/{english_id}", headers=_h(a))
        ).status_code == 404


async def test_marks_entry_rules(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "exams_results", "parent_portal"):
        exam_id = (await _exam(client, _h(a), w)).json()["id"]
        paper_id = (await _paper(client, _h(a), w, exam_id)).json()["id"]
        url = f"{N}/{exam_id}/papers/{paper_id}/marks"
        # roster sheet for the assigned teacher; others are shut out
        r = await client.get(url, headers=w.sara)
        assert r.status_code == 200, r.text
        assert [e["student_name"] for e in r.json()["entries"]] == [
            "Ali",
            "Bilal",
            "Chen",
            "Dana",
        ]
        assert all(e["obtained_marks"] is None for e in r.json()["entries"])
        assert (await client.get(url, headers=w.nadia)).status_code == 404  # English teacher
        assert (await client.get(url, headers=w.omar)).status_code == 404  # class teacher only
        assert (await client.get(url, headers=w.accountant)).status_code == 403
        assert (await client.get(url, headers=w.principal_far)).status_code == 404
        # bulk save by the assigned teacher, entered_by recorded
        r = await _marks(
            client,
            w.sara,
            exam_id,
            paper_id,
            [
                _entry(w, "Ali", 90),
                _entry(w, "Bilal", 80),
            ],
        )
        assert r.status_code == 200, r.text
        ali = r.json()["entries"][0]
        assert ali["obtained_marks"] == 90 and ali["entered_by_name"] == "Sara"
        # unassigned teachers cannot write; office can
        assert (
            await _marks(client, w.nadia, exam_id, paper_id, [_entry(w, "Chen", 70)])
        ).status_code == 404
        assert (
            await _marks(client, w.omar, exam_id, paper_id, [_entry(w, "Chen", 70)])
        ).status_code == 404
        assert (
            await _marks(client, _h(a), exam_id, paper_id, [_entry(w, "Chen", 70)])
        ).status_code == 200
        # obtained > total refuses the whole batch (nothing saved)
        r = await _marks(
            client,
            w.sara,
            exam_id,
            paper_id,
            [
                _entry(w, "Dana", 60),
                _entry(w, "Ali", 101),
            ],
        )
        assert r.status_code == 422, r.text
        entries = (await client.get(url, headers=w.sara)).json()["entries"]
        assert entries[3]["obtained_marks"] is None and entries[0]["obtained_marks"] == 90
        # absent clears obtained even when a value is sent
        r = await _marks(client, w.sara, exam_id, paper_id, [_entry(w, "Dana", 55, absent=True)])
        dana = r.json()["entries"][3]
        assert dana["is_absent"] is True and dana["obtained_marks"] is None
        # enrollment from another section, and a duplicated enrollment
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            other_enrollment = await _one(
                conn, "SELECT id FROM enrollments WHERE student_id = :s", s=w.child_b
            )
        r = await _marks(
            client,
            w.sara,
            exam_id,
            paper_id,
            [
                {"enrollment_id": str(other_enrollment), "obtained_marks": 10, "is_absent": False},
            ],
        )
        assert r.status_code == 422, r.text
        r = await _marks(
            client,
            w.sara,
            exam_id,
            paper_id,
            [
                _entry(w, "Ali", 91),
                _entry(w, "Ali", 92),
            ],
        )
        assert r.status_code == 422, r.text


async def test_stale_marks_page_cannot_put_back_old_marks(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "exams_results"):
        exam_id = (await _exam(client, _h(a), w)).json()["id"]
        paper_id = (await _paper(client, _h(a), w, exam_id)).json()["id"]
        url = f"{N}/{exam_id}/papers/{paper_id}/marks"
        # both pages load the same sheet: Ali 90, Bilal absent, rest blank
        r = await _marks(
            client,
            w.sara,
            exam_id,
            paper_id,
            [_entry(w, "Ali", 90), _entry(w, "Bilal", None, absent=True)],
        )
        assert r.status_code == 200, r.text
        loaded = [
            _entry(w, "Ali", 90),
            _entry(w, "Bilal", None, absent=True),
            _entry(w, "Chen", None),
            _entry(w, "Dana", None),
        ]
        # the office corrects Ali and enters Chen while the teacher page is open
        r = await _marks(
            client, _h(a), exam_id, paper_id, [_entry(w, "Ali", 95), _entry(w, "Chen", 70)]
        )
        assert r.status_code == 200, r.text
        # the stale page saves its whole loaded sheet (only Dana typed): refused
        # whole, so Ali/Chen keep the newer marks and Dana is not written either
        stale = await _marks(
            client,
            w.sara,
            exam_id,
            paper_id,
            [
                _entry(w, "Ali", 90),
                _entry(w, "Bilal", None, absent=True),
                _entry(w, "Chen", None),
                _entry(w, "Dana", 60),
            ],
            expected=loaded,
        )
        assert stale.status_code == 409, stale.text
        assert "reload the page" in stale.json()["detail"]
        sheet = (await client.get(url, headers=w.sara)).json()["entries"]
        assert [(e["obtained_marks"], e["is_absent"]) for e in sheet] == [
            (95, False),
            (None, True),
            (70, False),
            (None, False),
        ]
        # a save touching only a student nobody else changed still works from
        # the same old load: expected covers only the sent enrollment
        r = await _marks(
            client,
            w.sara,
            exam_id,
            paper_id,
            [_entry(w, "Dana", 60)],
            expected=[_entry(w, "Dana", None)],
        )
        assert r.status_code == 200, r.text
        # a reloaded page saves normally
        r = await _marks(client, w.sara, exam_id, paper_id, [_entry(w, "Ali", 96)])
        assert r.status_code == 200 and r.json()["entries"][0]["obtained_marks"] == 96
        # no loaded list = no blind save (a page cached from before the guard)
        blind = await client.put(url, headers=w.sara, json={"entries": [_entry(w, "Ali", 10)]})
        assert blind.status_code == 422, blind.text
        # a tampered / mismatched loaded list is a 409, nothing written
        for expected in (
            [_entry(w, "Ali", 1)],
            [_entry(w, "Bilal", 50)],  # different enrollment than the save
            [_entry(w, "Ali", 96), _entry(w, "Bilal", None, absent=True)],
        ):
            r = await _marks(
                client,
                w.sara,
                exam_id,
                paper_id,
                [_entry(w, "Ali", 10)],
                expected=expected,
            )
            assert r.status_code == 409, r.text
        sheet = (await client.get(url, headers=w.sara)).json()["entries"]
        assert sheet[0]["obtained_marks"] == 96
        # an unassigned teacher is still shut out before any compare (404)
        r = await _marks(
            client,
            w.nadia,
            exam_id,
            paper_id,
            [_entry(w, "Ali", 10)],
            expected=[_entry(w, "Ali", 1)],
        )
        assert r.status_code == 404, r.text
        # published still locks first, even for a stale sheet
        assert (await client.post(f"{N}/{exam_id}/publish", headers=_h(a))).status_code == 200
        r = await _marks(
            client,
            w.sara,
            exam_id,
            paper_id,
            [_entry(w, "Ali", 10)],
            expected=[_entry(w, "Ali", 1)],
        )
        assert r.status_code == 409 and "published" in r.json()["detail"]
        # another school (exams on there too) cannot see or save this paper
        await _world(owner_engine, b)
        async with _flags_on(owner_engine, b, "exams_results"):
            cross = await _marks(
                client,
                _h(b),
                exam_id,
                paper_id,
                [_entry(w, "Ali", 10)],
                expected=[_entry(w, "Ali", 96)],
            )
            assert cross.status_code == 404, cross.text
        sheet = (await client.get(url, headers=_h(a))).json()["entries"]
        assert sheet[0]["obtained_marks"] == 96


async def test_results_calculation_positions_and_cards(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "exams_results", "parent_portal"):
        exam_id = (await _exam(client, _h(a), w)).json()["id"]
        math_id = (await _paper(client, _h(a), w, exam_id)).json()["id"]
        english_id = (
            await _paper(
                client,
                _h(a),
                w,
                exam_id,
                subject_id=w.english,
                exam_date="2026-12-11",
                total_marks=50,
                pass_marks=20,
            )
        ).json()["id"]
        assert (
            await _marks(
                client,
                w.sara,
                exam_id,
                math_id,
                [
                    _entry(w, "Ali", 90),
                    _entry(w, "Bilal", 80),
                    _entry(w, "Chen", 70),
                    _entry(w, "Dana", 60),
                ],
            )
        ).status_code == 200
        assert (
            await _marks(
                client,
                w.nadia,
                exam_id,
                english_id,
                [
                    _entry(w, "Ali", 45),
                    _entry(w, "Bilal", 40),
                    _entry(w, "Chen", 50),
                    _entry(w, "Dana", 30),
                ],
            )
        ).status_code == 200

        url = f"{N}/{exam_id}/sections/{w.sec_a}/results"
        r = await client.get(url, headers=_h(a))
        assert r.status_code == 200, r.text
        sheet = r.json()
        assert sheet["section_name"] == "A" and len(sheet["papers"]) == 2
        by_name = {s["student_name"]: s for s in sheet["students"]}
        # Ali 135/150 = 90% A+ 1st; Bilal and Chen tie at 120 (80% A, 2nd);
        # Dana 90/150 = 60% C, standard ranking skips to 4th
        assert (
            by_name["Ali"]["obtained_marks"],
            by_name["Ali"]["percentage"],
            by_name["Ali"]["grade"],
            by_name["Ali"]["position"],
        ) == (135, 90, "A+", 1)
        assert (by_name["Bilal"]["position"], by_name["Chen"]["position"]) == (2, 2)
        assert by_name["Bilal"]["grade"] == "A" and by_name["Chen"]["percentage"] == 80
        assert (by_name["Dana"]["grade"], by_name["Dana"]["position"]) == ("C", 4)
        assert all(s["marks_complete"] and s["all_passed"] for s in sheet["students"])
        assert [s["student_name"] for s in sheet["students"]] == [
            "Ali",
            "Bilal",
            "Chen",
            "Dana",
        ]
        ali_math = by_name["Ali"]["subjects"][0]
        assert ali_math["subject_name"] == "Math" and ali_math["grade"] == "A+"
        assert ali_math["passed"] is True and ali_math["percentage"] == 90
        # teachers of the section and its class teacher read it; others cannot
        assert (await client.get(url, headers=w.sara)).status_code == 200
        assert (await client.get(url, headers=w.omar)).status_code == 200
        assert (await client.get(url, headers=w.principal_far)).status_code == 404
        assert (await client.get(url, headers=w.accountant)).status_code == 403

        # result card + roll slip print data (office preview, unpublished)
        card = (
            await client.get(
                f"{N}/{exam_id}/students/{w.students['Ali']}/result-card", headers=_h(a)
            )
        ).json()
        assert card["student_name"] == "Ali" and card["roll_no"] == 1
        assert card["class_size"] == 4 and card["position"] == 1
        assert card["total_marks"] == 150 and card["is_published"] is False
        slip = (
            await client.get(f"{N}/{exam_id}/students/{w.students['Ali']}/roll-slip", headers=_h(a))
        ).json()
        assert [p["subject_name"] for p in slip["papers"]] == ["Math", "English"]
        assert slip["papers"][0]["exam_date"] == "2026-12-10"
        assert slip["admission_no"] == "ADM-Ali" and slip["section_name"] == "A"

        # absent: counts 0, no subject grade, failed; then cleared = incomplete
        assert (
            await _marks(
                client,
                w.nadia,
                exam_id,
                english_id,
                [
                    _entry(w, "Dana", None, absent=True),
                ],
            )
        ).status_code == 200
        dana = {
            s["student_name"]: s for s in (await client.get(url, headers=_h(a))).json()["students"]
        }["Dana"]
        assert dana["obtained_marks"] == 60 and dana["percentage"] == 40
        assert dana["grade"] == "F" and dana["all_passed"] is False
        assert dana["marks_complete"] is True
        english_result = dana["subjects"][1]
        assert english_result["is_absent"] is True and english_result["grade"] is None
        assert english_result["passed"] is False
        assert (
            await _marks(
                client,
                w.sara,
                exam_id,
                math_id,
                [
                    _entry(w, "Dana", None),
                ],
            )
        ).status_code == 200
        dana = {
            s["student_name"]: s for s in (await client.get(url, headers=_h(a))).json()["students"]
        }["Dana"]
        assert dana["marks_complete"] is False and dana["all_passed"] is None

        # positions off + custom bands change the sheet, order back to roll no
        assert (
            await client.put(
                f"{N}/{exam_id}",
                headers=_h(a),
                json={
                    "session_id": w.session,
                    "name": "First Term",
                    "position_enabled": False,
                    "expected_fields": _exam_fields(w.session, "First Term", True),
                },
            )
        ).status_code == 200
        assert (
            await client.put(
                f"{N}/{exam_id}/grade-bands",
                headers=_h(a),
                json={"grade_bands": CUSTOM_BANDS, "expected_grade_bands": DEFAULT_BANDS},
            )
        ).status_code == 200
        sheet = (await client.get(url, headers=_h(a))).json()
        assert all(s["position"] is None for s in sheet["students"])
        assert [s["roll_no"] for s in sheet["students"]] == [1, 2, 3, 4]
        assert sheet["students"][0]["grade"] == "Distinction"


async def test_parent_sees_only_published_linked_child(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "exams_results", "parent_portal"):
        exam_id = (await _exam(client, _h(a), w)).json()["id"]
        paper_id = (await _paper(client, _h(a), w, exam_id)).json()["id"]
        assert (
            await _marks(
                client,
                w.sara,
                exam_id,
                paper_id,
                [
                    _entry(w, "Ali", 90),
                    _entry(w, "Bilal", 80),
                ],
            )
        ).status_code == 200
        ali = w.students["Ali"]
        list_url = f"/api/v1/parent/children/{ali}/exams"
        card_url = f"{list_url}/{exam_id}/result-card"
        slip_url = f"{list_url}/{exam_id}/roll-slip"
        # unpublished: invisible to parents, exactly like a missing exam
        assert (await client.get(list_url, headers=w.parent_ali)).json() == []
        assert (await client.get(card_url, headers=w.parent_ali)).status_code == 404
        assert (await client.get(slip_url, headers=w.parent_ali)).status_code == 404

        assert (await client.post(f"{N}/{exam_id}/publish", headers=_h(a))).status_code == 200
        r = await client.get(list_url, headers=w.parent_ali)
        assert r.status_code == 200 and r.headers.get("cache-control") == "no-store"
        summaries = r.json()
        assert len(summaries) == 1
        assert summaries[0]["exam_name"] == "First Term"
        assert summaries[0]["percentage"] == 90 and summaries[0]["grade"] == "A+"
        assert summaries[0]["position"] == 1
        card = (await client.get(card_url, headers=w.parent_ali)).json()
        assert card["student_name"] == "Ali" and card["obtained_marks"] == 90
        assert card["subjects"][0]["subject_name"] == "Math"
        assert "entered_by_staff_id" not in str(card)
        slip = (await client.get(slip_url, headers=w.parent_ali)).json()
        assert [p["subject_name"] for p in slip["papers"]] == ["Math"]
        # another family's child and the office API stay shut
        bilal_card = f"/api/v1/parent/children/{w.students['Bilal']}/exams/{exam_id}/result-card"
        assert (await client.get(bilal_card, headers=w.parent_ali)).status_code == 404
        assert (await client.get(N, headers=w.parent_ali)).status_code == 403
        # unpublishing hides it again at once
        assert (await client.post(f"{N}/{exam_id}/unpublish", headers=_h(a))).status_code == 200
        assert (await client.get(card_url, headers=w.parent_ali)).status_code == 404
        assert (await client.get(list_url, headers=w.parent_ali)).json() == []


async def test_parent_sibling_in_section_without_papers_gets_404(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """QA send-back: papers only for section A, published. The same parent's
    other child in section B sat no papers, so the exam is invisible to them
    everywhere: the list hides it and direct result-card / roll-slip answer
    404, not 200 with an empty card. The child who sat papers still reads."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    # Esha (section B) becomes Ali's sibling: same guardian, same parent login
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO student_guardians (student_id, guardian_id)"
                " SELECT :sib, guardian_id FROM student_guardians WHERE student_id = :ali"
            ),
            {"sib": w.child_b, "ali": w.students["Ali"]},
        )
    async with _flags_on(owner_engine, a, "exams_results", "parent_portal"):
        exam_id = (await _exam(client, _h(a), w)).json()["id"]
        paper_id = (await _paper(client, _h(a), w, exam_id)).json()["id"]  # section A only
        assert (
            await _marks(client, w.sara, exam_id, paper_id, [_entry(w, "Ali", 90)])
        ).status_code == 200
        assert (await client.post(f"{N}/{exam_id}/publish", headers=_h(a))).status_code == 200

        sibling_url = f"/api/v1/parent/children/{w.child_b}/exams"
        assert (await client.get(sibling_url, headers=w.parent_ali)).json() == []
        assert (
            await client.get(f"{sibling_url}/{exam_id}/result-card", headers=w.parent_ali)
        ).status_code == 404
        assert (
            await client.get(f"{sibling_url}/{exam_id}/roll-slip", headers=w.parent_ali)
        ).status_code == 404
        # the sibling who sat the paper is unaffected
        ali_url = f"/api/v1/parent/children/{w.students['Ali']}/exams/{exam_id}"
        assert (await client.get(f"{ali_url}/result-card", headers=w.parent_ali)).status_code == 200
        assert (await client.get(f"{ali_url}/roll-slip", headers=w.parent_ali)).status_code == 200


async def test_cross_tenant_exam_is_invisible(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "exams_results", "parent_portal"):
        exam_id = (await _exam(client, _h(a), w)).json()["id"]
        paper_id = (await _paper(client, _h(a), w, exam_id)).json()["id"]
        # school B gets the module and the pilot flag too: still sees nothing of A
        async with owner_engine.begin() as conn:
            await set_context(conn, b.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                    " VALUES (:t, 'exams', true) ON CONFLICT DO NOTHING"
                ),
                {"t": b.id},
            )
            await conn.execute(
                text(
                    "INSERT INTO feature_flag_tenants (tenant_id, flag_key)"
                    " VALUES (:t, 'exams_results') ON CONFLICT DO NOTHING"
                ),
                {"t": b.id},
            )
        assert (await client.get(N, headers=_h(b))).json() == []
        assert (await client.get(f"{N}/{exam_id}", headers=_h(b))).status_code == 404
        assert (await client.get(f"{N}/{exam_id}/papers", headers=_h(b))).status_code == 404
        assert (
            await client.get(f"{N}/{exam_id}/papers/{paper_id}/marks", headers=_h(b))
        ).status_code == 404
        assert (await client.post(f"{N}/{exam_id}/publish", headers=_h(b))).status_code == 404


async def test_more_than_two_decimal_places_rejected_not_rounded(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """Columns are numeric(*, 2): >2dp is a 422, never a silent Postgres round.

    Covers every Decimal input: grade-band min_percent (create + replace,
    including the 89.999/90.001 pair that used to round to one value and 500
    on the unique constraint), paper total/pass marks (create + update) and
    obtained marks. Exactly 2dp still works.
    """
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "exams_results", "parent_portal"):
        # grade bands on exam create
        r = await _exam(
            client,
            _h(a),
            w,
            grade_bands=[
                {"min_percent": 89.999, "label": "A"},
                {"min_percent": 0, "label": "F"},
            ],
        )
        assert r.status_code == 422, r.text
        exam_id = (await _exam(client, _h(a), w)).json()["id"]
        # grade bands replace: the rounding-collision pair, and a lone >2dp
        for bands in (
            [
                {"min_percent": 90.001, "label": "A+"},
                {"min_percent": 89.999, "label": "A"},
                {"min_percent": 0, "label": "F"},
            ],
            [{"min_percent": 33.333, "label": "Pass"}, {"min_percent": 0, "label": "F"}],
        ):
            r = await client.put(
                f"{N}/{exam_id}/grade-bands",
                headers=_h(a),
                json={"grade_bands": bands, "expected_grade_bands": DEFAULT_BANDS},
            )
            assert r.status_code == 422, r.text
        # bands untouched by the refusals; exactly 2dp is accepted
        exam = (await client.get(f"{N}/{exam_id}", headers=_h(a))).json()
        assert [b["label"] for b in exam["grade_bands"]] == ["A+", "A", "B", "C", "D", "F"]
        r = await client.put(
            f"{N}/{exam_id}/grade-bands",
            headers=_h(a),
            json={
                "grade_bands": [
                    {"min_percent": 89.99, "label": "A"},
                    {"min_percent": 0, "label": "F"},
                ],
                "expected_grade_bands": DEFAULT_BANDS,
            },
        )
        assert r.status_code == 200, r.text
        assert r.json()["grade_bands"][0]["min_percent"] == 89.99

        # paper total/pass marks on create
        assert (await _paper(client, _h(a), w, exam_id, total_marks=99.999)).status_code == 422
        assert (await _paper(client, _h(a), w, exam_id, pass_marks=33.333)).status_code == 422
        assert (await client.get(f"{N}/{exam_id}/papers", headers=_h(a))).json() == []
        # exactly 2dp total/pass accepted and stored as sent, not rounded
        r = await _paper(client, _h(a), w, exam_id, total_marks=100.25, pass_marks=40.5)
        assert r.status_code == 201, r.text
        paper = r.json()
        assert paper["total_marks"] == 100.25 and paper["pass_marks"] == 40.5
        paper_id = paper["id"]
        # paper total/pass marks on update
        body = {
            "section_id": w.sec_a,
            "subject_id": w.math,
            "exam_date": "2026-12-10",
            "start_time": "09:00",
            "end_time": "12:00",
            "total_marks": 100.001,
            "pass_marks": 40.5,
            "expected_fields": _loaded_fields(paper),
        }
        assert (
            await client.put(f"{N}/{exam_id}/papers/{paper_id}", headers=_h(a), json=body)
        ).status_code == 422
        body["total_marks"] = 100.25
        body["pass_marks"] = 40.555
        assert (
            await client.put(f"{N}/{exam_id}/papers/{paper_id}", headers=_h(a), json=body)
        ).status_code == 422

        # obtained marks: 99.999 must not be stored as 100.00
        r = await _marks(client, w.sara, exam_id, paper_id, [_entry(w, "Ali", 99.999)])
        assert r.status_code == 422, r.text
        entries = (
            await client.get(f"{N}/{exam_id}/papers/{paper_id}/marks", headers=w.sara)
        ).json()["entries"]
        assert entries[0]["obtained_marks"] is None
        r = await _marks(client, w.sara, exam_id, paper_id, [_entry(w, "Ali", 90.25)])
        assert r.status_code == 200, r.text
        assert r.json()["entries"][0]["obtained_marks"] == 90.25
