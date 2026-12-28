"""Office settings and the teacher aggregate for the namaz tracker.

Mounted at /api/v1/namaz behind module `namaz`; the `namaz_tracker`
flag is required here too. The office (`namaz.manage`, school-wide for
the setting itself) decides whether teachers may see a class summary
at all: it starts off. When on, a class/subject teacher (`namaz.view`
+ own active staff record) sees an aggregate for their own section(s)
only — participating students, total prayed this week, and the
average per participating student, and only when at least five
students are participating: below that every number is suppressed
(nulls + `suppressed`) so a small section can never reveal one
child's count (security S1). Never a per-student list, never a
ranking. Writes and summary polling are rate-limited per login (S2).
`namaz.manage` holders may ask for any section in their branch scope.
Out-of-scope sections answer 404.
"""

from datetime import date
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel
from sqlalchemy import text

from app.core.flags import require_flag
from app.core.parents import no_store
from app.core.rbac import (
    DENIED,
    Access,
    branch_in_scope,
    guard,
    load_access,
    load_own_staff,
    not_found,
)
from app.core.tenancy import CurrentTenantDB
from app.modules.namaz import common
from app.modules.namaz.common import FLAG, MANAGE, VIEW, NamazSettingsIn, NamazSettingsOut

router = APIRouter(
    tags=["namaz"], dependencies=[Depends(require_flag(FLAG))], responses=common.RESP
)


def guard_any(*keys: str) -> Any:
    """403 unless the caller holds any of `keys` (chat precedent: a
    manage-only office role reads the settings it may change)."""

    async def any_guard(db: CurrentTenantDB) -> Access:
        if db.user_id is None:  # unreachable: CurrentTenantDB authenticates
            raise HTTPException(status_code=401, detail="not authenticated")
        access = await load_access(db.session, db.user_id)
        if not any(access.has(key) for key in keys):
            raise HTTPException(status_code=403, detail=DENIED)
        return access

    any_guard.permission = keys[0]  # type: ignore[attr-defined]  # route-coverage test
    return Depends(any_guard)


@router.get("/settings", operation_id="getNamazSettings")
async def get_settings(
    db: CurrentTenantDB, _: Annotated[Access, guard_any(VIEW, MANAGE)]
) -> NamazSettingsOut:
    return NamazSettingsOut(
        teacher_summary_enabled=await common.teacher_summary_enabled(db.session)
    )


@router.put("/settings", operation_id="updateNamazSettings")
async def update_settings(
    body: NamazSettingsIn,
    db: CurrentTenantDB,
    _: Annotated[Access, guard(MANAGE, school_wide=True)],
) -> NamazSettingsOut:
    """Whole-school switch: namaz.manage school-wide only, never a
    branch-scoped grant (chat-settings precedent)."""
    common.check_rate_limit(db, common.WRITE_LIMITER, "too many changes; please wait a minute")
    await db.session.execute(
        text(
            "INSERT INTO namaz_settings (teacher_summary_enabled) VALUES (:enabled)"
            " ON CONFLICT (tenant_id) DO UPDATE"
            " SET teacher_summary_enabled = excluded.teacher_summary_enabled"
            # No-op save: no UPDATE, so no audit row.
            " WHERE namaz_settings.teacher_summary_enabled"
            "   IS DISTINCT FROM excluded.teacher_summary_enabled"
        ),
        {"enabled": body.teacher_summary_enabled},
    )
    return NamazSettingsOut(teacher_summary_enabled=body.teacher_summary_enabled)


class NamazSectionSummary(BaseModel):
    section_id: UUID
    section_name: str
    class_name: str
    # True when fewer than MIN_PARTICIPATING students are taking part:
    # every number below is then null, so totals cannot be traced back
    # to one child in a small section (security S1).
    suppressed: bool
    enrolled_students: int | None  # current-session enrolled + active
    students_participating: int | None  # at least one live entry this week
    total_prayed_this_week: int | None
    # total prayed / participating students, 1 decimal
    average_prayed_per_participating_student: float | None


class NamazClassSummaryOut(BaseModel):
    today: date
    week_start: date
    week_end: date
    sections: list[NamazSectionSummary]  # aggregate only, no student rows


