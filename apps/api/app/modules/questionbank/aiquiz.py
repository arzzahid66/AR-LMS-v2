"""AI quiz generator: draft questions from lesson/topic text (Phase 3).

Rule-based templates on this server (generator.py) — no external AI
service, no API key, no per-question cost, lesson text never leaves
the school. Gated by the questionbank module + `question_bank` flag
(module router) AND the `ai_quiz_generator` flag (here, off /
pilot-first). Only the questionbank teacher pen may generate, only
for a class + subject they may author for, and drafts are private to
their author. Accepting a reviewed draft inserts it into the
question bank as a normal DRAFT question: the bank's submit/approve
workflow (approver is never the author) still decides the bank.
Usage limits (Asia/Karachi day, counted on the insert-only
generations ledger): 10 generations per teacher, 20 per school,
200 drafts per school. The pasted source text is not stored.
"""

import hashlib
import json
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, StringConstraints, model_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.flags import require_flag
from app.core.rbac import Access, branch_in_scope, guard, not_found
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB
from app.modules.questionbank.common import (
    APPROVE,
    MANAGE,
    Difficulty,
    OptionOut,
    QuestionFields,
    Topic,
    can_author,
    check_write_limit,
    class_subject,
    dup_hash,
    require_taught,
)
from app.modules.questionbank.generator import generate_drafts

AI_FLAG = "ai_quiz_generator"
USER_DAILY_GENERATIONS = 10
SCHOOL_DAILY_GENERATIONS = 20
SCHOOL_DAILY_DRAFTS = 200

_RESP: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "Permission denied, or module/feature off"},
    404: {"model": ApiError, "description": "Not found (also outside your scope)"},
    409: {"model": ApiError, "description": "Duplicate question, or wrong workflow state"},
    422: {"model": ApiError, "description": "Subject not taught, or text too thin to draft from"},
    429: {"model": ApiError, "description": "Daily generation limit reached; try tomorrow"},
}

router = APIRouter(
    tags=["questionbank"], responses=_RESP, dependencies=[Depends(require_flag(AI_FLAG))]
)

SourceText = Annotated[str, StringConstraints(min_length=200, max_length=20000)]
GenQType = Literal["mcq", "true_false", "short"]
DraftStatus = Literal["draft", "accepted", "rejected"]


def _default_qtypes() -> list[GenQType]:
    return ["mcq", "true_false", "short"]


class GenerateIn(BaseModel):
    class_id: UUID
    subject_id: UUID
    topic: Topic
    # Exactly one source: a lesson of this class + subject, or pasted text.
    lesson_id: UUID | None = None
    source_text: SourceText | None = None
    count: Annotated[int, Field(ge=1, le=20)] = 10
    qtypes: list[GenQType] = Field(default_factory=_default_qtypes)
    difficulty: Difficulty = "easy"
    marks: Annotated[int, Field(ge=1, le=100)] = 1

    @model_validator(mode="after")
    def _one_source(self) -> "GenerateIn":
        if bool(self.lesson_id) == bool(self.source_text):
            raise ValueError("give exactly one of lesson_id or source_text")
        if not self.qtypes or len(set(self.qtypes)) != len(self.qtypes):
            raise ValueError("qtypes must list each type at most once")
        return self


class DraftOut(BaseModel):
    id: UUID
    generation_id: UUID
    class_id: UUID
    subject_id: UUID
    topic: str
    qtype: str
    difficulty: str
    marks: int
    text_en: str | None
    text_ur: str | None
    options: list[OptionOut]
    # Staff-only, author-only draft key (never a parent/student route).
    correct_option: str | None
    model_answer_en: str | None
    model_answer_ur: str | None
    source_sentence: str
    status: DraftStatus
    accepted_question_id: UUID | None
    created_at: datetime
    updated_at: datetime


class GenerateOut(BaseModel):
    generation_id: UUID
    requested_count: int
    generated_count: int
    drafts: list[DraftOut]
    usage: dict[str, int]  # today's counts vs limits, for the UI meter


