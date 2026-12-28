"""Questions: author, submit, approve/reject (Phase 3 question bank).

Workflow: draft -> pending -> approved / rejected. Only the author
edits (draft or rejected) and submits; an approver in branch scope
decides a pending question and can never decide their own. Approved
questions are immutable in v1 and are the only ones a paper may use.
Out-of-scope items answer 404.
"""

import json
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.rbac import Access, branch_in_scope, guard, not_found
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB
from app.modules.questionbank.common import (
    APPROVE,
    MANAGE,
    Difficulty,
    Note,
    QStatus,
    QType,
    QuestionFields,
    QuestionIn,
    QuestionOut,
    can_author,
    check_write_limit,
    class_subject,
    dup_hash,
    question_visible,
    require_qb_reader,
    require_taught,
)

_RESP: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "Permission denied, or module/feature off"},
    404: {"model": ApiError, "description": "Not found (also outside your scope)"},
    409: {"model": ApiError, "description": "Duplicate question, or wrong workflow state"},
    422: {"model": ApiError, "description": "Subject not taught in this class, or bad input"},
    429: {"model": ApiError, "description": "Too many changes; wait a minute"},
}

router = APIRouter(tags=["questionbank"], responses=_RESP)

_SELECT = (
    "SELECT q.id, q.class_id, c.name AS class_name, c.branch_id, q.subject_id,"
    " sub.name AS subject_name, q.topic, q.qtype, q.difficulty, q.marks,"
    " q.text_en, q.text_ur, q.options, q.correct_option, q.model_answer_en,"
    " q.model_answer_ur, q.status, q.author_id, st.name AS author_name,"
    " q.submitted_at, q.reviewed_by, q.reviewed_at, q.review_note,"
    " q.created_at, q.updated_at"
    " FROM qb_questions q"
    " JOIN classes c ON c.id = q.class_id"
    " JOIN subjects sub ON sub.id = q.subject_id"
    " LEFT JOIN staff st ON st.user_id = q.author_id"
)


class RejectIn(BaseModel):
    note: Note  # the author must learn why


class ApproveIn(BaseModel):
    note: Note | None = None


def _out(row: Any) -> QuestionOut:
    data = row._asdict()
    if isinstance(data["options"], str):  # asyncpg may hand back JSON text
        data["options"] = json.loads(data["options"])
    return QuestionOut(**data)


async def _row(db: CurrentTenantDB, question_id: UUID) -> Any:
    return (
        await db.session.execute(text(_SELECT + " WHERE q.id = :id"), {"id": question_id})
    ).first()


async def _visible_row(db: CurrentTenantDB, access: Access, question_id: UUID) -> Any:
    row = await _row(db, question_id)
    if row is None or not question_visible(access, db.user_id, row):
        raise not_found("question")
    return row


def _params(body: QuestionFields) -> dict[str, Any]:
    return {
        "topic": body.topic,
        "qtype": body.qtype,
        "difficulty": body.difficulty,
        "marks": body.marks,
        "text_en": body.text_en,
        "text_ur": body.text_ur,
        "options": json.dumps([o.model_dump() for o in body.options]),
        "correct_option": body.correct_option,
        "model_answer_en": body.model_answer_en,
        "model_answer_ur": body.model_answer_ur,
        "dup_hash": dup_hash(body.text_en, body.text_ur),
    }


async def _check_duplicate(
    db: CurrentTenantDB, class_id: UUID, subject_id: UUID, digest: str, exclude: UUID | None
) -> None:
    """Friendly 409 before the partial unique index has to fire."""
    row = (
        await db.session.execute(
            text(
                "SELECT id FROM qb_questions WHERE class_id = :c AND subject_id = :s"
                " AND dup_hash = :h AND status <> 'rejected'"
                " AND (CAST(:exclude AS uuid) IS NULL OR id <> :exclude) LIMIT 1"
            ),
            {"c": class_id, "s": subject_id, "h": digest, "exclude": exclude},
        )
    ).first()
    if row is not None:
        raise HTTPException(
            status_code=409,
            detail="a question with the same text already exists for this class and subject",
        )


