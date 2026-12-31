"""Papers: compose from approved questions, print-ready data (Phase 3).

A paper belongs to a class + subject and is composed in sections
from approved questions of that same class + subject only. Total
marks are always computed from the items (per-paper override wins),
never stored. Only the author edits a draft; finalizing locks the
composition. The print view carries no correct answers or model
answers; the answer key is a separate staff-only endpoint.
"""

import json
from datetime import datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import text

from app.core.rbac import Access, branch_in_scope, guard, not_found
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB
from app.modules.questionbank.common import (
    APPROVE,
    MANAGE,
    Difficulty,
    Instructions,
    Label,
    Marks,
    OptionOut,
    QType,
    Title,
    can_author,
    check_write_limit,
    class_subject,
    composition_weight,
    paper_visible,
    require_qb_key_reader,
    require_qb_reader,
    require_taught,
)

_RESP: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "Permission denied, or module/feature off"},
    404: {"model": ApiError, "description": "Not found (also outside your scope)"},
    409: {"model": ApiError, "description": "Paper is final, or empty"},
    422: {"model": ApiError, "description": "Question not approved for this class/subject"},
    429: {"model": ApiError, "description": "Too many changes; wait a minute"},
}

router = APIRouter(tags=["questionbank"], responses=_RESP)


class QbPaperFields(BaseModel):
    title: Title
    exam_label: Label | None = None
    duration_minutes: Annotated[int, Field(ge=5, le=600)] | None = None
    instructions_en: Instructions | None = None
    instructions_ur: Instructions | None = None


class QbPaperIn(QbPaperFields):
    class_id: UUID
    subject_id: UUID


class QbPaperUpdateIn(QbPaperFields):
    """Draft metadata edit. ``expected_fields`` is the title/label/
    duration/instructions the page loaded: if the stored paper no
    longer matches, the save is refused instead of silently putting
    back what another save changed. Required, so a page cached from
    before this guard cannot blind-save (422)."""

    expected_fields: QbPaperFields


class QbPaperQuestionIn(BaseModel):
    question_id: UUID
    marks_override: Marks | None = None


class QbPaperSectionIn(BaseModel):
    title_en: Title | None = None
    title_ur: Title | None = None
    instructions_en: Instructions | None = None
    instructions_ur: Instructions | None = None
    questions: list[QbPaperQuestionIn] = Field(default_factory=list, max_length=200)

    @model_validator(mode="after")
    def _has_title(self) -> "QbPaperSectionIn":
        if not self.title_en and not self.title_ur:
            raise ValueError("each section needs an English or Urdu title")
        return self


class CompositionIn(BaseModel):
    """The whole composition, replaced atomically while drafting.

    ``expected_sections`` is the composition the page loaded (empty for
    a paper with no sections yet): if the stored composition no longer
    matches it, the save is refused instead of silently putting back
    sections/questions another save removed or changed. Required, so a
    page cached from before this guard cannot blind-save (422)."""

    sections: list[QbPaperSectionIn] = Field(default_factory=list, max_length=20)
    expected_sections: list[QbPaperSectionIn] = Field(max_length=20)

    @model_validator(mode="after")
    def _unique_questions(self) -> "CompositionIn":
        for sections in (self.sections, self.expected_sections):
            ids = [q.question_id for s in sections for q in s.questions]
            if len(set(ids)) != len(ids):
                raise ValueError("a question may appear only once in a paper")
            if len(ids) > 500:
                raise ValueError("a paper may hold at most 500 questions")
        return self


class QbPaperOut(BaseModel):
    id: UUID
    class_id: UUID
    class_name: str
    branch_id: UUID
    subject_id: UUID
    subject_name: str
    title: str
    exam_label: str | None
    duration_minutes: int | None
    instructions_en: str | None
    instructions_ur: str | None
    status: Literal["draft", "final"]
    author_id: UUID
    author_name: str | None
    total_marks: int  # computed from the items, never stored
    question_count: int
    finalized_at: datetime | None
    created_at: datetime
    updated_at: datetime


