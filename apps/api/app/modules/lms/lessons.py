"""LMS basics: lessons (video/PDF links) per class + subject (Phase 3).

Gated by module `lms` (router mount) and feature flag `lms_basics`
(here): both must be on for the school, pilot-first. Permissions:
lms.view (read published lessons in branch scope), lms.write (the
teacher's pen: author lessons only for a class + subject they
teach, and only their own drafts), lms.manage (the office: write
anywhere in branch scope, publish/archive anyone's lesson in
scope). A lesson is draft -> published -> archived; unpublish
returns it to draft. Only published lessons reach parents (guardian
links, parent.py) and students (their own record, /my-lessons).
Links are external https URLs (YouTube, Drive, school site): v1
uploads nothing and the server never fetches a link. Out-of-scope
items answer 404.
"""

from datetime import datetime
from typing import Annotated, Any, Literal
from urllib.parse import urlparse
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import AfterValidator, BaseModel, Field, StringConstraints, model_validator
from sqlalchemy import text

from app.core.flags import require_flag
from app.core.ratelimit import FixedWindowLimiter
from app.core.rbac import (
    DENIED,
    Access,
    branch_in_scope,
    load_access,
    load_own_staff,
    not_found,
)
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB

FLAG = "lms_basics"
VIEW = "lms.view"
WRITE = "lms.write"
MANAGE = "lms.manage"

# Per (tenant, user), in-process like chat/questionbank: lesson writes
# each write audit rows, so one login must not flood them.
WRITE_LIMITER = FixedWindowLimiter(limit=60, window_seconds=60)


def _check_write_limit(db: CurrentTenantDB) -> None:
    key = f"lms-write:{db.tenant_id}:{db.user_id}"
    if not WRITE_LIMITER.allow(key):
        raise HTTPException(
            status_code=429,
            detail="too many changes; please wait a minute",
            headers={"Retry-After": str(WRITE_LIMITER.retry_after(key))},
        )


def _no_nul(value: str) -> str:
    if "\x00" in value:  # Postgres text cannot hold it
        raise ValueError("must not contain a NUL character")
    return value


Title = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=200),
    AfterValidator(_no_nul),
]
Description = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=2000),
    AfterValidator(_no_nul),
]
SortOrder = Annotated[int, Field(ge=0, le=100000)]


def _https_link(value: str) -> str:
    """An external https link a parent phone can open. Never fetched
    server-side, so this is about not handing families a dead or
    dangerous scheme (javascript:, http:, credentials in the URL) or
    an address a browser reads differently from this check (backslash,
    control characters, a bad port, %-encoded or empty host labels)
    or one that points at the phone's own network (IP literals,
    including obfuscated 0x7f.1 / 0177.0.0.1 forms)."""
    value = _no_nul(value.strip())
    if len(value) > 2000 or any(ch.isspace() or ord(ch) < 0x20 or ord(ch) == 0x7F for ch in value):
        raise ValueError("link is too long or contains spaces")
    if "\\" in value:  # browsers read it as "/", so the host would move
        raise ValueError("link must be a full https:// address")
    parsed = urlparse(value)
    host = (parsed.hostname or "").rstrip(".")
    if parsed.scheme != "https" or "." not in host:
        raise ValueError("link must be a full https:// address")
    if parsed.username or parsed.password:
        raise ValueError("link must not contain a username or password")
    try:
        port = parsed.port  # raises on a non-numeric or out-of-range port
    except ValueError:
        raise ValueError("link must be a full https:// address") from None
    if port is not None and not 1 <= port <= 65535:
        raise ValueError("link must be a full https:// address")
    labels = host.split(".")
    numeric = all(
        label.isdigit()
        or (label.startswith("0x") and all(c in "0123456789abcdef" for c in label[2:]))
        for label in labels
    )
    if numeric or labels[-1].isdigit():  # an IP address in some spelling, not a site name
        raise ValueError("link must be a full https:// address")
    for label in labels:
        try:
            ascii_label = label.encode("idna").decode("ascii")
        except UnicodeError:
            raise ValueError("link must be a full https:// address") from None
        if (
            not ascii_label
            or len(ascii_label) > 63
            or ascii_label.startswith("-")
            or ascii_label.endswith("-")
            or not all(c.isalnum() or c == "-" for c in ascii_label)
        ):
            raise ValueError("link must be a full https:// address")
    # The DB check wants the scheme spelled exactly so; urlparse already
    # accepted any case, so store the one spelling every reader agrees on.
    return "https://" + value.split("://", 1)[1]


