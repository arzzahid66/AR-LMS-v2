"""questionbank module: question bank + paper maker v1 (Phase 3).

Gated by module `questionbank` and feature flag `question_bank`
(both must be on; pilot-first). Teachers author English/Urdu
questions (MCQ/short/long/true-false) for a class + subject they
teach; an approver (never the author) approves them into the bank;
papers are composed from approved questions in sections with
computed total marks and print-ready data that never carries the
answer key. There is deliberately no parent/student router: correct
answers are staff-only. It reads core academic tables (classes,
subjects, sections, teaching_assignments, staff) with SQL and
imports nothing from other modules.
"""

from fastapi import APIRouter, Depends, Response

from app.core.flags import require_flag
from app.core.modules import Module
from app.modules.questionbank import aiquiz, papers, questions
from app.modules.questionbank.common import FLAG


async def _no_store(response: Response) -> None:
    # Questions carry the answer key and papers are pre-exam material:
    # never let a proxy or browser cache them.
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(dependencies=[Depends(require_flag(FLAG)), Depends(_no_store)])
router.include_router(questions.router)
router.include_router(papers.router)
router.include_router(aiquiz.router)

module = Module(key="questionbank", router=router)
