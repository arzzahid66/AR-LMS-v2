"""Phase 3 LMS live classes: scheduled online classes per section.

Teachers host only their own assigned section + subject; the office
manages anyone in branch scope; parents/students see their section's
upcoming classes with the meeting link only inside the join window
(15 minutes before start until end). Overlap for one teacher is 409.
"""

from dataclasses import dataclass
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _flags_on, _h, _one, _user

pytestmark = pytest.mark.anyio

L = "/api/v1/lms/live-classes"
FLAGS = ("lms_live_classes", "parent_portal")
MEET = "https://meet.google.com/abc-defg-hij"


@dataclass
class World:
    school: School
    sec_a: str
    sec_b: str
    far_sec: str  # branch 1
    math: str
    english: str  # not taught in Grade 5
    child: str  # section A
    child2: str  # section A, second student
    other_child: str  # section B
    sara: dict[str, str]  # Math teacher, section A
    sara_staff: str
    bilal: dict[str, str]  # Math teacher, section B
    bilal_staff: str
    principal: dict[str, str]
    principal_far: dict[str, str]  # branch 1 only
    accountant: dict[str, str]
    viewer: dict[str, str]  # lms.view only
    parent: dict[str, str]  # guardian of child (A)
    parent2: dict[str, str]  # guardian of child2 (A)
    parent_b: dict[str, str]  # guardian of other_child (B)
    stranger_parent: dict[str, str]
    student: dict[str, str]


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
        bilal_id, bilal_staff = await staff_user("teacher", b0, "Bilal")
        sec_a = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'A') RETURNING id", c=cls
        )
        sec_b = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'B') RETURNING id", c=cls
        )
        far_sec = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'A') RETURNING id", c=far_cls
        )
        for staff, sec in ((sara_staff, sec_a), (bilal_staff, sec_b)):
            await conn.execute(
                text(
                    "INSERT INTO teaching_assignments (staff_id, section_id, subject_id)"
                    " VALUES (:st, :sec, :sub)"
                ),
                {"st": staff, "sec": sec, "sub": math},
            )
        principal_id = await _user(conn, "principal")
        principal_far_id = await _user(conn, "principal", b1)
        accountant_id = await _user(conn, "accountant")

        # A view-only custom role.
        viewer_id = uuid4()
        await conn.execute(
            text(
                "INSERT INTO users (id, username, password_hash)"
                " VALUES (:id, :u, '$argon2id$unused')"
            ),
            {"id": viewer_id, "u": f"viewer-{viewer_id.hex[:8]}"},
        )
        role_id = await _one(
            conn,
            "INSERT INTO roles (key, name, is_system) VALUES ('lms_viewer', 'LMS viewer', false)"
            " RETURNING id",
        )
        await conn.execute(
            text("INSERT INTO role_permissions (role_id, permission_key) VALUES (:r, 'lms.view')"),
            {"r": role_id},
        )
        await conn.execute(
            text("INSERT INTO user_roles (user_id, role_id) VALUES (:u, :r)"),
            {"u": viewer_id, "r": role_id},
        )

        async def child_in(sec: UUID, admission: str, login: bool) -> tuple[UUID, UUID, UUID]:
            family = await _one(
                conn,
                "INSERT INTO families (family_no) VALUES (:n) RETURNING id",
                n=f"F-{admission}",
            )
            student_login = await _user(conn, "student") if login else None
            child = await _one(
                conn,
                "INSERT INTO students (branch_id, admission_no, family_id, first_name, user_id)"
                " VALUES (:b, :a, :f, 'Ali', :u) RETURNING id",
                b=b0,
                a=admission,
                f=family,
                u=student_login,
            )
            await conn.execute(
                text(
                    "INSERT INTO enrollments (student_id, session_id, section_id)"
                    " SELECT :s, id, :sec FROM academic_sessions WHERE is_current"
                ),
                {"s": child, "sec": sec},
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
            return child, parent_id, student_login or uuid4()

        child, parent_id, student_login = await child_in(sec_a, "A-1", True)
        child2, parent2_id, _ = await child_in(sec_a, "A-3", False)
        other_child, parent_b_id, _ = await child_in(sec_b, "A-2", False)
        stranger_id = await _user(conn, "parent")
    return World(
        school=school,
        sec_a=str(sec_a),
        sec_b=str(sec_b),
        far_sec=str(far_sec),
        math=str(math),
        english=str(english),
        child=str(child),
        child2=str(child2),
        other_child=str(other_child),
        sara=_h(school, sara_id),
        sara_staff=str(sara_staff),
        bilal=_h(school, bilal_id),
        bilal_staff=str(bilal_staff),
        principal=_h(school, principal_id),
        principal_far=_h(school, principal_far_id),
        accountant=_h(school, accountant_id),
        viewer=_h(school, viewer_id),
        parent=_h(school, parent_id),
        parent2=_h(school, parent2_id),
        parent_b=_h(school, parent_b_id),
        stranger_parent=_h(school, stranger_id),
        student=_h(school, student_login),
    )


def _body(w: World, *, start_in: timedelta = timedelta(hours=2), **over: Any) -> dict[str, Any]:
    start = datetime.now(UTC) + start_in
    body: dict[str, Any] = {
        "section_id": w.sec_a,
        "subject_id": w.math,
        "title": "Fractions live",
        "meeting_url": MEET,
        "starts_at": start.isoformat(),
        "ends_at": (start + timedelta(minutes=45)).isoformat(),
    }
    body.update(over)
    return body


async def test_module_and_flag_gating(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school, module=False)
    assert (await client.get(L, headers=w.sara)).status_code == 403  # module off
    async with _flags_on(owner_engine, school, *FLAGS):
        assert (await client.get(L, headers=w.sara)).status_code == 403  # module still off
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                    " VALUES (:t, 'lms', true) ON CONFLICT DO NOTHING"
                ),
                {"t": school.id},
            )
        # Live classes do NOT need the lms_basics flag.
        assert (await client.get(L, headers=w.sara)).status_code == 200
        assert (await client.get("/api/v1/lms/lessons", headers=w.sara)).status_code == 403
    # Flag back off: refused again even with the module on.
    assert (await client.get(L, headers=w.sara)).status_code == 403
    parent_url = f"/api/v1/parent/children/{w.child}/live-classes"
    assert (await client.get(parent_url, headers=w.parent)).status_code == 403
    assert (await client.get("/api/v1/lms/my-live-classes", headers=w.student)).status_code == 403


