"""A parent's exams: published results and roll slips for a linked child.

Mounted by app.main at /api/v1/parent behind module `exams` and flag
`parent_portal`; the `exams_results` flag is required here too. Only
published exams are visible at all: an unpublished exam answers 404 exactly
like a missing one, so marks never leak before the office publishes. The
child is decided by guardian links (MyChild), re-read on every request.
Payloads carry no staff ids.
"""

from datetime import datetime
from typing import Any
from uuid import UUID

from fastapi import APIRouter, Depends, Response
from pydantic import BaseModel
from sqlalchemy import text

from app.core.flags import require_flag
from app.core.parents import MyChild, no_store
from app.core.rbac import not_found
from app.core.tenancy import CurrentTenantDB
from app.modules.exams.common import FLAG
from app.modules.exams.office import (
    ResultCard,
    RollSlip,
    build_roll_slip,
    build_section_results,
    card_from_results,
    exam_row,
    student_section,
)

router = APIRouter(tags=["parent: exams"], dependencies=[Depends(require_flag(FLAG))])


class ParentExamSummary(BaseModel):
    """One published exam of the child, with the headline result."""

    exam_id: UUID
    exam_name: str
    session_id: UUID
    session_name: str
    published_at: datetime | None
    section_name: str
    class_name: str
    total_marks: float
    obtained_marks: float
    percentage: float
    grade: str | None
    position: int | None
    marks_complete: bool


@router.get("/children/{student_id}/exams", operation_id="listChildExams")
async def list_child_exams(
    student_id: MyChild, db: CurrentTenantDB, response: Response
) -> list[ParentExamSummary]:
    """Published exams where the child was enrolled and their section sat
    papers, newest session first."""
    no_store(response)
    rows = (
        await db.session.execute(
            text(
                "SELECT e.id FROM exams e"
                " JOIN academic_sessions ses ON ses.id = e.session_id"
                " JOIN enrollments en ON en.session_id = e.session_id"
                "   AND en.student_id = :stu AND en.status = 'enrolled'"
                " WHERE e.is_published AND EXISTS ("
                "   SELECT 1 FROM exam_papers p"
                "   WHERE p.exam_id = e.id AND p.section_id = en.section_id)"
                " ORDER BY ses.starts_on DESC, e.published_at DESC, e.name"
            ),
            {"stu": student_id},
        )
    ).all()
    out: list[ParentExamSummary] = []
    for row in rows:
        exam = await exam_row(db, row.id)
        section = await student_section(db, exam, student_id)
        if section is None:  # enrollment changed between the two reads
            continue
        card = card_from_results(await build_section_results(db, exam, section), student_id)
        if card is None:
            continue
        out.append(
            ParentExamSummary(
                exam_id=card.exam_id,
                exam_name=card.exam_name,
                session_id=card.session_id,
                session_name=card.session_name,
                published_at=exam.published_at,
                section_name=card.section_name,
                class_name=card.class_name,
                total_marks=card.total_marks,
                obtained_marks=card.obtained_marks,
                percentage=card.percentage,
                grade=card.grade,
                position=card.position,
                marks_complete=card.marks_complete,
            )
        )
    return out


async def _published_exam_section(
    db: CurrentTenantDB, exam_id: UUID, student_id: UUID
) -> tuple[Any, Any]:
    """(exam, section) for a published exam the child sat; 404 otherwise, so
    unpublished exams are indistinguishable from missing ones."""
    exam = await exam_row(db, exam_id)  # missing exam: the same 404
    if not exam.is_published:
        raise not_found("exam")
    section = await student_section(db, exam, student_id)
    if section is None:
        raise not_found("exam")
    # Same condition as the list: the child's section must have sat papers.
    # Without it a sibling in another section got a 200 empty card/slip for
    # an exam the list correctly hid.
    sat_papers = (
        await db.session.execute(
            text(
                "SELECT EXISTS (SELECT 1 FROM exam_papers p"
                " WHERE p.exam_id = :exam AND p.section_id = :sec)"
            ),
            {"exam": exam.id, "sec": section.section_id},
        )
    ).scalar_one()
    if not sat_papers:
        raise not_found("exam")
    return exam, section


@router.get("/children/{student_id}/exams/{exam_id}/result-card", operation_id="getChildResultCard")
async def get_child_result_card(
    student_id: MyChild, exam_id: UUID, db: CurrentTenantDB, response: Response
) -> ResultCard:
    """The child's printed result card data, published exams only."""
    no_store(response)
    exam, section = await _published_exam_section(db, exam_id, student_id)
    card = card_from_results(await build_section_results(db, exam, section), student_id)
    if card is None:
        raise not_found("exam")
    return card


@router.get("/children/{student_id}/exams/{exam_id}/roll-slip", operation_id="getChildRollSlip")
async def get_child_roll_slip(
    student_id: MyChild, exam_id: UUID, db: CurrentTenantDB, response: Response
) -> RollSlip:
    """The child's roll slip data (date sheet), published exams only."""
    no_store(response)
    exam, section = await _published_exam_section(db, exam_id, student_id)
    slip = await build_roll_slip(db, exam, section, student_id)
    if slip is None:
        raise not_found("exam")
    return slip
