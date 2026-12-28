"""A parent's online quizzes for a linked child (parent phone, Phase 3).

Mounted by app.main at /api/v1/parent behind module `onlineexams` and
flag `parent_portal`; flag `online_exams` is required here too. Only
published quizzes of the child's current class are listed. Starting
creates the child's ONE attempt (DB-unique) with a server-stamped
expiry (start + duration, capped by the quiz close time); answers can
be saved during the attempt and submit — or expiry, finalised lazily
on any read/write — auto-marks them. Questions are served without the
correct option, and the result is score/total only (no answer key, so
a finished child cannot hand answers to classmates still to sit).
"""

from datetime import datetime, timedelta
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.flags import require_flag
from app.core.parents import MyChild, no_store
from app.core.rbac import not_found
from app.core.tenancy import CurrentTenantDB
from app.modules.onlineexams.quizzes import (
    FLAG,
    QuizQuestionOut,
    check_write_limit,
    finalize_expired,
    mark_attempt,
    now_utc,
)

router = APIRouter(tags=["parent: onlineexams"], dependencies=[Depends(require_flag(FLAG))])

Window = Literal["upcoming", "open", "closed"]


class ChildQuizOut(BaseModel):
    id: UUID
    subject_id: UUID
    subject_name: str
    title_en: str | None
    title_ur: str | None
    instructions_en: str | None
    instructions_ur: str | None
    duration_minutes: int
    opens_at: datetime | None
    closes_at: datetime | None
    window: Window
    question_count: int
    total_marks: int
    attempt_status: Literal["not_started", "in_progress", "submitted", "expired"]
    score: int | None = None


class AnswerIn(BaseModel):
    quiz_question_id: UUID
    selected_option: Annotated[str, Field(pattern=r"^([A-H]|true|false)$")]


class AnswersIn(BaseModel):
    answers: list[AnswerIn] = Field(default_factory=list, max_length=100)


class AttemptOut(BaseModel):
    quiz_id: UUID
    student_id: UUID
    status: Literal["in_progress", "submitted", "expired"]
    started_at: datetime
    expires_at: datetime
    submitted_at: datetime | None
    score: int | None
    total_marks: int
    questions: list[QuizQuestionOut] = []
    answers: list[AnswerIn] = []


async def _place(db: CurrentTenantDB, student_id: UUID) -> Any:
    return (
        await db.session.execute(
            text(
                "SELECT c.id AS class_id FROM enrollments e"
                " JOIN academic_sessions ses ON ses.id=e.session_id AND ses.is_current"
                " JOIN students s ON s.id=e.student_id AND s.status='active'"
                " JOIN sections sec ON sec.id=e.section_id"
                " JOIN classes c ON c.id=sec.class_id"
                " WHERE e.student_id=:student AND e.status='enrolled'"
            ),
            {"student": student_id},
        )
    ).first()


def _window(row: Any, now: datetime) -> Window:
    if row.status == "closed" or (row.closes_at and now >= row.closes_at):
        return "closed"
    if row.opens_at and now < row.opens_at:
        return "upcoming"
    return "open"


_QUIZ_SELECT = (
    "SELECT q.id, q.class_id, q.subject_id, sub.name AS subject_name, q.title_en,"
    " q.title_ur, q.instructions_en, q.instructions_ur, q.duration_minutes,"
    " q.opens_at, q.closes_at, q.status,"
    " (SELECT count(*) FROM online_quiz_questions qq WHERE qq.quiz_id=q.id) AS question_count,"
    " (SELECT coalesce(sum(marks),0) FROM online_quiz_questions qq WHERE qq.quiz_id=q.id)"
    "   AS total_marks"
    " FROM online_quizzes q JOIN subjects sub ON sub.id=q.subject_id"
)


async def _child_quiz(db: CurrentTenantDB, student_id: UUID, quiz_id: UUID) -> Any:
    place = await _place(db, student_id)
    if place is None:
        raise not_found("quiz")
    row = (
        await db.session.execute(
            text(
                _QUIZ_SELECT + " WHERE q.id=:id AND q.class_id=:class"
                " AND q.status IN ('published','closed')"
            ),
            {"id": quiz_id, "class": place.class_id},
        )
    ).first()
    if row is None:
        raise not_found("quiz")
    return row


async def _attempt_row(db: CurrentTenantDB, quiz_id: UUID, student_id: UUID) -> Any:
    return (
        await db.session.execute(
            text(
                "SELECT id, quiz_id, student_id, status, started_at, expires_at,"
                " submitted_at, score, total_marks FROM online_quiz_attempts"
                " WHERE quiz_id=:q AND student_id=:s"
            ),
            {"q": quiz_id, "s": student_id},
        )
    ).first()


