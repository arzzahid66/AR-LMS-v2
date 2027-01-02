"""AI tutor chatbot v1: answers only from school material (Phase 3).

Gated by module `aitutor` (router mount) and feature flag `ai_tutor`
(here): both must be on for the school, pilot-first; parents also
need `parent_portal` (parent.py mount). A parent (guardian link) or a
student (own record) asks about their current class only; the answer
is extractive retrieval (retrieval.py, no external AI key) over that
class's published lessons, active syllabus topics and approved
question-bank topics — answer keys/model answers/options are never
selected. Staff with aitutor.view or aitutor.manage see aggregate
usage (never a child's question: text is not stored, hash only) and
read the settings; aitutor.manage alone can switch the tutor off
for the school, so a manage-only custom role still reads what it
may change. Daily limits (Asia/Karachi day,
insert-only usage ledger): 20 questions per student, 30 per asker
login, 500 per school. Blocked/not-found asks count too, so probing
cannot bypass the limit.
"""

import hashlib
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import AfterValidator, BaseModel, StringConstraints
from sqlalchemy import text

from app.core.flags import require_flag
from app.core.parents import no_store
from app.core.ratelimit import FixedWindowLimiter
from app.core.rbac import DENIED, Access, guard, load_access
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB
from app.modules.aitutor.retrieval import Answer, Doc, Lang, answer_question

FLAG = "ai_tutor"
VIEW = "aitutor.view"
MANAGE = "aitutor.manage"
STUDENT_DAILY_LIMIT = 20
ASKER_DAILY_LIMIT = 30
SCHOOL_DAILY_LIMIT = 500
DOC_LIMIT = 200  # per source kind, per class: bounded retrieval scan

_RESP: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "Permission denied, or module/feature off"},
    404: {"model": ApiError, "description": "Not found (also outside your scope)"},
    429: {"model": ApiError, "description": "Daily question limit reached; try tomorrow"},
}

router = APIRouter(tags=["aitutor"], responses=_RESP, dependencies=[Depends(require_flag(FLAG))])

# Per (tenant, user), in-process like lms/questionbank: every ask
# writes a usage + audit row, so one login must not flood them.
ASK_LIMITER = FixedWindowLimiter(limit=30, window_seconds=60)


def _check_ask_limit(db: CurrentTenantDB) -> None:
    key = f"aitutor-ask:{db.tenant_id}:{db.user_id}"
    if not ASK_LIMITER.allow(key):
        raise HTTPException(
            status_code=429,
            detail="too many questions; please wait a minute",
            headers={"Retry-After": str(ASK_LIMITER.retry_after(key))},
        )


def guard_any(*keys: str) -> Any:
    """403 unless the caller holds any of `keys` (chat/namaz precedent:
    a manage-only custom role reads the usage and the settings it may
    change, without needing aitutor.view; the web menu/page gate is
    the same view-or-manage check)."""

    async def any_guard(db: CurrentTenantDB) -> Access:
        if db.user_id is None:  # unreachable: CurrentTenantDB authenticates
            raise HTTPException(status_code=401, detail="not authenticated")
        access = await load_access(db.session, db.user_id)
        if not any(access.has(key) for key in keys):
            raise HTTPException(status_code=403, detail=DENIED)
        return access

    any_guard.permission = keys[0]  # type: ignore[attr-defined]  # route-coverage test
    return Depends(any_guard)


def _no_nul(value: str) -> str:
    if "\x00" in value:  # Postgres text cannot hold it
        raise ValueError("must not contain a NUL character")
    return value


Question = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=3, max_length=500),
    AfterValidator(_no_nul),
]


class AskIn(BaseModel):
    question: Question
    subject_id: UUID | None = None
    lang: Lang | None = None  # None = detect from the question


class CitationOut(BaseModel):
    kind: str  # lesson / syllabus / questionbank
    id: UUID
    subject_id: UUID
    subject_name: str
    title: str


