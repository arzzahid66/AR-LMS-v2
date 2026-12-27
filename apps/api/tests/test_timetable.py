"""Phase 2 timetable: weekly periods per section, clash-free.

The office (timetable.manage, branch-scoped) builds each section's week; the
database refuses section/teacher overlaps on a weekday. Teachers read their
own week/today, parents their linked child's section week.
"""

from dataclasses import dataclass
from datetime import date
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _flags_on, _h, _one, _user

pytestmark = pytest.mark.anyio

N = "/api/v1/timetable"


@dataclass
class World:
    school: School
    sec_a: str  # branch 0
    sec_b: str  # branch 0
    far_sec: str  # branch 1
    math: str
    english: str
    science: str  # exists, but not in class_subjects
    sara_staff: str  # branch 0 teacher
    nadia_staff: str  # branch 0 teacher
    far_staff: str  # branch 1 teacher
    inactive_staff: str  # branch 0, inactive
    child_a: str
    child_b: str
    sara: dict[str, str]  # teacher login linked to sara_staff
    unlinked_teacher: dict[str, str]  # teacher login, no staff record
    parent_a: dict[str, str]
    parent_b: dict[str, str]
    accountant: dict[str, str]  # no timetable permissions
    principal_far: dict[str, str]  # all permissions, branch 1 only
    today: date


async def _world(owner: AsyncEngine, school: School) -> World:
    b0, b1 = school.branch_ids
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'timetable', true) ON CONFLICT DO NOTHING"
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

        async def staff(branch: UUID, name: str, status: str = "active") -> UUID:
            return await _one(  # type: ignore[no-any-return]
                conn,
                "INSERT INTO staff (branch_id, employee_no, name, status)"
                " VALUES (:b, :no, :n, :st) RETURNING id",
                b=branch,
                no=f"E-{name}",
                n=name,
                st=status,
            )

        sara_id = await _user(conn, "teacher")
        sara_staff = await _one(
            conn,
            "INSERT INTO staff (user_id, branch_id, employee_no, name)"
            " VALUES (:u, :b, 'E-Sara', 'Sara') RETURNING id",
            u=sara_id,
            b=b0,
        )
        nadia_staff = await staff(b0, "Nadia")
        far_staff = await staff(b1, "Farhan")
        inactive_staff = await staff(b0, "Ina", status="inactive")
        sec_a = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'A') RETURNING id", c=cls
        )
        sec_b = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'B') RETURNING id", c=cls
        )
        far_sec = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'A') RETURNING id", c=far_cls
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

        return World(
            school=school,
            sec_a=str(sec_a),
            sec_b=str(sec_b),
            far_sec=str(far_sec),
            math=str(math),
            english=str(english),
            science=str(science),
            sara_staff=str(sara_staff),
            nadia_staff=str(nadia_staff),
            far_staff=str(far_staff),
            inactive_staff=str(inactive_staff),
            child_a=child_a,
            child_b=child_b,
            sara=_h(school, sara_id),
            unlinked_teacher=_h(school, await _user(conn, "teacher")),
            parent_a=await parent(child_a),
            parent_b=await parent(child_b),
            accountant=_h(school, await _user(conn, "accountant")),
            principal_far=_h(school, await _user(conn, "principal", b1)),
            today=today,
        )


def _body(w: World, **over: Any) -> dict[str, Any]:
    return {
        "section_id": w.sec_a,
        "weekday": 1,
        "period_no": 1,
        "start_time": "08:00",
        "end_time": "08:40",
        "subject_id": w.math,
        "staff_id": w.sara_staff,
        **over,
    }


async def _post(
    client: httpx.AsyncClient, h: dict[str, str], w: World, **over: Any
) -> httpx.Response:
    return await client.post(N, headers=h, json=_body(w, **over))