Link = Annotated[str, AfterValidator(_https_link)]
Status = Literal["draft", "published", "archived"]


class LessonFields(BaseModel):
    """The editable fields of a lesson (class/subject never move)."""

    title_en: Title | None = None
    title_ur: Title | None = None
    description_en: Description | None = None
    description_ur: Description | None = None
    video_url: Link | None = None
    pdf_url: Link | None = None
    sort_order: SortOrder | None = None  # None = append (create) / keep (edit)

    @model_validator(mode="after")
    def _shape(self) -> "LessonFields":
        if not self.title_en and not self.title_ur:
            raise ValueError("lesson needs an English or Urdu title")
        if not self.video_url and not self.pdf_url:
            raise ValueError("lesson needs a video link, a PDF link, or both")
        return self


class LessonIn(LessonFields):
    class_id: UUID
    subject_id: UUID


class LessonOut(BaseModel):
    id: UUID
    class_id: UUID
    class_name: str
    branch_id: UUID
    subject_id: UUID
    subject_name: str
    title_en: str | None
    title_ur: str | None
    description_en: str | None
    description_ur: str | None
    video_url: str | None
    pdf_url: str | None
    sort_order: int
    status: Status
    author_id: UUID
    author_name: str | None
    published_at: datetime | None
    created_at: datetime
    updated_at: datetime


class SubjectLessons(BaseModel):
    subject_id: UUID
    subject_name: str
    lessons: list[LessonOut]


class MyLessonsOut(BaseModel):
    student_id: UUID
    class_id: UUID | None
    class_name: str | None
    section_id: UUID | None
    section_name: str | None
    subjects: list[SubjectLessons]


_SELECT = (
    "SELECT l.id, l.class_id, c.name AS class_name, c.branch_id, l.subject_id,"
    " sub.name AS subject_name, l.title_en, l.title_ur, l.description_en,"
    " l.description_ur, l.video_url, l.pdf_url, l.sort_order, l.status,"
    " l.author_id, st.name AS author_name, l.published_at, l.created_at, l.updated_at"
    " FROM lms_lessons l"
    " JOIN classes c ON c.id = l.class_id"
    " JOIN subjects sub ON sub.id = l.subject_id"
    " LEFT JOIN staff st ON st.user_id = l.author_id"
)
_ORDER = " ORDER BY l.sort_order, l.created_at, l.id"

_RESP: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "Permission denied, or module/feature off"},
    404: {"model": ApiError, "description": "Not found (also outside your scope)"},
    409: {"model": ApiError, "description": "Lesson is not in a state for that change"},
    422: {"model": ApiError, "description": "Subject not taught in this class, or bad input"},
}


async def _no_store(response: Response) -> None:
    # Staff answers carry unpublished drafts, the student's their class
    # list: never let a proxy or browser cache them (questionbank rule).
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(
    tags=["lms"], responses=_RESP, dependencies=[Depends(require_flag(FLAG)), Depends(_no_store)]
)


async def require_lms_reader(db: CurrentTenantDB) -> Access:
    """Any-of guard for staff reads: view, write or manage. Which rows
    each may see is checked in the handler."""
    if db.user_id is None:  # unreachable: CurrentTenantDB always authenticates
        raise HTTPException(status_code=401, detail="not authenticated")
    access = await load_access(db.session, db.user_id)
    if not (access.has(VIEW) or access.has(WRITE) or access.has(MANAGE)):
        raise HTTPException(status_code=403, detail=DENIED)
    return access


require_lms_reader.permission = VIEW  # type: ignore[attr-defined]  # route-coverage test


async def require_lms_writer(db: CurrentTenantDB) -> Access:
    """Any-of guard for writes: lms.write (teacher) or lms.manage
    (office); which class each may touch is checked in the handler."""
    if db.user_id is None:  # unreachable: CurrentTenantDB always authenticates
        raise HTTPException(status_code=401, detail="not authenticated")
    access = await load_access(db.session, db.user_id)
    if not (access.has(WRITE) or access.has(MANAGE)):
        raise HTTPException(status_code=403, detail=DENIED)
    return access