class AskOut(BaseModel):
    outcome: Literal["answered", "not_found", "blocked"]
    lang: Lang
    answer: str
    citations: list[CitationOut]
    questions_today: int  # this student's count today, after this ask
    student_daily_limit: int


class SubjectOut(BaseModel):
    id: UUID
    name: str


class TutorStatusOut(BaseModel):
    enabled: bool  # school's own switch (module + flag already gate)
    class_id: UUID | None
    class_name: str | None
    subjects: list[SubjectOut]
    questions_today: int
    student_daily_limit: int


class SettingsOut(BaseModel):
    enabled: bool


class SettingsIn(BaseModel):
    enabled: bool


class SubjectUsageOut(BaseModel):
    subject_name: str | None  # None = no subject chosen; UI translates
    total: int


class UsageOut(BaseModel):
    enabled: bool
    today_total: int
    today_answered: int
    today_not_found: int
    today_blocked: int
    last_7_days_total: int
    cost_minor_total: int  # paisa; rule-based v1 is always 0
    provider: str
    student_daily_limit: int
    asker_daily_limit: int
    school_daily_limit: int
    by_subject: list[SubjectUsageOut]  # today, aggregate only


async def current_place(db: CurrentTenantDB, student_id: UUID) -> Any:
    """The student's current-session class/section, or None (lms precedent;
    modules never import each other, so the small query is repeated)."""
    return (
        await db.session.execute(
            text(
                "SELECT sec.id AS section_id, sec.name AS section_name,"
                " c.id AS class_id, c.name AS class_name"
                " FROM enrollments e"
                " JOIN academic_sessions ses ON ses.id = e.session_id AND ses.is_current"
                " JOIN students s ON s.id = e.student_id AND s.status = 'active'"
                " JOIN sections sec ON sec.id = e.section_id"
                " JOIN classes c ON c.id = sec.class_id"
                " WHERE e.student_id = :student AND e.status = 'enrolled'"
            ),
            {"student": student_id},
        )
    ).first()


async def require_student(db: CurrentTenantDB) -> UUID:
    """The caller's own student record id; 403 for anyone else (lms precedent)."""
    if db.user_id is None:  # unreachable: CurrentTenantDB always authenticates
        raise HTTPException(status_code=401, detail="not authenticated")
    ids = (
        (
            await db.session.execute(
                text("SELECT id FROM students WHERE user_id = :me AND status = 'active' LIMIT 2"),
                {"me": db.user_id},
            )
        )
        .scalars()
        .all()
    )
    if len(ids) != 1:  # shared/duplicate login fails closed, never a guess
        raise HTTPException(status_code=403, detail=DENIED)
    return ids[0]  # type: ignore[no-any-return]


require_student.student_only = True  # type: ignore[attr-defined]  # route-coverage test


async def tutor_enabled(db: CurrentTenantDB) -> bool:
    """The school's own switch; no settings row = enabled."""
    enabled = (
        await db.session.execute(text("SELECT enabled FROM ai_tutor_settings"))
    ).scalar_one_or_none()
    return True if enabled is None else bool(enabled)


async def _class_subjects(db: CurrentTenantDB, class_id: UUID) -> list[SubjectOut]:
    rows = (
        await db.session.execute(
            text(
                "SELECT sub.id, sub.name FROM class_subjects cs"
                " JOIN subjects sub ON sub.id = cs.subject_id"
                " WHERE cs.class_id = :class ORDER BY sub.name, sub.id"
            ),
            {"class": class_id},
        )
    ).all()
    return [SubjectOut(id=r.id, name=r.name) for r in rows]


async def _student_today(db: CurrentTenantDB, student_id: UUID) -> int:
    return int(
        (
            await db.session.execute(
                text(
                    "SELECT count(*)::int FROM ai_tutor_usage WHERE student_id = :s"
                    " AND (created_at AT TIME ZONE 'Asia/Karachi')::date"
                    "     = (now() AT TIME ZONE 'Asia/Karachi')::date"
                ),
                {"s": student_id},
            )
        ).scalar_one()
    )


