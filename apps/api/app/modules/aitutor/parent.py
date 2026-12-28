"""A parent's AI tutor: ask about a linked child's class material.

Mounted by app.main at /api/v1/parent behind module `aitutor` and
flag `parent_portal`; the `ai_tutor` flag is required here too. What
a parent may ask about is decided by their guardian links (MyChild)
plus the child's current-session enrollment: that class's published
lessons, active syllabus topics and approved question-bank topics
only, read on every request.
"""

from fastapi import APIRouter, Depends, Response

from app.core.flags import require_flag
from app.core.parents import MyChild, no_store
from app.core.tenancy import CurrentTenantDB
from app.modules.aitutor.tutor import FLAG, AskIn, AskOut, TutorStatusOut, ask, tutor_status

router = APIRouter(tags=["parent: aitutor"], dependencies=[Depends(require_flag(FLAG))])


@router.get("/children/{student_id}/tutor", operation_id="getChildTutor")
async def get_child_tutor(
    student_id: MyChild, db: CurrentTenantDB, response: Response
) -> TutorStatusOut:
    """Tutor status for one linked child (404 for anyone else's)."""
    no_store(response)
    return await tutor_status(db, student_id)


@router.post("/children/{student_id}/tutor/ask", operation_id="askChildTutor")
async def ask_child_tutor(
    student_id: MyChild, body: AskIn, db: CurrentTenantDB, response: Response
) -> AskOut:
    """Ask about one linked child's class school material."""
    no_store(response)
    return await ask(db, student_id, "parent", body)