_SELECT = (
    "SELECT id, generation_id, class_id, subject_id, topic, qtype, difficulty,"
    " marks, text_en, text_ur, options, correct_option, model_answer_en,"
    " model_answer_ur, source_sentence, status, accepted_question_id,"
    " author_id, created_at, updated_at FROM ai_quiz_drafts"
)


def _out(row: Any) -> DraftOut:
    data = row._asdict()
    data.pop("author_id", None)
    if isinstance(data["options"], str):
        data["options"] = json.loads(data["options"])
    return DraftOut(**data)


async def _own_draft(db: CurrentTenantDB, draft_id: UUID) -> Any:
    row = (await db.session.execute(text(_SELECT + " WHERE id = :id"), {"id": draft_id})).first()
    if row is None or row.author_id != db.user_id:  # drafts are author-private
        raise not_found("draft")
    return row


async def _lesson_text(
    db: CurrentTenantDB, access: Access, body: GenerateIn, branch_id: UUID
) -> str:
    row = (
        await db.session.execute(
            text(
                "SELECT class_id, subject_id, title_en, title_ur, description_en,"
                " description_ur, status, author_id FROM lms_lessons WHERE id = :id"
            ),
            {"id": body.lesson_id},
        )
    ).first()
    if (
        row is None
        or row.class_id != body.class_id
        or row.subject_id != body.subject_id
        or not (
            row.author_id == db.user_id
            or row.status == "published"
            or branch_in_scope(access, APPROVE, branch_id)
        )
    ):
        raise not_found("lesson")
    parts = [row.title_en, row.description_en, row.title_ur, row.description_ur]
    return "\n".join(p for p in parts if p)


async def _usage(db: CurrentTenantDB) -> dict[str, int]:
    """Today's (Asia/Karachi) generation/draft counts for user + school."""
    row = (
        await db.session.execute(
            text(
                "SELECT"
                " count(*) FILTER (WHERE author_id = :u)::int AS user_gens,"
                " count(*)::int AS school_gens,"
                " coalesce(sum(generated_count), 0)::int AS school_drafts"
                " FROM ai_quiz_generations"
                " WHERE (created_at AT TIME ZONE 'Asia/Karachi')::date"
                "     = (now() AT TIME ZONE 'Asia/Karachi')::date"
            ),
            {"u": db.user_id},
        )
    ).one()
    return {
        "user_generations_today": row.user_gens,
        "user_daily_limit": USER_DAILY_GENERATIONS,
        "school_generations_today": row.school_gens,
        "school_daily_limit": SCHOOL_DAILY_GENERATIONS,
        "school_drafts_today": row.school_drafts,
        "school_drafts_daily_limit": SCHOOL_DAILY_DRAFTS,
    }


def _check_limits(usage: dict[str, int], new_drafts: int) -> None:
    if (
        usage["user_generations_today"] >= USER_DAILY_GENERATIONS
        or usage["school_generations_today"] >= SCHOOL_DAILY_GENERATIONS
        or usage["school_drafts_today"] + new_drafts > SCHOOL_DAILY_DRAFTS
    ):
        raise HTTPException(
            status_code=429,
            detail="daily draft-question limit reached for today; please try tomorrow",
        )


