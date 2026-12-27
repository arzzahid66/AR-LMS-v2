"""M5 admin dashboard: one core summary, per-block module/permission/branch gating.

Numbers must match the screens that own them (attendance day view, fee month report,
defaulters, today's collection), so the KPI test cross-checks those endpoints too.
"""

import ast
from dataclasses import dataclass
from datetime import timedelta
from pathlib import Path
from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.core.rbac import grant_role
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _flags_on, _h, _one, _user
from tests.test_fees_api import TUITION, F, Fees, generate, pay, setup_fees

pytestmark = pytest.mark.anyio

D = "/api/v1/dashboard/summary"
TOTAL = TUITION  # one student's monthly challan, paisa (the annual head is not picked)


@dataclass(frozen=True)
class Dash:
    fees: Fees
    teacher: dict[str, str]  # class teacher of the first branch's section


async def _sql(owner: AsyncEngine, school: School, sql: str, **params: object) -> None:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(text(sql), params)


async def _setup(client: httpx.AsyncClient, owner: AsyncEngine, school: School) -> Dash:
    """Branch 0: 3 students (P, A, unmarked), 2 active + 1 inactive staff, the teacher.
    Branch 1: 1 student (L), 1 active staff. Fees: this month billed for all four,
    student 0 paid in full, student 1 part-paid and overdue, student 2's payment
    reversed; last month billed for branch 0 with student 2's challan voided."""
    f = await setup_fees(client, owner, school)
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'attendance', true)"
            ),
            {"t": school.id},
        )
        teacher_id = await _user(conn, "teacher")
        staff = await _one(
            conn,
            "INSERT INTO staff (user_id, branch_id, employee_no, name)"
            " VALUES (:u, :b, 'E-T', 'Nadia') RETURNING id",
            u=teacher_id,
            b=school.branch_ids[0],
        )
        await conn.execute(
            text("UPDATE sections SET class_teacher_id = :s WHERE id = :sec"),
            {"s": staff, "sec": f.mine.section},
        )
        for branch, no, status in (
            (0, "E-1", "active"),
            (0, "E-2", "inactive"),
            (1, "E-3", "active"),
        ):
            await conn.execute(
                text(
                    "INSERT INTO staff (branch_id, employee_no, name, status)"
                    " VALUES (:b, :no, 'Staff', :st)"
                ),
                {"b": school.branch_ids[branch], "no": no, "st": status},
            )
        marks = [
            (f.mine.enrollments[0], f.mine.section, "P"),
            (f.mine.enrollments[1], f.mine.section, "A"),
            (f.far.enrollments[0], f.far.section, "L"),
        ]
        for enrollment, section, status in marks:
            await conn.execute(
                text(
                    "INSERT INTO student_attendance"
                    " (enrollment_id, section_id, date, status, marked_by, marked_at)"
                    " VALUES (:e, :sec, :d, :st, :uid, now())"
                ),
                {
                    "e": enrollment,
                    "sec": section,
                    "d": f.today,
                    "st": status,
                    "uid": school.user_id,
                },
            )
    await generate(client, f)
    await generate(client, f, class_id=f.far_class)
    await pay(client, f, f.students[0], TOTAL)
    await pay(client, f, f.students[1], 100_000)
    reversed_payment = await pay(client, f, f.students[2], 50_000)
    r = await client.post(
        f"{F}/payments/{reversed_payment['id']}/reverse",
        headers=f.h,
        json={"reason": "wrong amount"},
    )
    assert r.status_code == 201, r.text
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(text("ALTER TABLE fee_challans DISABLE TRIGGER fee_challan_guard"))
        await conn.execute(
            text(
                "UPDATE fee_challans SET issue_date = :d, due_date = :d"
                " WHERE student_id = :s AND period = :p"
            ),
            {"d": f.today - timedelta(days=1), "s": f.students[1], "p": f.period},
        )
        await conn.execute(text("ALTER TABLE fee_challans ENABLE TRIGGER fee_challan_guard"))
    await generate(client, f, period=f.month(1))
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        void_id = await _one(
            conn,
            "SELECT id FROM fee_challans WHERE student_id = :s AND period = :p",
            s=f.students[2],
            p=f.month(1),
        )
    r = await client.post(
        f"{F}/challans/{void_id}/void", headers=f.h, json={"reason": "billed twice"}
    )
    assert r.status_code == 200, r.text
    return Dash(f, _h(school, teacher_id))


async def _summary(client: httpx.AsyncClient, headers: dict[str, str]) -> dict[str, Any]:
    r = await client.get(D, headers=headers)
    assert r.status_code == 200, r.text
    assert r.headers["cache-control"] == "no-store"
    return r.json()  # type: ignore[no-any-return]


