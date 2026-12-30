"""LMS live classes: scheduled online classes per section (Phase 3).

Gated by module `lms` (router mount) and feature flag
`lms_live_classes` (here): both must be on for the school,
pilot-first. The `lms_basics` flag is NOT required. Permissions are
the lessons ones: lms.write is the teacher's pen (create/edit/cancel
only own sessions, only for a section + subject they are assigned
to), lms.manage is the office (any teacher, anywhere in branch
scope), lms.view alone reads the branch list without meeting links.

A session is scheduled -> cancelled; "completed" is derived once
ends_at passes, "live" while it runs. The meeting link (external
https, Meet/Zoom/Teams or similar; never fetched server-side) is
the join secret: the session's teacher and the office see it any
time, parents/students only inside the join window (15 minutes
before start until end) — before that their API answer carries no
link at all, and a cancelled session is never joinable. One teacher
cannot hold two overlapping scheduled sessions (409; also a DB
exclusion constraint). Out-of-scope items answer 404.

Recipients: the creator picks the whole section (default) or
selected students of that section (migration 0059); a selected
class reaches only those students' parents on the parent app —
everyone else in the section never sees it and cannot join it.

Join attendance: a parent/student tapping Join inside the window
POSTs the join, which records one row per student per session
(first/last tap + count, migration 0058) and returns the link. It
records the tap in our app, not presence inside Meet/Zoom. The host
teacher and the office read the roster (joined / not joined) at
/live-classes/{id}/attendance; view-only staff never do.

Weekly series (migration 0060): POST /live-classes/series creates
2-52 occurrences one week apart sharing a series_id; each is an
ordinary session with its own recipients/join attendance. PATCH
/live-classes/{id}/series edits this and future scheduled
occurrences (a start/end change shifts each by the same delta, so
weekly spacing holds); POST /live-classes/{id}/cancel-series
cancels this and future scheduled occurrences. Editing/cancelling
one occurrence alone stays the plain PATCH/cancel.

Reminders (migration 0062, reminders.py): scheduling queues a push
reminder 15 minutes before start for the recipient students'
parents and the host teacher; every create/edit/cancel reconciles
the queue in the same transaction, so no stale reminder survives a
move, a recipient change or a cancellation.
"""

from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal
from uuid import UUID, uuid4

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.flags import require_flag
from app.core.rbac import Access, branch_in_scope, load_own_staff, not_found
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB
from app.modules.lms.lessons import (
    MANAGE,
    VIEW,
    WRITE,
    Description,
    Link,
    Title,
    current_place,
    require_lms_reader,
    require_lms_writer,
    require_student,
)
from app.modules.lms.reminders import sync_reminders

FLAG = "lms_live_classes"
JOIN_EARLY = timedelta(minutes=15)
# Creating a class that starts a few seconds ago is a clock-skew
# accident, not a plan; anything older is refused as past (422).
PAST_GRACE = timedelta(minutes=1)
MAX_DURATION = timedelta(hours=12)

Status = Literal["scheduled", "live", "completed", "cancelled"]


Audience = Literal["section", "selected"]


class LiveClassFields(BaseModel):
    """The editable fields (section/subject/teacher never move).

    audience/student_ids: who the class goes to. On edit, None means
    "leave the recipients as they are" (older clients send neither).
    """

    title: Title
    meeting_url: Link
    starts_at: datetime
    ends_at: datetime
    notes: Description | None = None
    audience: Audience | None = None
    student_ids: list[UUID] | None = None

    @model_validator(mode="after")
    def _window(self) -> "LiveClassFields":
        if self.starts_at.tzinfo is None or self.ends_at.tzinfo is None:
            raise ValueError("start and end need a timezone")
        if self.ends_at <= self.starts_at:
            raise ValueError("end must be after start")
        if self.ends_at - self.starts_at > MAX_DURATION:
            raise ValueError("a live class can last at most 12 hours")
        return self


class LiveClassIn(LiveClassFields):
    audience: Audience = "section"
    section_id: UUID
    subject_id: UUID
    # The hosting teacher (staff id). A write-only teacher always hosts
    # their own; the office must name the teacher.
    teacher_id: UUID | None = None


class LiveClassSeriesIn(LiveClassIn):
    """A weekly series: the first class plus how many weekly
    occurrences in total (this one included), 2-52."""

    occurrences: int = Field(ge=2, le=52)


class LiveClassOut(BaseModel):
    id: UUID
    section_id: UUID
    section_name: str
    class_id: UUID
    class_name: str
    branch_id: UUID
    subject_id: UUID
    subject_name: str
    teacher_id: UUID
    teacher_name: str
    title: str
    # None when this caller may not have the link (yet): view-only
    # staff, and parents/students outside the join window.
    meeting_url: str | None
    starts_at: datetime
    ends_at: datetime
    status: Status
    joinable: bool  # link revealed and the window is open (or staff host)
    notes: str | None
    # Who it goes to: the whole section, or selected students only.
    # recipient_ids is filled only for the host/office (who may edit
    # the selection); families and view-only staff get an empty list.
    audience: Audience = "section"
    recipient_count: int = 0
    recipient_ids: list[UUID] = []
    # Join attendance summary (names only via the attendance route,
    # host/office only). my_* is this family's own tap, else empty.
    joined_count: int = 0
    roster_count: int = 0
    my_first_joined_at: datetime | None = None
    my_join_count: int = 0
    # Weekly series membership (None for a one-off class).
    series_id: UUID | None = None
    series_index: int | None = None
    series_count: int = 0
    # Push reminder (15 min before start) for recipient parents + host
    # teacher. reminder_at is when it is due (None once cancelled);
    # reminders_queued counts pending+sent rows and is filled only on
    # staff answers (families get 0; it is not their business).
    reminder_at: datetime | None = None
    reminders_queued: int = 0
    created_by: UUID
    created_at: datetime
    updated_at: datetime


