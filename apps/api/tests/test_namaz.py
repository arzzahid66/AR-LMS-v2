"""Phase 2 namaz tracker: a parent's gentle prayer log for their child.

Parents log only their linked child (today + past 7 days, never
future); the summary is counts + a streak, never a ranking. Teachers
see an aggregate for their own section only, only when the office
switches that on (default off) and at least five families take part.
Prayer/status/day never reach the audit log.
"""

from dataclasses import dataclass
from datetime import date, timedelta
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.namaz.common import complete_days, compute_streak
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _flags_on, _h, _one, _user

pytestmark = pytest.mark.anyio

N = "/api/v1/namaz"
FLAGS = ("namaz_tracker", "parent_portal")
PRAYERS = ("fajr", "zuhr", "asr", "maghrib", "isha")


@dataclass
class World:
    school: School
    sec_a: str  # branch 0, class teacher Nadia
    sec_b: str  # branch 0, subject teacher Sara
    sec_c: str  # branch 0, four participating (suppressed aggregate)
    far_sec: str  # branch 1
    child_a1: str
    child_a2: str
    children_a: list[str]  # all six enrolled in A (a1, a2 + four more)
    children_c: list[str]  # four enrolled in C
    child_b: str
    nadia: dict[str, str]  # class teacher of A
    sara: dict[str, str]  # subject teacher in B
    bilal: dict[str, str]  # teacher of nothing
    parent_a1: dict[str, str]
    parent_b: dict[str, str]
    accountant: dict[str, str]  # no namaz permissions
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
                    " VALUES (:t, 'namaz', true) ON CONFLICT DO NOTHING"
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
        sec_c = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'C') RETURNING id", c=cls
        )
        far_sec = await _one(
            conn, "INSERT INTO sections (class_id, name) VALUES (:c, 'A') RETURNING id", c=far_cls
        )
        await conn.execute(
            text(
                "INSERT INTO teaching_assignments (staff_id, section_id, subject_id)"
                " VALUES (:st, :sec, :sub)"
            ),
            {"st": sara_staff, "sec": sec_b, "sub": math},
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

        child_a1 = await child(b0, sec_a, "A-1")
        child_a2 = await child(b0, sec_a, "A-2")
        children_a = [child_a1, child_a2] + [await child(b0, sec_a, f"A-{i}") for i in (3, 4, 5, 6)]
        children_c = [await child(b0, sec_c, f"C-{i}") for i in (1, 2, 3, 4)]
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
            sec_a=str(sec_a),
            sec_b=str(sec_b),
            sec_c=str(sec_c),
            far_sec=str(far_sec),
            child_a1=child_a1,
            child_a2=child_a2,
            children_a=children_a,
            children_c=children_c,
            child_b=child_b,
            nadia=_h(school, nadia_id),
            sara=_h(school, sara_id),
            bilal=_h(school, bilal_id),
            parent_a1=await parent(child_a1),
            parent_b=await parent(child_b),
            accountant=_h(school, accountant_id),
            principal_far=_h(school, principal_far_id),
            today=today,
        )


def _parent(child_id: str) -> str:
    return f"/api/v1/parent/children/{child_id}/namaz"


async def _clear_flag_tenants(owner: AsyncEngine, school: School) -> None:
    """_flags_on restores stages but leaves pilot rows; clear them between phases."""
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(text("DELETE FROM feature_flag_tenants"))


async def _seed(
    owner: AsyncEngine,
    w: World,
    child_id: str,
    day: date,
    entries: dict[str, str],
) -> None:
    async with owner.begin() as conn:
        await set_context(conn, w.school.id, TEST_USER_ID)
        for prayer, status in entries.items():
            await conn.execute(
                text(
                    "INSERT INTO namaz_logs (student_id, log_date, prayer, status,"
                    " recorded_by) VALUES (:s, :d, :p, :st, :by)"
                ),
                {"s": child_id, "d": day, "p": prayer, "st": status, "by": w.school.user_id},
            )