require_lms_writer.permission = WRITE  # type: ignore[attr-defined]  # route-coverage test


async def _staff_id(db: CurrentTenantDB) -> UUID | None:
    if db.user_id is None:
        return None
    own = await load_own_staff(db.session, db.user_id)
    return own.staff_id if own is not None and own.active else None


async def _teaches_class_subject(db: CurrentTenantDB, class_id: UUID, subject_id: UUID) -> bool:
    """Subject teacher in any section of the class, or class teacher of one."""
    staff_id = await _staff_id(db)
    if staff_id is None:
        return False
    row = (
        await db.session.execute(
            text(
                "SELECT 1 FROM sections sec WHERE sec.class_id = :c AND ("
                "  sec.class_teacher_id = :staff OR EXISTS ("
                "    SELECT 1 FROM teaching_assignments ta"
                "    WHERE ta.section_id = sec.id AND ta.subject_id = :s"
                "      AND ta.staff_id = :staff)) LIMIT 1"
            ),
            {"c": class_id, "s": subject_id, "staff": staff_id},
        )
    ).first()
    return row is not None


async def _class_subject(db: CurrentTenantDB, class_id: UUID, subject_id: UUID) -> Any:
    row = (
        await db.session.execute(
            text(
                "SELECT c.branch_id, c.name AS class_name, sub.name AS subject_name,"
                " EXISTS (SELECT 1 FROM class_subjects cs"
                "         WHERE cs.class_id = c.id AND cs.subject_id = sub.id) AS taught"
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
    return await _teaches_class_subject(db, class_id, subject_id)


def _visible(access: Access, user_id: UUID | None, row: Any) -> bool:
    """Published: view/write/manage in branch scope. Draft/archived:
    the author, or the office (manage) in branch scope."""
    if row.author_id == user_id:
        return True
    if row.status == "published":
        return (
            branch_in_scope(access, VIEW, row.branch_id)
            or branch_in_scope(access, WRITE, row.branch_id)
            or branch_in_scope(access, MANAGE, row.branch_id)
        )
    return branch_in_scope(access, MANAGE, row.branch_id)


async def _lesson_row(db: CurrentTenantDB, lesson_id: UUID) -> Any:
    return (
        await db.session.execute(text(_SELECT + " WHERE l.id = :id"), {"id": lesson_id})
    ).first()


async def _lesson_out(db: CurrentTenantDB, lesson_id: UUID) -> LessonOut:
    row = await _lesson_row(db, lesson_id)
    if row is None:  # unreachable after a write in this transaction
        raise not_found("lesson")
    return LessonOut(**row._asdict())


async def _checked_lesson(
    db: CurrentTenantDB, access: Access, lesson_id: UUID, *, write: bool
) -> Any:
    """The lesson, or 404 when missing/out of scope. Writes also need
    the pen for its class+subject; a write-only teacher touches only
    their own lessons (the office may touch anyone's in scope)."""
    row = await _lesson_row(db, lesson_id)
    if row is None or not _visible(access, db.user_id, row):
        raise not_found("lesson")
    if write:
        if not await _can_write(db, access, row.branch_id, row.class_id, row.subject_id):
            raise not_found("lesson")
        if not branch_in_scope(access, MANAGE, row.branch_id) and row.author_id != db.user_id:
            raise not_found("lesson")
    return row


@router.get("/lessons", operation_id="listLessons")
async def list_lessons(
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_lms_reader)],
    class_id: UUID | None = None,
    subject_id: UUID | None = None,
    status: Status | None = None,
    mine: bool = False,
    search: Annotated[Annotated[str, AfterValidator(_no_nul)] | None, Query(max_length=100)] = None,
) -> list[LessonOut]:
    """Lessons the caller may see, by class/subject order. Visibility
    is filtered in SQL: published in branch scope, own lessons, and
    (office) drafts/archived in branch scope."""
    view_branches = access.allowed_branch_ids(VIEW)
    write_branches = access.allowed_branch_ids(WRITE)
    manage_branches = access.allowed_branch_ids(MANAGE)

    # None = all branches; an empty set contributes no rows.
    def branch_clause(branches: set[UUID] | None, name: str) -> str:
        return "TRUE" if branches is None else f"c.branch_id = ANY(:{name})"

    rows = (
        await db.session.execute(
            text(
                _SELECT
                + " WHERE (l.author_id = :me"
                + f" OR (l.status = 'published' AND ({branch_clause(view_branches, 'vb')}"
                + f" OR {branch_clause(write_branches, 'wb')}"
                + f" OR {branch_clause(manage_branches, 'mb')}))"
                + f" OR (l.status <> 'published' AND {branch_clause(manage_branches, 'mb')}))"
                + " AND (CAST(:class AS uuid) IS NULL OR l.class_id = :class)"
                + " AND (CAST(:subject AS uuid) IS NULL OR l.subject_id = :subject)"
                + " AND (CAST(:status AS text) IS NULL OR l.status = :status)"
                + " AND (NOT :mine OR l.author_id = :me)"
                + " AND (CAST(:search AS text) IS NULL"
                + "   OR l.title_en ILIKE '%' || :search || '%'"
                + "   OR l.title_ur ILIKE '%' || :search || '%')"
                + _ORDER
                + " LIMIT 500"
            ),
            {
                "me": db.user_id,
                "vb": list(view_branches or []),
                "wb": list(write_branches or []),
                "mb": list(manage_branches or []),
                "class": class_id,
                "subject": subject_id,
                "status": status,
                "mine": mine,
                "search": search,
            },
        )
    ).all()
    return [LessonOut(**r._asdict()) for r in rows]


@router.post("/lessons", status_code=201, operation_id="createLesson")
async def create_lesson(
    body: LessonIn,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_lms_writer)],
) -> LessonOut:
    """A new draft lesson for a class + subject the caller may write."""
    _check_write_limit(db)
    pair = await _class_subject(db, body.class_id, body.subject_id)
    if not await _can_write(db, access, pair.branch_id, body.class_id, body.subject_id):
        raise not_found("class or subject")
    if not pair.taught:
        raise HTTPException(status_code=422, detail="subject is not taught in this class")
    sort_order = body.sort_order
    if sort_order is None:  # append after the class+subject's last lesson
        sort_order = (
            await db.session.execute(
                text(
                    "SELECT coalesce(max(sort_order), -1) + 1 FROM lms_lessons"
                    " WHERE class_id = :c AND subject_id = :s AND status <> 'archived'"
                ),
                {"c": body.class_id, "s": body.subject_id},
            )
        ).scalar_one()
    lesson_id = (
        await db.session.execute(
            text(
                "INSERT INTO lms_lessons (class_id, subject_id, title_en, title_ur,"
                " description_en, description_ur, video_url, pdf_url, sort_order,"
                " author_id) VALUES (:c, :s, :te, :tu, :de, :du, :v, :p, :o, :me)"
                " RETURNING id"
            ),
            {
                "c": body.class_id,
                "s": body.subject_id,
                "te": body.title_en,
                "tu": body.title_ur,
                "de": body.description_en,
                "du": body.description_ur,
                "v": body.video_url,
                "p": body.pdf_url,
                "o": sort_order,
                "me": db.user_id,
            },
        )
    ).scalar_one()
    return await _lesson_out(db, lesson_id)