async def test_teacher_pen_office_and_validation(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)
    async with _flags_on(owner_engine, school, *FLAGS):
        r = await client.post(L, headers=w.sara, json=_body(w))
        assert r.status_code == 201, r.text
        made = r.json()
        assert made["status"] == "scheduled" and made["teacher_id"] == w.sara_staff
        assert made["meeting_url"] == MEET and made["joinable"] is False  # host sees link early
        assert r.headers.get("cache-control") == "no-store"

        # Teacher pen: another section, far branch, naming someone else.
        assert (
            await client.post(L, headers=w.sara, json=_body(w, section_id=w.sec_b))
        ).status_code == 404
        assert (
            await client.post(L, headers=w.sara, json=_body(w, section_id=w.far_sec))
        ).status_code == 404
        assert (
            await client.post(L, headers=w.sara, json=_body(w, teacher_id=w.bilal_staff))
        ).status_code == 404
        # Subject not taught in the class: 422 for teacher and office.
        assert (
            await client.post(
                L, headers=w.sara, json=_body(w, subject_id=w.english, start_in=timedelta(days=1))
            )
        ).status_code in (404, 422)
        assert (
            await client.post(
                L,
                headers=w.principal,
                json=_body(w, subject_id=w.english, teacher_id=w.sara_staff),
            )
        ).status_code == 422
        # Office must name the teacher; far-branch office cannot write here.
        assert (await client.post(L, headers=w.principal, json=_body(w))).status_code == 422
        assert (
            await client.post(L, headers=w.principal_far, json=_body(w, teacher_id=w.sara_staff))
        ).status_code in (404, 422)
        # Office creates for Bilal in section B.
        r = await client.post(
            L,
            headers=w.principal,
            json=_body(w, section_id=w.sec_b, teacher_id=w.bilal_staff, title="Bilal class"),
        )
        assert r.status_code == 201, r.text
        # Accountant holds no lms right.
        assert (await client.get(L, headers=w.accountant)).status_code == 403
        assert (await client.post(L, headers=w.accountant, json=_body(w))).status_code == 403

        # Validation: past start, end <= start, naive times, bad links.
        assert (
            await client.post(L, headers=w.sara, json=_body(w, start_in=timedelta(hours=-2)))
        ).status_code == 422
        start = datetime.now(UTC) + timedelta(days=1)
        assert (
            await client.post(
                L,
                headers=w.sara,
                json=_body(
                    w,
                    starts_at=start.isoformat(),
                    ends_at=start.isoformat(),
                ),
            )
        ).status_code == 422
        assert (
            await client.post(
                L,
                headers=w.sara,
                json=_body(
                    w,
                    starts_at=start.replace(tzinfo=None).isoformat(),
                    ends_at=(start + timedelta(hours=1)).replace(tzinfo=None).isoformat(),
                ),
            )
        ).status_code == 422
        for url in (
            "http://meet.google.com/abc",
            "javascript:alert(1)",
            "https://user:pass@meet.google.com/abc",
            "https://127.0.0.1/admin",
        ):
            r = await client.post(
                L, headers=w.sara, json=_body(w, meeting_url=url, start_in=timedelta(days=2))
            )
            assert r.status_code == 422, (url, r.text)


