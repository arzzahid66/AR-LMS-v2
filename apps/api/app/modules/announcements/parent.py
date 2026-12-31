"""A parent's announcements: published notices targeted at them or their children (M5).

Mounted by app.main at /api/v1/parent behind module `announcements` and flag
`parent_portal`; the `announcements` flag is required here too. What a parent may read is
decided by their guardian links, read on every request: whole-school and `role=parent`
notices always, branch notices for a linked active child's branch, class/section notices
for a linked child's current-session enrollment. Scheduled notices never show early.
"""

from typing import Annotated
from uuid import UUID

from fastapi import APIRouter, Depends, Response
from sqlalchemy import text

from app.core.flags import require_flag
from app.core.parents import MyChild, no_store
from app.core.rbac import Access, require_parent
from app.core.tenancy import CurrentTenantDB
from app.modules.announcements.common import FLAG
from app.modules.announcements.office import (
    AnnouncementPage,
    InboxPageSize,
    Page,
    _page,
    _sql,
)

router = APIRouter(tags=["parent: announcements"], dependencies=[Depends(require_flag(FLAG))])

# :children is the linked student ids this list is for (all of them, or the one child of
# the per-child route, already checked by MyChild).
_WHERE = (
    "a.publish_at <= now() AND ("
    " (a.audience_type = 'all' AND (a.branch_id IS NULL OR EXISTS ("
    "   SELECT 1 FROM students s WHERE s.id = ANY(CAST(:children AS uuid[]))"
    "   AND s.status = 'active' AND s.branch_id = a.branch_id)))"
    " OR (a.audience_type = 'role' AND a.audience_role = 'parent'"
    "     AND (a.branch_id IS NULL OR EXISTS ("
    "       SELECT 1 FROM students s WHERE s.id = ANY(CAST(:children AS uuid[]))"
    "       AND s.status = 'active' AND s.branch_id = a.branch_id)))"
    " OR (a.audience_type IN ('class', 'section') AND EXISTS ("
    "     SELECT 1 FROM enrollments e"
    "     JOIN academic_sessions ses ON ses.id = e.session_id AND ses.is_current"
    "     JOIN sections sec ON sec.id = e.section_id"
    "     JOIN students s ON s.id = e.student_id AND s.status = 'active'"
    "     WHERE e.student_id = ANY(CAST(:children AS uuid[])) AND e.status = 'enrolled'"
    "       AND ((a.audience_type = 'section' AND a.section_id = e.section_id)"
    "         OR (a.audience_type = 'class' AND a.class_id = sec.class_id)))))"
)


_PARENT_SQL = _sql(_WHERE)


async def _my_children(db: CurrentTenantDB) -> list[UUID]:
    rows = await db.session.execute(
        text(
            "SELECT DISTINCT sg.student_id FROM student_guardians sg"
            " JOIN guardians g ON g.id = sg.guardian_id WHERE g.user_id = :me"
        ),
        {"me": db.user_id},
    )
    return list(rows.scalars())


@router.get("/announcements", operation_id="listParentAnnouncements")
async def list_parent_announcements(
    db: CurrentTenantDB,
    response: Response,
    _: Annotated[Access, Depends(require_parent)],
    page: Page = 1,
    page_size: InboxPageSize = 20,
) -> AnnouncementPage:
    """Every published notice for this parent or any of their linked children."""
    no_store(response)
    return await _page(db, _PARENT_SQL, {"children": await _my_children(db)}, page, page_size)


@router.get("/children/{student_id}/announcements", operation_id="listChildAnnouncements")
async def list_child_announcements(
    student_id: MyChild,
    db: CurrentTenantDB,
    response: Response,
    page: Page = 1,
    page_size: InboxPageSize = 20,
) -> AnnouncementPage:
    """The same list narrowed to one linked child (404 for anyone else's)."""
    no_store(response)
    return await _page(db, _PARENT_SQL, {"children": [student_id]}, page, page_size)
