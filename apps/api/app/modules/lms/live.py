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
"""

from datetime import UTC, datetime, timedelta
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import BaseModel, model_validator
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

FLAG = "lms_live_classes"
JOIN_EARLY = timedelta(minutes=15)
# Creating a class that starts a few seconds ago is a clock-skew
# accident, not a plan; anything older is refused as past (422).
PAST_GRACE = timedelta(minutes=1)
MAX_DURATION = timedelta(hours=12)

Status = Literal["scheduled", "live", "completed", "cancelled"]


class LiveClassFields(BaseModel):
    """The editable fields (section/subject/teacher never move)."""

    title: Title
    meeting_url: Link
    starts_at: datetime
    ends_at: datetime
    notes: Description | None = None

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
    section_id: UUID
    subject_id: UUID
    # The hosting teacher (staff id). A write-only teacher always hosts
    # their own; the office must name the teacher.
    teacher_id: UUID | None = None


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
    created_by: UUID
    created_at: datetime
    updated_at: datetime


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
    " s.notes, s.created_by, s.created_at, s.updated_at"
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
                " AND (CAST(:exclude AS uuid) IS NULL OR id <> :exclude) LIMIT 1"
            ),
            {"staff": teacher_id, "starts": starts_at, "ends": ends_at, "exclude": exclude_id},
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
    await _check_overlap(db, teacher_id, body.starts_at, body.ends_at)
    try:
        session_id = (
            await db.session.execute(
                text(
                    "INSERT INTO live_class_sessions (section_id, subject_id, teacher_id,"
                    " title, meeting_url, starts_at, ends_at, notes)"
                    " VALUES (:sec, :sub, :staff, :title, :url, :starts, :ends, :notes)"
                    " RETURNING id"
                ),
                {
                    "sec": body.section_id,
                    "sub": body.subject_id,
                    "staff": teacher_id,
                    "title": body.title,
                    "url": body.meeting_url,
                    "starts": body.starts_at,
                    "ends": body.ends_at,
                    "notes": body.notes,
                },
            )
        ).scalar_one()
    except IntegrityError:
        await db.session.rollback()
        raise HTTPException(
            status_code=409, detail="teacher already has a live class at that time"
        ) from None
    row = await _row(db, session_id)
    return _out(row, now, reveal_link=True)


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
    await _check_overlap(db, row.teacher_id, body.starts_at, body.ends_at, exclude_id=session_id)
    try:
        updated = (
            await db.session.execute(
                text(
                    "UPDATE live_class_sessions SET title = :title, meeting_url = :url,"
                    " starts_at = :starts, ends_at = :ends, notes = :notes"
                    " WHERE id = :id AND status = 'scheduled' AND ends_at > now()"
                    " RETURNING id"
                ),
                {
                    "title": body.title,
                    "url": body.meeting_url,
                    "starts": body.starts_at,
                    "ends": body.ends_at,
                    "notes": body.notes,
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
    return _out(await _row(db, session_id), now, reveal_link=True)


async def section_sessions(db: CurrentTenantDB, section_id: UUID) -> list[LiveClassOut]:
    """A section's upcoming/live classes plus today's cancellations,
    for parents/students. The meeting link is present only inside
    the join window; outside it the answer carries no link at all."""
    now = datetime.now(UTC)
    rows = (
        await db.session.execute(
            text(
                "SELECT s.id, s.section_id, sec.name AS section_name, sec.class_id,"
                " c.name AS class_name, c.branch_id, s.subject_id,"
                " sub.name AS subject_name, s.teacher_id, st.name AS teacher_name,"
                " st.user_id AS teacher_user_id, s.title, s.meeting_url, s.starts_at,"
                " s.ends_at, s.status AS stored_status, s.notes, s.created_by,"
                " s.created_at, s.updated_at FROM live_class_sessions s"
                " JOIN sections sec ON sec.id = s.section_id"
                " JOIN classes c ON c.id = sec.class_id"
                " JOIN subjects sub ON sub.id = s.subject_id"
                " JOIN staff st ON st.id = s.teacher_id"
                " WHERE s.section_id = :sec AND s.starts_at < now() + interval '60 days'"
                " AND (s.ends_at > now() OR (s.status = 'cancelled' AND s.starts_at >="
                "   (now() AT TIME ZONE (SELECT timezone FROM tenants))::date::timestamp"
                "   AT TIME ZONE (SELECT timezone FROM tenants)))"
                " ORDER BY s.starts_at, s.created_at, s.id LIMIT 100"
            ),
            {"sec": section_id},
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
        sessions=await section_sessions(db, place.section_id),
    )
