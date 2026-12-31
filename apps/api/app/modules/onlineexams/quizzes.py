"""Online exams/quiz: staff build + results (Phase 3).

Gated by module `onlineexams` (router mount) and flag `online_exams`
(here), pilot-first. Permissions: onlineexams.view (read published
quizzes in branch scope), onlineexams.write (the teacher's pen: build
only for a class + subject they teach, only their own drafts/results),
onlineexams.manage (the office, branch scope). A quiz is built only
from APPROVED mcq/true_false question-bank questions of the same
class + subject, snapshotted at build time; no answer key is ever
returned by this module (staff or parent). Draft -> published ->
closed; unpublish only before any attempt. Out-of-scope = 404.
"""

from datetime import UTC, datetime
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import AfterValidator, BaseModel, Field, StringConstraints, model_validator
from sqlalchemy import text

from app.core.flags import require_flag
from app.core.ratelimit import FixedWindowLimiter
from app.core.rbac import DENIED, Access, branch_in_scope, load_access, load_own_staff, not_found
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB

FLAG = "online_exams"
VIEW = "onlineexams.view"
WRITE = "onlineexams.write"
MANAGE = "onlineexams.manage"

WRITE_LIMITER = FixedWindowLimiter(limit=60, window_seconds=60)


def check_write_limit(db: CurrentTenantDB, weight: int = 1) -> None:
    key = f"onlineexams-write:{db.tenant_id}:{db.user_id}"
    if not WRITE_LIMITER.allow(key, weight):
        raise HTTPException(
            status_code=429,
            detail="too many changes; please wait a minute",
            headers={"Retry-After": str(WRITE_LIMITER.retry_after(key, weight))},
        )


def _no_nul(value: str) -> str:
    if "\x00" in value:
        raise ValueError("must not contain a NUL character")
    return value


Title = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=200),
    AfterValidator(_no_nul),
]
Instructions = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=2000),
    AfterValidator(_no_nul),
]
Status = Literal["draft", "published", "closed"]


class QuizFields(BaseModel):
    title_en: Title | None = None
    title_ur: Title | None = None
    instructions_en: Instructions | None = None
    instructions_ur: Instructions | None = None
    duration_minutes: Annotated[int, Field(ge=1, le=180)]
    opens_at: datetime | None = None
    closes_at: datetime | None = None
    question_ids: list[UUID] = Field(min_length=1, max_length=100)

    @model_validator(mode="after")
    def _shape(self) -> "QuizFields":
        if not self.title_en and not self.title_ur:
            raise ValueError("quiz needs an English or Urdu title")
        if len(set(self.question_ids)) != len(self.question_ids):
            raise ValueError("question_ids must not repeat")
        if self.opens_at and self.closes_at and self.closes_at <= self.opens_at:
            raise ValueError("closes_at must be after opens_at")
        return self


class QuizIn(QuizFields):
    class_id: UUID
    subject_id: UUID


class QuizMetaFields(BaseModel):
    """The title/instructions/duration/window the edit page loaded."""

    title_en: Title | None = None
    title_ur: Title | None = None
    instructions_en: Instructions | None = None
    instructions_ur: Instructions | None = None
    duration_minutes: Annotated[int, Field(ge=1, le=180)]
    opens_at: datetime | None = None
    closes_at: datetime | None = None

    @model_validator(mode="after")
    def _shape(self) -> "QuizMetaFields":
        if not self.title_en and not self.title_ur:
            raise ValueError("quiz needs an English or Urdu title")
        if self.opens_at and self.closes_at and self.closes_at <= self.opens_at:
            raise ValueError("closes_at must be after opens_at")
        return self


class QuizUpdateIn(QuizFields):
    """Full-replace draft edit. ``expected_question_ids`` is the ordered
    question list the page loaded and ``expected_fields`` the loaded
    title/instructions/duration/window: if either no longer matches
    the stored quiz, the save is refused instead of silently putting
    back what another save changed. Both required, so a page cached
    from before these guards cannot blind-save (422)."""

    expected_question_ids: list[UUID] = Field(max_length=100)
    expected_fields: QuizMetaFields

    @model_validator(mode="after")
    def _expected_unique(self) -> "QuizUpdateIn":
        if len(set(self.expected_question_ids)) != len(self.expected_question_ids):
            raise ValueError("expected_question_ids must not repeat")
        return self