class QbPaperQuestionOut(BaseModel):
    question_id: UUID
    number: int  # continuous across sections, for print
    topic: str
    qtype: QType
    difficulty: Difficulty
    marks: int  # effective marks in this paper
    text_en: str | None
    text_ur: str | None
    options: list[OptionOut]
    # No correct_option / model answer here, ever: this shape feeds
    # the printed paper students see.


class QbPaperSectionOut(BaseModel):
    id: UUID
    title_en: str | None
    title_ur: str | None
    instructions_en: str | None
    instructions_ur: str | None
    section_marks: int
    questions: list[QbPaperQuestionOut]


class QbPaperDetailOut(QbPaperOut):
    sections: list[QbPaperSectionOut]


class AnswerKeyItem(BaseModel):
    number: int
    section_title_en: str | None
    section_title_ur: str | None
    question_id: UUID
    qtype: QType
    marks: int
    correct_option: str | None
    model_answer_en: str | None
    model_answer_ur: str | None


class AnswerKeyOut(BaseModel):
    paper_id: UUID
    title: str
    total_marks: int
    items: list[AnswerKeyItem]


_SELECT = (
    "SELECT p.id, p.class_id, c.name AS class_name, c.branch_id, p.subject_id,"
    " sub.name AS subject_name, p.title, p.exam_label, p.duration_minutes,"
    " p.instructions_en, p.instructions_ur, p.status, p.author_id,"
    " st.name AS author_name, p.finalized_at, p.created_at, p.updated_at,"
    " coalesce((SELECT sum(coalesce(pq.marks_override, q.marks))"
    "   FROM qb_paper_questions pq JOIN qb_questions q ON q.id = pq.question_id"
    "   WHERE pq.paper_id = p.id), 0) AS total_marks,"
    " (SELECT count(*) FROM qb_paper_questions pq WHERE pq.paper_id = p.id)"
    "   AS question_count"
    " FROM qb_papers p"
    " JOIN classes c ON c.id = p.class_id"
    " JOIN subjects sub ON sub.id = p.subject_id"
    " LEFT JOIN staff st ON st.user_id = p.author_id"
)


def _out(row: Any) -> QbPaperOut:
    data = row._asdict()
    data["total_marks"] = int(data["total_marks"])
    data["question_count"] = int(data["question_count"])
    return QbPaperOut(**data)


async def _row(db: CurrentTenantDB, paper_id: UUID) -> Any:
    return (await db.session.execute(text(_SELECT + " WHERE p.id = :id"), {"id": paper_id})).first()


async def _visible_row(db: CurrentTenantDB, access: Access, paper_id: UUID) -> Any:
    row = await _row(db, paper_id)
    if row is None or not paper_visible(access, db.user_id, row):
        raise not_found("paper")
    return row


async def _detail(db: CurrentTenantDB, row: Any) -> QbPaperDetailOut:
    sections = (
        await db.session.execute(
            text(
                "SELECT id, title_en, title_ur, instructions_en, instructions_ur"
                " FROM qb_paper_sections WHERE paper_id = :p ORDER BY sort_order, id"
            ),
            {"p": row.id},
        )
    ).all()
    items = (
        await db.session.execute(
            text(
                "SELECT pq.section_id, pq.question_id, q.topic, q.qtype, q.difficulty,"
                " coalesce(pq.marks_override, q.marks) AS marks, q.text_en, q.text_ur,"
                " q.options"
                " FROM qb_paper_questions pq JOIN qb_questions q ON q.id = pq.question_id"
                " JOIN qb_paper_sections sec ON sec.id = pq.section_id"
                " WHERE pq.paper_id = :p ORDER BY sec.sort_order, pq.sort_order, pq.id"
            ),
            {"p": row.id},
        )
    ).all()
    by_section: dict[UUID, list[QbPaperQuestionOut]] = {s.id: [] for s in sections}
    number = 0
    for item in items:
        number += 1
        options = item.options
        if isinstance(options, str):
            options = json.loads(options)
        by_section[item.section_id].append(
            QbPaperQuestionOut(
                question_id=item.question_id,
                number=number,
                topic=item.topic,
                qtype=item.qtype,
                difficulty=item.difficulty,
                marks=int(item.marks),
                text_en=item.text_en,
                text_ur=item.text_ur,
                options=[OptionOut(**o) for o in options],
            )
        )
    base = _out(row)
    return QbPaperDetailOut(
        **base.model_dump(),
        sections=[
            QbPaperSectionOut(
                id=s.id,
                title_en=s.title_en,
                title_ur=s.title_ur,
                instructions_en=s.instructions_en,
                instructions_ur=s.instructions_ur,
                section_marks=sum(q.marks for q in by_section[s.id]),
                questions=by_section[s.id],
            )
            for s in sections
        ],
    )