class LiveJoinOut(BaseModel):
    session_id: UUID
    student_id: UUID
    meeting_url: str
    first_joined_at: datetime
    last_joined_at: datetime
    join_count: int


class RosterStudentOut(BaseModel):
    student_id: UUID
    name: str
    admission_no: str


class AttendanceStudentOut(BaseModel):
    student_id: UUID
    name: str
    admission_no: str
    joined: bool
    first_joined_at: datetime | None
    last_joined_at: datetime | None
    join_count: int


class LiveAttendanceOut(BaseModel):
    session_id: UUID
    roster_count: int
    joined_count: int
    students: list[AttendanceStudentOut]


class ChildLiveClassesOut(BaseModel):
    student_id: UUID
    class_id: UUID | None
    class_name: str | None
    section_id: UUID | None
    section_name: str | None
    sessions: list[LiveClassOut]


_SELECT = (
    "SELECT s.id, s.section_id, sec.name AS section_name, sec.class_id,"
    " c.name AS class_name, c.branch_id, s.subject_id, sub.name AS subject_name,"
    " s.teacher_id, st.name AS teacher_name, st.user_id AS teacher_user_id,"
    " s.title, s.meeting_url, s.starts_at, s.ends_at, s.status AS stored_status,"
    " s.notes, s.audience, s.created_by, s.created_at, s.updated_at,"
    " s.series_id, s.series_index,"
    " (SELECT count(*) FROM live_class_sessions x WHERE x.series_id = s.series_id)"
    "   AS series_count,"
    " (SELECT count(*) FROM live_class_joins j WHERE j.session_id = s.id)"
    "   AS joined_count,"
    " (SELECT count(*) FROM live_class_reminders n WHERE n.session_id = s.id"
    "   AND n.state IN ('pending', 'sent')) AS reminders_queued,"
    " (SELECT count(*) FROM live_class_recipients r"
    "   WHERE r.session_id = s.id AND r.removed_at IS NULL) AS recipient_count,"
    " coalesce((SELECT array_agg(r.student_id ORDER BY r.created_at, r.student_id)"
    "   FROM live_class_recipients r"
    "   WHERE r.session_id = s.id AND r.removed_at IS NULL), '{}'::uuid[])"
    "   AS recipient_ids,"
    " CASE WHEN s.audience = 'selected' THEN"
    "   (SELECT count(*) FROM live_class_recipients r"
    "     WHERE r.session_id = s.id AND r.removed_at IS NULL)"
    " ELSE (SELECT count(*) FROM enrollments e"
    "   JOIN academic_sessions ses ON ses.id = e.session_id AND ses.is_current"
    "   JOIN students stu ON stu.id = e.student_id AND stu.status = 'active'"
    "   WHERE e.section_id = s.section_id AND e.status = 'enrolled') END"
    "   AS roster_count,"
    " NULL::timestamptz AS my_first_joined_at, 0 AS my_join_count"
    " FROM live_class_sessions s"
    " JOIN sections sec ON sec.id = s.section_id"
    " JOIN classes c ON c.id = sec.class_id"
    " JOIN subjects sub ON sub.id = s.subject_id"
    " JOIN staff st ON st.id = s.teacher_id"
)

_RESP: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "Permission denied, or module/feature off"},
    404: {"model": ApiError, "description": "Not found (also outside your scope)"},
    409: {"model": ApiError, "description": "Teacher overlap, or session cannot change now"},
    422: {"model": ApiError, "description": "Past start, bad window, or subject not taught"},
}


async def _no_store(response: Response) -> None:
    # Answers can carry meeting links: never let a proxy/browser cache them.
    response.headers["Cache-Control"] = "no-store"


router = APIRouter(
    tags=["lms"], responses=_RESP, dependencies=[Depends(require_flag(FLAG)), Depends(_no_store)]
)


def _status(row: Any, now: datetime) -> Status:
    if row.stored_status == "cancelled":
        return "cancelled"
    if row.ends_at <= now:
        return "completed"
    if row.starts_at <= now:
        return "live"
    return "scheduled"


def _in_join_window(row: Any, now: datetime) -> bool:
    return bool(
        row.stored_status == "scheduled" and row.starts_at - JOIN_EARLY <= now < row.ends_at
    )


def _out(row: Any, now: datetime, *, reveal_link: bool) -> LiveClassOut:
    data = {k: v for k, v in row._asdict().items() if k not in ("stored_status", "teacher_user_id")}
    joinable = reveal_link and _in_join_window(row, now)
    # The host/office may open the link any time (to set the meeting
    # up); joinable still reports the family window honestly.
    data["meeting_url"] = row.meeting_url if reveal_link else None
    data["reminder_at"] = row.starts_at - JOIN_EARLY if row.stored_status == "scheduled" else None
    if not reveal_link:
        data["recipient_ids"] = []
    return LiveClassOut(**data, status=_status(row, now), joinable=joinable)


async def _own_staff_id(db: CurrentTenantDB) -> UUID | None:
    if db.user_id is None:
        return None
    own = await load_own_staff(db.session, db.user_id)
    return own.staff_id if own is not None and own.active else None