@router.get("/questions", operation_id="questionbankListQuestions")
async def list_questions(
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_qb_reader)],
    class_id: UUID | None = None,
    subject_id: UUID | None = None,
    status: QStatus | None = None,
    topic: str | None = None,
    qtype: QType | None = None,
    difficulty: Difficulty | None = None,
    mine: bool = False,
    search: str | None = None,
    limit: int = 200,
) -> list[QuestionOut]:
    if not 1 <= limit <= 500:
        raise HTTPException(status_code=422, detail="limit must be between 1 and 500")
    view_branches = access.allowed_branch_ids("questionbank.view")
    manage_branches = access.allowed_branch_ids(MANAGE)
    approve_branches = access.allowed_branch_ids(APPROVE)
    rows = (
        await db.session.execute(
            text(
                _SELECT + " WHERE (q.author_id = :uid"
                "   OR (q.status = 'approved' AND ("
                "     :view_all OR c.branch_id = ANY(CAST(:view_ids AS uuid[]))"
                "     OR :manage_all OR c.branch_id = ANY(CAST(:manage_ids AS uuid[]))))"
                "   OR (q.status = 'pending' AND ("
                "     :approve_all OR c.branch_id = ANY(CAST(:approve_ids AS uuid[])))))"
                " AND (CAST(:class_id AS uuid) IS NULL OR q.class_id = :class_id)"
                " AND (CAST(:subject_id AS uuid) IS NULL OR q.subject_id = :subject_id)"
                " AND (CAST(:status AS text) IS NULL OR q.status = :status)"
                " AND (CAST(:topic AS text) IS NULL OR q.topic ILIKE :topic_like)"
                " AND (CAST(:qtype AS text) IS NULL OR q.qtype = :qtype)"
                " AND (CAST(:difficulty AS text) IS NULL OR q.difficulty = :difficulty)"
                " AND (NOT :mine OR q.author_id = :uid)"
                " AND (CAST(:search AS text) IS NULL"
                "      OR q.text_en ILIKE :search_like OR q.text_ur ILIKE :search_like"
                "      OR q.topic ILIKE :search_like)"
                " ORDER BY q.created_at DESC, q.id DESC LIMIT :limit"
            ),
            {
                "uid": db.user_id,
                "view_all": view_branches is None,
                "view_ids": list(view_branches or []),
                "manage_all": manage_branches is None,
                "manage_ids": list(manage_branches or []),
                "approve_all": approve_branches is None,
                "approve_ids": list(approve_branches or []),
                "class_id": class_id,
                "subject_id": subject_id,
                "status": status,
                "topic": topic,
                "topic_like": f"%{topic}%" if topic else None,
                "qtype": qtype,
                "difficulty": difficulty,
                "mine": mine,
                "search": search,
                "search_like": f"%{search}%" if search else None,
                "limit": limit,
            },
        )
    ).all()
    return [_out(r) for r in rows]


@router.post("/questions", operation_id="questionbankCreateQuestion", status_code=201)
async def create_question(
    body: QuestionIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> QuestionOut:
    check_write_limit(db)
    pair = await class_subject(db, body.class_id, body.subject_id)
    if not await can_author(db, access, pair.branch_id, body.class_id, body.subject_id):
        raise not_found("class")
    require_taught(pair)
    params = _params(body)
    await _check_duplicate(db, body.class_id, body.subject_id, params["dup_hash"], None)
    try:
        question_id = (
            await db.session.execute(
                text(
                    "INSERT INTO qb_questions (class_id, subject_id, topic, qtype,"
                    " difficulty, marks, text_en, text_ur, options, correct_option,"
                    " model_answer_en, model_answer_ur, author_id, dup_hash)"
                    " VALUES (:c, :s, :topic, :qtype, :difficulty, :marks, :text_en,"
                    " :text_ur, CAST(:options AS jsonb), :correct_option,"
                    " :model_answer_en, :model_answer_ur, :author, :dup_hash)"
                    " RETURNING id"
                ),
                {**params, "c": body.class_id, "s": body.subject_id, "author": db.user_id},
            )
        ).scalar_one()
    except IntegrityError:  # raced duplicate: the unique index is the guard
        raise HTTPException(
            status_code=409,
            detail="a question with the same text already exists for this class and subject",
        ) from None
    return _out(await _row(db, question_id))


@router.get("/questions/{question_id}", operation_id="questionbankGetQuestion")
async def get_question(
    question_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_qb_reader)],
) -> QuestionOut:
    return _out(await _visible_row(db, access, question_id))


async def _own_editable(db: CurrentTenantDB, access: Access, question_id: UUID) -> Any:
    row = await _visible_row(db, access, question_id)
    if row.author_id != db.user_id:
        raise not_found("question")  # only the author edits; no existence leak
    if row.status not in ("draft", "rejected"):
        raise HTTPException(
            status_code=409,
            detail=f"a {row.status} question cannot be edited",
        )
    return row