class OptionOut(BaseModel):
    key: str
    text_en: str | None = None
    text_ur: str | None = None


class QuizQuestionOut(BaseModel):
    id: UUID  # online_quiz_questions snapshot id (answers name this)
    question_id: UUID  # source question-bank id
    sort_order: int
    qtype: Literal["mcq", "true_false"]
    text_en: str | None
    text_ur: str | None
    options: list[OptionOut]
    marks: int
    # No correct_option: the key never leaves the database via this module.


class QuizOut(BaseModel):
    id: UUID
    class_id: UUID
    class_name: str
    branch_id: UUID
    subject_id: UUID
    subject_name: str
    title_en: str | None
    title_ur: str | None
    instructions_en: str | None
    instructions_ur: str | None
    duration_minutes: int
    opens_at: datetime | None
    closes_at: datetime | None
    status: Status
    author_id: UUID
    author_name: str | None
    question_count: int
    total_marks: int
    attempt_count: int
    published_at: datetime | None
    closed_at: datetime | None
    created_at: datetime
    updated_at: datetime
    questions: list[QuizQuestionOut] = []


class AttemptResultOut(BaseModel):
    id: UUID
    student_id: UUID
    student_name: str
    status: Literal["in_progress", "submitted", "expired"]
    started_at: datetime
    expires_at: datetime
    submitted_at: datetime | None
    score: int | None
    total_marks: int


_SELECT = (
    "SELECT q.id, q.class_id, c.name AS class_name, c.branch_id, q.subject_id,"
    " sub.name AS subject_name, q.title_en, q.title_ur, q.instructions_en,"
    " q.instructions_ur, q.duration_minutes, q.opens_at, q.closes_at, q.status,"
    " q.author_id, st.name AS author_name, q.published_at, q.closed_at,"
    " q.created_at, q.updated_at,"
    " (SELECT count(*) FROM online_quiz_questions qq WHERE qq.quiz_id = q.id)"
    "   AS question_count,"
    " (SELECT coalesce(sum(marks),0) FROM online_quiz_questions qq WHERE qq.quiz_id = q.id)"
    "   AS total_marks,"
    " (SELECT count(*) FROM online_quiz_attempts a WHERE a.quiz_id = q.id) AS attempt_count"
    " FROM online_quizzes q"
    " JOIN classes c ON c.id = q.class_id"
    " JOIN subjects sub ON sub.id = q.subject_id"
    " LEFT JOIN staff st ON st.user_id = q.author_id"
)
_RESP: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "Permission denied, or module/feature off"},
    404: {"model": ApiError, "description": "Not found (also outside your scope)"},
    409: {"model": ApiError, "description": "Quiz is not in a state for that change"},
    422: {"model": ApiError, "description": "Bad questions/window, or subject not taught"},
}


async def _no_store(response: Response) -> None:
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(
    tags=["onlineexams"],
    responses=_RESP,
    dependencies=[Depends(require_flag(FLAG)), Depends(_no_store)],
)


async def require_reader(db: CurrentTenantDB) -> Access:
    if db.user_id is None:
        raise HTTPException(status_code=401, detail="not authenticated")
    access = await load_access(db.session, db.user_id)
    if not (access.has(VIEW) or access.has(WRITE) or access.has(MANAGE)):
        raise HTTPException(status_code=403, detail=DENIED)
    return access


require_reader.permission = VIEW  # type: ignore[attr-defined]


async def require_writer(db: CurrentTenantDB) -> Access:
    if db.user_id is None:
        raise HTTPException(status_code=401, detail="not authenticated")
    access = await load_access(db.session, db.user_id)
    if not (access.has(WRITE) or access.has(MANAGE)):
        raise HTTPException(status_code=403, detail=DENIED)
    return access


require_writer.permission = WRITE  # type: ignore[attr-defined]


async def _teaches(db: CurrentTenantDB, class_id: UUID, subject_id: UUID) -> bool:
    if db.user_id is None:
        return False
    own = await load_own_staff(db.session, db.user_id)
    if own is None or not own.active:
        return False
    row = (
        await db.session.execute(
            text(
                "SELECT 1 FROM sections sec WHERE sec.class_id = :c AND ("
                " sec.class_teacher_id = :staff OR EXISTS ("
                "  SELECT 1 FROM teaching_assignments ta WHERE ta.section_id = sec.id"
                "   AND ta.subject_id = :s AND ta.staff_id = :staff)) LIMIT 1"
            ),
            {"c": class_id, "s": subject_id, "staff": own.staff_id},
        )
    ).first()
    return row is not None