async def _target(db: CurrentTenantDB, section_id: UUID, subject_id: UUID) -> Any:
    """Section + subject facts, or 404. `taught`: subject in the class."""
    row = (
        await db.session.execute(
            text(
                "SELECT c.branch_id, c.id AS class_id,"
                " EXISTS (SELECT 1 FROM class_subjects cs"
                "         WHERE cs.class_id = c.id AND cs.subject_id = sub.id) AS taught"
                " FROM sections sec JOIN classes c ON c.id = sec.class_id, subjects sub"
                " WHERE sec.id = :sec AND sub.id = :sub"
            ),
            {"sec": section_id, "sub": subject_id},
        )
    ).first()
    if row is None:
        raise not_found("section or subject")
    return row


async def _assigned(
    db: CurrentTenantDB, teacher_id: UUID, section_id: UUID, subject_id: UUID
) -> bool:
    """Subject teacher of the section, or its class teacher."""
    row = (
        await db.session.execute(
            text(
                "SELECT 1 FROM sections sec WHERE sec.id = :sec AND ("
                "  sec.class_teacher_id = :staff OR EXISTS ("
                "    SELECT 1 FROM teaching_assignments ta"
                "    WHERE ta.section_id = sec.id AND ta.subject_id = :sub"
                "      AND ta.staff_id = :staff)) LIMIT 1"
            ),
            {"sec": section_id, "sub": subject_id, "staff": teacher_id},
        )
    ).first()
    return row is not None


async def _check_overlap(
    db: CurrentTenantDB,
    teacher_id: UUID,
    starts_at: datetime,
    ends_at: datetime,
    *,
    exclude_id: UUID | None = None,
    exclude_ids: list[UUID] | None = None,
) -> None:
    """409 when the teacher already holds a scheduled session then.

    Serialised per teacher with an advisory lock so two simultaneous
    creates cannot both pass; the DB exclusion constraint is the
    backstop for any other writer."""
    await db.session.execute(
        text("SELECT pg_advisory_xact_lock(hashtext('live-class:' || :t))"),
        {"t": str(teacher_id)},
    )
    clash = (
        await db.session.execute(
            text(
                "SELECT 1 FROM live_class_sessions WHERE teacher_id = :staff"
                " AND status = 'scheduled' AND starts_at < :ends AND :starts < ends_at"
                " AND (CAST(:exclude AS uuid) IS NULL OR id <> :exclude)"
                " AND NOT (id = ANY(CAST(:excludes AS uuid[]))) LIMIT 1"
            ),
            {
                "staff": teacher_id,
                "starts": starts_at,
                "ends": ends_at,
                "exclude": exclude_id,
                "excludes": exclude_ids or [],
            },
        )
    ).first()
    if clash is not None:
        raise HTTPException(status_code=409, detail="teacher already has a live class at that time")


def _check_future(starts_at: datetime, now: datetime) -> None:
    if starts_at < now - PAST_GRACE:
        raise HTTPException(status_code=422, detail="start time is in the past")


async def _row(db: CurrentTenantDB, session_id: UUID) -> Any:
    return (
        await db.session.execute(text(_SELECT + " WHERE s.id = :id"), {"id": session_id})
    ).first()


def _can_reveal(access: Access, user_id: UUID | None, row: Any) -> bool:
    """Host teacher or office-in-scope: the link any time. Others: never."""
    return row.teacher_user_id == user_id or branch_in_scope(access, MANAGE, row.branch_id)


async def _checked(db: CurrentTenantDB, access: Access, session_id: UUID, *, write: bool) -> Any:
    """The session, or 404 when missing/out of scope.

    Reads: office/view in branch scope, the host teacher, and (for a
    write-only teacher) only their own. Writes: the office in scope,
    or the host teacher with the pen in scope — nobody else, ever."""
    row = await _row(db, session_id)
    if row is None:
        raise not_found("live class")
    office = branch_in_scope(access, MANAGE, row.branch_id)
    own = row.teacher_user_id == db.user_id
    if write:
        if office or (own and branch_in_scope(access, WRITE, row.branch_id)):
            return row
        raise not_found("live class")
    if office or own:
        return row
    if access.has(WRITE) and not access.has(MANAGE):
        raise not_found("live class")  # a teacher sees only their own
    if branch_in_scope(access, VIEW, row.branch_id) or branch_in_scope(
        access, WRITE, row.branch_id
    ):
        return row
    raise not_found("live class")


MAX_RECIPIENTS = 500


async def _validate_recipients(
    db: CurrentTenantDB, section_id: UUID, audience: str, student_ids: list[UUID] | None
) -> list[UUID]:
    """The selected students, checked: at least one, no repeats over
    the cap, and every one currently enrolled + active in this
    section (a student of another section is refused, never quietly
    dropped — the creator must see the mistake)."""
    if audience == "section":
        if student_ids:
            raise HTTPException(
                status_code=422,
                detail="selected students need the selected-students audience",
            )
        return []
    ids = list(dict.fromkeys(student_ids or []))
    if not ids:
        raise HTTPException(status_code=422, detail="pick at least one student")
    if len(ids) > MAX_RECIPIENTS:
        raise HTTPException(status_code=422, detail="too many students selected")
    rows = (
        await db.session.execute(
            text(
                "SELECT e.student_id FROM enrollments e"
                " JOIN academic_sessions ses ON ses.id = e.session_id AND ses.is_current"
                " JOIN students stu ON stu.id = e.student_id AND stu.status = 'active'"
                " WHERE e.section_id = :sec AND e.status = 'enrolled'"
                " AND e.student_id = ANY(:ids)"
            ),
            {"sec": section_id, "ids": ids},
        )
    ).all()
    if {r.student_id for r in rows} != set(ids):
        raise HTTPException(status_code=422, detail="a selected student is not in this section")
    return ids


