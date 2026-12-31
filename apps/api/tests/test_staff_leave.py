"""Staff leave requests (handoff m3-staff-leave): a staff member asks, the office decides."""

from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _flags_on, _h, _one, _user

pytestmark = pytest.mark.anyio

A = "/api/v1/attendance/staff"
MY = f"{A}/my-leave-requests"
OFFICE = f"{A}/leave-requests"


@dataclass(frozen=True)
class Person:
    h: dict[str, str]  # their login
    staff_id: str


@dataclass(frozen=True)
class Setup:
    school: School
    today: date
    admin: dict[str, str]  # school admin, no staff record
    teacher: Person  # main branch; no staff.view/manage
    accountant: Person  # main branch; no attendance.view either
    principal: Person  # main branch; decides, but never their own
    far: Person  # second branch
    main: str
    far_branch: str


async def _person(
    conn: Any, school: School, role: str, branch: UUID, no: str, name: str, **extra: object
) -> Person:
    uid = await _user(conn, role)
    staff_id = await _one(
        conn,
        "INSERT INTO staff (user_id, branch_id, employee_no, name, designation, status, joined_on)"
        " VALUES (:u, :b, :no, :n, 'Teacher', :st, :j) RETURNING id",
        u=uid,
        b=branch,
        no=no,
        n=name,
        st=extra.get("status", "active"),
        j=extra.get("joined_on"),
    )
    return Person(_h(school, uid), str(staff_id))


async def _setup(owner: AsyncEngine, school: School) -> Setup:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'attendance', true)"
            ),
            {"t": school.id},
        )
        today: date = await _one(
            conn,
            "SELECT (now() AT TIME ZONE timezone)::date FROM tenants WHERE id = :t",
            t=school.id,
        )
        await conn.execute(
            text("UPDATE academic_sessions SET starts_on = :s, ends_on = :e WHERE is_current"),
            {"s": today - timedelta(days=60), "e": today + timedelta(days=60)},
        )
        main, far_branch = school.branch_ids
        return Setup(
            school=school,
            today=today,
            admin=_h(school),
            teacher=await _person(conn, school, "teacher", main, "E1", "Nadia"),
            accountant=await _person(conn, school, "accountant", main, "E2", "Bilal"),
            principal=await _person(conn, school, "principal", main, "E3", "Principal"),
            far=await _person(conn, school, "teacher", far_branch, "E4", "Farah"),
            main=str(main),
            far_branch=str(far_branch),
        )


async def _ask(
    client: httpx.AsyncClient,
    s: Setup,
    person: Person,
    first: int = 1,
    last: int | None = None,
    reason: str = "family work",
) -> httpx.Response:
    return await client.post(
        MY,
        headers=person.h,
        json={
            "from_date": str(s.today + timedelta(days=first)),
            "to_date": str(s.today + timedelta(days=first if last is None else last)),
            "reason": reason,
        },
    )


async def _asked(
    client: httpx.AsyncClient, s: Setup, person: Person, first: int = 1, last: int | None = None
) -> dict[str, Any]:
    r = await _ask(client, s, person, first, last)
    assert r.status_code == 201, r.text
    out: dict[str, Any] = r.json()
    return out


async def _mine(client: httpx.AsyncClient, person: Person) -> dict[str, Any]:
    r = await client.get(MY, headers=person.h)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    out: dict[str, Any] = r.json()
    return out


async def _list(client: httpx.AsyncClient, h: dict[str, str], **params: object) -> dict[str, Any]:
    r = await client.get(OFFICE, headers=h, params=params)  # type: ignore[arg-type]
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    out: dict[str, Any] = r.json()
    return out


async def _decide(
    client: httpx.AsyncClient,
    h: dict[str, str],
    request: dict[str, Any],
    decision: str = "approved",
    *,
    version: int | None = None,
    note: str | None = None,
) -> httpx.Response:
    return await client.put(
        f"{OFFICE}/{request['id']}/decision",
        headers=h,
        json={"decision": decision, "note": note, "version": version or request.get("version", 1)},
    )


async def _sheet_row(
    client: httpx.AsyncClient, s: Setup, staff_id: str, day: date, branch: str | None = None
) -> dict[str, Any]:
    r = await client.get(
        f"{A}/sheet",
        headers=s.admin,
        params={"branch_id": branch or s.main, "date": str(day)},
    )
    assert r.status_code == 200, r.text
    [row] = [x for x in r.json()["staff"] if x["staff_id"] == staff_id]
    return dict(row)