async def test_flag_and_module_gating(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    w = await _world(owner_engine, a)
    parent_url = f"/api/v1/parent/children/{w.child_a}/timetable"
    # module on, flag off (migration default): list, write, my, parent all 403
    assert (await client.get(N, headers=_h(a))).status_code == 403
    assert (await _post(client, _h(a), w)).status_code == 403
    assert (await client.get(f"{N}/me", headers=w.sara)).status_code == 403
    assert (await client.get(parent_url, headers=w.parent_a)).status_code == 403
    assert (await client.get(N, headers={"Host": a.host})).status_code == 401

    async with _flags_on(owner_engine, a, "timetable", "parent_portal"):
        assert (await client.get(N, headers=_h(a))).status_code == 200
        assert (await client.get(parent_url, headers=w.parent_a)).status_code == 200
        # the other school is not piloted and has no module row: still 403
        assert (await client.get(N, headers=_h(b))).status_code == 403
        # module off beats flag on
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE tenant_modules SET enabled = false WHERE module_key = 'timetable'")
            )
        assert (await client.get(N, headers=_h(a))).status_code == 403
        assert (await client.get(parent_url, headers=w.parent_a)).status_code == 403


async def test_office_crud_break_and_validation(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "timetable", "parent_portal"):
        r = await _post(client, _h(a), w, room="Room 12")
        assert r.status_code == 201, r.text
        entry = r.json()
        assert entry["subject_name"] == "Math" and entry["staff_name"] == "Sara"
        assert entry["section_name"] == "A" and entry["class_name"] == "Grade 5"
        assert entry["start_time"] == "08:00:00" and entry["is_break"] is False
        # a break needs no subject/teacher and may carry a label
        r = await _post(
            client,
            _h(a),
            w,
            period_no=2,
            start_time="08:40",
            end_time="09:00",
            subject_id=None,
            staff_id=None,
            is_break=True,
            label="Lunch",
        )
        assert r.status_code == 201 and r.json()["label"] == "Lunch", r.text
        break_id = r.json()["id"]
        # validation: break with a teacher, lesson without one, bad times/weekday
        assert (await _post(client, _h(a), w, period_no=3, is_break=True)).status_code == 422
        assert (await _post(client, _h(a), w, period_no=3, staff_id=None)).status_code == 422
        assert (await _post(client, _h(a), w, period_no=3, end_time="08:00")).status_code == 422
        assert (await _post(client, _h(a), w, period_no=3, weekday=8)).status_code == 422
        # subject not taught in the class; teacher of another branch; inactive teacher
        r = await _post(
            client,
            _h(a),
            w,
            period_no=3,
            start_time="09:00",
            end_time="09:40",
            subject_id=w.science,
        )
        assert r.status_code == 422, r.text
        r = await _post(
            client,
            _h(a),
            w,
            period_no=3,
            start_time="09:00",
            end_time="09:40",
            staff_id=w.far_staff,
        )
        assert r.status_code == 422, r.text
        r = await _post(
            client,
            _h(a),
            w,
            period_no=3,
            start_time="09:00",
            end_time="09:40",
            staff_id=w.inactive_staff,
        )
        assert r.status_code == 422, r.text
        # update whole entry (room + subject), then read it back
        r = await client.put(
            f"{N}/{entry['id']}",
            headers=_h(a),
            json=_body(w, subject_id=w.english, room="Room 9"),
        )
        assert r.status_code == 200 and r.json()["subject_name"] == "English", r.text
        assert (await client.get(f"{N}/{entry['id']}", headers=_h(a))).json()["room"] == "Room 9"
        # section week (print payload): both entries, week order, with names
        week = (await client.get(f"{N}/section/{w.sec_a}", headers=_h(a))).json()
        assert week["section_name"] == "A" and week["class_name"] == "Grade 5"
        assert [e["period_no"] for e in week["entries"]] == [1, 2]
        # list filters
        items = (await client.get(N, headers=_h(a), params={"staff_id": w.sara_staff})).json()
        assert [e["id"] for e in items] == [entry["id"]]
        items = (await client.get(N, headers=_h(a), params={"weekday": 2})).json()
        assert items == []
        # delete frees the slot; deleting again is 404
        assert (await client.delete(f"{N}/{break_id}", headers=_h(a))).status_code == 204
        assert (await client.delete(f"{N}/{break_id}", headers=_h(a))).status_code == 404
        assert (await client.get(f"{N}/{break_id}", headers=_h(a))).status_code == 404