@router.post("/ai-drafts/generate", operation_id="questionbankGenerateAiDrafts", status_code=201)
async def generate(
    body: GenerateIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> GenerateOut:
    check_write_limit(db, weight=1 + body.count // 10)
    pair = await class_subject(db, body.class_id, body.subject_id)
    if not await can_author(db, access, pair.branch_id, body.class_id, body.subject_id):
        raise not_found("class")
    require_taught(pair)
    source = (
        await _lesson_text(db, access, body, pair.branch_id)
        if body.lesson_id
        else (body.source_text or "")
    )
    drafts = generate_drafts(source, body.topic, body.count, list(body.qtypes))
    if not drafts:
        raise HTTPException(
            status_code=422,
            detail="not enough lesson text to draft questions from; add more sentences",
        )
    # Serialize limit checks per school so two teachers cannot race past.
    await db.session.execute(
        text("SELECT pg_advisory_xact_lock(hashtext('ai-quiz:' || :t))"),
        {"t": str(db.tenant_id)},
    )
    usage = await _usage(db)
    _check_limits(usage, len(drafts))
    generation_id = (
        await db.session.execute(
            text(
                "INSERT INTO ai_quiz_generations (class_id, subject_id, topic,"
                " source_kind, lesson_id, source_hash, requested_count,"
                " generated_count, author_id)"
                " VALUES (:c, :s, :topic, :kind, :lesson, :hash, :req, :gen, :author)"
                " RETURNING id"
            ),
            {
                "c": body.class_id,
                "s": body.subject_id,
                "topic": body.topic,
                "kind": "lesson" if body.lesson_id else "text",
                "lesson": body.lesson_id,
                "hash": hashlib.sha256(source.encode()).hexdigest(),
                "req": body.count,
                "gen": len(drafts),
                "author": db.user_id,
            },
        )
    ).scalar_one()
    rows = []
    for d in drafts:
        options = [
            {
                "key": o["key"],
                "text_en": None if d.urdu else o["text"],
                "text_ur": o["text"] if d.urdu else None,
            }
            for o in d.options
        ]
        row = (
            await db.session.execute(
                text(
                    "INSERT INTO ai_quiz_drafts (generation_id, class_id, subject_id,"
                    " topic, qtype, difficulty, marks, text_en, text_ur, options,"
                    " correct_option, model_answer_en, model_answer_ur,"
                    " source_sentence, author_id)"
                    " VALUES (:g, :c, :s, :topic, :qt, :diff, :marks, :te, :tu,"
                    " CAST(:opts AS jsonb), :corr, :mae, :mau, :src, :author)"
                    " RETURNING id"
                ),
                {
                    "g": generation_id,
                    "c": body.class_id,
                    "s": body.subject_id,
                    "topic": body.topic,
                    "qt": d.qtype,
                    "diff": body.difficulty,
                    "marks": body.marks,
                    "te": None if d.urdu else d.text,
                    "tu": d.text if d.urdu else None,
                    "opts": json.dumps(options),
                    "corr": d.correct_option,
                    "mae": None if d.urdu else d.model_answer,
                    "mau": d.model_answer if d.urdu else None,
                    "src": d.source_sentence,
                    "author": db.user_id,
                },
            )
        ).scalar_one()
        rows.append(await _own_draft(db, row))
    usage = await _usage(db)
    return GenerateOut(
        generation_id=generation_id,
        requested_count=body.count,
        generated_count=len(rows),
        drafts=[_out(r) for r in rows],
        usage=usage,
    )


@router.get("/ai-drafts", operation_id="questionbankListAiDrafts")
async def list_drafts(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
    status: DraftStatus | None = None,
    limit: int = 100,
) -> list[DraftOut]:
    if not 1 <= limit <= 200:
        raise HTTPException(status_code=422, detail="limit must be between 1 and 200")
    rows = (
        await db.session.execute(
            text(
                _SELECT + " WHERE author_id = :u"
                " AND (CAST(:status AS text) IS NULL OR status = :status)"
                " ORDER BY created_at DESC, id LIMIT :limit"
            ),
            {"u": db.user_id, "status": status, "limit": limit},
        )
    ).all()
    return [_out(r) for r in rows]


@router.get("/ai-drafts/usage", operation_id="questionbankAiDraftUsage")
async def usage(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> dict[str, int]:
    return await _usage(db)


@router.patch("/ai-drafts/{draft_id}", operation_id="questionbankUpdateAiDraft")
async def update_draft(
    draft_id: UUID,
    body: QuestionFields,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> DraftOut:
    """Teacher edits a draft before accepting it (same shape as a bank
    question, so an accepted draft is always a valid bank question)."""
    check_write_limit(db)
    row = await _own_draft(db, draft_id)
    if row.status != "draft":
        raise HTTPException(status_code=409, detail=f"a {row.status} draft cannot be edited")
    updated = (
        await db.session.execute(
            text(
                "UPDATE ai_quiz_drafts SET topic = :topic, qtype = :qtype,"
                " difficulty = :difficulty, marks = :marks, text_en = :text_en,"
                " text_ur = :text_ur, options = CAST(:options AS jsonb),"
                " correct_option = :correct_option, model_answer_en = :model_answer_en,"
                " model_answer_ur = :model_answer_ur"
                " WHERE id = :id AND status = 'draft' RETURNING id"
            ),
            {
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
                "id": draft_id,
            },
        )
    ).first()
    if updated is None:
        raise HTTPException(status_code=409, detail="draft state changed; reload")
    return _out(await _own_draft(db, draft_id))


@router.post("/ai-drafts/{draft_id}/accept", operation_id="questionbankAcceptAiDraft")
async def accept_draft(
    draft_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> DraftOut:
    """Teacher approval: the reviewed draft enters the question bank as
    a normal draft question (submit/approve workflow still applies)."""
    check_write_limit(db)
    row = await _own_draft(db, draft_id)
    if row.status != "draft":
        raise HTTPException(status_code=409, detail=f"a {row.status} draft cannot be accepted")
    pair = await class_subject(db, row.class_id, row.subject_id)
    if not await can_author(db, access, pair.branch_id, row.class_id, row.subject_id):
        raise not_found("draft")
    # Re-validate the stored shape before it becomes a bank question.
    options = json.loads(row.options) if isinstance(row.options, str) else row.options
    fields = QuestionFields(
        topic=row.topic,
        qtype=row.qtype,
        difficulty=row.difficulty,
        marks=row.marks,
        text_en=row.text_en,
        text_ur=row.text_ur,
        options=options,
        correct_option=row.correct_option,
        model_answer_en=row.model_answer_en,
        model_answer_ur=row.model_answer_ur,
    )
    digest = dup_hash(fields.text_en, fields.text_ur)
    dup = (
        await db.session.execute(
            text(
                "SELECT id FROM qb_questions WHERE class_id = :c AND subject_id = :s"
                " AND dup_hash = :h AND status <> 'rejected' LIMIT 1"
            ),
            {"c": row.class_id, "s": row.subject_id, "h": digest},
        )
    ).first()
    if dup is not None:
        raise HTTPException(
            status_code=409,
            detail="a question with the same text already exists for this class and subject",
        )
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
                {
                    "c": row.class_id,
                    "s": row.subject_id,
                    "topic": fields.topic,
                    "qtype": fields.qtype,
                    "difficulty": fields.difficulty,
                    "marks": fields.marks,
                    "text_en": fields.text_en,
                    "text_ur": fields.text_ur,
                    "options": json.dumps([o.model_dump() for o in fields.options]),
                    "correct_option": fields.correct_option,
                    "model_answer_en": fields.model_answer_en,
                    "model_answer_ur": fields.model_answer_ur,
                    "author": db.user_id,
                    "dup_hash": digest,
                },
            )
        ).scalar_one()
    except IntegrityError:
        raise HTTPException(
            status_code=409,
            detail="a question with the same text already exists for this class and subject",
        ) from None
    updated = (
        await db.session.execute(
            text(
                "UPDATE ai_quiz_drafts SET status = 'accepted',"
                " accepted_question_id = :q, reviewed_by = :u, reviewed_at = now()"
                " WHERE id = :id AND status = 'draft' RETURNING id"
            ),
            {"q": question_id, "u": db.user_id, "id": draft_id},
        )
    ).first()
    if updated is None:  # raced accept/reject: whole transaction rolls back
        raise HTTPException(status_code=409, detail="draft state changed; reload")
    return _out(await _own_draft(db, draft_id))


@router.post("/ai-drafts/{draft_id}/reject", operation_id="questionbankRejectAiDraft")
async def reject_draft(
    draft_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> DraftOut:
    check_write_limit(db)
    row = await _own_draft(db, draft_id)
    if row.status != "draft":
        raise HTTPException(status_code=409, detail=f"a {row.status} draft cannot be rejected")
    updated = (
        await db.session.execute(
            text(
                "UPDATE ai_quiz_drafts SET status = 'rejected',"
                " reviewed_by = :u, reviewed_at = now()"
                " WHERE id = :id AND status = 'draft' RETURNING id"
            ),
            {"u": db.user_id, "id": draft_id},
        )
    ).first()
    if updated is None:
        raise HTTPException(status_code=409, detail="draft state changed; reload")
    return _out(await _own_draft(db, draft_id))