async def _set_recipients(db: CurrentTenantDB, session_id: UUID, student_ids: list[UUID]) -> None:
    """Make the active recipient set exactly student_ids (removals are
    stamped, re-adds clear the stamp; nothing is deleted)."""
    await db.session.execute(
        text(
            "UPDATE live_class_recipients SET removed_at = now()"
            " WHERE session_id = :s AND removed_at IS NULL"
            " AND NOT (student_id = ANY(CAST(:ids AS uuid[])))"
        ),
        {"s": session_id, "ids": student_ids},
    )
    for student_id in student_ids:
        await db.session.execute(
            text(
                "INSERT INTO live_class_recipients (session_id, student_id)"
                " VALUES (:s, :stu)"
                " ON CONFLICT (tenant_id, session_id, student_id)"
                " DO UPDATE SET removed_at = NULL"
            ),
            {"s": session_id, "stu": student_id},
        )


@router.get("/live-classes/roster", operation_id="getLiveClassRoster")
async def get_live_class_roster(
    section_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_lms_writer)],
) -> list[RosterStudentOut]:
    """Students a creator may pick from for one section (the picker).

    The office (manage) in branch scope, or a teacher assigned to the
    section (class teacher or any subject). Anyone else: 404, so the
    roster of a section you do not teach is never listed."""
    target = (
        await db.session.execute(
            text(
                "SELECT c.branch_id FROM sections sec"
                " JOIN classes c ON c.id = sec.class_id WHERE sec.id = :sec"
            ),
            {"sec": section_id},
        )
    ).first()
    if target is None:
        raise not_found("section")
    if not branch_in_scope(access, MANAGE, target.branch_id):
        own = await _own_staff_id(db)
        assigned = (
            own is not None
            and (
                await db.session.execute(
                    text(
                        "SELECT 1 FROM sections sec WHERE sec.id = :sec AND ("
                        " sec.class_teacher_id = :staff OR EXISTS ("
                        "  SELECT 1 FROM teaching_assignments ta"
                        "  WHERE ta.section_id = sec.id AND ta.staff_id = :staff)) LIMIT 1"
                    ),
                    {"sec": section_id, "staff": own},
                )
            ).first()
            is not None
        )
        if not assigned or not branch_in_scope(access, WRITE, target.branch_id):
            raise not_found("section")
    rows = (
        await db.session.execute(
            text(
                "SELECT stu.id AS student_id,"
                " trim(stu.first_name || ' ' || coalesce(stu.last_name, '')) AS name,"
                " stu.admission_no FROM enrollments e"
                " JOIN academic_sessions ses ON ses.id = e.session_id AND ses.is_current"
                " JOIN students stu ON stu.id = e.student_id AND stu.status = 'active'"
                " WHERE e.section_id = :sec AND e.status = 'enrolled'"
                " ORDER BY name, stu.admission_no LIMIT 1000"
            ),
            {"sec": section_id},
        )
    ).all()
    return [RosterStudentOut(**r._asdict()) for r in rows]


@router.get("/live-classes", operation_id="listLiveClasses")
async def list_live_classes(
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_lms_reader)],
    section_id: UUID | None = None,
    subject_id: UUID | None = None,
    teacher_id: UUID | None = None,
    status: Status | None = None,
    mine: bool = False,
) -> list[LiveClassOut]:
    """Sessions the caller may see, soonest first. A write-only
    teacher sees only their own; the office and view-only staff see
    their branch scope (view-only without meeting links)."""
    now = datetime.now(UTC)
    manage_branches = access.allowed_branch_ids(MANAGE)
    view_branches = access.allowed_branch_ids(VIEW)
    write_branches = access.allowed_branch_ids(WRITE)
    teacher_scoped = access.has(WRITE) and not access.has(MANAGE)

    def branch_clause(branches: set[UUID] | None, name: str) -> str:
        return "TRUE" if branches is None else f"c.branch_id = ANY(:{name})"

    if teacher_scoped or mine:
        visibility = "st.user_id = :me"
    else:
        visibility = (
            f"({branch_clause(manage_branches, 'mb')}"
            f" OR {branch_clause(view_branches, 'vb')}"
            f" OR {branch_clause(write_branches, 'wb')}"
            " OR st.user_id = :me)"
        )
    rows = (
        await db.session.execute(
            text(
                _SELECT
                + f" WHERE {visibility}"
                + " AND (CAST(:section AS uuid) IS NULL OR s.section_id = :section)"
                + " AND (CAST(:subject AS uuid) IS NULL OR s.subject_id = :subject)"
                + " AND (CAST(:teacher AS uuid) IS NULL OR s.teacher_id = :teacher)"
                + " ORDER BY s.starts_at, s.created_at, s.id LIMIT 500"
            ),
            {
                "me": db.user_id,
                "mb": list(manage_branches or []),
                "vb": list(view_branches or []),
                "wb": list(write_branches or []),
                "section": section_id,
                "subject": subject_id,
                "teacher": teacher_id,
            },
        )
    ).all()
    out = [_out(r, now, reveal_link=_can_reveal(access, db.user_id, r)) for r in rows]
    return [s for s in out if status is None or s.status == status]


