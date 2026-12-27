"""Admin dashboard summary (M5): today's school at a glance, counts and money only.

One core endpoint, because it aggregates the students, attendance and fees modules and
modules may not import each other (RULES R5.1); it reads their tables with aggregate SQL
and imports only app.core. Every block is null unless its module is enabled for the
school and the caller holds its view permission, and every number covers only the
branches where the caller holds that permission, so the dashboard never widens anyone's
view. Definitions match the screens that own the numbers: attendance counting as the
day view (current session, enrolled + active, a mark stays with its section, unmarked
is never absent), fee balances from allocations with void challans excluded (R4.3),
overdue/defaulters as the defaulters list, collected today net of reversals by the
school-local received date. Read-only: nothing here writes.
"""

from datetime import date
from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel
from sqlalchemy import text

from app.core.csvfile import NO_STORE
from app.core.flags import require_flag
from app.core.rbac import DENIED, Access, load_access
from app.core.schemas import TENANT_ERRORS, UNAUTHORIZED, ApiError
from app.core.tenancy import CurrentTenantDB

FLAG = "admin_dashboard"
# Holding any one of these (in any branch) opens the dashboard; each block then checks
# its own permission. Parent/student logins hold none of them.
BLOCK_PERMISSIONS = ("students.view", "staff.view", "attendance.view", "fees.view")


async def _no_store(response: Response) -> None:
    response.headers.update(NO_STORE)


async def dashboard_access(db: CurrentTenantDB) -> Access:
    if db.user_id is None:  # unreachable: CurrentTenantDB always authenticates
        raise HTTPException(status_code=401, detail="not authenticated")
    access = await load_access(db.session, db.user_id)
    if not any(access.has(key) for key in BLOCK_PERMISSIONS):
        raise HTTPException(status_code=403, detail=DENIED)
    return access


dashboard_access.permission = BLOCK_PERMISSIONS  # type: ignore[attr-defined]  # route-coverage test


router = APIRouter(
    prefix="/api/v1/dashboard",
    tags=["dashboard"],
    dependencies=[Depends(require_flag(FLAG)), Depends(_no_store)],
    responses={
        **TENANT_ERRORS,
        **UNAUTHORIZED,
        403: {"model": ApiError, "description": "Permission denied or feature off"},
    },
)


class Session(BaseModel):
    id: UUID
    name: str
    starts_on: date
    ends_on: date


class People(BaseModel):
    students_active: int | None  # None without students.view
    staff_active: int | None  # None without staff.view


class AttendanceToday(BaseModel):
    date: date
    enrolled: int  # active + enrolled in the sections the caller may see
    present: int
    absent: int
    late: int
    leave: int
    half_day: int
    unmarked: int  # never counted as absent
    sections_total: int
    sections_marked: int  # at least one student has a status
    sections_unmarked: int  # includes sections with no students yet


class Fees(BaseModel):
    period: str  # current month, school timezone, YYYY-MM
    billed_minor: int  # this month's challans, void excluded
    collected_minor: int  # paid against this month's challans (month report's figure)
    collected_today_minor: int  # cash received today, net of today's reversals
    outstanding_minor: int  # every period's balance
    overdue_minor: int  # part of outstanding: past due date with a balance
    defaulters_count: int  # students with an overdue challan


class DashboardSummary(BaseModel):
    today: date  # school timezone
    current_session: Session | None
    people: People | None  # None while the students module is off
    attendance_today: AttendanceToday | None  # None: module off, no permission, no session
    fees: Fees | None  # None: module off or no fees.view


def _scope(access: Access, key: str) -> list[UUID] | None:
    """Branch ids where the user holds `key`; None = all branches."""
    ids = access.allowed_branch_ids(key)
    return None if ids is None else sorted(ids)


async def _people(db: CurrentTenantDB, access: Access) -> People:
    row = (
        await db.session.execute(
            text(
                "SELECT"
                " (SELECT count(*) FROM students WHERE status = 'active'"
                "   AND (CAST(:sscope AS uuid[]) IS NULL OR branch_id = ANY(:sscope)))"
                "   AS students,"
                " (SELECT count(*) FROM staff WHERE status = 'active'"
                "   AND (CAST(:tscope AS uuid[]) IS NULL OR branch_id = ANY(:tscope)))"
                "   AS staff"
            ),
            {
                "sscope": _scope(access, "students.view") if access.has("students.view") else [],
                "tscope": _scope(access, "staff.view") if access.has("staff.view") else [],
            },
        )
    ).one()
    return People(
        students_active=row.students if access.has("students.view") else None,
        staff_active=row.staff if access.has("staff.view") else None,
    )