@router.get("/lessons/{lesson_id}", operation_id="getLesson")
async def get_lesson(
    lesson_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_lms_reader)],
) -> LessonOut:
    row = await _checked_lesson(db, access, lesson_id, write=False)
    return LessonOut(**row._asdict())


@router.patch("/lessons/{lesson_id}", operation_id="updateLesson")
async def update_lesson(
    lesson_id: UUID,
    body: LessonFields,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_lms_writer)],
) -> LessonOut:
    """Full replace of the editable fields; archived lessons are locked."""
    _check_write_limit(db)
    row = await _checked_lesson(db, access, lesson_id, write=True)
    if row.status == "archived":
        raise HTTPException(status_code=409, detail="lesson is archived")
    updated = (
        await db.session.execute(
            text(
                "UPDATE lms_lessons SET title_en = :te, title_ur = :tu,"
                " description_en = :de, description_ur = :du, video_url = :v,"
                " pdf_url = :p, sort_order = coalesce(:o, sort_order)"
                " WHERE id = :id AND status <> 'archived' RETURNING id"
            ),
            {
                "te": body.title_en,
                "tu": body.title_ur,
                "de": body.description_en,
                "du": body.description_ur,
                "v": body.video_url,
                "p": body.pdf_url,
                "o": body.sort_order,
                "id": lesson_id,
            },
        )
    ).first()
    if updated is None:  # archived by a concurrent write
        raise HTTPException(status_code=409, detail="lesson is archived")
    return await _lesson_out(db, lesson_id)