async def test_clashes_are_refused_by_the_database(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "timetable", "parent_portal"):
        assert (await _post(client, _h(a), w)).status_code == 201  # sec A Mon p1 08:00 Sara
        # same section, overlapping time, different period number/teacher
        r = await _post(
            client,
            _h(a),
            w,
            period_no=2,
            start_time="08:20",
            end_time="09:00",
            staff_id=w.nadia_staff,
        )
        assert r.status_code == 409 and "section" in r.json()["detail"], r.text
        # same teacher, another section, overlapping time
        r = await _post(client, _h(a), w, section_id=w.sec_b, start_time="08:20", end_time="09:00")
        assert r.status_code == 409 and "teacher" in r.json()["detail"], r.text
        # same period slot again, even at a free time with a free teacher
        r = await _post(
            client, _h(a), w, start_time="10:00", end_time="10:40", staff_id=w.nadia_staff
        )
        assert r.status_code == 409 and "period number" in r.json()["detail"], r.text
        # back-to-back is fine, and the same slot on another weekday is fine
        r = await _post(client, _h(a), w, period_no=2, start_time="08:40", end_time="09:20")
        assert r.status_code == 201, r.text
        monday_p2 = r.json()["id"]
        assert (await _post(client, _h(a), w, weekday=2)).status_code == 201
        # a break still occupies the section's time
        r = await _post(
            client,
            _h(a),
            w,
            period_no=3,
            start_time="08:10",
            end_time="08:30",
            subject_id=None,
            staff_id=None,
            is_break=True,
            label="Break",
        )
        assert r.status_code == 409, r.text
        # updating into a clash is refused and changes nothing
        r = await client.put(
            f"{N}/{monday_p2}",
            headers=_h(a),
            json=_body(w, period_no=2, start_time="08:30", end_time="09:10"),
        )
        assert r.status_code == 409, r.text
        kept = (await client.get(f"{N}/{monday_p2}", headers=_h(a))).json()
        assert kept["start_time"] == "08:40:00"


async def test_branch_scope_and_permissions(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "timetable", "parent_portal"):
        entry_id = (await _post(client, _h(a), w)).json()["id"]
        # branch-1 principal: branch 0 is invisible (404), branch 1 works
        assert (await _post(client, w.principal_far, w, period_no=5)).status_code == 404
        assert (await client.get(f"{N}/{entry_id}", headers=w.principal_far)).status_code == 404
        assert (
            await client.get(f"{N}/section/{w.sec_a}", headers=w.principal_far)
        ).status_code == 404
        assert (await client.delete(f"{N}/{entry_id}", headers=w.principal_far)).status_code == 404
        assert (await client.get(N, headers=w.principal_far)).json() == []
        r = await _post(client, w.principal_far, w, section_id=w.far_sec, staff_id=w.far_staff)
        assert r.status_code == 201, r.text
        far_items = (await client.get(N, headers=w.principal_far)).json()
        assert {e["section_id"] for e in far_items} == {w.far_sec}
        # no timetable permission at all; a teacher may view but never manage
        assert (await client.get(N, headers=w.accountant)).status_code == 403
        assert (await _post(client, w.accountant, w, period_no=6)).status_code == 403
        assert (await client.get(N, headers=w.sara)).status_code == 200
        assert (await _post(client, w.sara, w, period_no=6)).status_code == 403
        assert (await client.delete(f"{N}/{entry_id}", headers=w.sara)).status_code == 403