async def _class_subject(db: CurrentTenantDB, class_id: UUID, subject_id: UUID) -> Any:
    row = (
        await db.session.execute(
            text(
                "SELECT c.branch_id, EXISTS (SELECT 1 FROM class_subjects cs"
                " WHERE cs.class_id = c.id AND cs.subject_id = sub.id) AS taught"
                " FROM classes c, subjects sub WHERE c.id = :c AND sub.id = :s"
            ),
            {"c": class_id, "s": subject_id},
        )
    ).first()
    if row is None:
        raise not_found("class or subject")
    return row


async def _can_write(
    db: CurrentTenantDB, access: Access, branch_id: UUID, class_id: UUID, subject_id: UUID
) -> bool:
    if branch_in_scope(access, MANAGE, branch_id):
        return True
    if not branch_in_scope(access, WRITE, branch_id):
        return False
    return await _teaches(db, class_id, subject_id)


def _visible(access: Access, user_id: UUID | None, row: Any) -> bool:
    if row.author_id == user_id:
        return True
    if row.status in ("published", "closed"):
        return any(branch_in_scope(access, p, row.branch_id) for p in (VIEW, WRITE, MANAGE))
    return branch_in_scope(access, MANAGE, row.branch_id)


async def _quiz_row(db: CurrentTenantDB, quiz_id: UUID) -> Any:
    return (await db.session.execute(text(_SELECT + " WHERE q.id = :id"), {"id": quiz_id})).first()


async def _questions(db: CurrentTenantDB, quiz_id: UUID) -> list[QuizQuestionOut]:
    rows = (
        await db.session.execute(
            text(
                "SELECT id, question_id, sort_order, qtype, text_en, text_ur, options, marks"
                " FROM online_quiz_questions WHERE quiz_id = :q ORDER BY sort_order, id"
            ),
            {"q": quiz_id},
        )
    ).all()
    return [QuizQuestionOut(**r._asdict()) for r in rows]


async def _quiz_out(db: CurrentTenantDB, quiz_id: UUID, *, with_questions: bool = True) -> QuizOut:
    row = await _quiz_row(db, quiz_id)
    if row is None:
        raise not_found("quiz")
    out = QuizOut(**row._asdict())
    if with_questions:
        out.questions = await _questions(db, quiz_id)
    return out


async def _checked(
    db: CurrentTenantDB,
    access: Access,
    quiz_id: UUID,
    *,
    write: bool = False,
    results: bool = False,
) -> Any:
    row = await _quiz_row(db, quiz_id)
    if row is None or not _visible(access, db.user_id, row):
        raise not_found("quiz")
    if write or results:
        if not await _can_write(db, access, row.branch_id, row.class_id, row.subject_id):
            raise not_found("quiz")
        if not branch_in_scope(access, MANAGE, row.branch_id) and row.author_id != db.user_id:
            raise not_found("quiz")
    return row


async def _snapshot(
    db: CurrentTenantDB,
    quiz_id: UUID,
    class_id: UUID,
    subject_id: UUID,
    question_ids: list[UUID],
) -> None:
    """Replace the draft composition with snapshots of approved MCQ/TF
    bank questions of this class + subject, in the given order."""
    rows = (
        await db.session.execute(
            text(
                "SELECT id, qtype, text_en, text_ur, options, correct_option, marks"
                " FROM qb_questions WHERE id = ANY(:ids) AND class_id = :c"
                " AND subject_id = :s AND status = 'approved'"
                " AND qtype IN ('mcq', 'true_false')"
            ),
            {"ids": question_ids, "c": class_id, "s": subject_id},
        )
    ).all()
    by_id = {r.id: r for r in rows}
    if len(by_id) != len(question_ids):
        raise HTTPException(
            status_code=422,
            detail="every question must be an approved MCQ/true-false question"
            " for this class and subject",
        )
    await db.session.execute(
        text("DELETE FROM online_quiz_questions WHERE quiz_id = :q"), {"q": quiz_id}
    )
    for i, qid in enumerate(question_ids):
        r = by_id[qid]
        await db.session.execute(
            text(
                "INSERT INTO online_quiz_questions (quiz_id, question_id, sort_order, qtype,"
                " text_en, text_ur, options, correct_option, marks)"
                " VALUES (:quiz, :qid, :ord, :qt, :te, :tu, CAST(:opts AS jsonb), :corr, :marks)"
            ),
            {
                "quiz": quiz_id,
                "qid": qid,
                "ord": i,
                "qt": r.qtype,
                "te": r.text_en,
                "tu": r.text_ur,
                "opts": _json(r.options),
                "corr": r.correct_option,
                "marks": r.marks,
            },
        )


