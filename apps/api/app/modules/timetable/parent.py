"""A parent's timetable: the weekly periods of a linked child's section.

Mounted by app.main at /api/v1/parent behind module `timetable` and flag
`parent_portal`; the `timetable` flag is required here too. What a parent may
read is decided by their guardian links (MyChild) plus the child's
current-session enrollment: only that section's week, read on every request.
Teacher names are shown (parents know who teaches their child); staff ids are
not in the payload.
"""

from datetime import time

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel
from sqlalchemy import text

from app.core.flags import require_flag
from app.core.parents import MyChild, no_store
from app.core.tenancy import CurrentTenantDB
from app.modules.timetable.office import FLAG

router = APIRouter(tags=["parent: timetable"], dependencies=[Depends(require_flag(FLAG))])


class ParentTimetableEntry(BaseModel):
    """Parent payload: the period itself, no staff/section ids."""

    weekday: int
    period_no: int
    start_time: time
    end_time: time
    subject_name: str | None
    teacher_name: str | None
    room: str | None
    is_break: bool
    label: str | None


class ParentTimetable(BaseModel):
    """One linked child's section week (empty entries when unenrolled)."""

    section_name: str | None
    class_name: str | None
    entries: list[ParentTimetableEntry]


# The child's current section: current-session enrollment of an active student.
_SECTION = (
    "SELECT sec.id AS section_id, sec.name AS section_name, c.name AS class_name"
    " FROM enrollments e"
    " JOIN academic_sessions ses ON ses.id = e.session_id AND ses.is_current"
    " JOIN students s ON s.id = e.student_id AND s.status = 'active'"
    " JOIN sections sec ON sec.id = e.section_id"
    " JOIN classes c ON c.id = sec.class_id"
    " WHERE e.student_id = :child AND e.status = 'enrolled'"
)


@router.get("/children/{student_id}/timetable", operation_id="getChildTimetable")
async def get_child_timetable(
    student_id: MyChild, db: CurrentTenantDB, response: Response
) -> ParentTimetable:
    """The whole week for one linked child's section (404 for anyone else's)."""
    no_store(response)
    section = (await db.session.execute(text(_SECTION), {"child": student_id})).first()
    if section is None:  # linked, but no current enrollment: nothing to show yet
        return ParentTimetable(section_name=None, class_name=None, entries=[])
    rows = (
        await db.session.execute(
            text(
                "SELECT t.weekday, t.period_no, t.start_time, t.end_time,"
                " sub.name AS subject_name, st.name AS teacher_name,"
                " t.room, t.is_break, t.label"
                " FROM timetable_entries t"
                " LEFT JOIN subjects sub ON sub.id = t.subject_id"
                " LEFT JOIN staff st ON st.id = t.staff_id"
                " WHERE t.section_id = :sec"
                " ORDER BY t.weekday, t.period_no, t.start_time, t.id"
            ),
            {"sec": section.section_id},
        )
    ).all()
    return ParentTimetable(
        section_name=section.section_name,
        class_name=section.class_name,
        entries=[ParentTimetableEntry(**r._asdict()) for r in rows],
    )