async def _attempt_out(db: CurrentTenantDB, attempt: Any) -> AttemptOut:
    # A finished attempt is score/total only: questions and the child's own
    # answers are not served again, so they cannot be handed to classmates
    # who have not sat the quiz yet (the key never leaves either way).
    if attempt.status != "in_progress":
        return AttemptOut(
            quiz_id=attempt.quiz_id,
            student_id=attempt.student_id,
            status=attempt.status,
            started_at=attempt.started_at,
            expires_at=attempt.expires_at,
            submitted_at=attempt.submitted_at,
            score=attempt.score,
            total_marks=attempt.total_marks,
        )
    questions = (
        await db.session.execute(
            text(
                "SELECT id, question_id, sort_order, qtype, text_en, text_ur, options, marks"
                " FROM online_quiz_questions WHERE quiz_id=:q ORDER BY sort_order, id"
            ),
            {"q": attempt.quiz_id},
        )
    ).all()
    answers = (
        await db.session.execute(
            text(
                "SELECT quiz_question_id, selected_option FROM online_quiz_answers"
                " WHERE attempt_id=:a"
            ),
            {"a": attempt.id},
        )
    ).all()
    return AttemptOut(
        quiz_id=attempt.quiz_id,
        student_id=attempt.student_id,
        status=attempt.status,
        started_at=attempt.started_at,
        expires_at=attempt.expires_at,
        submitted_at=attempt.submitted_at,
        score=attempt.score,
        total_marks=attempt.total_marks,
        questions=[QuizQuestionOut(**r._asdict()) for r in questions],
        answers=[AnswerIn(**r._asdict()) for r in answers],
    )


@router.get("/children/{student_id}/online-quizzes", operation_id="listChildOnlineQuizzes")
async def list_child_quizzes(
    student_id: MyChild, db: CurrentTenantDB, response: Response
) -> list[ChildQuizOut]:
    no_store(response)
    place = await _place(db, student_id)
    if place is None:
        return []
    # Finalise this child's expired attempts so scores shown are final
    # (scoped to the child: a parent read never does tenant-wide work).
    await finalize_expired(db, student_id=student_id)
    rows = (
        await db.session.execute(
            text(
                "SELECT q.id, q.class_id, q.subject_id, sub.name AS subject_name,"
                " q.title_en, q.title_ur, q.instructions_en, q.instructions_ur,"
                " q.duration_minutes, q.opens_at, q.closes_at, q.status,"
                " (SELECT count(*) FROM online_quiz_questions qq WHERE qq.quiz_id=q.id)"
                "   AS question_count,"
                " (SELECT coalesce(sum(marks),0) FROM online_quiz_questions qq"
                "   WHERE qq.quiz_id=q.id) AS total_marks,"
                " a.status AS attempt_status, a.score AS attempt_score"
                " FROM online_quizzes q JOIN subjects sub ON sub.id=q.subject_id"
                " LEFT JOIN online_quiz_attempts a ON a.quiz_id=q.id AND a.student_id=:s"
                " WHERE q.class_id=:class AND q.status IN ('published','closed')"
                " ORDER BY q.opens_at NULLS FIRST, q.created_at DESC LIMIT 200"
            ),
            {"class": place.class_id, "s": student_id},
        )
    ).all()
    now = now_utc()
    out = []
    for r in rows:
        d = r._asdict()
        attempt_status = d.pop("attempt_status") or "not_started"
        score = d.pop("attempt_score")
        d.pop("class_id")
        d.pop("status")
        out.append(
            ChildQuizOut(**d, window=_window(r, now), attempt_status=attempt_status, score=score)
        )
    return out


@router.post(
    "/children/{student_id}/online-quizzes/{quiz_id}/attempt",
    status_code=201,
    operation_id="startChildOnlineQuizAttempt",
)
async def start_attempt(
    student_id: MyChild, quiz_id: UUID, db: CurrentTenantDB, response: Response
) -> AttemptOut:
    """Start the child's one attempt; a second start is 409 (the
    existing attempt is read with GET, never restarted)."""
    no_store(response)
    check_write_limit(db)
    quiz = await _child_quiz(db, student_id, quiz_id)
    now = now_utc()
    if _window(quiz, now) != "open":
        raise HTTPException(status_code=409, detail="quiz is not open")
    if quiz.question_count < 1:
        raise HTTPException(status_code=409, detail="quiz has no questions")
    expires = now + timedelta(minutes=quiz.duration_minutes)
    if quiz.closes_at and quiz.closes_at < expires:
        expires = quiz.closes_at
    try:
        async with db.session.begin_nested():
            attempt_id = (
                await db.session.execute(
                    text(
                        "INSERT INTO online_quiz_attempts (quiz_id, student_id, started_by,"
                        " started_at, expires_at, total_marks)"
                        " VALUES (:q,:s,:me,:now,:exp,:total) RETURNING id"
                    ),
                    {
                        "q": quiz_id,
                        "s": student_id,
                        "me": db.user_id,
                        "now": now,
                        "exp": expires,
                        "total": quiz.total_marks,
                    },
                )
            ).scalar_one()
    except IntegrityError:
        raise HTTPException(
            status_code=409, detail="this child already has an attempt for this quiz"
        ) from None
    attempt = await _attempt_row(db, quiz_id, student_id)
    if attempt is None or attempt.id != attempt_id:  # unreachable in this transaction
        raise not_found("attempt")
    return await _attempt_out(db, attempt)