def _json(value: Any) -> str:
    import json

    return json.dumps(value if value is not None else [])


@router.get("/quizzes", operation_id="listOnlineQuizzes")
async def list_quizzes(
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_reader)],
    class_id: UUID | None = None,
    subject_id: UUID | None = None,
    status: Status | None = None,
    mine: bool = False,
) -> list[QuizOut]:
    vb, wb, mb = (access.allowed_branch_ids(p) for p in (VIEW, WRITE, MANAGE))

    def clause(branches: set[UUID] | None, name: str) -> str:
        return "TRUE" if branches is None else f"c.branch_id = ANY(:{name})"

    rows = (
        await db.session.execute(
            text(
                _SELECT
                + " WHERE (q.author_id = :me"
                + f" OR (q.status <> 'draft' AND ({clause(vb, 'vb')} OR {clause(wb, 'wb')}"
                + f" OR {clause(mb, 'mb')}))"
                + f" OR (q.status = 'draft' AND {clause(mb, 'mb')}))"
                + " AND (CAST(:class AS uuid) IS NULL OR q.class_id = :class)"
                + " AND (CAST(:subject AS uuid) IS NULL OR q.subject_id = :subject)"
                + " AND (CAST(:status AS text) IS NULL OR q.status = :status)"
                + " AND (NOT :mine OR q.author_id = :me)"
                + " ORDER BY q.created_at DESC, q.id LIMIT 500"
            ),
            {
                "me": db.user_id,
                "vb": list(vb or []),
                "wb": list(wb or []),
                "mb": list(mb or []),
                "class": class_id,
                "subject": subject_id,
                "status": status,
                "mine": mine,
            },
        )
    ).all()
    return [QuizOut(**r._asdict()) for r in rows]


@router.post("/quizzes", status_code=201, operation_id="createOnlineQuiz")
async def create_quiz(
    body: QuizIn,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_writer)],
) -> QuizOut:
    check_write_limit(db, 1 + len(body.question_ids) // 10)
    pair = await _class_subject(db, body.class_id, body.subject_id)
    if not await _can_write(db, access, pair.branch_id, body.class_id, body.subject_id):
        raise not_found("class or subject")
    if not pair.taught:
        raise HTTPException(status_code=422, detail="subject is not taught in this class")
    quiz_id = (
        await db.session.execute(
            text(
                "INSERT INTO online_quizzes (class_id, subject_id, title_en, title_ur,"
                " instructions_en, instructions_ur, duration_minutes, opens_at, closes_at,"
                " author_id) VALUES (:c,:s,:te,:tu,:ie,:iu,:dur,:opens,:closes,:me)"
                " RETURNING id"
            ),
            {
                "c": body.class_id,
                "s": body.subject_id,
                "te": body.title_en,
                "tu": body.title_ur,
                "ie": body.instructions_en,
                "iu": body.instructions_ur,
                "dur": body.duration_minutes,
                "opens": body.opens_at,
                "closes": body.closes_at,
                "me": db.user_id,
            },
        )
    ).scalar_one()
    await _snapshot(db, quiz_id, body.class_id, body.subject_id, body.question_ids)
    return await _quiz_out(db, quiz_id)


@router.get("/quizzes/{quiz_id}", operation_id="getOnlineQuiz")
async def get_quiz(
    quiz_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_reader)],
) -> QuizOut:
    await _checked(db, access, quiz_id)
    return await _quiz_out(db, quiz_id)