async def test_module_and_flag_gating(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a, module=False)
    admin = a.headers()
    # Module off: every route refuses, even with the flags on.
    async with _flags_on(owner_engine, a, *FLAGS):
        assert (await client.get(f"{N}/settings", headers=admin)).status_code == 403
        assert (await client.get(_parent(w.child_a1), headers=w.parent_a1)).status_code == 403
    await _clear_flag_tenants(owner_engine, a)
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'namaz', true)"
            ),
            {"t": a.id},
        )
    # Module on, flags off (seeded off): still refused.
    assert (await client.get(f"{N}/settings", headers=admin)).status_code == 403
    assert (await client.get(_parent(w.child_a1), headers=w.parent_a1)).status_code == 403
    async with _flags_on(owner_engine, a, "namaz_tracker"):
        assert (await client.get(f"{N}/settings", headers=admin)).status_code == 200
        # Parent route additionally needs parent_portal.
        assert (await client.get(_parent(w.child_a1), headers=w.parent_a1)).status_code == 403
    await _clear_flag_tenants(owner_engine, a)
    async with _flags_on(owner_engine, a, *FLAGS):
        resp = await client.get(_parent(w.child_a1), headers=w.parent_a1)
        assert resp.status_code == 200
        assert resp.headers["cache-control"] == "no-store"
        assert len(resp.json()["days"]) == 7