async def tutor_status(db: CurrentTenantDB, student_id: UUID) -> TutorStatusOut:
    place = await current_place(db, student_id)
    return TutorStatusOut(
        enabled=await tutor_enabled(db),
        class_id=place.class_id if place else None,
        class_name=place.class_name if place else None,
        subjects=await _class_subjects(db, place.class_id) if place else [],
        questions_today=await _student_today(db, student_id),
        student_daily_limit=STUDENT_DAILY_LIMIT,
    )


async def _docs(db: CurrentTenantDB, class_id: UUID, subject_id: UUID | None) -> list[Doc]:
    """Approved material of ONE class. Draft/archived lessons, inactive
    syllabus topics and unapproved questions are excluded in SQL; the
    question bank contributes topic + question text only — its answer
    key, model answers and options are never selected."""
    docs: list[Doc] = []
    lessons = (
        await db.session.execute(
            text(
                "SELECT l.id, l.subject_id, sub.name AS subject_name,"
                " coalesce(l.title_en, l.title_ur) AS title,"
                " concat_ws(E'\\n', l.description_en, l.description_ur) AS body"
                " FROM lms_lessons l JOIN subjects sub ON sub.id = l.subject_id"
                " WHERE l.class_id = :class AND l.status = 'published'"
                " AND (CAST(:subject AS uuid) IS NULL OR l.subject_id = :subject)"
                " ORDER BY l.sort_order, l.created_at, l.id LIMIT :lim"
            ),
            {"class": class_id, "subject": subject_id, "lim": DOC_LIMIT},
        )
    ).all()
    docs += [
        Doc(kind="lesson", id=r.id, subject_id=r.subject_id, subject_name=r.subject_name,
            title=r.title, text=r.body)
        for r in lessons
    ]  # fmt: skip
    topics = (
        await db.session.execute(
            text(
                "SELECT t.id, t.subject_id, sub.name AS subject_name, t.title,"
                " concat_ws(E'\\n', t.chapter, t.description) AS body"
                " FROM syllabus_topics t JOIN subjects sub ON sub.id = t.subject_id"
                " WHERE t.class_id = :class AND t.is_active"
                " AND (CAST(:subject AS uuid) IS NULL OR t.subject_id = :subject)"
                " ORDER BY t.sort_order, t.created_at, t.id LIMIT :lim"
            ),
            {"class": class_id, "subject": subject_id, "lim": DOC_LIMIT},
        )
    ).all()
    docs += [
        Doc(kind="syllabus", id=r.id, subject_id=r.subject_id, subject_name=r.subject_name,
            title=r.title, text=r.body)
        for r in topics
    ]  # fmt: skip
    questions = (
        await db.session.execute(
            text(
                "SELECT q.id, q.subject_id, sub.name AS subject_name, q.topic AS title,"
                " concat_ws(E'\\n', q.text_en, q.text_ur) AS body"
                " FROM qb_questions q JOIN subjects sub ON sub.id = q.subject_id"
                " WHERE q.class_id = :class AND q.status = 'approved'"
                " AND (CAST(:subject AS uuid) IS NULL OR q.subject_id = :subject)"
                " ORDER BY q.created_at, q.id LIMIT :lim"
            ),
            {"class": class_id, "subject": subject_id, "lim": DOC_LIMIT},
        )
    ).all()
    docs += [
        Doc(kind="questionbank", id=r.id, subject_id=r.subject_id, subject_name=r.subject_name,
            title=r.title, text=r.body)
        for r in questions
    ]  # fmt: skip
    return docs