@router.patch("/quizzes/{quiz_id}", operation_id="updateOnlineQuiz")
async def update_quiz(
    quiz_id: UUID,
    body: QuizUpdateIn,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_writer)],
) -> QuizOut:
    """Full replace, draft only (a published quiz is frozen for fairness)."""
    check_write_limit(db, 1 + len(body.question_ids) // 10)
    await _checked(db, access, quiz_id, write=True)  # 404 semantics first, no lock for strangers
    # Lock the quiz row for the rest of this transaction, then re-check
    # scope/state and compare the loaded question list under the lock:
    # a concurrent edit/publish waits and then sees the true state, and
    # a stale page can never replace a snapshot it never saw.
    await db.session.execute(
        text("SELECT id FROM online_quizzes WHERE id = :id FOR UPDATE"), {"id": quiz_id}
    )
    row = await _checked(db, access, quiz_id, write=True)
    if row.status != "draft":
        raise HTTPException(status_code=409, detail="only a draft quiz can be edited")
    stored_ids = [
        r.question_id
        for r in (
            await db.session.execute(
                text(
                    "SELECT question_id FROM online_quiz_questions"
                    " WHERE quiz_id = :q ORDER BY sort_order, id"
                ),
                {"q": quiz_id},
            )
        ).all()
    ]
    if stored_ids != body.expected_question_ids:
        raise HTTPException(
            status_code=409,
            detail="someone else changed this quiz's questions; reload the page",
        )
    exp = body.expected_fields
    stored_meta = (
        row.title_en,
        row.title_ur,
        row.instructions_en,
        row.instructions_ur,
        row.duration_minutes,
        row.opens_at,
        row.closes_at,
    )
    loaded_meta = (
        exp.title_en,
        exp.title_ur,
        exp.instructions_en,
        exp.instructions_ur,
        exp.duration_minutes,
        exp.opens_at,
        exp.closes_at,
    )
    if stored_meta != loaded_meta:
        raise HTTPException(
            status_code=409,
            detail="someone else changed this quiz's details; reload the page",
        )
    updated = (
        await db.session.execute(
            text(
                "UPDATE online_quizzes SET title_en=:te, title_ur=:tu,"
                " instructions_en=:ie, instructions_ur=:iu, duration_minutes=:dur,"
                " opens_at=:opens, closes_at=:closes"
                " WHERE id=:id AND status='draft' RETURNING id"
            ),
            {
                "te": body.title_en,
                "tu": body.title_ur,
                "ie": body.instructions_en,
                "iu": body.instructions_ur,
                "dur": body.duration_minutes,
                "opens": body.opens_at,
                "closes": body.closes_at,
                "id": quiz_id,
            },
        )
    ).first()
    if updated is None:
        raise HTTPException(status_code=409, detail="only a draft quiz can be edited")
    await _snapshot(db, quiz_id, row.class_id, row.subject_id, body.question_ids)
    return await _quiz_out(db, quiz_id)


async def _transition(
    db: CurrentTenantDB, access: Access, quiz_id: UUID, to_status: str
) -> QuizOut:
    check_write_limit(db)
    row = await _checked(db, access, quiz_id, write=True)
    if to_status == "published":
        if row.question_count < 1:
            raise HTTPException(status_code=422, detail="quiz has no questions")
        sql = (
            "UPDATE online_quizzes SET status='published', published_at=now(), closed_at=NULL"
            " WHERE id=:id AND status='draft' RETURNING id"
        )
    elif to_status == "draft":  # unpublish, only before any attempt
        if row.attempt_count:
            raise HTTPException(
                status_code=409, detail="quiz already has attempts; close it instead"
            )
        sql = (
            "UPDATE online_quizzes SET status='draft', published_at=NULL"
            " WHERE id=:id AND status='published'"
            " AND NOT EXISTS (SELECT 1 FROM online_quiz_attempts a WHERE a.quiz_id=:id)"
            " RETURNING id"
        )
    else:  # closed
        sql = (
            "UPDATE online_quizzes SET status='closed', closed_at=now()"
            " WHERE id=:id AND status='published' RETURNING id"
        )
    updated = (await db.session.execute(text(sql), {"id": quiz_id})).first()
    if updated is None:
        raise HTTPException(
            status_code=409, detail=f"quiz cannot move to {to_status} from its current state"
        )
    return await _quiz_out(db, quiz_id)


@router.post("/quizzes/{quiz_id}/publish", operation_id="publishOnlineQuiz")
async def publish_quiz(
    quiz_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_writer)],
) -> QuizOut:
    return await _transition(db, access, quiz_id, "published")


