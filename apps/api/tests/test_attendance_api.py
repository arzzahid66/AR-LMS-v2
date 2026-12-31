"""M3: student attendance (teacher marking, office view, monthly report), plus the module gate."""

import asyncio
from collections.abc import AsyncIterator
from contextlib import asynccontextmanager
from dataclasses import dataclass
from datetime import date, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core.rbac import grant_role
from app.core.tokens import create_access_token
from tests.conftest import TEST_USER_ID, School, set_context

pytestmark = pytest.mark.anyio

A = "/api/v1/attendance"


@dataclass(frozen=True)
class Room:
    section: str
    enrollments: list[str]


@dataclass(frozen=True)
class Setup:
    school: School
    today: date
    teacher: dict[str, str]  # class teacher of `mine` only
    teacher_id: UUID
    mine: Room
    other: Room  # same branch, no class teacher
    far: Room  # second branch


def _h(school: School, user_id: UUID | None = None) -> dict[str, str]:
    token, _ = create_access_token(user_id or school.user_id, school.id, 0)
    return {"Host": school.host, "Authorization": f"Bearer {token}"}


async def _one(conn: AsyncConnection, sql: str, **params: object) -> Any:
    return (await conn.execute(text(sql), params)).scalar_one()


async def _user(conn: AsyncConnection, role: str, branch: UUID | None = None) -> UUID:
    uid = uuid4()
    await conn.execute(
        text(
            "INSERT INTO users (id, username, password_hash) VALUES (:id, :u, '$argon2id$unused')"
        ),
        {"id": uid, "u": f"{role}-{uid.hex[:8]}"},
    )
    await grant_role(conn, uid, role, branch)
    return uid


async def _room(
    conn: AsyncConnection, branch: UUID, name: str, students: int, teacher: UUID | None = None
) -> Room:
    cls = await _one(
        conn,
        "INSERT INTO classes (branch_id, name) VALUES (:b, :n) RETURNING id",
        b=branch,
        n=name,
    )
    section = await _one(
        conn,
        "INSERT INTO sections (class_id, name, class_teacher_id) VALUES (:c, 'A', :t) RETURNING id",
        c=cls,
        t=teacher,
    )
    family = await _one(
        conn, "INSERT INTO families (family_no) VALUES (:n) RETURNING id", n=f"F-{name}"
    )
    enrollments = []
    for roll in range(1, students + 1):
        student = await _one(
            conn,
            "INSERT INTO students (branch_id, admission_no, family_id, first_name)"
            " VALUES (:b, :no, :f, 'Ali') RETURNING id",
            b=branch,
            no=f"{name}-{roll}",
            f=family,
        )
        enrollment = await _one(
            conn,
            "INSERT INTO enrollments (student_id, session_id, section_id, roll_no)"
            " SELECT :s, id, :sec, :r FROM academic_sessions WHERE is_current RETURNING id",
            s=student,
            sec=section,
            r=roll,
        )
        enrollments.append(str(enrollment))
    return Room(str(section), enrollments)


async def _setup(owner: AsyncEngine, school: School) -> Setup:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled) VALUES (:t, :k, true)"
            ),
            {"t": school.id, "k": "attendance"},
        )
        today: date = await _one(
            conn,
            "SELECT (now() AT TIME ZONE timezone)::date FROM tenants WHERE id = :t",
            t=school.id,
        )
        # keep the session around today, whenever the tests run
        await conn.execute(
            text("UPDATE academic_sessions SET starts_on = :s, ends_on = :e WHERE is_current"),
            {"s": today - timedelta(days=60), "e": today + timedelta(days=60)},
        )
        teacher_id = await _user(conn, "teacher")
        staff = await _one(
            conn,
            "INSERT INTO staff (user_id, branch_id, employee_no, name)"
            " VALUES (:u, :b, 'E1', 'Nadia') RETURNING id",
            u=teacher_id,
            b=school.branch_ids[0],
        )
        mine = await _room(conn, school.branch_ids[0], "G1", 3, staff)
        other = await _room(conn, school.branch_ids[0], "G2", 1)
        far = await _room(conn, school.branch_ids[1], "G3", 1)
    return Setup(school, today, _h(school, teacher_id), teacher_id, mine, other, far)