async def _attendance(
    db: CurrentTenantDB, access: Access, session_id: UUID, today: date
) -> AttendanceToday:
    """The day view's section rule and counting, aggregated: sections in the caller's
    attendance.view branches that are theirs as class teacher or their office branches
    (academics.manage)."""
    row = (
        await db.session.execute(
            text(
                "WITH visible AS ("
                " SELECT sec.id FROM sections sec JOIN classes c ON c.id = sec.class_id"
                " WHERE (CAST(:scope AS uuid[]) IS NULL OR c.branch_id = ANY(:scope))"
                " AND (EXISTS (SELECT 1 FROM staff s WHERE s.id = sec.class_teacher_id"
                "   AND s.user_id = :uid AND s.status = 'active'"
                "   AND s.branch_id = c.branch_id)"
                "  OR CAST(:office AS uuid[]) IS NULL OR c.branch_id = ANY(:office))"
                "), marks AS ("
                " SELECT coalesce(a.section_id, e.section_id) AS section_id, a.status"
                " FROM enrollments e"
                " JOIN students st ON st.id = e.student_id AND st.status = 'active'"
                " LEFT JOIN student_attendance a ON a.enrollment_id = e.id AND a.date = :d"
                " WHERE e.session_id = :s AND e.status = 'enrolled'"
                " AND coalesce(a.section_id, e.section_id) IN (SELECT id FROM visible)"
                ")"
                " SELECT (SELECT count(*) FROM visible) AS sections_total,"
                " (SELECT count(DISTINCT section_id) FROM marks WHERE status IS NOT NULL)"
                "   AS sections_marked,"
                " count(*) AS enrolled,"
                " count(*) FILTER (WHERE status = 'P') AS present,"
                " count(*) FILTER (WHERE status = 'A') AS absent,"
                " count(*) FILTER (WHERE status = 'L') AS late,"
                " count(*) FILTER (WHERE status = 'LV') AS leave,"
                " count(*) FILTER (WHERE status = 'HD') AS half_day,"
                " count(*) FILTER (WHERE status IS NULL) AS unmarked"
                " FROM marks"
            ),
            {
                "uid": access.user_id,
                "scope": _scope(access, "attendance.view"),
                "office": _scope(access, "academics.manage"),
                "s": session_id,
                "d": today,
            },
        )
    ).one()
    return AttendanceToday(
        date=today,
        enrolled=row.enrolled,
        present=row.present,
        absent=row.absent,
        late=row.late,
        leave=row.leave,
        half_day=row.half_day,
        unmarked=row.unmarked,
        sections_total=row.sections_total,
        sections_marked=row.sections_marked,
        sections_unmarked=row.sections_total - row.sections_marked,
    )


async def _fees(db: CurrentTenantDB, access: Access, today: date) -> Fees:
    scope = _scope(access, "fees.view")
    period = f"{today:%Y-%m}"
    row = (
        await db.session.execute(
            text(
                "SELECT"
                " coalesce(sum(ch.total_minor) FILTER (WHERE ch.period = :period), 0)::bigint"
                "   AS billed,"
                " coalesce(sum(p.paid) FILTER (WHERE ch.period = :period), 0)::bigint"
                "   AS collected,"
                " coalesce(sum(ch.total_minor - p.paid), 0)::bigint AS outstanding,"
                " coalesce(sum(ch.total_minor - p.paid)"
                "   FILTER (WHERE ch.due_date < :today AND p.paid < ch.total_minor), 0)::bigint"
                "   AS overdue,"
                " count(DISTINCT ch.student_id)"
                "   FILTER (WHERE ch.due_date < :today AND p.paid < ch.total_minor)"
                "   AS defaulters"
                " FROM fee_challans ch"
                " JOIN students st ON st.id = ch.student_id"
                " CROSS JOIN LATERAL (SELECT coalesce(sum(a.amount_minor), 0)::bigint AS paid"
                "   FROM payment_allocations a WHERE a.challan_id = ch.id) p"
                " WHERE ch.voided_at IS NULL"
                " AND (CAST(:scope AS uuid[]) IS NULL OR st.branch_id = ANY(:scope))"
            ),
            {"period": period, "today": today, "scope": scope},
        )
    ).one()
    collected_today = (
        await db.session.execute(
            text(
                "SELECT coalesce(sum(p.amount_minor), 0)::bigint FROM payments p"
                " JOIN students st ON st.id = p.student_id"
                " JOIN tenants t ON t.id = p.tenant_id"
                " WHERE (p.received_at AT TIME ZONE t.timezone)::date = :d"
                " AND (CAST(:scope AS uuid[]) IS NULL OR st.branch_id = ANY(:scope))"
            ),
            {"d": today, "scope": scope},
        )
    ).scalar_one()
    return Fees(
        period=period,
        billed_minor=int(row.billed),
        collected_minor=int(row.collected),
        collected_today_minor=int(collected_today),
        outstanding_minor=int(row.outstanding),
        overdue_minor=int(row.overdue),
        defaulters_count=row.defaulters,
    )


@router.get("/summary", operation_id="getDashboardSummary")
async def get_dashboard_summary(
    db: CurrentTenantDB, access: Annotated[Access, Depends(dashboard_access)]
) -> DashboardSummary:
    today: date = (
        await db.session.execute(
            text(
                "SELECT (now() AT TIME ZONE timezone)::date FROM tenants"
                " WHERE id = nullif(current_setting('app.tenant_id', true), '')::uuid"
            )
        )
    ).scalar_one()
    session_row = (
        await db.session.execute(
            text("SELECT id, name, starts_on, ends_on FROM academic_sessions WHERE is_current")
        )
    ).first()
    modules = set(
        (
            await db.session.execute(text("SELECT module_key FROM tenant_modules WHERE enabled"))
        ).scalars()
    )
    return DashboardSummary(
        today=today,
        current_session=Session.model_validate(session_row._asdict()) if session_row else None,
        people=await _people(db, access) if "students" in modules else None,
        attendance_today=(
            await _attendance(db, access, session_row.id, today)
            if "attendance" in modules and access.has("attendance.view") and session_row
            else None
        ),
        fees=await _fees(db, access, today)
        if "fees" in modules and access.has("fees.view")
        else None,
    )