@router.post("/quizzes/{quiz_id}/unpublish", operation_id="unpublishOnlineQuiz")
async def unpublish_quiz(
    quiz_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_writer)],
) -> QuizOut:
    return await _transition(db, access, quiz_id, "draft")


@router.post("/quizzes/{quiz_id}/close", operation_id="closeOnlineQuiz")
async def close_quiz(
    quiz_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_writer)],
) -> QuizOut:
    return await _transition(db, access, quiz_id, "closed")


@router.get("/quizzes/{quiz_id}/attempts", operation_id="listOnlineQuizAttempts")
async def list_attempts(
    quiz_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_writer)],
) -> list[AttemptResultOut]:
    """Results for the author/office only; expired attempts are
    finalised (auto-marked) on read so the list is never stale."""
    await _checked(db, access, quiz_id, results=True)
    await finalize_expired(db, quiz_id=quiz_id)
    rows = (
        await db.session.execute(
            text(
                "SELECT a.id, a.student_id,"
                " trim(s.first_name || ' ' || coalesce(s.last_name,'')) AS student_name,"
                " a.status, a.started_at, a.expires_at, a.submitted_at, a.score, a.total_marks"
                " FROM online_quiz_attempts a JOIN students s ON s.id = a.student_id"
                " WHERE a.quiz_id = :q ORDER BY student_name, a.started_at LIMIT 1000"
            ),
            {"q": quiz_id},
        )
    ).all()
    return [AttemptResultOut(**r._asdict()) for r in rows]


async def finalize_expired(
    db: CurrentTenantDB,
    *,
    quiz_id: UUID | None = None,
    attempt_id: UUID | None = None,
    student_id: UUID | None = None,
) -> None:
    """Auto-mark every in-progress attempt past its server expiry.
    Idempotent and race-safe: the status-guarded UPDATE claims the
    attempt, then answers are marked from the snapshot key."""
    rows = (
        await db.session.execute(
            text(
                "SELECT id, expires_at FROM online_quiz_attempts"
                " WHERE status='in_progress' AND expires_at <= now()"
                " AND (CAST(:quiz AS uuid) IS NULL OR quiz_id=:quiz)"
                " AND (CAST(:attempt AS uuid) IS NULL OR id=:attempt)"
                " AND (CAST(:student AS uuid) IS NULL OR student_id=:student)"
                " FOR UPDATE SKIP LOCKED"
            ),
            {"quiz": quiz_id, "attempt": attempt_id, "student": student_id},
        )
    ).all()
    for r in rows:
        await mark_attempt(db, r.id, status="expired", submitted_at=r.expires_at)


async def mark_attempt(
    db: CurrentTenantDB, attempt_id: UUID, *, status: str, submitted_at: datetime | None = None
) -> Any:
    """Mark saved answers against the snapshot and close the attempt.
    Returns the attempt row, or None if it was already closed."""
    claimed = (
        await db.session.execute(
            text(
                "UPDATE online_quiz_attempts SET status=:st,"
                " submitted_at=coalesce(:at, now())"
                " WHERE id=:id AND status='in_progress' RETURNING id, total_marks"
            ),
            {"st": status, "at": submitted_at, "id": attempt_id},
        )
    ).first()
    if claimed is None:
        return None
    await db.session.execute(
        text(
            "UPDATE online_quiz_answers ans SET"
            " is_correct = (ans.selected_option = qq.correct_option),"
            " marks_awarded = CASE WHEN ans.selected_option = qq.correct_option"
            "   THEN qq.marks ELSE 0 END"
            " FROM online_quiz_questions qq"
            " WHERE qq.id = ans.quiz_question_id AND ans.attempt_id = :id"
        ),
        {"id": attempt_id},
    )
    score = (
        await db.session.execute(
            text(
                "SELECT coalesce(sum(marks_awarded),0) FROM online_quiz_answers"
                " WHERE attempt_id=:id"
            ),
            {"id": attempt_id},
        )
    ).scalar_one()
    await db.session.execute(
        text("UPDATE online_quiz_attempts SET score=:score WHERE id=:id"),
        {"score": score, "id": attempt_id},
    )
    return claimed


def now_utc() -> datetime:
    return datetime.now(UTC)