def _body(
    day: date,
    room: Room,
    *statuses: str,
    expected: tuple[str | None, ...] | None = None,
) -> dict[str, object]:
    """An online save: the marks, plus what the loaded sheet showed (unmarked by default)."""
    loaded = expected if expected is not None else (None,) * len(statuses)
    return {
        "date": day.isoformat(),
        "records": [
            {"enrollment_id": e, "status": s}
            for e, s in zip(room.enrollments, statuses, strict=True)
        ],
        "expected_records": [
            {"enrollment_id": e, "status": s} for e, s in zip(room.enrollments, loaded, strict=True)
        ],
    }


def _queued(
    day: date, room: Room, statuses: tuple[str, ...], base: tuple[str | None, ...]
) -> dict[str, object]:
    """A sheet saved from the offline queue: the marks, plus what the teacher saw."""
    body = _body(day, room, *statuses)
    del body["expected_records"]  # a queued sheet names its base the offline way
    body["base_records"] = [
        {"enrollment_id": e, "status": s} for e, s in zip(room.enrollments, base, strict=True)
    ]
    return body


@asynccontextmanager
async def _flags_on(owner: AsyncEngine, school: School, *keys: str) -> AsyncIterator[None]:
    """Pilot-stage flags on for this school only; stages restored afterwards."""
    async with owner.begin() as conn:
        await set_context(conn, None, TEST_USER_ID)
        rows = await conn.execute(
            text("SELECT key, stage FROM feature_flags WHERE key = ANY(:k)"), {"k": list(keys)}
        )
        before = {r.key: r.stage for r in rows}
        assert set(before) == set(keys)  # the flag rows come from migrations
        for key in keys:
            await conn.execute(
                text("UPDATE feature_flags SET stage = 'pilot' WHERE key = :k"), {"k": key}
            )
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        for key in keys:
            await conn.execute(
                text("INSERT INTO feature_flag_tenants (tenant_id, flag_key) VALUES (:t, :k)"),
                {"t": school.id, "k": key},
            )
    try:
        yield
    finally:
        async with owner.begin() as conn:
            await set_context(conn, None, TEST_USER_ID)
            for key, stage in before.items():
                await conn.execute(
                    text("UPDATE feature_flags SET stage = :s WHERE key = :k"),
                    {"s": stage, "k": key},
                )


async def _audit(owner: AsyncEngine, school: School) -> list[tuple[str, str | None, str, UUID]]:
    async with owner.begin() as conn:
        await set_context(conn, school.id)
        # row_id breaks same-timestamp ties: without it the row order (and so
        # equality against an earlier snapshot) is nondeterministic.
        rows = await conn.execute(
            text(
                "SELECT action, before ->> 'status', after ->> 'status', actor_user_id"
                " FROM audit_log WHERE table_name = 'student_attendance'"
                " ORDER BY at, action, row_id"
            )
        )
        return [(r[0], r[1], r[2], r[3]) for r in rows]