async def _own_sections(db: CurrentTenantDB, staff_id: UUID) -> list[Any]:
    """Sections the staff member teaches: class teacher or any subject."""
    return list(
        (
            await db.session.execute(
                text(
                    "SELECT sec.id AS section_id, sec.name AS section_name,"
                    " c.name AS class_name, c.branch_id"
                    " FROM sections sec JOIN classes c ON c.id = sec.class_id"
                    " WHERE sec.class_teacher_id = :staff OR EXISTS ("
                    "   SELECT 1 FROM teaching_assignments ta"
                    "   WHERE ta.section_id = sec.id AND ta.staff_id = :staff)"
                    " ORDER BY c.name, sec.name"
                ),
                {"staff": staff_id},
            )
        ).all()
    )


async def _section(db: CurrentTenantDB, section_id: UUID) -> Any | None:
    return (
        await db.session.execute(
            text(
                "SELECT sec.id AS section_id, sec.name AS section_name,"
                " c.name AS class_name, c.branch_id"
                " FROM sections sec JOIN classes c ON c.id = sec.class_id"
                " WHERE sec.id = :sec"
            ),
            {"sec": section_id},
        )
    ).first()


async def _summarise(
    db: CurrentTenantDB, section: Any, week_start: date, today: date
) -> NamazSectionSummary:
    row = (
        await db.session.execute(
            text(
                "SELECT count(DISTINCT e.student_id) AS enrolled,"
                " count(DISTINCT nl.student_id) AS participating,"
                " count(nl.id) FILTER (WHERE nl.status = 'prayed') AS prayed"
                " FROM enrollments e"
                " JOIN academic_sessions ses ON ses.id = e.session_id AND ses.is_current"
                " JOIN students s ON s.id = e.student_id AND s.status = 'active'"
                " LEFT JOIN namaz_logs nl ON nl.student_id = e.student_id"
                "   AND nl.status IS NOT NULL"
                "   AND nl.log_date BETWEEN :week_start AND :today"
                " WHERE e.section_id = :sec AND e.status = 'enrolled'"
            ),
            {"sec": section.section_id, "week_start": week_start, "today": today},
        )
    ).one()
    participating = int(row.participating)
    prayed = int(row.prayed)
    if participating < common.MIN_PARTICIPATING:
        return NamazSectionSummary(
            section_id=section.section_id,
            section_name=section.section_name,
            class_name=section.class_name,
            suppressed=True,
            enrolled_students=None,
            students_participating=None,
            total_prayed_this_week=None,
            average_prayed_per_participating_student=None,
        )
    return NamazSectionSummary(
        section_id=section.section_id,
        section_name=section.section_name,
        class_name=section.class_name,
        suppressed=False,
        enrolled_students=int(row.enrolled),
        students_participating=participating,
        total_prayed_this_week=prayed,
        average_prayed_per_participating_student=round(prayed / participating, 1),
    )


@router.get("/class-summary", operation_id="getNamazClassSummary")
async def get_class_summary(
    db: CurrentTenantDB,
    access: Annotated[Access, guard_any(VIEW, MANAGE)],
    response: Response,
    section_id: UUID | None = None,
) -> NamazClassSummaryOut:
    """Aggregate-only weekly summary for the caller's own section(s).

    403 while the office has the teacher summary switched off (the
    default). With `section_id`, that one section: the caller's own,
    or any section in branch scope for a namaz.manage holder; anything
    else is 404. Without it, every own section (possibly none).
    """
    no_store(response)
    common.check_rate_limit(db, common.SUMMARY_LIMITER, "too many requests; please wait a minute")
    if not await common.teacher_summary_enabled(db.session):
        raise HTTPException(status_code=403, detail="teacher summary is not enabled")
    today = await common.school_today(db.session)
    week_start, week_end = common.week_range(today)

    own = await load_own_staff(db.session, access.user_id)
    own_sections = await _own_sections(db, own.staff_id) if own is not None and own.active else []
    # A branch-scoped view grant only counts in its branches.
    own_sections = [s for s in own_sections if branch_in_scope(access, VIEW, s.branch_id)]

    if section_id is None:
        sections = own_sections
    else:
        section = next((s for s in own_sections if s.section_id == section_id), None)
        if section is None and access.has(MANAGE):
            candidate = await _section(db, section_id)
            if candidate is not None and branch_in_scope(access, MANAGE, candidate.branch_id):
                section = candidate
        if section is None:
            raise not_found("section")
        sections = [section]

    return NamazClassSummaryOut(
        today=today,
        week_start=week_start,
        week_end=week_end,
        sections=[await _summarise(db, s, week_start, today) for s in sections],
    )