@router.get(
    "/children/{student_id}/online-quizzes/{quiz_id}/attempt",
    operation_id="getChildOnlineQuizAttempt",
)
async def get_attempt(
    student_id: MyChild, quiz_id: UUID, db: CurrentTenantDB, response: Response
) -> AttemptOut:
    no_store(response)
    await _child_quiz(db, student_id, quiz_id)
    attempt = await _attempt_row(db, quiz_id, student_id)
    if attempt is None:
        raise not_found("attempt")
    await finalize_expired(db, attempt_id=attempt.id)
    attempt = await _attempt_row(db, quiz_id, student_id)
    return await _attempt_out(db, attempt)


async def _save_answers(db: CurrentTenantDB, attempt: Any, answers: list[AnswerIn]) -> None:
    if len({a.quiz_question_id for a in answers}) != len(answers):
        raise HTTPException(status_code=422, detail="answers must not repeat a question")
    valid = {
        r.id: r
        for r in (
            await db.session.execute(
                text("SELECT id, qtype, options FROM online_quiz_questions WHERE quiz_id=:q"),
                {"q": attempt.quiz_id},
            )
        ).all()
    }
    for a in answers:
        q = valid.get(a.quiz_question_id)
        if q is None:
            raise HTTPException(status_code=422, detail="answer names a question not in this quiz")
        allowed = (
            {o.get("key") for o in (q.options or [])} if q.qtype == "mcq" else {"true", "false"}
        )
        if a.selected_option not in allowed:
            raise HTTPException(status_code=422, detail="selected_option is not an option")
    for a in answers:
        await db.session.execute(
            text(
                "INSERT INTO online_quiz_answers (attempt_id, quiz_question_id, selected_option)"
                " VALUES (:a,:qq,:sel)"
                " ON CONFLICT (tenant_id, attempt_id, quiz_question_id)"
                " DO UPDATE SET selected_option=EXCLUDED.selected_option"
            ),
            {"a": attempt.id, "qq": a.quiz_question_id, "sel": a.selected_option},
        )


async def _live_attempt(db: CurrentTenantDB, student_id: UUID, quiz_id: UUID) -> Any:
    await _child_quiz(db, student_id, quiz_id)
    attempt = await _attempt_row(db, quiz_id, student_id)
    if attempt is None:
        raise not_found("attempt")
    await finalize_expired(db, attempt_id=attempt.id)
    return await _attempt_row(db, quiz_id, student_id)


@router.put(
    "/children/{student_id}/online-quizzes/{quiz_id}/attempt/answers",
    operation_id="saveChildOnlineQuizAnswers",
)
async def save_answers(
    student_id: MyChild,
    quiz_id: UUID,
    body: AnswersIn,
    db: CurrentTenantDB,
    response: Response,
) -> AttemptOut:
    """Save (replace) answers during the attempt; after expiry the
    attempt is auto-marked and saving is 409."""
    no_store(response)
    check_write_limit(db)
    attempt = await _live_attempt(db, student_id, quiz_id)
    if attempt.status != "in_progress":
        raise HTTPException(status_code=409, detail="attempt is already finished")
    await _save_answers(db, attempt, body.answers)
    return await _attempt_out(db, attempt)


@router.post(
    "/children/{student_id}/online-quizzes/{quiz_id}/attempt/submit",
    operation_id="submitChildOnlineQuizAttempt",
)
async def submit_attempt(
    student_id: MyChild,
    quiz_id: UUID,
    body: AnswersIn,
    db: CurrentTenantDB,
    response: Response,
) -> AttemptOut:
    """Final answers (optional) + submit: auto-marked at once. If the
    time limit already passed, saved answers are marked as expired
    and the late payload is ignored."""
    no_store(response)
    check_write_limit(db)
    attempt = await _live_attempt(db, student_id, quiz_id)
    if attempt.status == "in_progress":
        if body.answers:
            await _save_answers(db, attempt, body.answers)
        await mark_attempt(db, attempt.id, status="submitted")
        attempt = await _attempt_row(db, quiz_id, student_id)
    return await _attempt_out(db, attempt)