async def _resolve_teacher(db: CurrentTenantDB, access: Access, body: LiveClassIn) -> UUID:
    """Who hosts a new class, with scope/assignment checks (404s)."""
    target = await _target(db, body.section_id, body.subject_id)
    office = branch_in_scope(access, MANAGE, target.branch_id)
    if office:
        if body.teacher_id is None:
            raise HTTPException(status_code=422, detail="pick the teacher for this class")
        teacher_id = body.teacher_id
        staff = (
            await db.session.execute(
                text("SELECT branch_id, status = 'active' AS active FROM staff WHERE id = :id"),
                {"id": teacher_id},
            )
        ).first()
        if staff is None or staff.branch_id != target.branch_id or not staff.active:
            raise not_found("teacher")
    else:
        if not branch_in_scope(access, WRITE, target.branch_id):
            raise not_found("section or subject")
        own = await _own_staff_id(db)
        if own is None or (body.teacher_id is not None and body.teacher_id != own):
            raise not_found("section or subject")
        teacher_id = own
        if not await _assigned(db, teacher_id, body.section_id, body.subject_id):
            raise not_found("section or subject")
    if not target.taught:
        raise HTTPException(status_code=422, detail="subject is not taught in this class")
    return teacher_id


async def _insert_session(
    db: CurrentTenantDB,
    body: LiveClassIn,
    teacher_id: UUID,
    starts_at: datetime,
    ends_at: datetime,
    recipients: list[UUID],
    *,
    series_id: UUID | None = None,
    series_index: int | None = None,
) -> UUID:
    session_id = (
        await db.session.execute(
            text(
                "INSERT INTO live_class_sessions (section_id, subject_id, teacher_id,"
                " title, meeting_url, starts_at, ends_at, notes, audience,"
                " series_id, series_index)"
                " VALUES (:sec, :sub, :staff, :title, :url, :starts, :ends, :notes, :aud,"
                " :series, :idx)"
                " RETURNING id"
            ),
            {
                "sec": body.section_id,
                "sub": body.subject_id,
                "staff": teacher_id,
                "title": body.title,
                "url": body.meeting_url,
                "starts": starts_at,
                "ends": ends_at,
                "notes": body.notes,
                "aud": body.audience,
                "series": series_id,
                "idx": series_index,
            },
        )
    ).scalar_one()
    if recipients:
        await _set_recipients(db, session_id, recipients)
    return UUID(str(session_id))


@router.post("/live-classes", status_code=201, operation_id="createLiveClass")
async def create_live_class(
    body: LiveClassIn,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_lms_writer)],
) -> LiveClassOut:
    """Schedule a live class. Teachers host their own assigned
    section + subject; the office names any teacher in branch scope."""
    now = datetime.now(UTC)
    _check_future(body.starts_at, now)
    teacher_id = await _resolve_teacher(db, access, body)
    recipients = await _validate_recipients(db, body.section_id, body.audience, body.student_ids)
    await _check_overlap(db, teacher_id, body.starts_at, body.ends_at)
    try:
        session_id = await _insert_session(
            db, body, teacher_id, body.starts_at, body.ends_at, recipients
        )
    except IntegrityError:
        await db.session.rollback()
        raise HTTPException(
            status_code=409, detail="teacher already has a live class at that time"
        ) from None
    await sync_reminders(db.session, [session_id])
    row = await _row(db, session_id)
    return _out(row, now, reveal_link=True)


@router.post("/live-classes/series", status_code=201, operation_id="createLiveClassSeries")
async def create_live_class_series(
    body: LiveClassSeriesIn,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_lms_writer)],
) -> list[LiveClassOut]:
    """Schedule a weekly series: `occurrences` classes, one week
    apart from the first, same section/subject/teacher/recipients.
    All-or-nothing: if the teacher clashes in any week, none save."""
    now = datetime.now(UTC)
    _check_future(body.starts_at, now)
    teacher_id = await _resolve_teacher(db, access, body)
    recipients = await _validate_recipients(db, body.section_id, body.audience, body.student_ids)
    slots = [
        (body.starts_at + timedelta(weeks=i), body.ends_at + timedelta(weeks=i))
        for i in range(body.occurrences)
    ]
    for starts_at, ends_at in slots:
        await _check_overlap(db, teacher_id, starts_at, ends_at)
    series_id = uuid4()
    ids: list[UUID] = []
    try:
        for index, (starts_at, ends_at) in enumerate(slots, start=1):
            ids.append(
                await _insert_session(
                    db,
                    body,
                    teacher_id,
                    starts_at,
                    ends_at,
                    recipients,
                    series_id=series_id,
                    series_index=index,
                )
            )
    except IntegrityError:
        await db.session.rollback()
        raise HTTPException(
            status_code=409, detail="teacher already has a live class at that time"
        ) from None
    await sync_reminders(db.session, ids)
    return [_out(await _row(db, session_id), now, reveal_link=True) for session_id in ids]


@router.get("/live-classes/{session_id}", operation_id="getLiveClass")
async def get_live_class(
    session_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_lms_reader)],
) -> LiveClassOut:
    row = await _checked(db, access, session_id, write=False)
    return _out(row, datetime.now(UTC), reveal_link=_can_reveal(access, db.user_id, row))