async def test_mark_resave_correct_and_report(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    url = f"{A}/sections/{s.mine.section}"

    day = (await client.get(f"{A}/sections", headers=s.teacher)).json()
    assert day["date"] == day["today"] == s.today.isoformat()
    [row] = day["sections"]  # only the teacher's own section
    assert row["section_id"] == s.mine.section and row["is_class_teacher"] and row["editable"]
    assert (row["student_count"], row["marked"], row["unmarked"]) == (3, False, 3)
    assert row["counts"] == {"P": 0, "A": 0, "L": 0, "LV": 0, "HD": 0}

    sheet = (await client.get(url, headers=s.teacher)).json()
    assert [x["roll_no"] for x in sheet["students"]] == [1, 2, 3]
    assert [x["status"] for x in sheet["students"]] == [None, None, None]
    assert not sheet["marked"] and sheet["editable"]

    body = _body(s.today, s.mine, "P", "A", "P")
    saved = await client.put(url, headers=s.teacher, json=body)
    assert saved.status_code == 200, saved.text
    assert [x["status"] for x in saved.json()["students"]] == ["P", "A", "P"]
    assert (await client.put(url, headers=s.teacher, json=body)).status_code == 200
    # the repeat wrote nothing: still three rows, three audit entries
    assert [x[0] for x in await _audit(owner_engine, s.school)] == ["INSERT"] * 3

    fixed = await client.put(
        url,
        headers=s.teacher,
        json=_body(s.today, s.mine, "P", "L", "P", expected=("P", "A", "P")),
    )
    assert fixed.status_code == 200, fixed.text
    log = await _audit(owner_engine, s.school)
    assert len(log) == 4 and log[-1] == ("UPDATE", "A", "L", s.teacher_id)

    [row] = (await client.get(f"{A}/sections", headers=s.teacher)).json()["sections"]
    assert (row["marked"], row["unmarked"]) == (True, 0)
    assert row["counts"] == {"P": 2, "A": 0, "L": 1, "LV": 0, "HD": 0}

    report = await client.get(f"{url}/report", headers=s.teacher)
    assert report.status_code == 200, report.text
    data = report.json()
    assert data["month"] == f"{s.today:%Y-%m}" and data["marked_dates"] == [s.today.isoformat()]
    second = data["students"][1]
    assert second["days"] == {s.today.isoformat(): "L"}
    assert second["totals"] == {"P": 0, "A": 0, "L": 1, "LV": 0, "HD": 0}

    # an unmarked student (other section) has no days and no absences
    blank = (
        await client.get(f"{A}/sections/{s.other.section}/report", headers=_h(s.school))
    ).json()
    assert blank["students"][0]["days"] == {} and blank["students"][0]["totals"]["A"] == 0
    assert blank["marked_dates"] == []
    bad = await client.get(f"{url}/report", headers=s.teacher, params={"month": "2026-13"})
    assert bad.status_code == 422
    later = f"{s.today + timedelta(days=40):%Y-%m}"
    future = await client.get(f"{url}/report", headers=s.teacher, params={"month": later})
    assert future.status_code == 422


async def test_sheet_must_match_enrolled_students(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    url = f"{A}/sections/{s.mine.section}"
    first, second, third = s.mine.enrollments
    for ids in (
        [first, second],  # one missing
        [first, second, third, third],  # duplicate
        [first, second, s.other.enrollments[0]],  # another section's student
        [first, second, str(uuid4())],  # unknown (same answer for another school's id)
        [first, second, third, s.far.enrollments[0]],  # extra
    ):
        records = [{"enrollment_id": e, "status": "P"} for e in ids]
        expected = [{"enrollment_id": e, "status": None} for e in ids]
        r = await client.put(
            url,
            headers=s.teacher,
            json={"date": s.today.isoformat(), "records": records, "expected_records": expected},
        )
        assert r.status_code == 422, (ids, r.text)
    bad = await client.put(url, headers=s.teacher, json=_body(s.today, s.mine, "P", "P", "X"))
    assert bad.status_code == 422
    assert await _audit(owner_engine, s.school) == []  # nothing was written

    # an inactive student leaves the sheet, but their past records stay in the report
    ok = await client.put(url, headers=s.teacher, json=_body(s.today, s.mine, "P", "P", "A"))
    assert ok.status_code == 200
    async with owner_engine.begin() as conn:
        await set_context(conn, s.school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "UPDATE students SET status = 'inactive' WHERE id IN"
                " (SELECT student_id FROM enrollments WHERE id = :e)"
            ),
            {"e": third},
        )
    sheet = (await client.get(url, headers=s.teacher)).json()
    assert [x["enrollment_id"] for x in sheet["students"]] == [first, second]
    report = (await client.get(f"{url}/report", headers=s.teacher)).json()
    assert [x["enrollment_id"] for x in report["students"]] == [first, second, third]


async def test_date_rules(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    url = f"{A}/sections/{s.mine.section}"
    office = _h(s.school)
    yesterday = s.today - timedelta(days=1)

    async def put(headers: dict[str, str], day: date) -> int:
        return (
            await client.put(url, headers=headers, json=_body(day, s.mine, "P", "P", "P"))
        ).status_code

    assert await put(office, s.today + timedelta(days=1)) == 422
    assert await put(s.teacher, s.today + timedelta(days=1)) == 422
    assert await put(s.teacher, yesterday) == 403
    assert await put(office, yesterday) == 200
    assert await put(office, s.today - timedelta(days=61)) == 422  # before the session

    # a teacher may look at a past day, not change it
    past = await client.get(url, headers=s.teacher, params={"date": yesterday.isoformat()})
    assert past.status_code == 200 and past.json()["marked"] and not past.json()["editable"]
    tomorrow = (s.today + timedelta(days=1)).isoformat()
    for path in (url, f"{A}/sections"):
        r = await client.get(path, headers=office, params={"date": tomorrow})
        assert r.status_code == 422

    # "today" follows the school's timezone, not the server's: these two never share a date
    seen = []
    for zone in ("Etc/GMT+12", "Pacific/Kiritimati"):
        async with owner_engine.begin() as conn:
            await set_context(conn, s.school.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE tenants SET timezone = :z WHERE id = :t"),
                {"z": zone, "t": s.school.id},
            )
        seen.append((await client.get(f"{A}/sections", headers=office)).json()["today"])
    assert seen[0] < seen[1]


async def test_who_may_see_and_mark(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    s = await _setup(owner_engine, a)
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        principal = _h(a, await _user(conn, "principal", a.branch_ids[0]))
        accountant = _h(a, await _user(conn, "accountant"))
        unlinked = _h(a, await _user(conn, "teacher"))

    async def ids(headers: dict[str, str]) -> set[str]:
        r = await client.get(f"{A}/sections", headers=headers)
        assert r.status_code == 200, r.text
        return {x["section_id"] for x in r.json()["sections"]}

    assert await ids(_h(a)) == {s.mine.section, s.other.section, s.far.section}
    assert await ids(principal) == {s.mine.section, s.other.section}  # own branch only
    assert await ids(s.teacher) == {s.mine.section}
    assert await ids(unlinked) == set()

    async def codes(headers: dict[str, str], room: Room) -> list[int]:
        url = f"{A}/sections/{room.section}"
        body = _body(s.today, room, *["P"] * len(room.enrollments))
        return [
            (await client.get(url, headers=headers)).status_code,
            (await client.put(url, headers=headers, json=body)).status_code,
            (await client.get(f"{url}/report", headers=headers)).status_code,
        ]

    assert await codes(s.teacher, s.other) == [404, 404, 404]
    assert await codes(s.teacher, s.far) == [404, 404, 404]
    assert await codes(unlinked, s.mine) == [404, 404, 404]
    assert await codes(principal, s.far) == [404, 404, 404]
    assert await codes(principal, s.other) == [200, 200, 200]
    assert await codes(accountant, s.mine) == [403, 403, 403]
    # school B's admin, with the module on, cannot reach school A's section by id
    async with owner_engine.begin() as conn:
        await set_context(conn, b.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled) VALUES (:t, :k, true)"
            ),
            {"t": b.id, "k": "attendance"},
        )
    assert await codes(_h(b), s.mine) == [404, 404, 404]

    # staff moved to another branch lose their old section, even with an all-branches role
    for branch, expected in ((a.branch_ids[1], set()), (a.branch_ids[0], {s.mine.section})):
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(text("UPDATE staff SET branch_id = :b"), {"b": branch})
        assert await ids(s.teacher) == expected

    # an inactive staff record is no longer a class teacher
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(text("UPDATE staff SET status = 'inactive'"))
    assert await ids(s.teacher) == set()


async def test_module_gate_and_students_off(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    off = await client.get(f"{A}/sections", headers=_h(b))  # no tenant_modules row: off
    assert off.status_code == 403 and off.json()["detail"] == "module not enabled"
    s = await _setup(owner_engine, a)
    url = f"{A}/sections/{s.mine.section}"

    async def switch(module: str, on: bool) -> None:
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE tenant_modules SET enabled = :on WHERE module_key = :k"),
                {"on": on, "k": module},
            )

    await switch("students", False)  # attendance reads the core tables itself
    ok = await client.put(url, headers=s.teacher, json=_body(s.today, s.mine, "P", "P", "P"))
    assert ok.status_code == 200, ok.text
    await switch("attendance", False)
    for r in (
        await client.get(f"{A}/sections", headers=s.teacher),
        await client.get(url, headers=s.teacher),
        await client.put(url, headers=s.teacher, json=_body(s.today, s.mine, "A", "A", "A")),
        await client.get(f"{url}/report", headers=s.teacher),
    ):
        assert r.status_code == 403
    assert len(await _audit(owner_engine, a)) == 3  # data kept, nothing changed


async def test_concurrent_saves_one_sheet_wins_the_rest_refuse(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    url = f"{A}/sections/{s.mine.section}"
    sheets = [("P", "P", "P"), ("A", "A", "A")] * 3
    results = await asyncio.gather(
        *(
            client.put(url, headers=s.teacher, json=_body(s.today, s.mine, *statuses))
            for statuses in sheets
        )
    )
    # One whole sheet wins; the sheets that agree with it repeat as a no-op, and the
    # conflicting ones are refused stale instead of overwriting it (loaded base: unmarked).
    assert sorted(r.status_code for r in results) == [200, 200, 200, 409, 409, 409]
    final = [x["status"] for x in (await client.get(url, headers=s.teacher)).json()["students"]]
    assert final in (["P", "P", "P"], ["A", "A", "A"])  # one whole sheet wins
    assert [x[0] for x in await _audit(owner_engine, s.school)].count("INSERT") == 3


async def test_mixed_roles_and_other_school_enrollment(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    s = await _setup(owner_engine, a)
    other_school = await _setup(owner_engine, b)
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await grant_role(conn, s.teacher_id, "principal", a.branch_ids[1])

    # office rights in the second branch do not widen the class-teacher limit in the first
    r = await client.get(f"{A}/sections", headers=s.teacher)
    assert {x["section_id"] for x in r.json()["sections"]} == {s.mine.section, s.far.section}
    yesterday = s.today - timedelta(days=1)
    for room, expected in ((s.mine, 403), (s.far, 200), (s.other, 404)):
        body = _body(yesterday, room, *["P"] * len(room.enrollments))
        r = await client.put(f"{A}/sections/{room.section}", headers=s.teacher, json=body)
        assert r.status_code == expected, r.text

    # a real enrollment id of another school is refused like an unknown one
    body = _body(s.today, s.mine, "P", "P", "P")
    body["records"][2]["enrollment_id"] = other_school.mine.enrollments[0]  # type: ignore[index]
    r = await client.put(f"{A}/sections/{s.mine.section}", headers=s.teacher, json=body)
    assert r.status_code == 422


async def _move(owner: AsyncEngine, school: School, enrollment: str, to: Room) -> None:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text("UPDATE enrollments SET section_id = :s WHERE id = :e"),
            {"s": to.section, "e": enrollment},
        )


async def test_marks_stay_with_their_section_after_a_move(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    office = _h(s.school)
    old, new = f"{A}/sections/{s.mine.section}", f"{A}/sections/{s.other.section}"
    yesterday = s.today - timedelta(days=1)
    moved, resident = s.mine.enrollments[2], s.other.enrollments[0]
    for day, statuses in ((yesterday, ("P", "P", "L")), (s.today, ("P", "P", "A"))):
        r = await client.put(old, headers=office, json=_body(day, s.mine, *statuses))
        assert r.status_code == 200, r.text
    await _move(owner_engine, s.school, moved, s.other)

    async def on(url: str, day: date) -> dict[str, str | None]:
        r = await client.get(url, headers=office, params={"date": day.isoformat()})
        return {x["enrollment_id"]: x["status"] for x in r.json()["students"]}

    assert await on(old, s.today) == dict(zip(s.mine.enrollments, ("P", "P", "A"), strict=True))
    assert await on(new, s.today) == {resident: None}  # already marked today by the old section
    assert (await on(old, yesterday))[moved] == "L"
    assert moved not in await on(new, yesterday)
    later = s.today - timedelta(days=2)  # nobody marked: they show where they are now
    assert moved in await on(new, later) and moved not in await on(old, later)

    # a sheet loaded before the move, or a hand-made request, cannot take the mark over
    def both(status: str) -> dict[str, object]:
        records = [{"enrollment_id": e, "status": status} for e in (resident, moved)]
        expected = [{"enrollment_id": e, "status": None} for e in (resident, moved)]
        return {"date": s.today.isoformat(), "records": records, "expected_records": expected}

    refused = await client.put(new, headers=office, json=both("P"))
    assert refused.status_code == 409, refused.text
    assert (await on(new, s.today))[resident] is None  # nothing was saved
    ok = await client.put(new, headers=office, json=_body(s.today, s.other, "P"))
    assert ok.status_code == 200, ok.text

    day = (await client.get(f"{A}/sections", headers=office)).json()["sections"]
    counts = {x["section_id"]: (x["student_count"], x["counts"]) for x in day}
    assert counts[s.mine.section][0] == 3 and counts[s.mine.section][1]["A"] == 1
    assert counts[s.other.section][0] == 1 and counts[s.other.section][1]["A"] == 0

    # the old section still corrects its own mark
    r = await client.put(
        old,
        headers=s.teacher,
        json=_body(s.today, s.mine, "P", "P", "LV", expected=("P", "P", "A")),
    )
    assert r.status_code == 200, r.text

    async def report(url: str) -> dict[str, dict[str, str]]:
        days: dict[str, dict[str, str]] = {}
        for month in sorted({f"{yesterday:%Y-%m}", f"{s.today:%Y-%m}"}):
            r = await client.get(f"{url}/report", headers=office, params={"month": month})
            for x in r.json()["students"]:
                days.setdefault(x["enrollment_id"], {}).update(x["days"])
        return days

    assert (await report(old))[moved] == {yesterday.isoformat(): "L", s.today.isoformat(): "LV"}
    assert (await report(new))[moved] == {}

    # from the next day on they are the new section's; here: a day only it has marked
    r = await client.put(
        new,
        headers=office,
        json={
            "date": later.isoformat(),
            "records": [{"enrollment_id": e, "status": "P"} for e in (resident, moved)],
            "expected_records": [{"enrollment_id": e, "status": None} for e in (resident, moved)],
        },
    )
    assert r.status_code == 200, r.text
    assert (await report(new))[moved] == {later.isoformat(): "P"}
    assert later.isoformat() not in (await report(old))[moved]


@pytest.mark.parametrize("winner", ["old", "new"])
async def test_transfer_during_a_save_is_refused_not_reported_as_saved(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
    winner: str,
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    moved, office = s.mine.enrollments[2], _h(s.school)
    if winner == "old":  # moved already; the old section's mark lands during the new one's save
        await _move(owner_engine, s.school, moved, s.other)
        holder, saver, ids = s.mine, s.other, [*s.other.enrollments, moved]
    else:  # moved and marked by the new section during the old one's save
        holder, saver, ids = s.other, s.mine, list(s.mine.enrollments)
    url = f"{A}/sections/{saver.section}"
    body = {
        "date": s.today.isoformat(),
        "records": [{"enrollment_id": e, "status": "A"} for e in ids],
        "expected_records": [{"enrollment_id": e, "status": None} for e in ids],
    }
    async with owner_engine.begin() as conn:
        await set_context(conn, s.school.id, TEST_USER_ID)
        await conn.execute(
            text("UPDATE enrollments SET section_id = :s WHERE id = :e"),
            {"s": s.other.section, "e": moved},
        )
        await conn.execute(
            text(
                "INSERT INTO student_attendance"
                " (enrollment_id, section_id, date, status, marked_by, marked_at)"
                " VALUES (:e, :s, :d, 'P', :u, now())"
            ),
            {"e": moved, "s": holder.section, "d": s.today, "u": s.school.user_id},
        )
        save = asyncio.create_task(client.put(url, headers=office, json=body))
        await asyncio.sleep(1)
        assert not save.done()  # waiting for this transaction
    refused = await save
    assert refused.status_code == 409, refused.text
    sheet = (await client.get(url, headers=office)).json()["students"]
    assert {x["status"] for x in sheet} == {None}  # nothing was saved


async def test_offline_base_records_save_conflict_and_repeat(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    url = f"{A}/sections/{s.mine.section}"
    # a parent login for the three children, so saves queue alerts we can watch
    async with owner_engine.begin() as conn:
        await set_context(conn, s.school.id, TEST_USER_ID)
        parent_id = await _user(conn, "parent")
        guardian = await _one(
            conn,
            "INSERT INTO guardians (family_id, user_id, first_name, relation)"
            " SELECT st.family_id, :u, 'Aslam', 'father' FROM enrollments e"
            " JOIN students st ON st.id = e.student_id WHERE e.id = :e RETURNING id",
            u=parent_id,
            e=s.mine.enrollments[0],
        )
        for e in s.mine.enrollments:
            await conn.execute(
                text(
                    "INSERT INTO student_guardians (student_id, guardian_id)"
                    " SELECT student_id, :g FROM enrollments WHERE id = :e"
                ),
                {"g": guardian, "e": e},
            )

    async def alerts() -> list[tuple[str, str, str]]:
        async with owner_engine.begin() as conn:
            await set_context(conn, s.school.id)
            rows = await conn.execute(
                text(
                    "SELECT student_id::text, status, state FROM attendance_alerts"
                    " ORDER BY student_id"
                )
            )
            return [(r[0], r[1], r[2]) for r in rows]

    async def statuses() -> list[str | None]:
        sheet = (await client.get(url, headers=s.teacher)).json()
        return [x["status"] for x in sheet["students"]]

    flags = ("attendance_offline", "attendance_alerts", "parent_portal")
    async with _flags_on(owner_engine, s.school, *flags):
        # base matches what is stored (unmarked): the queued sheet saves and queues alerts
        body = _queued(s.today, s.mine, ("P", "A", "P"), (None, None, None))
        saved = await client.put(url, headers=s.teacher, json=body)
        assert saved.status_code == 200, saved.text
        assert await statuses() == ["P", "A", "P"]
        assert sorted(x[1] for x in await alerts()) == ["A", "P", "P"]

        # the office then corrects one mark; a queued sheet based on the old one conflicts
        fixed = await client.put(
            url,
            headers=_h(s.school),
            json=_body(s.today, s.mine, "P", "L", "P", expected=("P", "A", "P")),
        )
        assert fixed.status_code == 200, fixed.text
        audit_before, alerts_before = await _audit(owner_engine, s.school), await alerts()
        stale = _queued(s.today, s.mine, ("A", "A", "A"), ("P", "A", "P"))
        refused = await client.put(url, headers=s.teacher, json=stale)
        assert refused.status_code == 409, refused.text
        assert refused.json()["detail"] == "the sheet changed since it was marked; reload the sheet"
        assert await statuses() == ["P", "L", "P"]  # nothing was written
        assert await _audit(owner_engine, s.school) == audit_before
        assert await alerts() == alerts_before  # and no alerts were queued

        # a repeat sync whose marks already stand is a no-op, stale base or not
        repeat = _queued(s.today, s.mine, ("P", "L", "P"), ("P", "A", "P"))
        again = await client.put(url, headers=s.teacher, json=repeat)
        assert again.status_code == 200, again.text
        assert await _audit(owner_engine, s.school) == audit_before
        assert await alerts() == alerts_before

        # base ids must be exactly the records' ids
        mismatch = _queued(s.today, s.mine, ("P", "L", "A"), ("P", "L", "P"))
        mismatch["base_records"] = mismatch["base_records"][:2]  # type: ignore[index]
        bad = await client.put(url, headers=s.teacher, json=mismatch)
        assert bad.status_code == 422, bad.text
        assert bad.json()["detail"] == "base_records must match records"
        mismatch = _queued(s.today, s.mine, ("P", "L", "A"), ("P", "L", "P"))
        mismatch["base_records"][2]["enrollment_id"] = str(uuid4())  # type: ignore[index]
        bad = await client.put(url, headers=s.teacher, json=mismatch)
        assert bad.status_code == 422, bad.text
        assert await statuses() == ["P", "L", "P"]
        assert await _audit(owner_engine, s.school) == audit_before


async def test_offline_base_records_flag_off(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    url = f"{A}/sections/{s.mine.section}"
    body = _queued(s.today, s.mine, ("P", "P", "P"), (None, None, None))
    refused = await client.put(url, headers=s.teacher, json=body)
    assert refused.status_code == 403, refused.text
    assert refused.json()["detail"] == "feature not enabled"
    assert await _audit(owner_engine, s.school) == []  # nothing was written
    # a normal online save needs no flag: it names its loaded base as expected_records
    ok = await client.put(url, headers=s.teacher, json=_body(s.today, s.mine, "P", "P", "P"))
    assert ok.status_code == 200, ok.text


async def test_online_stale_sheet_refused_and_repeat_refused(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    s = await _setup(owner_engine, two_schools[0])
    url = f"{A}/sections/{s.mine.section}"
    office = _h(s.school)
    # a parent login for the three children, so saves queue alerts we can watch
    async with owner_engine.begin() as conn:
        await set_context(conn, s.school.id, TEST_USER_ID)
        parent_id = await _user(conn, "parent")
        guardian = await _one(
            conn,
            "INSERT INTO guardians (family_id, user_id, first_name, relation)"
            " SELECT st.family_id, :u, 'Aslam', 'father' FROM enrollments e"
            " JOIN students st ON st.id = e.student_id WHERE e.id = :e RETURNING id",
            u=parent_id,
            e=s.mine.enrollments[0],
        )
        for e in s.mine.enrollments:
            await conn.execute(
                text(
                    "INSERT INTO student_guardians (student_id, guardian_id)"
                    " SELECT student_id, :g FROM enrollments WHERE id = :e"
                ),
                {"g": guardian, "e": e},
            )

    async def alerts() -> list[tuple[str, str]]:
        async with owner_engine.begin() as conn:
            await set_context(conn, s.school.id)
            rows = await conn.execute(
                text("SELECT status, state FROM attendance_alerts ORDER BY student_id")
            )
            return [(r[0], r[1]) for r in rows]

    async def statuses() -> list[str | None]:
        sheet = (await client.get(url, headers=s.teacher)).json()
        return [x["status"] for x in sheet["students"]]

    async with _flags_on(owner_engine, s.school, "attendance_alerts", "parent_portal"):
        # teacher loads and saves P A P; the office then corrects the second mark to L
        saved = await client.put(url, headers=s.teacher, json=_body(s.today, s.mine, "P", "A", "P"))
        assert saved.status_code == 200, saved.text
        fixed = await client.put(
            url,
            headers=office,
            json=_body(s.today, s.mine, "P", "L", "P", expected=("P", "A", "P")),
        )
        assert fixed.status_code == 200, fixed.text
        audit_before, alerts_before = await _audit(owner_engine, s.school), await alerts()

        # the teacher's page still shows P A P; they change only the third mark. The
        # untouched second row must not quietly go back from L to A: whole sheet refused.
        stale = _body(s.today, s.mine, "P", "A", "HD", expected=("P", "A", "P"))
        for _ in range(2):  # the repeat Save from the same stale page refuses too
            refused = await client.put(url, headers=s.teacher, json=stale)
            assert refused.status_code == 409, refused.text
            assert refused.json()["detail"] == "someone else changed this sheet; reload the sheet"
        assert await statuses() == ["P", "L", "P"]  # nothing was written, HD included
        assert await _audit(owner_engine, s.school) == audit_before
        assert await alerts() == alerts_before  # and no alerts were queued

        # after a reload the same change saves against the fresh loaded base
        fresh = _body(s.today, s.mine, "P", "L", "HD", expected=("P", "L", "P"))
        ok = await client.put(url, headers=s.teacher, json=fresh)
        assert ok.status_code == 200, ok.text
        assert await statuses() == ["P", "L", "HD"]
        # repeating that exact save is a no-op, not a refusal of itself
        assert (await client.put(url, headers=s.teacher, json=fresh)).status_code == 200

        # a blind save (a page cached from before the guard) is refused, nothing written
        blind = _body(s.today, s.mine, "A", "A", "A", expected=("P", "L", "HD"))
        del blind["expected_records"]
        refused = await client.put(url, headers=s.teacher, json=blind)
        assert refused.status_code == 422, refused.text
        assert refused.json()["detail"] == "expected_records is required; reload the sheet"
        assert await statuses() == ["P", "L", "HD"]

        # both bases, or a base naming other students, is refused before any write
        both = _body(s.today, s.mine, "A", "A", "A", expected=("P", "L", "HD"))
        both["base_records"] = both["expected_records"]
        assert (await client.put(url, headers=s.teacher, json=both)).status_code == 422
        mismatch = _body(s.today, s.mine, "A", "A", "A", expected=("P", "L", "HD"))
        mismatch["expected_records"] = mismatch["expected_records"][:2]  # type: ignore[index]
        bad = await client.put(url, headers=s.teacher, json=mismatch)
        assert bad.status_code == 422, bad.text
        assert bad.json()["detail"] == "expected_records must match records"
        assert await statuses() == ["P", "L", "HD"]

    # permission/scope/editable order is unchanged for a blind save: another section is
    # still 404 and a teacher's past day is still 403, never the missing-base 422
    blind = _body(s.today, s.other, "P")
    del blind["expected_records"]
    r = await client.put(f"{A}/sections/{s.other.section}", headers=s.teacher, json=blind)
    assert r.status_code == 404, r.text
    blind = _body(s.today - timedelta(days=1), s.mine, "P", "P", "P")
    del blind["expected_records"]
    r = await client.put(url, headers=s.teacher, json=blind)
    assert r.status_code == 403, r.text