async def test_overlap_edit_cancel_and_visibility(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    school, other = two_schools
    w = await _world(owner_engine, school)
    async with _flags_on(owner_engine, school, *FLAGS):
        first = (await client.post(L, headers=w.sara, json=_body(w))).json()
        # Same teacher overlapping: 409. Another teacher at the same time: fine.
        r = await client.post(
            L, headers=w.sara, json=_body(w, start_in=timedelta(hours=2, minutes=30))
        )
        assert r.status_code == 409, r.text
        r = await client.post(
            L, headers=w.bilal, json=_body(w, section_id=w.sec_b, title="Bilal same time")
        )
        assert r.status_code == 201, r.text
        bilal_class = r.json()

        # A teacher sees only their own; the office sees all; view-only
        # sees the list but never the meeting link.
        mine = (await client.get(L, headers=w.sara)).json()
        assert [s["id"] for s in mine] == [first["id"]]
        assert (await client.get(f"{L}/{bilal_class['id']}", headers=w.sara)).status_code == 404
        office = (await client.get(L, headers=w.principal)).json()
        assert {s["id"] for s in office} == {first["id"], bilal_class["id"]}
        assert all(s["meeting_url"] == MEET for s in office)
        seen = (await client.get(L, headers=w.viewer)).json()
        assert {s["id"] for s in seen} == {first["id"], bilal_class["id"]}
        assert all(s["meeting_url"] is None for s in seen)
        # Filters.
        only_b = (await client.get(L, headers=w.principal, params={"section_id": w.sec_b})).json()
        assert [s["id"] for s in only_b] == [bilal_class["id"]]

        # Nobody edits another teacher's session except the office.
        edit = {
            "title": "Moved",
            "meeting_url": "https://zoom.us/j/123456",
            "starts_at": (datetime.now(UTC) + timedelta(hours=5)).isoformat(),
            "ends_at": (datetime.now(UTC) + timedelta(hours=5, minutes=45)).isoformat(),
        }
        assert (
            await client.patch(f"{L}/{bilal_class['id']}", headers=w.sara, json=edit)
        ).status_code == 404
        assert (
            await client.post(f"{L}/{bilal_class['id']}/cancel", headers=w.sara)
        ).status_code == 404
        r = await client.patch(f"{L}/{first['id']}", headers=w.sara, json=edit)
        assert r.status_code == 200, r.text
        assert r.json()["title"] == "Moved"
        # Editing into another of the teacher's sessions: 409.
        second = (
            await client.post(L, headers=w.sara, json=_body(w, start_in=timedelta(hours=8)))
        ).json()
        clash = dict(edit)
        clash["starts_at"] = second["starts_at"]
        clash["ends_at"] = second["ends_at"]
        assert (
            await client.patch(f"{L}/{first['id']}", headers=w.sara, json=clash)
        ).status_code == 409

        # Cancel frees the slot and locks the session.
        r = await client.post(f"{L}/{first['id']}/cancel", headers=w.principal)
        assert r.status_code == 200 and r.json()["status"] == "cancelled"
        assert (await client.post(f"{L}/{first['id']}/cancel", headers=w.sara)).status_code == 409
        assert (
            await client.patch(f"{L}/{first['id']}", headers=w.sara, json=edit)
        ).status_code == 409
        r = await client.post(L, headers=w.sara, json=_body(w, start_in=timedelta(hours=5)))
        assert r.status_code == 201, r.text

        # Another school's login cannot see this school's session (host-bound).
        assert (await client.get(f"{L}/{second['id']}", headers=other.headers())).status_code in (
            401,
            403,
            404,
        )


async def test_parent_student_join_window(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)
    async with _flags_on(owner_engine, school, *FLAGS):
        # Later today (outside window), starting in 10 min (inside
        # window), running now, and a cancelled one starting soon.
        later = (await client.post(L, headers=w.sara, json=_body(w, title="Later"))).json()
        soon = (
            await client.post(
                L, headers=w.sara, json=_body(w, title="Soon", start_in=timedelta(minutes=10))
            )
        ).json()
        # A running class cannot be created in the past via the API, so
        # insert it directly (as if scheduled earlier).
        now = datetime.now(UTC)
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            running_id = await _one(
                conn,
                "INSERT INTO live_class_sessions (section_id, subject_id, teacher_id, title,"
                " meeting_url, starts_at, ends_at) VALUES (:sec, :sub, :staff, 'Running',"
                " :url, :starts, :ends) RETURNING id",
                sec=UUID(w.sec_a),
                sub=UUID(w.math),
                staff=UUID(w.sara_staff),
                url=MEET,
                starts=now - timedelta(minutes=5),
                ends=now + timedelta(minutes=5),
            )
            cancelled_id = await _one(
                conn,
                "INSERT INTO live_class_sessions (section_id, subject_id, teacher_id, title,"
                " meeting_url, starts_at, ends_at, status) VALUES (:sec, :sub, :staff,"
                " 'Called off', :url, :starts, :ends, 'cancelled') RETURNING id",
                sec=UUID(w.sec_b),
                sub=UUID(w.math),
                staff=UUID(w.bilal_staff),
                url=MEET,
                starts=now + timedelta(minutes=10),
                ends=now + timedelta(minutes=55),
            )
        # Cancelled session for section A via the API (today).
        to_cancel = (
            await client.post(
                L, headers=w.sara, json=_body(w, title="Called off A", start_in=timedelta(hours=4))
            )
        ).json()
        await client.post(f"{L}/{to_cancel['id']}/cancel", headers=w.sara)

        url = f"/api/v1/parent/children/{w.child}/live-classes"
        r = await client.get(url, headers=w.parent)
        assert r.status_code == 200, r.text
        sessions = {s["title"]: s for s in r.json()["sessions"]}
        # Only section A; link hidden before the window, shown inside it.
        assert set(sessions) == {"Later", "Soon", "Running", "Called off A"}
        assert sessions["Later"]["meeting_url"] is None
        assert sessions["Later"]["joinable"] is False
        assert MEET not in r.text.split("Later")[1].split("Soon")[0]
        assert sessions["Soon"]["meeting_url"] == MEET and sessions["Soon"]["joinable"] is True
        assert sessions["Running"]["status"] == "live"
        assert sessions["Running"]["meeting_url"] == MEET
        assert sessions["Called off A"]["status"] == "cancelled"
        assert sessions["Called off A"]["meeting_url"] is None
        assert sessions["Called off A"]["joinable"] is False
        assert str(running_id) in {s["id"] for s in sessions.values()}
        assert str(cancelled_id) not in {s["id"] for s in sessions.values()}
        assert later["id"] and soon["id"]

        # Another section's parent and a stranger get nothing of A.
        r = await client.get(
            f"/api/v1/parent/children/{w.other_child}/live-classes", headers=w.parent_b
        )
        assert r.status_code == 200
        assert {s["title"] for s in r.json()["sessions"]} == {"Called off"}
        assert (await client.get(url, headers=w.parent_b)).status_code == 404  # not their child
        assert (await client.get(url, headers=w.stranger_parent)).status_code == 404

        # The student login sees the same window rules for own section.
        r = await client.get("/api/v1/lms/my-live-classes", headers=w.student)
        assert r.status_code == 200, r.text
        mine = {s["title"]: s for s in r.json()["sessions"]}
        assert mine["Later"]["meeting_url"] is None
        assert mine["Soon"]["meeting_url"] == MEET


async def test_meeting_link_never_in_audit_log(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)
    async with _flags_on(owner_engine, school, *FLAGS):
        r = await client.post(L, headers=w.sara, json=_body(w, notes="bring notebooks"))
        assert r.status_code == 201, r.text
    async with owner_engine.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        rows = (
            (
                await conn.execute(
                    text(
                        "SELECT coalesce(before::text, '') || coalesce(after::text, '')"
                        " FROM audit_log WHERE table_name = 'live_class_sessions'"
                    )
                )
            )
            .scalars()
            .all()
        )
    assert rows, "the create is audited"
    assert all(MEET not in row and "bring notebooks" not in row for row in rows)


async def test_join_attendance_recorded_and_roster_scoped(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    school, other = two_schools
    w = await _world(owner_engine, school)
    async with _flags_on(owner_engine, school, *FLAGS):
        soon = (
            await client.post(
                L, headers=w.sara, json=_body(w, title="Soon", start_in=timedelta(minutes=10))
            )
        ).json()
        later = (await client.post(L, headers=w.sara, json=_body(w, title="Later"))).json()
        join = f"/api/v1/parent/children/{w.child}/live-classes/{soon['id']}/join"

        # Too early: 409, no link, nothing recorded.
        r = await client.post(
            f"/api/v1/parent/children/{w.child}/live-classes/{later['id']}/join",
            headers=w.parent,
        )
        assert r.status_code == 409 and MEET not in r.text

        # Parent taps Join inside the window: recorded once, link returned.
        r = await client.post(join, headers=w.parent)
        assert r.status_code == 200, r.text
        body = r.json()
        assert body["meeting_url"] == MEET and body["join_count"] == 1
        assert body["first_joined_at"] == body["last_joined_at"]

        # Immediate repeat tap (double-tap/reload): same count, same times.
        r = await client.post(join, headers=w.parent)
        assert r.status_code == 200 and r.json()["join_count"] == 1
        assert r.json()["first_joined_at"] == body["first_joined_at"]

        # Student login tap right after also dedupes; stranger/other-section 404.
        r = await client.post(f"/api/v1/lms/my-live-classes/{soon['id']}/join", headers=w.student)
        assert r.status_code == 200 and r.json()["join_count"] == 1
        assert (await client.post(join, headers=w.stranger_parent)).status_code == 404
        assert (await client.post(join, headers=w.parent_b)).status_code == 404
        r = await client.post(
            f"/api/v1/parent/children/{w.other_child}/live-classes/{soon['id']}/join",
            headers=w.parent_b,
        )
        assert r.status_code == 404 and MEET not in r.text  # other section

        # Parent list now carries own tap; staff list carries counts only.
        r = await client.get(f"/api/v1/parent/children/{w.child}/live-classes", headers=w.parent)
        mine = {s["title"]: s for s in r.json()["sessions"]}
        assert mine["Soon"]["my_join_count"] == 1
        assert mine["Soon"]["my_first_joined_at"] is not None
        assert mine["Later"]["my_join_count"] == 0
        r = await client.get(L, headers=w.sara)
        staff = {s["title"]: s for s in r.json()}
        assert staff["Soon"]["joined_count"] == 1 and staff["Soon"]["roster_count"] == 2
        assert staff["Soon"]["my_join_count"] == 0

        # Roster: host + office see names; view-only, other teacher,
        # far-branch office and accountant do not.
        att = f"{L}/{soon['id']}/attendance"
        for headers in (w.sara, w.principal):
            r = await client.get(att, headers=headers)
            assert r.status_code == 200, r.text
            data = r.json()
            assert data["joined_count"] == 1 and data["roster_count"] == 2
            assert data["students"][0]["joined"] is True
            assert data["students"][0]["join_count"] == 1
            assert MEET not in r.text
        for headers in (w.viewer, w.bilal, w.principal_far, w.accountant):
            assert (await client.get(att, headers=headers)).status_code in (403, 404)

        # Cancelled class: join refused, link never returned.
        await client.post(f"{L}/{soon['id']}/cancel", headers=w.sara)
        r = await client.post(join, headers=w.parent)
        assert r.status_code == 409 and MEET not in r.text

        # Another school cannot join or read attendance (host-bound).
        assert (await client.post(join, headers=other.headers())).status_code in (401, 403, 404)
        assert (await client.get(att, headers=other.headers())).status_code in (401, 403, 404)


async def test_selected_students_recipients(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)
    async with _flags_on(owner_engine, school, *FLAGS):
        # Roster picker: host teacher + office see section A students;
        # another section's teacher and view-only staff do not.
        r = await client.get(f"{L}/roster", headers=w.sara, params={"section_id": w.sec_a})
        assert r.status_code == 200, r.text
        assert {x["student_id"] for x in r.json()} == {w.child, w.child2}
        assert (
            await client.get(f"{L}/roster", headers=w.principal, params={"section_id": w.sec_a})
        ).status_code == 200
        for headers in (w.bilal, w.viewer, w.accountant, w.parent):
            assert (
                await client.get(f"{L}/roster", headers=headers, params={"section_id": w.sec_a})
            ).status_code in (403, 404)

        # Validation: selected needs students, of this section only.
        soon = timedelta(minutes=10)
        for over in (
            {"audience": "selected", "student_ids": []},
            {"audience": "selected", "student_ids": [w.other_child]},
            {"audience": "section", "student_ids": [w.child]},
        ):
            r = await client.post(L, headers=w.sara, json=_body(w, start_in=soon, **over))
            assert r.status_code == 422, (over, r.text)

        # Teacher sends a Meet class to ONE student of the section.
        r = await client.post(
            L,
            headers=w.sara,
            json=_body(
                w, title="Only Ali", start_in=soon, audience="selected", student_ids=[w.child]
            ),
        )
        assert r.status_code == 201, r.text
        made = r.json()
        assert made["audience"] == "selected" and made["recipient_ids"] == [w.child]
        assert made["recipient_count"] == 1 and made["roster_count"] == 1

        # Selected child's parent sees it (join window open, link shown);
        # the other section-A parent never sees it and cannot join it.
        r = await client.get(f"/api/v1/parent/children/{w.child}/live-classes", headers=w.parent)
        mine = {x["title"]: x for x in r.json()["sessions"]}
        assert mine["Only Ali"]["meeting_url"] == MEET
        assert mine["Only Ali"]["recipient_ids"] == []  # ids stay with staff
        r = await client.get(f"/api/v1/parent/children/{w.child2}/live-classes", headers=w.parent2)
        assert "Only Ali" not in {x["title"] for x in r.json()["sessions"]}
        assert MEET not in r.text
        r = await client.post(
            f"/api/v1/parent/children/{w.child2}/live-classes/{made['id']}/join",
            headers=w.parent2,
        )
        assert r.status_code == 404 and MEET not in r.text

        # Selected parent joins; attendance roster is recipients only.
        r = await client.post(
            f"/api/v1/parent/children/{w.child}/live-classes/{made['id']}/join",
            headers=w.parent,
        )
        assert r.status_code == 200 and r.json()["meeting_url"] == MEET
        r = await client.get(f"{L}/{made['id']}/attendance", headers=w.sara)
        assert r.json()["roster_count"] == 1 and r.json()["joined_count"] == 1
        assert [x["student_id"] for x in r.json()["students"]] == [w.child]

        # Office creates a whole-section class: both parents see it.
        r = await client.post(
            L,
            headers=w.principal,
            json=_body(
                w, title="Whole section", teacher_id=w.sara_staff, start_in=timedelta(hours=3)
            ),
        )
        assert r.status_code == 201 and r.json()["audience"] == "section"
        assert r.json()["roster_count"] == 2
        for child, headers in ((w.child, w.parent), (w.child2, w.parent2)):
            r = await client.get(f"/api/v1/parent/children/{child}/live-classes", headers=headers)
            assert "Whole section" in {x["title"] for x in r.json()["sessions"]}

        # Edit: switch the selected class to the whole section, then
        # back to the other student only (recipients replace cleanly).
        edit = {
            "title": "Only Ali",
            "meeting_url": MEET,
            "starts_at": made["starts_at"],
            "ends_at": made["ends_at"],
            "audience": "section",
            "student_ids": [],
        }
        r = await client.patch(f"{L}/{made['id']}", headers=w.sara, json=edit)
        assert r.status_code == 200, r.text
        assert r.json()["audience"] == "section" and r.json()["recipient_count"] == 0
        edit["audience"] = "selected"
        edit["student_ids"] = [w.child2]
        r = await client.patch(f"{L}/{made['id']}", headers=w.sara, json=edit)
        assert r.status_code == 200 and r.json()["recipient_ids"] == [w.child2]
        r = await client.get(f"/api/v1/parent/children/{w.child}/live-classes", headers=w.parent)
        assert "Only Ali" not in {x["title"] for x in r.json()["sessions"]}


async def test_weekly_series_create_edit_future_cancel(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    school, other = two_schools
    w = await _world(owner_engine, school)
    async with _flags_on(owner_engine, school, *FLAGS):
        # Teacher creates a 4-week series for selected students only.
        soon = timedelta(minutes=10)
        r = await client.post(
            f"{L}/series",
            headers=w.sara,
            json=_body(
                w,
                title="Weekly fractions",
                start_in=soon,
                audience="selected",
                student_ids=[w.child],
                occurrences=4,
            ),
        )
        assert r.status_code == 201, r.text
        made = r.json()
        assert len(made) == 4
        assert [x["series_index"] for x in made] == [1, 2, 3, 4]
        assert len({x["series_id"] for x in made}) == 1
        assert all(x["series_count"] == 4 and x["recipient_ids"] == [w.child] for x in made)
        starts = [datetime.fromisoformat(x["starts_at"]) for x in made]
        assert all(b - a == timedelta(weeks=1) for a, b in zip(starts, starts[1:], strict=False))

        # Bounds: 1 or 53 occurrences refused; another teacher cannot
        # create for Sara's section; cross-school id is invisible.
        for occ in (1, 53):
            r = await client.post(f"{L}/series", headers=w.sara, json=_body(w, occurrences=occ))
            assert r.status_code == 422, r.text
        r = await client.post(f"{L}/series", headers=w.bilal, json=_body(w, occurrences=2))
        assert r.status_code == 404, r.text

        # Overlap in a later week makes the whole series fail (none
        # saved): a one-off sits where week 2 of the new series lands.
        clash_start = starts[0] + timedelta(days=9)
        r = await client.post(
            L,
            headers=w.principal,
            json=_body(
                w,
                title="Clash",
                teacher_id=w.sara_staff,
                starts_at=clash_start.isoformat(),
                ends_at=(clash_start + timedelta(minutes=45)).isoformat(),
            ),
        )
        assert r.status_code == 201, r.text
        r = await client.post(
            f"{L}/series",
            headers=w.sara,
            json=_body(
                w, title="Weekly fractions", start_in=soon + timedelta(days=2), occurrences=3
            ),
        )
        assert r.status_code == 409, r.text
        r = await client.get(L, headers=w.sara)
        titles = [x["title"] for x in r.json()]
        assert titles.count("Weekly fractions") == 4  # no partial series

        # Selected parent sees occurrences; the other parent does not.
        r = await client.get(f"/api/v1/parent/children/{w.child}/live-classes", headers=w.parent)
        assert [x["title"] for x in r.json()["sessions"]].count("Weekly fractions") == 4
        r = await client.get(f"/api/v1/parent/children/{w.child2}/live-classes", headers=w.parent2)
        assert "Weekly fractions" not in {x["title"] for x in r.json()["sessions"]}

        # Join attendance is per occurrence (first is in the window).
        r = await client.post(
            f"/api/v1/parent/children/{w.child}/live-classes/{made[0]['id']}/join",
            headers=w.parent,
        )
        assert r.status_code == 200, r.text
        r = await client.get(f"{L}/{made[0]['id']}/attendance", headers=w.sara)
        assert r.json()["joined_count"] == 1
        r = await client.get(f"{L}/{made[1]['id']}/attendance", headers=w.sara)
        assert r.json()["joined_count"] == 0

        # Cancel a single occurrence: the rest of the series stands.
        r = await client.post(f"{L}/{made[1]['id']}/cancel", headers=w.sara)
        assert r.status_code == 200 and r.json()["status"] == "cancelled"

        # Edit this-and-future from occurrence 3: title + 1h shift
        # apply to 3 and 4 only; occurrence 1 is untouched.
        third = made[2]
        new_start = datetime.fromisoformat(third["starts_at"]) + timedelta(hours=1)
        edit = {
            "title": "Weekly fractions (new time)",
            "meeting_url": MEET,
            "starts_at": new_start.isoformat(),
            "ends_at": (new_start + timedelta(minutes=45)).isoformat(),
            "audience": "selected",
            "student_ids": [w.child, w.child2],
        }
        r = await client.patch(f"{L}/{third['id']}/series", headers=w.sara, json=edit)
        assert r.status_code == 200, r.text
        assert [x["series_index"] for x in r.json()] == [3, 4]
        assert all(x["title"] == "Weekly fractions (new time)" for x in r.json())
        assert all(set(x["recipient_ids"]) == {w.child, w.child2} for x in r.json())
        shifted = [datetime.fromisoformat(x["starts_at"]) for x in r.json()]
        assert shifted[1] - shifted[0] == timedelta(weeks=1)
        r = await client.get(f"{L}/{made[0]['id']}", headers=w.sara)
        assert r.json()["title"] == "Weekly fractions"

        # Another teacher cannot edit/cancel the series.
        assert (
            await client.patch(f"{L}/{third['id']}/series", headers=w.bilal, json=edit)
        ).status_code == 404
        assert (
            await client.post(f"{L}/{third['id']}/cancel-series", headers=w.bilal)
        ).status_code == 404

        # Cancel this-and-future from occurrence 3: 3+4 cancelled,
        # occurrence 1 still scheduled, 2 already cancelled alone.
        r = await client.post(f"{L}/{third['id']}/cancel-series", headers=w.sara)
        assert r.status_code == 200, r.text
        assert [x["status"] for x in r.json()] == ["cancelled", "cancelled"]
        r = await client.get(f"{L}/{made[0]['id']}", headers=w.sara)
        assert r.json()["status"] in ("scheduled", "live")

        # A one-off class has no series to edit/cancel.
        r = await client.post(
            L, headers=w.sara, json=_body(w, title="One off", start_in=timedelta(days=2))
        )
        assert r.status_code == 201 and r.json()["series_id"] is None
        one = r.json()
        assert (
            await client.post(f"{L}/{one['id']}/cancel-series", headers=w.sara)
        ).status_code == 409