@router.patch("/live-classes/{session_id}", operation_id="updateLiveClass")
async def update_live_class(
    session_id: UUID,
    body: LiveClassFields,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_lms_writer)],
) -> LiveClassOut:
    """Full replace of the editable fields. A cancelled or finished
    session is locked; the start cannot move into the past."""
    now = datetime.now(UTC)
    row = await _checked(db, access, session_id, write=True)
    if row.stored_status == "cancelled" or row.ends_at <= now:
        raise HTTPException(status_code=409, detail="live class can no longer be changed")
    if row.starts_at >= now:
        _check_future(body.starts_at, now)
    audience = body.audience if body.audience is not None else row.audience
    recipients: list[UUID] | None = None
    if body.audience is not None or body.student_ids is not None:
        recipients = await _validate_recipients(db, row.section_id, audience, body.student_ids)
    await _check_overlap(db, row.teacher_id, body.starts_at, body.ends_at, exclude_id=session_id)
    try:
        updated = (
            await db.session.execute(
                text(
                    "UPDATE live_class_sessions SET title = :title, meeting_url = :url,"
                    " starts_at = :starts, ends_at = :ends, notes = :notes, audience = :aud"
                    " WHERE id = :id AND status = 'scheduled' AND ends_at > now()"
                    " RETURNING id"
                ),
                {
                    "title": body.title,
                    "url": body.meeting_url,
                    "starts": body.starts_at,
                    "ends": body.ends_at,
                    "notes": body.notes,
                    "aud": audience,
                    "id": session_id,
                },
            )
        ).first()
    except IntegrityError:
        await db.session.rollback()
        raise HTTPException(
            status_code=409, detail="teacher already has a live class at that time"
        ) from None
    if updated is None:  # cancelled/finished by a concurrent write
        raise HTTPException(status_code=409, detail="live class can no longer be changed")
    if recipients is not None:
        await _set_recipients(db, session_id, recipients)
    await sync_reminders(db.session, [session_id])
    return _out(await _row(db, session_id), now, reveal_link=True)


@router.post("/live-classes/{session_id}/cancel", operation_id="cancelLiveClass")
async def cancel_live_class(
    session_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_lms_writer)],
) -> LiveClassOut:
    """Scheduled/live -> cancelled. Families see it as cancelled and
    can never join; the teacher's slot frees up."""
    now = datetime.now(UTC)
    await _checked(db, access, session_id, write=True)
    updated = (
        await db.session.execute(
            text(
                "UPDATE live_class_sessions SET status = 'cancelled'"
                " WHERE id = :id AND status = 'scheduled' AND ends_at > now() RETURNING id"
            ),
            {"id": session_id},
        )
    ).first()
    if updated is None:
        raise HTTPException(status_code=409, detail="live class can no longer be cancelled")
    await sync_reminders(db.session, [session_id])
    return _out(await _row(db, session_id), now, reveal_link=True)


async def _future_occurrences(db: CurrentTenantDB, row: Any, now: datetime) -> list[Any]:
    """This occurrence and the later scheduled ones of its series
    that have not ended (the ones an edit/cancel-future may touch)."""
    if row.series_id is None:
        raise HTTPException(status_code=409, detail="live class is not part of a series")
    rows = (
        await db.session.execute(
            text(
                _SELECT
                + " WHERE s.series_id = :series AND s.starts_at >= :from"
                + " AND s.status = 'scheduled' AND s.ends_at > :now"
                + " ORDER BY s.starts_at, s.id"
            ),
            {"series": row.series_id, "from": row.starts_at, "now": now},
        )
    ).all()
    return list(rows)


@router.patch("/live-classes/{session_id}/series", operation_id="updateLiveClassSeries")
async def update_live_class_series(
    session_id: UUID,
    body: LiveClassFields,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_lms_writer)],
) -> list[LiveClassOut]:
    """Edit this and future occurrences of a weekly series. Title,
    link, notes and recipients apply to all of them; a start/end
    change shifts each occurrence by the same delta (weekly spacing
    and the new duration hold). Past/cancelled occurrences and any
    earlier ones are untouched. All-or-nothing on teacher overlap."""
    now = datetime.now(UTC)
    row = await _checked(db, access, session_id, write=True)
    if row.stored_status == "cancelled" or row.ends_at <= now:
        raise HTTPException(status_code=409, detail="live class can no longer be changed")
    if row.starts_at >= now:
        _check_future(body.starts_at, now)
    future = await _future_occurrences(db, row, now)
    if not future:
        raise HTTPException(status_code=409, detail="live class can no longer be changed")
    audience = body.audience if body.audience is not None else row.audience
    recipients: list[UUID] | None = None
    if body.audience is not None or body.student_ids is not None:
        recipients = await _validate_recipients(db, row.section_id, audience, body.student_ids)
    delta = body.starts_at - row.starts_at
    duration = body.ends_at - body.starts_at
    future_ids = [occ.id for occ in future]
    planned = [(occ, occ.starts_at + delta, occ.starts_at + delta + duration) for occ in future]
    for _occ, starts_at, ends_at in planned:
        await _check_overlap(db, row.teacher_id, starts_at, ends_at, exclude_ids=future_ids)
    try:
        for occ, starts_at, ends_at in planned:
            updated = (
                await db.session.execute(
                    text(
                        "UPDATE live_class_sessions SET title = :title, meeting_url = :url,"
                        " starts_at = :starts, ends_at = :ends, notes = :notes, audience = :aud"
                        " WHERE id = :id AND status = 'scheduled' AND ends_at > now()"
                        " RETURNING id"
                    ),
                    {
                        "title": body.title,
                        "url": body.meeting_url,
                        "starts": starts_at,
                        "ends": ends_at,
                        "notes": body.notes,
                        "aud": audience,
                        "id": occ.id,
                    },
                )
            ).first()
            if updated is None:  # cancelled/finished by a concurrent write
                raise HTTPException(status_code=409, detail="live class can no longer be changed")
            if recipients is not None:
                await _set_recipients(db, occ.id, recipients)
    except IntegrityError:
        await db.session.rollback()
        raise HTTPException(
            status_code=409, detail="teacher already has a live class at that time"
        ) from None
    await sync_reminders(db.session, future_ids)
    return [_out(await _row(db, occ.id), now, reveal_link=True) for occ, _s, _e in planned]