@router.patch("/questions/{question_id}", operation_id="questionbankUpdateQuestion")
async def update_question(
    question_id: UUID,
    body: QuestionFields,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> QuestionOut:
    check_write_limit(db)
    row = await _own_editable(db, access, question_id)
    params = _params(body)
    await _check_duplicate(db, row.class_id, row.subject_id, params["dup_hash"], question_id)
    try:
        changed = (
            await db.session.execute(
                text(
                    "UPDATE qb_questions SET topic = :topic, qtype = :qtype,"
                    " difficulty = :difficulty, marks = :marks, text_en = :text_en,"
                    " text_ur = :text_ur, options = CAST(:options AS jsonb),"
                    " correct_option = :correct_option,"
                    " model_answer_en = :model_answer_en, model_answer_ur = :model_answer_ur,"
                    " dup_hash = :dup_hash WHERE id = :id"
                    " AND status IN ('draft', 'rejected') RETURNING id"
                ),
                {**params, "id": question_id},
            )
        ).scalar_one_or_none()
        if changed is None:  # raced a submit/decide: never claim a lost edit saved (S2)
            raise HTTPException(status_code=409, detail="question state changed; reload")
    except IntegrityError:
        raise HTTPException(
            status_code=409,
            detail="a question with the same text already exists for this class and subject",
        ) from None
    return _out(await _row(db, question_id))


@router.post("/questions/{question_id}/submit", operation_id="questionbankSubmitQuestion")
async def submit_question(
    question_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> QuestionOut:
    check_write_limit(db)
    row = await _visible_row(db, access, question_id)
    if row.author_id != db.user_id:
        raise not_found("question")
    if row.status not in ("draft", "rejected"):
        raise HTTPException(status_code=409, detail=f"a {row.status} question cannot be submitted")
    # Resubmitting a rejected question re-checks the duplicate guard:
    # another copy may have entered the bank meanwhile.
    digest = dup_hash(row.text_en, row.text_ur)
    await _check_duplicate(db, row.class_id, row.subject_id, digest, question_id)
    try:
        changed = (
            await db.session.execute(
                text(
                    "UPDATE qb_questions SET status = 'pending', submitted_at = now(),"
                    " reviewed_by = NULL, reviewed_at = NULL, review_note = NULL"
                    " WHERE id = :id AND status IN ('draft', 'rejected') RETURNING id"
                ),
                {"id": question_id},
            )
        ).scalar_one_or_none()
        if changed is None:  # raced with another transition
            raise HTTPException(status_code=409, detail="question state changed; reload")
    except IntegrityError:
        raise HTTPException(
            status_code=409,
            detail="a question with the same text already exists for this class and subject",
        ) from None
    return _out(await _row(db, question_id))


@router.post("/questions/{question_id}/withdraw", operation_id="questionbankWithdrawQuestion")
async def withdraw_question(
    question_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> QuestionOut:
    check_write_limit(db)
    row = await _visible_row(db, access, question_id)
    if row.author_id != db.user_id:
        raise not_found("question")
    if row.status != "pending":
        raise HTTPException(status_code=409, detail=f"a {row.status} question cannot be withdrawn")
    changed = (
        await db.session.execute(
            text(
                "UPDATE qb_questions SET status = 'draft', submitted_at = NULL"
                " WHERE id = :id AND status = 'pending' RETURNING id"
            ),
            {"id": question_id},
        )
    ).scalar_one_or_none()
    if changed is None:
        raise HTTPException(status_code=409, detail="question state changed; reload")
    return _out(await _row(db, question_id))


async def _decide(
    db: CurrentTenantDB,
    access: Access,
    question_id: UUID,
    status: str,
    note: str | None,
) -> QuestionOut:
    check_write_limit(db)
    row = await _row(db, question_id)
    if row is None or not branch_in_scope(access, APPROVE, row.branch_id):
        raise not_found("question")
    if row.author_id == db.user_id:
        raise HTTPException(
            status_code=403, detail="you cannot approve or reject your own question"
        )
    if row.status != "pending":
        raise HTTPException(
            status_code=409, detail=f"only a pending question can be decided (this is {row.status})"
        )
    changed = (
        await db.session.execute(
            text(
                "UPDATE qb_questions SET status = :status, reviewed_by = :by,"
                " reviewed_at = now(), review_note = :note"
                " WHERE id = :id AND status = 'pending' RETURNING id"
            ),
            {"status": status, "by": db.user_id, "note": note, "id": question_id},
        )
    ).scalar_one_or_none()
    if changed is None:
        raise HTTPException(status_code=409, detail="question state changed; reload")
    return _out(await _row(db, question_id))


@router.post("/questions/{question_id}/approve", operation_id="questionbankApproveQuestion")
async def approve_question(
    question_id: UUID,
    body: ApproveIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(APPROVE)],
) -> QuestionOut:
    return await _decide(db, access, question_id, "approved", body.note)


@router.post("/questions/{question_id}/reject", operation_id="questionbankRejectQuestion")
async def reject_question(
    question_id: UUID,
    body: RejectIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(APPROVE)],
) -> QuestionOut:
    return await _decide(db, access, question_id, "rejected", body.note)