async def _transition(
    db: CurrentTenantDB,
    access: Access,
    lesson_id: UUID,
    *,
    from_status: tuple[str, ...],
    to_status: str,
    published: bool,
) -> LessonOut:
    """Status-guarded move (race-safe): the wrong state answers 409."""
    _check_write_limit(db)
    await _checked_lesson(db, access, lesson_id, write=True)
    updated = (
        await db.session.execute(
            text(
                "UPDATE lms_lessons SET status = :to,"
                " published_at = CASE WHEN :pub THEN now() ELSE NULL END"
                " WHERE id = :id AND status = ANY(:from) RETURNING id"
            ),
            {"to": to_status, "pub": published, "id": lesson_id, "from": list(from_status)},
        )
    ).first()
    if updated is None:
        raise HTTPException(
            status_code=409, detail=f"lesson cannot move to {to_status} from its current state"
        )
    return await _lesson_out(db, lesson_id)


@router.post("/lessons/{lesson_id}/publish", operation_id="publishLesson")
async def publish_lesson(
    lesson_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_lms_writer)],
) -> LessonOut:
    """Draft -> published: parents/students of the class can now see it."""
    return await _transition(
        db, access, lesson_id, from_status=("draft",), to_status="published", published=True
    )


@router.post("/lessons/{lesson_id}/unpublish", operation_id="unpublishLesson")
async def unpublish_lesson(
    lesson_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_lms_writer)],
) -> LessonOut:
    """Published -> draft: hidden from parents/students again."""
    return await _transition(
        db, access, lesson_id, from_status=("published",), to_status="draft", published=False
    )


@router.post("/lessons/{lesson_id}/archive", operation_id="archiveLesson")
async def archive_lesson(
    lesson_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_lms_writer)],
) -> LessonOut:
    """Draft/published -> archived: kept for history, never shown or edited."""
    return await _transition(
        db,
        access,
        lesson_id,
        from_status=("draft", "published"),
        to_status="archived",
        published=False,
    )


async def published_for_class(
    db: CurrentTenantDB, class_id: UUID, subject_id: UUID | None = None
) -> list[SubjectLessons]:
    """Published lessons of one class, grouped by subject (parent/student)."""
    rows = (
        await db.session.execute(
            text(
                _SELECT
                + " WHERE l.class_id = :class AND l.status = 'published'"
                + " AND (CAST(:subject AS uuid) IS NULL OR l.subject_id = :subject)"
                + " ORDER BY sub.name, l.sort_order, l.created_at, l.id LIMIT 500"
            ),
            {"class": class_id, "subject": subject_id},
        )
    ).all()
    subjects: dict[UUID, SubjectLessons] = {}
    for r in rows:
        entry = subjects.setdefault(
            r.subject_id,
            SubjectLessons(subject_id=r.subject_id, subject_name=r.subject_name, lessons=[]),
        )
        entry.lessons.append(LessonOut(**r._asdict()))
    return list(subjects.values())


async def current_place(db: CurrentTenantDB, student_id: UUID) -> Any:
    """The student's current-session class/section, or None."""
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
    """The caller's own student record id; 403 for anyone else. What a
    student may read is their own current class, never a permission."""
    if db.user_id is None:  # unreachable: CurrentTenantDB always authenticates
        raise HTTPException(status_code=401, detail="not authenticated")
    # students.user_id has no unique constraint: a login linked to two
    # student records (shared sibling login, duplicate) must fail closed
    # with a plain 403, never a 500 or a guess at whose class it is.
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
    if len(ids) != 1:
        raise HTTPException(status_code=403, detail=DENIED)
    return ids[0]  # type: ignore[no-any-return]


require_student.student_only = True  # type: ignore[attr-defined]  # route-coverage test


@router.get("/my-lessons", operation_id="getMyLessons")
async def get_my_lessons(
    db: CurrentTenantDB,
    student_id: Annotated[UUID, Depends(require_student)],
    subject_id: UUID | None = None,
) -> MyLessonsOut:
    """A student login's published lessons for their own class."""
    place = await current_place(db, student_id)
    if place is None:  # unenrolled: nothing to show, not an error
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