@router.post("/live-classes/{session_id}/cancel-series", operation_id="cancelLiveClassSeries")
async def cancel_live_class_series(
    session_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_lms_writer)],
) -> list[LiveClassOut]:
    """Cancel this and future scheduled occurrences of the series.
    Earlier/past occurrences keep their history; families see the
    cancelled ones as cancelled and can never join them."""
    now = datetime.now(UTC)
    row = await _checked(db, access, session_id, write=True)
    future = await _future_occurrences(db, row, now)
    if not future:
        raise HTTPException(status_code=409, detail="live class can no longer be cancelled")
    for occ in future:
        await db.session.execute(
            text(
                "UPDATE live_class_sessions SET status = 'cancelled'"
                " WHERE id = :id AND status = 'scheduled' AND ends_at > now()"
            ),
            {"id": occ.id},
        )
    await sync_reminders(db.session, [occ.id for occ in future])
    return [_out(await _row(db, occ.id), now, reveal_link=True) for occ in future]


async def section_sessions(
    db: CurrentTenantDB, section_id: UUID, student_id: UUID | None = None
) -> list[LiveClassOut]:
    """A section's upcoming/live classes plus today's cancellations,
    for parents/students. The meeting link is present only inside
    the join window; outside it the answer carries no link at all.
    my_* carries this student's own recorded Join tap, if any."""
    now = datetime.now(UTC)
    rows = (
        await db.session.execute(
            text(
                "SELECT s.id, s.section_id, sec.name AS section_name, sec.class_id,"
                " c.name AS class_name, c.branch_id, s.subject_id,"
                " sub.name AS subject_name, s.teacher_id, st.name AS teacher_name,"
                " st.user_id AS teacher_user_id, s.title, s.meeting_url, s.starts_at,"
                " s.ends_at, s.status AS stored_status, s.notes, s.audience,"
                " s.created_by, s.created_at, s.updated_at,"
                " s.series_id, s.series_index,"
                " (SELECT count(*) FROM live_class_sessions x"
                "   WHERE x.series_id = s.series_id) AS series_count,"
                " (SELECT count(*) FROM live_class_joins j WHERE j.session_id = s.id)"
                "   AS joined_count, 0 AS reminders_queued,"
                " (SELECT count(*) FROM live_class_recipients r"
                "   WHERE r.session_id = s.id AND r.removed_at IS NULL)"
                "   AS recipient_count,"
                " '{}'::uuid[] AS recipient_ids,"
                " CASE WHEN s.audience = 'selected' THEN"
                "   (SELECT count(*) FROM live_class_recipients r"
                "     WHERE r.session_id = s.id AND r.removed_at IS NULL)"
                " ELSE (SELECT count(*) FROM enrollments e"
                "   JOIN academic_sessions ses ON ses.id = e.session_id AND ses.is_current"
                "   JOIN students stu ON stu.id = e.student_id AND stu.status = 'active'"
                "   WHERE e.section_id = s.section_id AND e.status = 'enrolled') END"
                "   AS roster_count,"
                " mj.first_joined_at AS my_first_joined_at,"
                " coalesce(mj.join_count, 0) AS my_join_count"
                " FROM live_class_sessions s"
                " LEFT JOIN live_class_joins mj ON mj.session_id = s.id"
                "   AND mj.student_id = CAST(:student AS uuid)"
                " JOIN sections sec ON sec.id = s.section_id"
                " JOIN classes c ON c.id = sec.class_id"
                " JOIN subjects sub ON sub.id = s.subject_id"
                " JOIN staff st ON st.id = s.teacher_id"
                " WHERE s.section_id = :sec AND s.starts_at < now() + interval '60 days'"
                # A selected-students class reaches only its recipients.
                " AND (s.audience = 'section' OR EXISTS ("
                "   SELECT 1 FROM live_class_recipients r WHERE r.session_id = s.id"
                "   AND r.student_id = CAST(:student AS uuid) AND r.removed_at IS NULL))"
                " AND (s.ends_at > now() OR (s.status = 'cancelled' AND s.starts_at >="
                "   (now() AT TIME ZONE (SELECT timezone FROM tenants))::date::timestamp"
                "   AT TIME ZONE (SELECT timezone FROM tenants)))"
                " ORDER BY s.starts_at, s.created_at, s.id LIMIT 100"
            ),
            {"sec": section_id, "student": student_id},
        )
    ).all()
    return [_out(r, now, reveal_link=_in_join_window(r, now)) for r in rows]


@router.get("/my-live-classes", operation_id="getMyLiveClasses")
async def get_my_live_classes(
    db: CurrentTenantDB,
    student_id: Annotated[UUID, Depends(require_student)],
) -> ChildLiveClassesOut:
    """A student login's live classes for their own section."""
    place = await current_place(db, student_id)
    if place is None:
        return ChildLiveClassesOut(
            student_id=student_id,
            class_id=None,
            class_name=None,
            section_id=None,
            section_name=None,
            sessions=[],
        )
    return ChildLiveClassesOut(
        student_id=student_id,
        class_id=place.class_id,
        class_name=place.class_name,
        section_id=place.section_id,
        section_name=place.section_name,
        sessions=await section_sessions(db, place.section_id, student_id),
    )