@router.get("/papers", operation_id="questionbankListPapers")
async def list_papers(
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_qb_reader)],
    class_id: UUID | None = None,
    subject_id: UUID | None = None,
    status: Literal["draft", "final"] | None = None,
    mine: bool = False,
    limit: int = 200,
) -> list[QbPaperOut]:
    if not 1 <= limit <= 500:
        raise HTTPException(status_code=422, detail="limit must be between 1 and 500")
    view_branches = access.allowed_branch_ids("questionbank.view")
    manage_branches = access.allowed_branch_ids(MANAGE)
    approve_branches = access.allowed_branch_ids(APPROVE)
    rows = (
        await db.session.execute(
            text(
                _SELECT + " WHERE (p.author_id = :uid"
                "   OR (p.status = 'final' AND ("
                "     :view_all OR c.branch_id = ANY(CAST(:view_ids AS uuid[]))"
                "     OR :manage_all OR c.branch_id = ANY(CAST(:manage_ids AS uuid[]))))"
                "   OR (p.status = 'draft' AND ("
                "     :approve_all OR c.branch_id = ANY(CAST(:approve_ids AS uuid[])))))"
                " AND (CAST(:class_id AS uuid) IS NULL OR p.class_id = :class_id)"
                " AND (CAST(:subject_id AS uuid) IS NULL OR p.subject_id = :subject_id)"
                " AND (CAST(:status AS text) IS NULL OR p.status = :status)"
                " AND (NOT :mine OR p.author_id = :uid)"
                " ORDER BY p.created_at DESC, p.id DESC LIMIT :limit"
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
                "mine": mine,
                "limit": limit,
            },
        )
    ).all()
    return [_out(r) for r in rows]


@router.post("/papers", operation_id="questionbankCreatePaper", status_code=201)
async def create_paper(
    body: QbPaperIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> QbPaperDetailOut:
    check_write_limit(db)
    pair = await class_subject(db, body.class_id, body.subject_id)
    if not await can_author(db, access, pair.branch_id, body.class_id, body.subject_id):
        raise not_found("class")
    require_taught(pair)
    paper_id = (
        await db.session.execute(
            text(
                "INSERT INTO qb_papers (class_id, subject_id, title, exam_label,"
                " duration_minutes, instructions_en, instructions_ur, author_id)"
                " VALUES (:c, :s, :title, :exam_label, :duration, :ien, :iur, :author)"
                " RETURNING id"
            ),
            {
                "c": body.class_id,
                "s": body.subject_id,
                "title": body.title,
                "exam_label": body.exam_label,
                "duration": body.duration_minutes,
                "ien": body.instructions_en,
                "iur": body.instructions_ur,
                "author": db.user_id,
            },
        )
    ).scalar_one()
    return await _detail(db, await _row(db, paper_id))


@router.get("/papers/{paper_id}", operation_id="questionbankGetPaper")
async def get_paper(
    paper_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_qb_reader)],
) -> QbPaperDetailOut:
    return await _detail(db, await _visible_row(db, access, paper_id))