async def ask(
    db: CurrentTenantDB, student_id: UUID, asker_kind: Literal["parent", "student"], body: AskIn
) -> AskOut:
    """Shared parent/student ask: scope, limits, retrieval, ledger."""
    _check_ask_limit(db)
    if not await tutor_enabled(db):
        raise HTTPException(status_code=403, detail="the AI tutor is switched off by your school")
    place = await current_place(db, student_id)
    if place is None:  # unenrolled/inactive: nothing to answer from
        raise HTTPException(status_code=404, detail="no current class found for this student")
    if body.subject_id is not None:
        taught = (
            await db.session.execute(
                text(
                    "SELECT 1 FROM class_subjects WHERE class_id = :class AND subject_id = :subject"
                ),
                {"class": place.class_id, "subject": body.subject_id},
            )
        ).first()
        if taught is None:  # another class's/tenant's subject: plain 404
            raise HTTPException(status_code=404, detail="subject not found")
    # Serialize limit checks per school so parallel asks cannot race past.
    await db.session.execute(
        text("SELECT pg_advisory_xact_lock(hashtext('ai-tutor:' || :t))"),
        {"t": str(db.tenant_id)},
    )
    counts = (
        await db.session.execute(
            text(
                "SELECT count(*) FILTER (WHERE student_id = :s)::int AS student_n,"
                " count(*) FILTER (WHERE asker_id = :u)::int AS asker_n,"
                " count(*)::int AS school_n FROM ai_tutor_usage"
                " WHERE (created_at AT TIME ZONE 'Asia/Karachi')::date"
                "     = (now() AT TIME ZONE 'Asia/Karachi')::date"
            ),
            {"s": student_id, "u": db.user_id},
        )
    ).one()
    if (
        counts.student_n >= STUDENT_DAILY_LIMIT
        or counts.asker_n >= ASKER_DAILY_LIMIT
        or counts.school_n >= SCHOOL_DAILY_LIMIT
    ):
        raise HTTPException(
            status_code=429,
            detail="daily question limit reached for today; please try tomorrow",
        )
    answer: Answer = answer_question(
        body.question, await _docs(db, place.class_id, body.subject_id), body.lang
    )
    first = answer.citations[0] if answer.citations else None
    await db.session.execute(
        text(
            "INSERT INTO ai_tutor_usage (asker_id, asker_kind, student_id, class_id,"
            " subject_id, lang, outcome, blocked_category, source_kind, lesson_id,"
            " syllabus_topic_id, qb_question_id, question_hash)"
            " VALUES (:asker, :kind, :student, :class, :subject, :lang, :outcome,"
            " :blocked, :source, :lesson, :topic, :qb, :hash)"
        ),
        {
            "asker": db.user_id,
            "kind": asker_kind,
            "student": student_id,
            "class": place.class_id,
            "subject": first.subject_id if first else body.subject_id,
            "lang": answer.lang,
            "outcome": answer.outcome,
            "blocked": answer.blocked_category,
            "source": answer.source_kind,
            "lesson": first.id if first and first.kind == "lesson" else None,
            "topic": first.id if first and first.kind == "syllabus" else None,
            "qb": first.id if first and first.kind == "questionbank" else None,
            "hash": hashlib.sha256(body.question.encode()).hexdigest(),
        },
    )
    return AskOut(
        outcome=answer.outcome,
        lang=answer.lang,
        answer=answer.text,
        citations=[
            CitationOut(
                kind=c.kind,
                id=c.id,
                subject_id=c.subject_id,
                subject_name=c.subject_name,
                title=c.title,
            )
            for c in answer.citations
        ],  # fmt: skip
        questions_today=counts.student_n + 1,
        student_daily_limit=STUDENT_DAILY_LIMIT,
    )


@router.get("/my-tutor", operation_id="aitutorMyStatus")
async def my_status(
    db: CurrentTenantDB,
    response: Response,
    student_id: Annotated[UUID, Depends(require_student)],
) -> TutorStatusOut:
    """A student login's tutor status (own class subjects + today's count)."""
    no_store(response)
    return await tutor_status(db, student_id)


@router.post("/my-ask", operation_id="aitutorMyAsk")
async def my_ask(
    body: AskIn,
    db: CurrentTenantDB,
    response: Response,
    student_id: Annotated[UUID, Depends(require_student)],
) -> AskOut:
    """A student asks about their own class's school material."""
    no_store(response)
    return await ask(db, student_id, "student", body)