async def test_parent_log_summary_and_streak(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    today = w.today
    # Three complete days before today (all prayed), seeded past the
    # backfill window's edge cases; today starts partial.
    for back in (1, 2, 3):
        await _seed(
            owner_engine,
            w,
            w.child_a1,
            today - timedelta(days=back),
            dict.fromkeys(PRAYERS, "prayed"),
        )
    async with _flags_on(owner_engine, a, *FLAGS):
        put = await client.put(
            f"{_parent(w.child_a1)}",
            headers=w.parent_a1,
            json={
                "log_date": str(today),
                "entries": [
                    {"prayer": "fajr", "status": "prayed"},
                    {"prayer": "zuhr", "status": "qaza"},
                ],
            },
        )
        assert put.status_code == 200, put.text
        assert [e["prayer"] for e in put.json()["entries"]] == ["fajr", "zuhr"]

        summary = (await client.get(f"{_parent(w.child_a1)}/summary", headers=w.parent_a1)).json()
        week_start = date.fromisoformat(summary["week_start"])
        seeded = [(today - timedelta(days=b), "prayed") for b in (1, 2, 3) for _ in PRAYERS]
        seeded += [(today, "prayed"), (today, "qaza")]
        in_week = [s for d, s in seeded if week_start <= d <= today]
        assert summary["prayed_this_week"] == in_week.count("prayed")
        assert summary["qaza_this_week"] == in_week.count("qaza")
        assert summary["days_logged_this_week"] == len({d for d, _ in seeded if d >= week_start})
        # Today incomplete: streak counts the three complete days, unbroken.
        assert summary["current_streak_days"] == 3

        # Completing today (qaza counts) extends the streak.
        put = await client.put(
            f"{_parent(w.child_a1)}",
            headers=w.parent_a1,
            json={
                "log_date": str(today),
                "entries": [{"prayer": p, "status": "qaza"} for p in ("asr", "maghrib", "isha")],
            },
        )
        assert put.status_code == 200
        summary = (await client.get(f"{_parent(w.child_a1)}/summary", headers=w.parent_a1)).json()
        assert summary["current_streak_days"] == 4

        # Date window: future and older than 7 days refused, edge allowed.
        future = await client.put(
            f"{_parent(w.child_a1)}",
            headers=w.parent_a1,
            json={
                "log_date": str(today + timedelta(days=1)),
                "entries": [{"prayer": "fajr", "status": "prayed"}],
            },
        )
        assert future.status_code == 422
        old = await client.put(
            f"{_parent(w.child_a1)}",
            headers=w.parent_a1,
            json={
                "log_date": str(today - timedelta(days=8)),
                "entries": [{"prayer": "fajr", "status": "prayed"}],
            },
        )
        assert old.status_code == 422
        edge = await client.put(
            f"{_parent(w.child_a1)}",
            headers=w.parent_a1,
            json={
                "log_date": str(today - timedelta(days=7)),
                "entries": [{"prayer": "fajr", "status": "missed"}],
            },
        )
        assert edge.status_code == 200
        # Duplicate prayer / unknown status are validation errors.
        dup = await client.put(
            f"{_parent(w.child_a1)}",
            headers=w.parent_a1,
            json={
                "log_date": str(today),
                "entries": [
                    {"prayer": "fajr", "status": "prayed"},
                    {"prayer": "fajr", "status": "missed"},
                ],
            },
        )
        assert dup.status_code == 422
        bad = await client.put(
            f"{_parent(w.child_a1)}",
            headers=w.parent_a1,
            json={"log_date": str(today), "entries": [{"prayer": "fajr", "status": "late"}]},
        )
        assert bad.status_code == 422

        # Week + month views.
        week = (await client.get(_parent(w.child_a1), headers=w.parent_a1)).json()
        assert week["period"] == "week" and len(week["days"]) == 7
        today_row = next(d for d in week["days"] if d["date"] == str(today))
        assert len(today_row["entries"]) == 5
        month = (
            await client.get(_parent(w.child_a1), headers=w.parent_a1, params={"period": "month"})
        ).json()
        assert month["start_date"] == str(today.replace(day=1))
        assert 28 <= len(month["days"]) <= 31
        future_anchor = await client.get(
            _parent(w.child_a1),
            headers=w.parent_a1,
            params={"anchor": str(today + timedelta(days=1))},
        )
        assert future_anchor.status_code == 422

        # Clear: soft, idempotent, scrubs the entry; re-logging revives it.
        cleared = await client.post(
            f"{_parent(w.child_a1)}/clear",
            headers=w.parent_a1,
            json={"log_date": str(today), "prayers": ["fajr"]},
        )
        assert cleared.status_code == 200
        assert "fajr" not in [e["prayer"] for e in cleared.json()["entries"]]
        again = await client.post(
            f"{_parent(w.child_a1)}/clear",
            headers=w.parent_a1,
            json={"log_date": str(today), "prayers": ["fajr"]},
        )
        assert again.status_code == 200
        relog = await client.put(
            f"{_parent(w.child_a1)}",
            headers=w.parent_a1,
            json={"log_date": str(today), "entries": [{"prayer": "fajr", "status": "prayed"}]},
        )
        assert relog.status_code == 200
        assert relog.json()["entries"][0] == {"prayer": "fajr", "status": "prayed"}
        # Clearing an old day is allowed (removing sensitive data).
        await _seed(owner_engine, w, w.child_a1, today - timedelta(days=30), {"fajr": "missed"})
        old_clear = await client.post(
            f"{_parent(w.child_a1)}/clear",
            headers=w.parent_a1,
            json={"log_date": str(today - timedelta(days=30)), "prayers": ["fajr"]},
        )
        assert old_clear.status_code == 200
        assert old_clear.json()["entries"] == []

        # Only the linked child: sibling 404, staff/accountant 403.
        assert (await client.get(_parent(w.child_b), headers=w.parent_a1)).status_code == 404
        put_other = await client.put(
            f"{_parent(w.child_b)}",
            headers=w.parent_a1,
            json={"log_date": str(today), "entries": [{"prayer": "fajr", "status": "prayed"}]},
        )
        assert put_other.status_code == 404
        assert (await client.get(_parent(w.child_a1), headers=a.headers())).status_code == 403
        assert (await client.get(_parent(w.child_a1), headers=w.accountant)).status_code == 403


async def test_settings_and_teacher_summary(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    admin = a.headers()
    await _seed(owner_engine, w, w.child_a1, w.today, {"fajr": "prayed", "zuhr": "prayed"})
    await _seed(
        owner_engine, w, w.child_a2, w.today, {"fajr": "prayed", "zuhr": "missed", "asr": "qaza"}
    )
    await _seed(owner_engine, w, w.children_a[2], w.today, {"fajr": "prayed"})
    await _seed(owner_engine, w, w.children_a[3], w.today, {"fajr": "prayed"})
    # Fifth participating family (a missed mark still counts as taking
    # part); children_a[5] is enrolled but silent.
    await _seed(owner_engine, w, w.children_a[4], w.today, {"fajr": "missed"})
    for child_c in w.children_c:
        await _seed(owner_engine, w, child_c, w.today, {"fajr": "prayed"})
    await _seed(owner_engine, w, w.child_b, w.today, {"fajr": "prayed"})
    async with _flags_on(owner_engine, a, *FLAGS):
        # Default off; teacher may read the switch, only office changes it.
        assert (await client.get(f"{N}/settings", headers=admin)).json() == {
            "teacher_summary_enabled": False
        }
        assert (await client.get(f"{N}/settings", headers=w.nadia)).status_code == 200
        assert (await client.get(f"{N}/settings", headers=w.accountant)).status_code == 403
        put = await client.put(
            f"{N}/settings", headers=w.nadia, json={"teacher_summary_enabled": True}
        )
        assert put.status_code == 403
        # Branch-scoped principal cannot flip a whole-school switch.
        put = await client.put(
            f"{N}/settings", headers=w.principal_far, json={"teacher_summary_enabled": True}
        )
        assert put.status_code == 403
        # Summary refused while disabled, for teacher and office alike.
        assert (await client.get(f"{N}/class-summary", headers=w.nadia)).status_code == 403
        assert (await client.get(f"{N}/class-summary", headers=admin)).status_code == 403

        put = await client.put(
            f"{N}/settings", headers=admin, json={"teacher_summary_enabled": True}
        )
        assert put.status_code == 200 and put.json()["teacher_summary_enabled"] is True

        # Class teacher: own section aggregate only, no student rows.
        resp = await client.get(f"{N}/class-summary", headers=w.nadia)
        assert resp.status_code == 200, resp.text
        sections = resp.json()["sections"]
        assert len(sections) == 1
        sec = sections[0]
        assert sec["section_id"] == w.sec_a
        assert sec["suppressed"] is False
        assert sec["enrolled_students"] == 6
        assert sec["students_participating"] == 5
        assert sec["total_prayed_this_week"] == 5
        assert sec["average_prayed_per_participating_student"] == 1.0
        assert w.child_a1 not in resp.text and w.child_a2 not in resp.text

        # Small cohorts are suppressed whole (S1): one participating
        # family in B and four in C show no numbers at all, so a total
        # can never be one child's exact count.
        sara = (await client.get(f"{N}/class-summary", headers=w.sara)).json()["sections"]
        assert [s["section_id"] for s in sara] == [w.sec_b]
        for small in (
            sara[0],
            (
                await client.get(
                    f"{N}/class-summary", headers=admin, params={"section_id": w.sec_c}
                )
            ).json()["sections"][0],
        ):
            assert small["suppressed"] is True
            assert small["enrolled_students"] is None
            assert small["students_participating"] is None
            assert small["total_prayed_this_week"] is None
            assert small["average_prayed_per_participating_student"] is None
        bilal = (await client.get(f"{N}/class-summary", headers=w.bilal)).json()["sections"]
        assert bilal == []
        # Another teacher's section is 404; accountant has no view at all.
        other = await client.get(
            f"{N}/class-summary", headers=w.nadia, params={"section_id": w.sec_b}
        )
        assert other.status_code == 404
        assert (await client.get(f"{N}/class-summary", headers=w.accountant)).status_code == 403
        # Office (manage) may ask for any in-scope section; branch scope binds.
        office = await client.get(
            f"{N}/class-summary", headers=admin, params={"section_id": w.sec_b}
        )
        assert office.status_code == 200
        far = await client.get(
            f"{N}/class-summary", headers=w.principal_far, params={"section_id": w.sec_a}
        )
        assert far.status_code == 404
        own_far = await client.get(
            f"{N}/class-summary", headers=w.principal_far, params={"section_id": w.far_sec}
        )
        assert own_far.status_code == 200
        assert own_far.json()["sections"][0]["suppressed"] is True
        assert own_far.json()["sections"][0]["enrolled_students"] is None

        # Switching off refuses again at once.
        await client.put(f"{N}/settings", headers=admin, json={"teacher_summary_enabled": False})
        assert (await client.get(f"{N}/class-summary", headers=w.nadia)).status_code == 403


async def test_cross_tenant_is_404(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    wa = await _world(owner_engine, a)
    wb = await _world(owner_engine, b)
    async with _flags_on(owner_engine, a, *FLAGS), _flags_on(owner_engine, b, *FLAGS):
        # School A's parent naming school B's child: 404, read and write.
        assert (await client.get(_parent(wb.child_a1), headers=wa.parent_a1)).status_code == 404
        put = await client.put(
            f"{_parent(wb.child_a1)}",
            headers=wa.parent_a1,
            json={"log_date": str(wa.today), "entries": [{"prayer": "fajr", "status": "prayed"}]},
        )
        assert put.status_code == 404
        # Settings are per school: enabling A leaves B off.
        await client.put(
            f"{N}/settings", headers=a.headers(), json={"teacher_summary_enabled": True}
        )
        assert (await client.get(f"{N}/settings", headers=b.headers())).json() == {
            "teacher_summary_enabled": False
        }
        # School A's office naming school B's section: 404.
        resp = await client.get(
            f"{N}/class-summary", headers=a.headers(), params={"section_id": wb.sec_a}
        )
        assert resp.status_code == 404


async def test_audit_redaction_and_grants(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, *FLAGS):
        put = await client.put(
            f"{_parent(w.child_a1)}",
            headers=w.parent_a1,
            json={"log_date": str(w.today), "entries": [{"prayer": "isha", "status": "missed"}]},
        )
        assert put.status_code == 200
        # Re-marking the same status is a no-op: still 200, no new row.
        noop = await client.put(
            _parent(w.child_a1),
            headers=w.parent_a1,
            json={"log_date": str(w.today), "entries": [{"prayer": "isha", "status": "missed"}]},
        )
        assert noop.status_code == 200
        cleared = await client.post(
            f"{_parent(w.child_a1)}/clear",
            headers=w.parent_a1,
            json={"log_date": str(w.today), "prayers": ["isha"]},
        )
        assert cleared.status_code == 200
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        rows = (
            await conn.execute(
                text(
                    "SELECT action, before::text AS before, after::text AS after"
                    " FROM audit_log WHERE table_name = 'namaz_logs' ORDER BY at, action"
                )
            )
        ).all()
        assert [r.action for r in rows] == ["INSERT", "UPDATE"]
        for r in rows:
            for payload in (r.before or "", r.after or ""):
                assert "isha" not in payload
                assert "missed" not in payload
                # log_date key redacted (created_at legitimately holds a date)
                assert '"log_date"' not in payload
                assert '"prayer"' not in payload and '"status"' not in payload
        tombstone = (
            await conn.execute(
                text("SELECT status, cleared_at FROM namaz_logs WHERE student_id = :s"),
                {"s": w.child_a1},
            )
        ).one()
        assert tombstone.status is None and tombstone.cleared_at is not None
    # The app role cannot delete logs or move an entry to another prayer.
    for sql in (
        "DELETE FROM namaz_logs",
        "UPDATE namaz_logs SET prayer = 'fajr'",
        "DELETE FROM namaz_settings",
    ):
        with pytest.raises(DBAPIError, match="permission denied"):
            async with app_engine.begin() as conn:
                await set_context(conn, a.id, TEST_USER_ID)
                await conn.execute(text(sql))


async def test_write_and_summary_rate_limits(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S2: 30 writes/min and 60 summary reads/min per (tenant, user)."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    admin = a.headers()
    async with _flags_on(owner_engine, a, *FLAGS):
        # Parent writes: the 31st in a minute is a plain 429. The
        # repeats are no-ops, so they also write no audit rows.
        body = {"log_date": str(w.today), "entries": [{"prayer": "fajr", "status": "prayed"}]}
        for _ in range(30):
            resp = await client.put(_parent(w.child_a1), headers=w.parent_a1, json=body)
            assert resp.status_code == 200, resp.text
        resp = await client.put(_parent(w.child_a1), headers=w.parent_a1, json=body)
        assert resp.status_code == 429
        assert resp.json()["detail"] == "too many changes; please wait a minute"
        assert int(resp.headers["retry-after"]) >= 1
        # Clear shares the same write bucket.
        resp = await client.post(
            f"{_parent(w.child_a1)}/clear",
            headers=w.parent_a1,
            json={"log_date": str(w.today), "prayers": ["fajr"]},
        )
        assert resp.status_code == 429
        # Settings writes are capped the same way (own login, own bucket).
        for _ in range(30):
            resp = await client.put(
                f"{N}/settings", headers=admin, json={"teacher_summary_enabled": True}
            )
            assert resp.status_code == 200, resp.text
        resp = await client.put(
            f"{N}/settings", headers=admin, json={"teacher_summary_enabled": False}
        )
        assert resp.status_code == 429
        # Class-summary polling: looser cap, still a plain 429 past it.
        for _ in range(60):
            resp = await client.get(f"{N}/class-summary", headers=w.nadia)
            assert resp.status_code == 200, resp.text
        resp = await client.get(f"{N}/class-summary", headers=w.nadia)
        assert resp.status_code == 429
        assert resp.json()["detail"] == "too many requests; please wait a minute"
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        audits = await _one(conn, "SELECT count(*) FROM audit_log WHERE table_name = 'namaz_logs'")
        assert audits == 1  # one real insert; 29 no-ops + refused writes: none
        settings_audits = await _one(
            conn, "SELECT count(*) FROM audit_log WHERE table_name = 'namaz_settings'"
        )
        assert settings_audits == 1  # first save only; repeats were no-ops


async def test_streak_math() -> None:
    today = date(2026, 12, 28)  # a Monday
    full = dict.fromkeys(PRAYERS, "prayed")
    rows = [(today - timedelta(days=b), p, s) for b in (1, 2, 4) for p, s in full.items()]
    # A missed prayer breaks completeness; qaza does not.
    rows += [(today, p, "qaza" if p == "fajr" else "prayed") for p in PRAYERS]
    rows += [(today - timedelta(days=3), p, "missed" if p == "fajr" else "prayed") for p in PRAYERS]
    complete = complete_days(rows)
    assert complete == {
        today,
        today - timedelta(days=1),
        today - timedelta(days=2),
        today - timedelta(days=4),
    }
    assert compute_streak(complete, today) == 3
    # Unfinished today: yesterday's streak stands.
    assert compute_streak(complete - {today}, today) == 2
    # Neither today nor yesterday complete: no streak, no shaming number.
    assert compute_streak({today - timedelta(days=4)}, today) == 0
    assert compute_streak(set(), today) == 0
