"""A parent's lessons: published video/PDF lessons for a linked child.

Mounted by app.main at /api/v1/parent behind module `lms` and flag
`parent_portal`; the `lms_basics` flag is required here too. What a
parent may read is decided by their guardian links (MyChild) plus
the child's current-session enrollment: that class's published
lessons only, grouped by subject, read on every request. Draft and
archived lessons never reach this route.
"""

from uuid import UUID

from fastapi import APIRouter, Depends, Response

from app.core.flags import require_flag
from app.core.parents import MyChild, no_store
from app.core.tenancy import CurrentTenantDB
from app.modules.lms.lessons import FLAG, MyLessonsOut, current_place, published_for_class

router = APIRouter(tags=["parent: lms"], dependencies=[Depends(require_flag(FLAG))])


@router.get("/children/{student_id}/lessons", operation_id="getChildLessons")
async def get_child_lessons(
    student_id: MyChild,
    db: CurrentTenantDB,
    response: Response,
    subject_id: UUID | None = None,
) -> MyLessonsOut:
    """Published lessons for one linked child's class (404 for anyone else's)."""
    no_store(response)
    place = await current_place(db, student_id)
    if place is None:  # inactive or unenrolled: nothing to show, not an error
        return MyLessonsOut(
            student_id=student_id,
            class_id=None,
            class_name=None,
            section_id=None,
            section_name=None,
            subjects=[],
        )
    return MyLessonsOut(
        student_id=student_id,
        class_id=place.class_id,
        class_name=place.class_name,
        section_id=place.section_id,
        section_name=place.section_name,
        subjects=await published_for_class(db, place.class_id, subject_id),
    )