async def test_teacher_my_week_and_today(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "timetable", "parent_portal"):
        today_wd = w.today.isoweekday()
        other_wd = today_wd % 7 + 1
        assert (await _post(client, _h(a), w, weekday=today_wd)).status_code == 201
        assert (await _post(client, _h(a), w, weekday=other_wd)).status_code == 201
        # Nadia's period is not Sara's
        assert (
            await _post(
                client,
                _h(a),
                w,
                section_id=w.sec_b,
                weekday=today_wd,
                start_time="09:00",
                end_time="09:40",
                staff_id=w.nadia_staff,
            )
        ).status_code == 201
        mine = (await client.get(f"{N}/me", headers=w.sara)).json()
        assert {e["weekday"] for e in mine} == {today_wd, other_wd}
        assert all(e["staff_id"] == w.sara_staff for e in mine)
        one_day = (await client.get(f"{N}/me", headers=w.sara, params={"weekday": other_wd})).json()
        assert len(one_day) == 1 and one_day[0]["weekday"] == other_wd
        today = (await client.get(f"{N}/me/today", headers=w.sara)).json()
        assert today["date"] == w.today.isoformat() and today["weekday"] == today_wd
        assert len(today["entries"]) == 1
        # unlinked teacher login and parents have no "my timetable"
        assert (await client.get(f"{N}/me", headers=w.unlinked_teacher)).status_code == 403
        assert (await client.get(f"{N}/me/today", headers=w.parent_a)).status_code == 403


async def test_parent_reads_only_linked_childs_section(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "timetable", "parent_portal"):
        assert (await _post(client, _h(a), w, room="Room 12")).status_code == 201
        assert (
            await _post(
                client,
                _h(a),
                w,
                period_no=2,
                start_time="08:40",
                end_time="09:00",
                subject_id=None,
                staff_id=None,
                is_break=True,
                label="Lunch",
            )
        ).status_code == 201
        assert (
            await _post(client, _h(a), w, section_id=w.sec_b, staff_id=w.nadia_staff)
        ).status_code == 201
        r = await client.get(f"/api/v1/parent/children/{w.child_a}/timetable", headers=w.parent_a)
        assert r.status_code == 200 and r.headers.get("cache-control") == "no-store"
        body = r.json()
        assert body["section_name"] == "A" and body["class_name"] == "Grade 5"
        assert [e["period_no"] for e in body["entries"]] == [1, 2]
        assert body["entries"][0]["teacher_name"] == "Sara"
        assert body["entries"][0]["subject_name"] == "Math"
        assert body["entries"][1]["is_break"] is True and body["entries"][1]["label"] == "Lunch"
        assert "staff_id" not in body["entries"][0]
        # section B's week is the other parent's, and cross-child reads are 404
        body_b = (
            await client.get(f"/api/v1/parent/children/{w.child_b}/timetable", headers=w.parent_b)
        ).json()
        assert body_b["section_name"] == "B" and len(body_b["entries"]) == 1
        r = await client.get(f"/api/v1/parent/children/{w.child_b}/timetable", headers=w.parent_a)
        assert r.status_code == 404
        assert (await _post(client, w.parent_a, w, period_no=7)).status_code == 403


async def test_cross_tenant_entry_is_invisible(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "timetable", "parent_portal"):
        entry_id = (await _post(client, _h(a), w)).json()["id"]
        # school B gets the module and the pilot flag too: still sees nothing of A
        async with owner_engine.begin() as conn:
            await set_context(conn, b.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                    " VALUES (:t, 'timetable', true) ON CONFLICT DO NOTHING"
                ),
                {"t": b.id},
            )
            await conn.execute(
                text(
                    "INSERT INTO feature_flag_tenants (tenant_id, flag_key)"
                    " VALUES (:t, 'timetable') ON CONFLICT DO NOTHING"
                ),
                {"t": b.id},
            )
        assert (await client.get(N, headers=_h(b))).json() == []
        assert (await client.get(f"{N}/{entry_id}", headers=_h(b))).status_code == 404
        assert (await _post(client, _h(b), w)).status_code == 404
