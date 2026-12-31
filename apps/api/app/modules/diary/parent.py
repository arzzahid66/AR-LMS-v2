"""A parent's daily diary: homework for a linked child's current section (Phase 2).

Mounted by app.main at /api/v1/parent behind module `diary` and flag
`parent_portal`; the `daily_diary` flag is required here too. What a parent may
read is decided by their guardian links (MyChild) plus the child's
current-session enrollment: only that section's entries, read on every request.
"""

from datetime import date

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel

from app.core.flags import require_flag
from app.core.parents import MyChild, no_store
from app.core.tenancy import CurrentTenantDB
from app.modules.diary.common import FLAG
from app.modules.diary.office import DiaryEntry, Page, PageSize, page_sql, run_page

router = APIRouter(tags=["parent: diary"], dependencies=[Depends(require_flag(FLAG))])


class ParentDiaryEntry(DiaryEntry):
    """Parent payload: the shared entry fields only, no `author_staff_id`."""


class ParentDiaryPage(BaseModel):
    items: list[ParentDiaryEntry]
    total: int
    page: int
    page_size: int


# :child is already checked by MyChild; the enrollment join narrows to the
# child's current section (an inactive or unenrolled child sees nothing).
_WHERE = (
    "EXISTS (SELECT 1 FROM enrollments e"
    " JOIN academic_sessions ses ON ses.id = e.session_id AND ses.is_current"
    " JOIN students s ON s.id = e.student_id AND s.status = 'active'"
    " WHERE e.student_id = :child AND e.status = 'enrolled'"
    "   AND e.section_id = d.section_id)"
    " AND (CAST(:date_from AS date) IS NULL OR d.entry_date >= :date_from)"
    " AND (CAST(:date_to AS date) IS NULL OR d.entry_date <= :date_to)"
)

_CHILD_SQL = page_sql(_WHERE)


@router.get("/children/{student_id}/diary", operation_id="listChildDiary")
async def list_child_diary(
    student_id: MyChild,
    db: CurrentTenantDB,
    response: Response,
    page: Page = 1,
    page_size: PageSize = 50,
    date_from: date | None = None,
    date_to: date | None = None,
) -> ParentDiaryPage:
    """Homework entries for one linked child's section (404 for anyone else's)."""
    no_store(response)
    return await run_page(
        db,
        _CHILD_SQL,
        {"child": student_id, "date_from": date_from, "date_to": date_to},
        page,
        page_size,
        ParentDiaryEntry,
        ParentDiaryPage,
    )