# Repeat taps closer than this are the same join (double-tap, page
# reload): they return the link without inflating count or audit.
JOIN_TAP_GAP = timedelta(seconds=30)


async def record_join(
    db: CurrentTenantDB, student_id: UUID, session_id: UUID, *, via: str
) -> LiveJoinOut:
    """Record this student's Join tap and return the meeting link.

    Only the student's own current section, only inside the join
    window: another section (or a missing session) is 404, a closed
    window (too early, ended, cancelled) is 409 with no link."""
    place = await current_place(db, student_id)
    row = await _row(db, session_id)
    if place is None or row is None or row.section_id != place.section_id:
        raise not_found("live class")
    if row.audience == "selected" and student_id not in (row.recipient_ids or []):
        raise not_found("live class")  # not sent to this student: invisible
    now = datetime.now(UTC)
    if not _in_join_window(row, now):
        raise HTTPException(status_code=409, detail="join window is not open")
    # Serialise taps for this student+session so two simultaneous
    # first taps cannot both count (the 30s dedupe below then holds).
    await db.session.execute(
        text("SELECT pg_advisory_xact_lock(hashtext('live-join:' || :s || ':' || :stu))"),
        {"s": str(session_id), "stu": str(student_id)},
    )
    existing = (
        await db.session.execute(
            text(
                "SELECT first_joined_at, last_joined_at, join_count"
                " FROM live_class_joins WHERE session_id = :s AND student_id = :stu"
            ),
            {"s": session_id, "stu": student_id},
        )
    ).first()
    if existing is not None and now - existing.last_joined_at < JOIN_TAP_GAP:
        return LiveJoinOut(
            session_id=session_id,
            student_id=student_id,
            meeting_url=row.meeting_url,
            first_joined_at=existing.first_joined_at,
            last_joined_at=existing.last_joined_at,
            join_count=existing.join_count,
        )
    joined = (
        await db.session.execute(
            text(
                "INSERT INTO live_class_joins (session_id, student_id,"
                " first_joined_at, last_joined_at, join_count, joined_via)"
                " VALUES (:s, :stu, :now, :now, 1, :via)"
                " ON CONFLICT (tenant_id, session_id, student_id) DO UPDATE SET"
                " last_joined_at = EXCLUDED.last_joined_at,"
                " join_count = live_class_joins.join_count + 1,"
                " joined_via = EXCLUDED.joined_via"
                " RETURNING first_joined_at, last_joined_at, join_count"
            ),
            {"s": session_id, "stu": student_id, "now": now, "via": via},
        )
    ).first()
    if joined is None:  # unreachable: INSERT ... RETURNING always answers
        raise HTTPException(status_code=409, detail="join window is not open")
    return LiveJoinOut(
        session_id=session_id,
        student_id=student_id,
        meeting_url=row.meeting_url,
        first_joined_at=joined.first_joined_at,
        last_joined_at=joined.last_joined_at,
        join_count=joined.join_count,
    )


@router.post("/my-live-classes/{session_id}/join", operation_id="joinMyLiveClass")
async def join_my_live_class(
    session_id: UUID,
    db: CurrentTenantDB,
    student_id: Annotated[UUID, Depends(require_student)],
) -> LiveJoinOut:
    """A student login taps Join: record it, return the link."""
    return await record_join(db, student_id, session_id, via="student")


@router.get("/live-classes/{session_id}/attendance", operation_id="getLiveClassAttendance")
async def get_live_class_attendance(
    session_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_lms_reader)],
) -> LiveAttendanceOut:
    """Who tapped Join, for the host teacher and the office only.

    Roster = the section's current enrolled active students plus
    anyone who joined (a student who moved section after joining
    still shows). View-only staff and other teachers get 404: names
    of children who did not join are not a view-only list."""
    row = await _checked(db, access, session_id, write=True)
    rows = (
        await db.session.execute(
            text(
                "SELECT stu.id AS student_id,"
                " trim(stu.first_name || ' ' || coalesce(stu.last_name, '')) AS name,"
                " stu.admission_no, j.first_joined_at, j.last_joined_at,"
                " coalesce(j.join_count, 0) AS join_count"
                " FROM students stu"
                " LEFT JOIN live_class_joins j ON j.student_id = stu.id"
                "   AND j.session_id = :s"
                " WHERE j.id IS NOT NULL OR ("
                "   CASE WHEN :aud = 'selected' THEN EXISTS ("
                "     SELECT 1 FROM live_class_recipients r WHERE r.session_id = :s"
                "     AND r.student_id = stu.id AND r.removed_at IS NULL)"
                "   ELSE EXISTS ("
                "     SELECT 1 FROM enrollments e"
                "     JOIN academic_sessions ses ON ses.id = e.session_id AND ses.is_current"
                "     WHERE e.student_id = stu.id AND e.section_id = :sec"
                "       AND e.status = 'enrolled' AND stu.status = 'active') END)"
                " ORDER BY (j.id IS NULL), j.first_joined_at, name, stu.admission_no"
                " LIMIT 1000"
            ),
            {"s": session_id, "sec": row.section_id, "aud": row.audience},
        )
    ).all()
    students = [
        AttendanceStudentOut(
            student_id=r.student_id,
            name=r.name,
            admission_no=r.admission_no,
            joined=r.first_joined_at is not None,
            first_joined_at=r.first_joined_at,
            last_joined_at=r.last_joined_at,
            join_count=r.join_count,
        )
        for r in rows
    ]
    return LiveAttendanceOut(
        session_id=session_id,
        roster_count=len(students),
        joined_count=sum(1 for st in students if st.joined),
        students=students,
    )