async def test_flag_off_refuses_and_sheet_is_unchanged(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    assert (await client.get(MY, headers=s.teacher.h)).status_code == 403
    assert (await _ask(client, s, s.teacher)).status_code == 403
    assert (await client.get(OFFICE, headers=s.admin)).status_code == 403
    fake = {"id": "00000000-0000-7000-8000-000000000001", "version": 1}
    assert (await _decide(client, s.admin, fake)).status_code == 403
    row = await _sheet_row(client, s, s.teacher.staff_id, s.today)
    assert row["status"] is None and row["leave"] is None


async def test_apply_approve_and_sheet_starts_on_leave(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    async with _flags_on(owner_engine, s.school, "staff_leave"):
        # any staff login may ask, even without attendance.view (accountant)
        made = await _asked(client, s, s.accountant, 0, 1)
        assert made["status"] == "pending" and made["days"] == 2 and made["can_withdraw"]
        mine = await _mine(client, s.accountant)
        assert mine["can_request"] and mine["total"] == 1
        assert mine["earliest"] == str(s.today - timedelta(days=3))
        assert mine["latest"] == str(s.today + timedelta(days=60))
        assert mine["max_days"] == 30

        # waiting shows as a hint only; nothing is marked
        row = await _sheet_row(client, s, s.accountant.staff_id, s.today)
        assert row["status"] is None and row["leave"] == "pending"

        office = await _list(client, s.principal.h)
        assert office["waiting"] == 1 and office["total"] == 1
        [seen] = office["items"]
        assert seen["name"] == "Bilal" and seen["employee_no"] == "E2"
        assert seen["can_decide"] and not seen["own_request"] and seen["version"] == 1

        decided = await _decide(client, s.principal.h, seen)
        assert decided.status_code == 200, decided.text
        assert decided.json()["status"] == "approved" and decided.json()["version"] == 2
        [mine_item] = (await _mine(client, s.accountant))["items"]
        assert mine_item["status"] == "approved" and mine_item["decided_at"] is not None
        assert (await _list(client, s.admin))["waiting"] == 0

        # approved: sheet pre-selects On Leave, but no mark exists until the office saves
        row = await _sheet_row(client, s, s.accountant.staff_id, s.today)
        assert row["status"] is None and row["leave"] == "approved"
        saved = await client.put(
            f"{A}/sheet",
            headers=s.admin,
            json={
                "branch_id": s.main,
                "date": str(s.today),
                "records": [{"staff_id": s.accountant.staff_id, "status": "LV", "version": None}],
            },
        )
        assert saved.status_code == 200, saved.text
        row = await _sheet_row(client, s, s.accountant.staff_id, s.today)
        assert row["status"] == "LV" and row["leave"] == "approved"
        month = await client.get(f"{A}/members/{s.accountant.staff_id}", headers=s.admin)
        assert month.status_code == 200, month.text
        assert month.json()["totals"]["LV"] == 1


async def test_reject_needs_note_and_decision_can_change(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    async with _flags_on(owner_engine, s.school, "staff_leave"):
        made = await _asked(client, s, s.teacher, 2, 3)
        assert (await _decide(client, s.admin, made, "rejected")).status_code == 422
        rejected = await _decide(client, s.admin, made, "rejected", note="exams that week")
        assert rejected.status_code == 200, rejected.text
        [mine_item] = (await _mine(client, s.teacher))["items"]
        assert mine_item["status"] == "rejected" and mine_item["note"] == "exams that week"
        assert not mine_item["can_withdraw"]

        # stale version: the second decider is told, nothing is overwritten
        assert (await _decide(client, s.principal.h, made)).status_code == 409
        changed = await _decide(client, s.principal.h, rejected.json())
        assert changed.status_code == 200 and changed.json()["status"] == "approved"
        assert changed.json()["note"] is None
        back = await _decide(client, s.admin, changed.json(), "rejected", note="still exams")
        assert back.status_code == 200 and back.json()["status"] == "rejected"


async def test_nobody_decides_their_own_request(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    async with _flags_on(owner_engine, s.school, "staff_leave"):
        made = await _asked(client, s, s.principal, 1)
        [seen] = (await _list(client, s.principal.h))["items"]
        assert seen["own_request"] and not seen["can_decide"]
        assert (await _decide(client, s.principal.h, made)).status_code == 403
        assert (
            await _decide(client, s.principal.h, made, "rejected", note="no")
        ).status_code == 403
        # a colleague (admin, no staff record of their own) can decide
        assert (await _decide(client, s.admin, made)).status_code == 200


async def test_withdraw_rules(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    async with _flags_on(owner_engine, s.school, "staff_leave"):
        waiting = await _asked(client, s, s.teacher, 5)
        for _ in range(2):  # safe to repeat
            r = await client.post(f"{MY}/{waiting['id']}/withdraw", headers=s.teacher.h)
            assert r.status_code == 200 and r.json()["status"] == "withdrawn"
        # someone else's request is not found under my list
        theirs = await _asked(client, s, s.accountant, 5)
        r = await client.post(f"{MY}/{theirs['id']}/withdraw", headers=s.teacher.h)
        assert r.status_code == 404

        # approved, starting today: still withdrawable (inclusive first day)
        today_leave = await _asked(client, s, s.teacher, 0)
        assert (await _decide(client, s.admin, today_leave)).status_code == 200
        r = await client.post(f"{MY}/{today_leave['id']}/withdraw", headers=s.teacher.h)
        assert r.status_code == 200 and r.json()["status"] == "withdrawn"

        # approved and already started yesterday: too late
        past = await _asked(client, s, s.teacher, -1)
        assert (await _decide(client, s.admin, past)).status_code == 200
        r = await client.post(f"{MY}/{past['id']}/withdraw", headers=s.teacher.h)
        assert r.status_code == 409


async def test_overlap_refused_until_rejected_or_withdrawn(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    async with _flags_on(owner_engine, s.school, "staff_leave"):
        made = await _asked(client, s, s.teacher, 3, 5)
        assert (await _ask(client, s, s.teacher, 5, 6)).status_code == 409  # touches last day
        assert (await _ask(client, s, s.teacher, 2, 3)).status_code == 409
        # another person, same days: fine
        assert (await _ask(client, s, s.accountant, 3, 5)).status_code == 201
        # approved still blocks
        assert (await _decide(client, s.admin, made)).status_code == 200
        assert (await _ask(client, s, s.teacher, 4)).status_code == 409
        # rejected frees the days
        [seen] = [i for i in (await _list(client, s.admin))["items"] if i["id"] == made["id"]]
        rejected = await _decide(client, s.admin, seen, "rejected", note="no")
        assert rejected.status_code == 200
        assert (await _ask(client, s, s.teacher, 4)).status_code == 201


async def test_date_window_and_limits(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    async with _flags_on(owner_engine, s.school, "staff_leave"):
        assert (await _ask(client, s, s.teacher, -4)).status_code == 422  # too far back
        assert (await _ask(client, s, s.teacher, -3)).status_code == 201  # sick earlier
        assert (await _ask(client, s, s.teacher, 60)).status_code == 201
        assert (await _ask(client, s, s.teacher, 61)).status_code == 422  # too far ahead
        assert (await _ask(client, s, s.teacher, 10, 9)).status_code == 422  # reversed
        assert (await _ask(client, s, s.teacher, 10, 40)).status_code == 422  # 31 days
        assert (await _ask(client, s, s.teacher, 10, 39)).status_code == 201  # 30 days
        assert (await _ask(client, s, s.accountant, 1, reason="no")).status_code == 422

        # at most 5 waiting per person
        for day in (1, 3, 5, 7, 9):
            assert (await _ask(client, s, s.accountant, day)).status_code == 201
        assert (await _ask(client, s, s.accountant, 11)).status_code == 409


async def test_first_decision_after_last_day_but_no_change_after(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    async with _flags_on(owner_engine, s.school, "staff_leave"):
        sick = await _asked(client, s, s.teacher, -1)  # yesterday, decided today
        decided = await _decide(client, s.admin, sick)
        assert decided.status_code == 200, decided.text
        change = await _decide(client, s.admin, decided.json(), "rejected", note="late no")
        assert change.status_code == 409


async def test_permissions_and_branch_scope(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    async with owner_engine.begin() as conn:
        await set_context(conn, s.school.id, TEST_USER_ID)
        main_principal = _h(s.school, await _user(conn, "principal", s.school.branch_ids[0]))
        role = (
            await conn.execute(
                text("INSERT INTO roles (key, name) VALUES ('looker', 'Looker') RETURNING id")
            )
        ).scalar_one()
        await conn.execute(
            text(
                "INSERT INTO role_permissions (role_id, permission_key) VALUES (:r, 'staff.view')"
            ),
            {"r": role},
        )
        looker = _h(s.school, await _user(conn, "looker"))
        no_record = _h(s.school, await _user(conn, "teacher"))
    async with _flags_on(owner_engine, s.school, "staff_leave"):
        mine = await _asked(client, s, s.teacher, 1)
        theirs = await _asked(client, s, s.far, 1)

        # teacher/accountant hold no staff.view: no office list, no deciding
        assert (await client.get(OFFICE, headers=s.teacher.h)).status_code == 403
        assert (await _decide(client, s.teacher.h, mine)).status_code == 403
        # a login with no staff record cannot ask
        assert (await client.get(MY, headers=no_record)).status_code == 403
        assert (
            await client.post(
                MY,
                headers=no_record,
                json={
                    "from_date": str(s.today),
                    "to_date": str(s.today),
                    "reason": "family work",
                },
            )
        ).status_code == 403
        # admin has no staff record either
        assert (await client.get(MY, headers=s.admin)).status_code == 403

        # branch-scoped principal: main branch only, far request is 404
        assert [i["id"] for i in (await _list(client, main_principal))["items"]] == [mine["id"]]
        assert (await _decide(client, main_principal, theirs)).status_code == 404
        # view-only: sees, cannot decide
        view = await _list(client, looker)
        assert view["total"] == 2 and not any(i["can_decide"] for i in view["items"])
        assert (await _decide(client, looker, mine)).status_code == 403
        # filter + waiting count whatever the filter
        assert (await _decide(client, s.admin, theirs)).status_code == 200
        only = await _list(client, s.admin, status="approved")
        assert ([i["id"] for i in only["items"]], only["total"], only["waiting"]) == (
            [theirs["id"]],
            1,
            1,
        )


async def test_cross_tenant_isolation(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a = await _setup(owner_engine, two_schools[0])
    b = await _setup(owner_engine, two_schools[1])
    async with _flags_on(owner_engine, a.school, "staff_leave"):
        made = await _asked(client, a, a.teacher, 1)
        # flag is pilot for A only: B is refused outright
        assert (await client.get(OFFICE, headers=b.admin)).status_code == 403
    async with _flags_on(owner_engine, b.school, "staff_leave"):
        assert (await _list(client, b.admin))["total"] == 0
        assert (await _decide(client, b.admin, made)).status_code == 404
        assert (await _mine(client, b.teacher))["total"] == 0


async def test_inactive_staff_read_only(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    async with _flags_on(owner_engine, s.school, "staff_leave"):
        made = await _asked(client, s, s.teacher, 1)
        async with owner_engine.begin() as conn:
            await set_context(conn, s.school.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE staff SET status = 'inactive' WHERE id = :id"),
                {"id": s.teacher.staff_id},
            )
        mine = await _mine(client, s.teacher)
        assert not mine["can_request"] and mine["earliest"] is None
        assert (await _ask(client, s, s.teacher, 3)).status_code == 409
        assert (
            await client.post(f"{MY}/{made['id']}/withdraw", headers=s.teacher.h)
        ).status_code == 409
        assert (await _list(client, s.admin))["waiting"] == 0
        assert (await _decide(client, s.admin, made)).status_code == 409


async def test_saved_mark_is_never_changed_by_a_decision(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    async with _flags_on(owner_engine, s.school, "staff_leave"):
        made = await _asked(client, s, s.teacher, 0)
        saved = await client.put(
            f"{A}/sheet",
            headers=s.admin,
            json={
                "branch_id": s.main,
                "date": str(s.today),
                "records": [
                    {
                        "staff_id": s.teacher.staff_id,
                        "status": "P",
                        "check_in": "08:00",
                        "version": None,
                    }
                ],
            },
        )
        assert saved.status_code == 200, saved.text
        assert (await _decide(client, s.admin, made)).status_code == 200
        row = await _sheet_row(client, s, s.teacher.staff_id, s.today)
        # the saved Present stands; leave=approved is the hint to correct it
        assert row["status"] == "P" and row["leave"] == "approved"


async def test_app_cannot_delete_or_rewrite_requests(
    client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    async with _flags_on(owner_engine, s.school, "staff_leave"):
        await _asked(client, s, s.teacher, 1)
    for sql in (
        "DELETE FROM staff_leave_requests",
        "UPDATE staff_leave_requests SET reason = 'changed'",
        "UPDATE staff_leave_requests SET to_date = to_date + 1",
    ):
        with pytest.raises(DBAPIError, match="permission denied"):
            async with app_engine.begin() as conn:
                await set_context(conn, s.school.id, TEST_USER_ID)
                await conn.execute(text(sql))


async def test_reason_and_note_never_reach_the_audit_log(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    async with _flags_on(owner_engine, s.school, "staff_leave"):
        made = await _asked(client, s, s.teacher, 1)
        r = await _decide(client, s.admin, made, "rejected", note="exams this week")
        assert r.status_code == 200, r.text
    async with owner_engine.begin() as conn:
        await set_context(conn, s.school.id, TEST_USER_ID)
        rows = (
            await conn.execute(
                text(
                    "SELECT before, after FROM audit_log"
                    " WHERE table_name = 'staff_leave_requests' ORDER BY id"
                )
            )
        ).all()
    assert [row.after["status"] for row in rows] == ["pending", "rejected"]
    for row in rows:
        for side in (row.before, row.after):
            if side is not None:
                assert "reason" not in side and "note" not in side