async def _lock_paper(db: CurrentTenantDB, paper_id: UUID) -> None:
    """Lock the paper row for the rest of this request's transaction.

    Every paper write (metadata, composition, finalize) takes this
    one lock first, so a finalize and an author's edit can never
    interleave: whoever waits re-reads the paper after the winner
    commits and sees its true status (security S2). RLS keeps the
    lock inside the caller's school."""
    await db.session.execute(
        text("SELECT id FROM qb_papers WHERE id = :id FOR UPDATE"), {"id": paper_id}
    )


async def _own_draft(db: CurrentTenantDB, access: Access, paper_id: UUID) -> Any:
    await _visible_row(db, access, paper_id)  # 404 semantics first, no lock for strangers
    await _lock_paper(db, paper_id)
    row = await _row(db, paper_id)  # fresh read under the lock
    if row is None or not paper_visible(access, db.user_id, row):
        raise not_found("paper")
    if row.author_id != db.user_id:
        raise HTTPException(status_code=403, detail="only the paper's author may change it")
    if row.status != "draft":
        raise HTTPException(status_code=409, detail="a final paper cannot be changed")
    return row


@router.patch("/papers/{paper_id}", operation_id="questionbankUpdatePaper")
async def update_paper(
    paper_id: UUID,
    body: QbPaperUpdateIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> QbPaperDetailOut:
    check_write_limit(db)
    row = await _own_draft(db, access, paper_id)
    exp = body.expected_fields
    stored_meta = (
        row.title,
        row.exam_label,
        row.duration_minutes,
        row.instructions_en,
        row.instructions_ur,
    )
    loaded_meta = (
        exp.title,
        exp.exam_label,
        exp.duration_minutes,
        exp.instructions_en,
        exp.instructions_ur,
    )
    if stored_meta != loaded_meta:
        raise HTTPException(
            status_code=409,
            detail="someone else changed this paper's details; reload the page",
        )
    changed = (
        await db.session.execute(
            text(
                "UPDATE qb_papers SET title = :title, exam_label = :exam_label,"
                " duration_minutes = :duration, instructions_en = :ien,"
                " instructions_ur = :iur WHERE id = :id AND status = 'draft'"
                " RETURNING id"
            ),
            {
                "id": paper_id,
                "title": body.title,
                "exam_label": body.exam_label,
                "duration": body.duration_minutes,
                "ien": body.instructions_en,
                "iur": body.instructions_ur,
            },
        )
    ).scalar_one_or_none()
    if changed is None:  # belt and braces behind the row lock (S2)
        raise HTTPException(status_code=409, detail="a final paper cannot be changed")
    return await _detail(db, await _row(db, paper_id))


async def _require_composition_unchanged(
    db: CurrentTenantDB, paper_id: UUID, expected: list[QbPaperSectionIn]
) -> None:
    """Refuse (409, nothing written) when the stored composition is no
    longer the one the page loaded. Runs under the paper-row lock
    ``_own_draft`` already took, so no other composition/finalize
    write can interleave between compare and replace. Marks compare
    as effective marks: the loaded page only sees effective marks, so
    an override equal to the question's own marks and no override are
    the same loaded state."""
    sections = (
        await db.session.execute(
            text(
                "SELECT id, title_en, title_ur, instructions_en, instructions_ur"
                " FROM qb_paper_sections WHERE paper_id = :p ORDER BY sort_order, id"
            ),
            {"p": paper_id},
        )
    ).all()
    items = (
        await db.session.execute(
            text(
                "SELECT pq.section_id, pq.question_id,"
                " coalesce(pq.marks_override, q.marks) AS marks"
                " FROM qb_paper_questions pq JOIN qb_questions q ON q.id = pq.question_id"
                " JOIN qb_paper_sections sec ON sec.id = pq.section_id"
                " WHERE pq.paper_id = :p ORDER BY sec.sort_order, pq.sort_order, pq.id"
            ),
            {"p": paper_id},
        )
    ).all()
    by_section: dict[UUID, list[tuple[UUID, int]]] = {s.id: [] for s in sections}
    for item in items:
        by_section[item.section_id].append((item.question_id, int(item.marks)))
    stored = [
        (s.title_en, s.title_ur, s.instructions_en, s.instructions_ur, by_section[s.id])
        for s in sections
    ]
    expected_ids = [q.question_id for s in expected for q in s.questions]
    own_marks: dict[UUID, int] = {}
    if expected_ids:
        own_marks = {
            r.id: int(r.marks)
            for r in (
                await db.session.execute(
                    text("SELECT id, marks FROM qb_questions WHERE id = ANY(CAST(:ids AS uuid[]))"),
                    {"ids": expected_ids},
                )
            ).all()
        }
    loaded = [
        (
            s.title_en,
            s.title_ur,
            s.instructions_en,
            s.instructions_ur,
            [
                (
                    q.question_id,
                    q.marks_override
                    if q.marks_override is not None
                    else own_marks.get(q.question_id),
                )
                for q in s.questions
            ],
        )
        for s in expected
    ]
    if loaded != stored:
        raise HTTPException(
            status_code=409,
            detail="someone else changed this paper's composition; reload the page",
        )


@router.put("/papers/{paper_id}/composition", operation_id="questionbankSetComposition")
async def set_composition(
    paper_id: UUID,
    body: CompositionIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> QbPaperDetailOut:
    # Weighted by rows replaced, not a flat 1: one PUT can delete +
    # insert 520 rows (security S3).
    check_write_limit(
        db,
        composition_weight(len(body.sections), sum(len(s.questions) for s in body.sections)),
    )
    paper = await _own_draft(db, access, paper_id)
    wanted = [q.question_id for s in body.sections for q in s.questions]
    if wanted:
        found = {
            r.id: r
            for r in (
                await db.session.execute(
                    text(
                        "SELECT id, class_id, subject_id, status FROM qb_questions"
                        " WHERE id = ANY(CAST(:ids AS uuid[]))"
                    ),
                    {"ids": wanted},
                )
            ).all()
        }
        bad = [
            str(qid)
            for qid in wanted
            if qid not in found
            or found[qid].status != "approved"
            or found[qid].class_id != paper.class_id
            or found[qid].subject_id != paper.subject_id
        ]
        if bad:
            raise HTTPException(
                status_code=422,
                detail=(
                    "only approved questions of this class and subject may be used; "
                    f"not usable: {', '.join(bad)}"
                ),
            )
    await _require_composition_unchanged(db, paper_id, body.expected_sections)
    await db.session.execute(
        text("DELETE FROM qb_paper_questions WHERE paper_id = :p"), {"p": paper_id}
    )
    await db.session.execute(
        text("DELETE FROM qb_paper_sections WHERE paper_id = :p"), {"p": paper_id}
    )
    for s_index, section in enumerate(body.sections):
        section_id = (
            await db.session.execute(
                text(
                    "INSERT INTO qb_paper_sections (paper_id, title_en, title_ur,"
                    " instructions_en, instructions_ur, sort_order)"
                    " VALUES (:p, :ten, :tur, :ien, :iur, :sort) RETURNING id"
                ),
                {
                    "p": paper_id,
                    "ten": section.title_en,
                    "tur": section.title_ur,
                    "ien": section.instructions_en,
                    "iur": section.instructions_ur,
                    "sort": s_index,
                },
            )
        ).scalar_one()
        for q_index, item in enumerate(section.questions):
            await db.session.execute(
                text(
                    "INSERT INTO qb_paper_questions (paper_id, section_id, question_id,"
                    " sort_order, marks_override) VALUES (:p, :sec, :q, :sort, :marks)"
                ),
                {
                    "p": paper_id,
                    "sec": section_id,
                    "q": item.question_id,
                    "sort": q_index,
                    "marks": item.marks_override,
                },
            )
    return await _detail(db, await _row(db, paper_id))


@router.post("/papers/{paper_id}/finalize", operation_id="questionbankFinalizePaper")
async def finalize_paper(
    paper_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_qb_reader)],
) -> QbPaperDetailOut:
    check_write_limit(db)
    row = await _visible_row(db, access, paper_id)
    if row.author_id != db.user_id and not branch_in_scope(access, APPROVE, row.branch_id):
        raise HTTPException(
            status_code=403, detail="only the author or an approver may finalize a paper"
        )
    # Same paper-row lock as the author's edits, taken before the
    # emptiness check: the composition judged here is the one that
    # gets locked, never a half-replaced one (security S2).
    await _lock_paper(db, paper_id)
    row = await _row(db, paper_id)
    if row is None or not paper_visible(access, db.user_id, row):
        raise not_found("paper")
    if row.status != "draft":
        raise HTTPException(status_code=409, detail="paper is already final")
    detail = await _detail(db, row)
    if detail.question_count == 0:
        raise HTTPException(status_code=409, detail="an empty paper cannot be finalized")
    if any(not s.questions for s in detail.sections):
        raise HTTPException(
            status_code=409, detail="every section needs at least one question to finalize"
        )
    changed = (
        await db.session.execute(
            text(
                "UPDATE qb_papers SET status = 'final', finalized_at = now()"
                " WHERE id = :id AND status = 'draft' RETURNING id"
            ),
            {"id": paper_id},
        )
    ).scalar_one_or_none()
    if changed is None:
        raise HTTPException(status_code=409, detail="paper state changed; reload")
    return await _detail(db, await _row(db, paper_id))


