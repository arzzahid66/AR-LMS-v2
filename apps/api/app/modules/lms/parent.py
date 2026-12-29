"""A parent's lessons and live classes for a linked child.

Mounted by app.main at /api/v1/parent behind module `lms` and flag
`parent_portal`; lessons additionally need flag `lms_basics`, live
classes flag `lms_live_classes` (each route checks its own). What a
parent may read is decided by their guardian links (MyChild) plus
the child's current-session enrollment: that class's published
lessons and that section's upcoming live classes only, read on
every request. Draft/archived lessons never reach this route, and a
live class's meeting link is present only inside its join window.
"""

from uuid import UUID

from fastapi import APIRouter, Depends, Response

from app.core.flags import require_flag
from app.core.parents import MyChild, no_store
from app.core.tenancy import CurrentTenantDB
from app.modules.lms.lessons import FLAG, MyLessonsOut, current_place, published_for_class
from app.modules.lms.live import FLAG as LIVE_FLAG
from app.modules.lms.live import ChildLiveClassesOut, LiveJoinOut, record_join, section_sessions

router = APIRouter(tags=["parent: lms"])


@router.get(
    "/children/{student_id}/lessons",
    operation_id="getChildLessons",
    dependencies=[Depends(require_flag(FLAG))],
)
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


@router.get(
    "/children/{student_id}/live-classes",
    operation_id="getChildLiveClasses",
    dependencies=[Depends(require_flag(LIVE_FLAG))],
)
async def get_child_live_classes(
    student_id: MyChild,
    db: CurrentTenantDB,
    response: Response,
) -> ChildLiveClassesOut:
    """Upcoming/live classes for one linked child's section (404 for
    anyone else's). The meeting link appears only in the join window."""
    no_store(response)
    place = await current_place(db, student_id)
    if place is None:  # inactive or unenrolled: nothing to show, not an error
        return ChildLiveClassesOut(
            student_id=student_id,
            class_id=None,
            class_name=None,
            section_id=None,
            section_name=None,
            sessions=[],
        )
    return ChildLiveClassesOut(
        student_id=student_id,
        class_id=place.class_id,
        class_name=place.class_name,
        section_id=place.section_id,
        section_name=place.section_name,
        sessions=await section_sessions(db, place.section_id, student_id),
    )


@router.post(
    "/children/{student_id}/live-classes/{session_id}/join",
    operation_id="joinChildLiveClass",
    dependencies=[Depends(require_flag(LIVE_FLAG))],
)
async def join_child_live_class(
    student_id: MyChild,
    session_id: UUID,
    db: CurrentTenantDB,
    response: Response,
) -> LiveJoinOut:
    """A parent taps Join for a linked child: record the tap (join
    attendance) and return the meeting link. Only the child's own
    section, only inside the join window; else 404/409, no link."""
    no_store(response)
    return await record_join(db, student_id, session_id, via="parent")