@router.get("/usage", operation_id="aitutorUsage")
async def usage(
    db: CurrentTenantDB,
    response: Response,
    access: Annotated[Access, guard_any(VIEW, MANAGE)],
) -> UsageOut:
    """Aggregate usage for teachers/office. Never a child's question
    (text is not stored) and no student names: counts only."""
    no_store(response)
    row = (
        await db.session.execute(
            text(
                "SELECT"
                " count(*) FILTER (WHERE (created_at AT TIME ZONE 'Asia/Karachi')::date"
                "   = (now() AT TIME ZONE 'Asia/Karachi')::date)::int AS today_total,"
                " count(*) FILTER (WHERE outcome = 'answered'"
                "   AND (created_at AT TIME ZONE 'Asia/Karachi')::date"
                "   = (now() AT TIME ZONE 'Asia/Karachi')::date)::int AS today_answered,"
                " count(*) FILTER (WHERE outcome = 'not_found'"
                "   AND (created_at AT TIME ZONE 'Asia/Karachi')::date"
                "   = (now() AT TIME ZONE 'Asia/Karachi')::date)::int AS today_not_found,"
                " count(*) FILTER (WHERE outcome = 'blocked'"
                "   AND (created_at AT TIME ZONE 'Asia/Karachi')::date"
                "   = (now() AT TIME ZONE 'Asia/Karachi')::date)::int AS today_blocked,"
                " count(*) FILTER (WHERE created_at >= now() - interval '7 days')::int"
                "   AS last_7_days_total,"
                " coalesce(sum(cost_minor), 0)::bigint AS cost_minor_total"
                " FROM ai_tutor_usage"
            )
        )
    ).one()
    by_subject = (
        await db.session.execute(
            text(
                "SELECT sub.name AS subject_name,"
                " count(*)::int AS total FROM ai_tutor_usage u"
                " LEFT JOIN subjects sub ON sub.id = u.subject_id"
                " WHERE (u.created_at AT TIME ZONE 'Asia/Karachi')::date"
                "     = (now() AT TIME ZONE 'Asia/Karachi')::date"
                " GROUP BY sub.name ORDER BY total DESC, sub.name NULLS LAST LIMIT 20"
            )
        )
    ).all()
    return UsageOut(
        enabled=await tutor_enabled(db),
        today_total=row.today_total,
        today_answered=row.today_answered,
        today_not_found=row.today_not_found,
        today_blocked=row.today_blocked,
        last_7_days_total=row.last_7_days_total,
        cost_minor_total=row.cost_minor_total,
        provider="rule_based",
        student_daily_limit=STUDENT_DAILY_LIMIT,
        asker_daily_limit=ASKER_DAILY_LIMIT,
        school_daily_limit=SCHOOL_DAILY_LIMIT,
        by_subject=[
            SubjectUsageOut(subject_name=r.subject_name, total=r.total) for r in by_subject
        ],
    )


@router.get("/settings", operation_id="aitutorSettings")
async def get_settings(
    db: CurrentTenantDB,
    response: Response,
    access: Annotated[Access, guard_any(VIEW, MANAGE)],
) -> SettingsOut:
    no_store(response)
    return SettingsOut(enabled=await tutor_enabled(db))


@router.patch("/settings", operation_id="aitutorUpdateSettings")
async def update_settings(
    body: SettingsIn,
    db: CurrentTenantDB,
    response: Response,
    access: Annotated[Access, guard(MANAGE)],
) -> SettingsOut:
    """The school's own off/on switch (module + flag still gate above it)."""
    no_store(response)
    _check_ask_limit(db)
    await db.session.execute(
        text(
            "INSERT INTO ai_tutor_settings (enabled) VALUES (:e)"
            " ON CONFLICT (tenant_id) DO UPDATE SET enabled = EXCLUDED.enabled"
        ),
        {"e": body.enabled},
    )
    return SettingsOut(enabled=body.enabled)