async def test_summary_kpis_match_the_screens(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    dash = await _setup(client, owner_engine, a)
    f = dash.fees
    async with _flags_on(owner_engine, a, "admin_dashboard"):
        body = await _summary(client, f.h)
        assert body["today"] == f.today.isoformat()
        assert body["current_session"]["name"] == "2026-27"
        assert body["people"] == {"students_active": 4, "staff_active": 3}
        assert body["attendance_today"] == {
            "date": f.today.isoformat(),
            "enrolled": 4,
            "present": 1,
            "absent": 1,
            "late": 1,
            "leave": 0,
            "half_day": 0,
            "unmarked": 1,
            "sections_total": 2,
            "sections_marked": 2,
            "sections_unmarked": 0,
        }
        fees = body["fees"]
        assert fees == {
            "period": f.period,
            "billed_minor": 4 * TOTAL,
            "collected_minor": TOTAL + 100_000,
            "collected_today_minor": TOTAL + 100_000,  # the reversed 50_000 nets out
            # this month's balances + last month's two live challans (void excluded)
            "outstanding_minor": (4 * TOTAL - TOTAL - 100_000) + 2 * TOTAL,
            "overdue_minor": TOTAL - 100_000,
            "defaulters_count": 1,
        }
        # The same figures on the screens that own them.
        month = (
            await client.get(f"{F}/reports/month", headers=f.h, params={"period": f.period})
        ).json()
        assert month["total"]["billed_minor"] == fees["billed_minor"]
        assert month["total"]["collected_minor"] == fees["collected_minor"]
        defaulters = (await client.get(f"{F}/defaulters", headers=f.h)).json()
        assert defaulters["count"] == fees["defaulters_count"]
        assert defaulters["total_overdue_minor"] == fees["overdue_minor"]
        today = (await client.get(f"{F}/collections/today", headers=f.h)).json()
        assert today["total_minor"] == fees["collected_today_minor"]
        day = (await client.get("/api/v1/attendance/sections", headers=f.h)).json()
        assert sum(s["student_count"] for s in day["sections"]) == 4
        assert sum(s["counts"]["P"] for s in day["sections"]) == 1


async def test_flag_off_other_school_and_isolation(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    dash = await _setup(client, owner_engine, a)
    # Flag starts off (migration 0029): even the admin gets 403, and no token is 401.
    assert (await client.get(D, headers=dash.fees.h)).status_code == 403
    assert (await client.get(D, headers={"Host": a.host})).status_code == 401
    async with _flags_on(owner_engine, a, "admin_dashboard"):
        assert (await client.get(D, headers=dash.fees.h)).status_code == 200
        # Pilot is per school: b is still off.
        assert (await client.get(D, headers=_h(b))).status_code == 403
    # b piloted with modules on but no data: zeros, never a's numbers.
    await _sql(
        owner_engine,
        b,
        "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
        " VALUES (:t, 'attendance', true)",
        t=b.id,
    )
    await _sql(
        owner_engine, b, "UPDATE tenant_modules SET enabled = true WHERE module_key = 'fees'"
    )
    async with _flags_on(owner_engine, b, "admin_dashboard"):
        body = await _summary(client, _h(b))
        assert body["people"] == {"students_active": 0, "staff_active": 0}
        assert body["attendance_today"]["enrolled"] == 0
        assert body["attendance_today"]["sections_total"] == 0
        assert body["fees"]["billed_minor"] == 0
        assert body["fees"]["outstanding_minor"] == 0
        assert body["fees"]["defaulters_count"] == 0


async def test_branch_scope(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    await _setup(client, owner_engine, a)
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        branch0 = await _user(conn, "principal", a.branch_ids[0])
        branch1 = await _user(conn, "principal", a.branch_ids[1])
    async with _flags_on(owner_engine, a, "admin_dashboard"):
        body = await _summary(client, _h(a, branch0))
        assert body["people"] == {"students_active": 3, "staff_active": 2}
        att = body["attendance_today"]
        assert (att["enrolled"], att["present"], att["absent"], att["unmarked"]) == (3, 1, 1, 1)
        assert (att["sections_total"], att["sections_marked"]) == (1, 1)
        fees = body["fees"]
        assert fees["billed_minor"] == 3 * TOTAL
        assert fees["outstanding_minor"] == (3 * TOTAL - TOTAL - 100_000) + 2 * TOTAL
        assert fees["defaulters_count"] == 1

        body = await _summary(client, _h(a, branch1))
        assert body["people"] == {"students_active": 1, "staff_active": 1}
        att = body["attendance_today"]
        assert (att["enrolled"], att["late"], att["unmarked"]) == (1, 1, 0)
        fees = body["fees"]
        assert fees["billed_minor"] == TOTAL
        assert fees["outstanding_minor"] == TOTAL
        assert fees["collected_today_minor"] == 0
        assert fees["defaulters_count"] == 0


async def test_permission_shapes(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    dash = await _setup(client, owner_engine, a)
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        accountant = await _user(conn, "accountant")
        parent = await _user(conn, "parent")
    async with _flags_on(owner_engine, a, "admin_dashboard"):
        body = await _summary(client, _h(a, accountant))
        assert body["people"] == {"students_active": 4, "staff_active": None}
        assert body["attendance_today"] is None
        assert body["fees"]["billed_minor"] == 4 * TOTAL

        body = await _summary(client, dash.teacher)
        assert body["people"] == {"students_active": 4, "staff_active": None}
        att = body["attendance_today"]  # own class section only, like the day view
        assert (att["enrolled"], att["present"], att["absent"], att["sections_total"]) == (
            3,
            1,
            1,
            1,
        )
        assert body["fees"] is None

        assert (await client.get(D, headers=_h(a, parent))).status_code == 403


async def test_module_off_removes_only_its_block(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    dash = await _setup(client, owner_engine, a)
    async with _flags_on(owner_engine, a, "admin_dashboard"):
        for module, block in (
            ("fees", "fees"),
            ("attendance", "attendance_today"),
            ("students", "people"),
        ):
            await _sql(
                owner_engine,
                a,
                "UPDATE tenant_modules SET enabled = false WHERE module_key = :k",
                k=module,
            )
            body = await _summary(client, dash.fees.h)
            assert body[block] is None, module
            for other in ("people", "attendance_today", "fees"):
                if other != block:
                    assert body[other] is not None, (module, other)
            await _sql(
                owner_engine,
                a,
                "UPDATE tenant_modules SET enabled = true WHERE module_key = :k",
                k=module,
            )


async def test_no_current_session_still_loads(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    dash = await _setup(client, owner_engine, a)
    await _sql(owner_engine, a, "UPDATE academic_sessions SET is_current = false")
    async with _flags_on(owner_engine, a, "admin_dashboard"):
        body = await _summary(client, dash.fees.h)
        assert body["current_session"] is None
        assert body["attendance_today"] is None
        assert body["people"]["students_active"] == 4
        assert body["fees"]["billed_minor"] == 4 * TOTAL


async def test_mixed_branch_scopes_and_fees_only_shape(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """Each block follows its own permission's branches, even when they differ per block:
    students.view in branch 0 plus fees.view in branch 1 must not blend into either."""
    a, _ = two_schools
    await _setup(client, owner_engine, a)
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        for key, perm in (("dashstudents", "students.view"), ("dashfees", "fees.view")):
            role = await _one(
                conn, "INSERT INTO roles (key, name) VALUES (:k, :k) RETURNING id", k=key
            )
            await conn.execute(
                text("INSERT INTO role_permissions (role_id, permission_key) VALUES (:r, :p)"),
                {"r": role, "p": perm},
            )
        mixed = await _user(conn, "dashstudents", a.branch_ids[0])
        await grant_role(conn, mixed, "dashfees", a.branch_ids[1])
        fees_only = await _user(conn, "dashfees")
    async with _flags_on(owner_engine, a, "admin_dashboard"):
        body = await _summary(client, _h(a, mixed))
        assert body["people"] == {"students_active": 3, "staff_active": None}  # branch 0
        assert body["attendance_today"] is None
        assert body["fees"]["billed_minor"] == TOTAL  # branch 1 only
        assert body["fees"]["defaulters_count"] == 0  # the defaulter is in branch 0

        body = await _summary(client, _h(a, fees_only))
        assert body["people"] == {"students_active": None, "staff_active": None}
        assert body["attendance_today"] is None
        assert body["fees"]["billed_minor"] == 4 * TOTAL
        # Counts and money only: no name/phone/admission fields can appear.
        assert set(body) == {"today", "current_session", "people", "attendance_today", "fees"}
        assert set(body["fees"]) == {
            "period",
            "billed_minor",
            "collected_minor",
            "collected_today_minor",
            "outstanding_minor",
            "overdue_minor",
            "defaulters_count",
        }


def test_dashboard_imports_no_module() -> None:
    """The core-route exception (R5.1) holds only while app/dashboard.py imports core alone."""
    tree = ast.parse((Path(__file__).parents[1] / "app" / "dashboard.py").read_text("utf-8"))
    names: list[str] = []
    for node in ast.walk(tree):
        if isinstance(node, ast.ImportFrom) and node.module:
            names.append(node.module)
        elif isinstance(node, ast.Import):
            names.extend(a.name for a in node.names)
    assert not [n for n in names if n == "app.modules" or n.startswith("app.modules.")]
    assert {n for n in names if n.startswith("app.")} <= {
        "app.core.csvfile",
        "app.core.flags",
        "app.core.rbac",
        "app.core.schemas",
        "app.core.tenancy",
    }


async def test_flag_row_starts_off(
    owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    async with owner_engine.begin() as conn:
        await set_context(conn, None, TEST_USER_ID)
        stage = (
            await conn.execute(
                text("SELECT stage FROM feature_flags WHERE key = 'admin_dashboard'")
            )
        ).scalar_one()
        pilots = (
            await conn.execute(
                text("SELECT count(*) FROM feature_flag_tenants WHERE flag_key = 'admin_dashboard'")
            )
        ).scalar_one()
    assert stage == "off"
    assert pilots == 0