@router.get("/papers/{paper_id}/print", operation_id="questionbankPrintPaper")
async def print_paper(
    paper_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_qb_reader)],
) -> QbPaperDetailOut:
    """Print-ready data: header, sections, numbered questions with
    options and marks. Never carries correct/model answers."""
    return await _detail(db, await _visible_row(db, access, paper_id))


@router.get("/papers/{paper_id}/answer-key", operation_id="questionbankAnswerKey")
async def answer_key(
    paper_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_qb_key_reader)],
) -> AnswerKeyOut:
    """Staff-only marking key (security S1). The guard needs manage
    or approve, so a view-only login, parent or student never
    reaches it. A draft's composition is exam-sensitive until
    final, so its key follows draft visibility: the author, or an
    approver in branch scope — a non-author teacher with manage
    gets 404, exactly as for detail/print. A final paper's key is
    manage or approve in branch scope."""
    row = await _row(db, paper_id)
    if row is None:
        raise not_found("paper")
    if row.status == "draft":
        allowed = row.author_id == db.user_id or branch_in_scope(access, APPROVE, row.branch_id)
    else:
        allowed = branch_in_scope(access, MANAGE, row.branch_id) or branch_in_scope(
            access, APPROVE, row.branch_id
        )
    if not allowed:
        raise not_found("paper")
    items = (
        await db.session.execute(
            text(
                "SELECT sec.title_en AS section_title_en, sec.title_ur AS section_title_ur,"
                " pq.question_id, q.qtype, coalesce(pq.marks_override, q.marks) AS marks,"
                " q.correct_option, q.model_answer_en, q.model_answer_ur"
                " FROM qb_paper_questions pq"
                " JOIN qb_questions q ON q.id = pq.question_id"
                " JOIN qb_paper_sections sec ON sec.id = pq.section_id"
                " WHERE pq.paper_id = :p ORDER BY sec.sort_order, pq.sort_order, pq.id"
            ),
            {"p": paper_id},
        )
    ).all()
    return AnswerKeyOut(
        paper_id=paper_id,
        title=row.title,
        total_marks=int(row.total_marks),
        items=[
            AnswerKeyItem(number=i + 1, **{**r._asdict(), "marks": int(r.marks)})
            for i, r in enumerate(items)
        ],
    )
