"""Exams & result cards: date sheets, marks entry, published results (Phase 2).

One exam is a term/type ("First Term", "Final") in one academic session. The
office builds its date sheet (`exam_papers`: one section + subject sitting with
date, wall-clock times, total and pass marks), teachers enter marks in bulk for
the section + subject they are assigned to teach (`teaching_assignments`), and
publishing locks everything: papers, grade bands and marks refuse changes with
409 until the office unpublishes. Parents only ever see published exams
(parent.py); office/teacher result reads also work unpublished (preview).
The publish transition queues a generic phone push to exactly the parents
who may read the result (notifications.py).

Permissions: exams.view (exams, date sheet, section results, roll slips and
result cards in branch scope), exams.manage (office: exam setup is school-wide
and needs an all-branches grant; papers/marks/results are branch-scoped),
exams.marks (teacher: bulk marks for their assigned section + subject only,
and result reads narrowed to sections they teach). A teacher who is only the
class teacher may read the section's results but may not enter another
subject's marks. Ids outside the caller's scope answer 404, never 403
(diary/timetable pattern).

Results are computed on read, never stored: per student the papers of their
section in the exam, obtained/total, percentage, grade from the exam's grade
bands (default A+ 90 / A 80 / B 70 / C 60 / D 50 / F 0, lowest band must be 0),
and position by standard competition ranking (1, 2, 2, 4) unless the exam
switches positions off. Absent counts as 0 obtained with no subject grade;
not-yet-entered also counts 0 but flags the student `marks_complete=false`.

A grade-bands save replaces the whole list, so it must name the list the page
loaded (`expected_grade_bands`): if another admin changed the bands since, the
save answers 409 and writes nothing, so a stale page cannot put back a removed
band or an old minimum/label. The exam edit form sends its bands with the exam
update itself, so a stale refusal there writes neither the exam fields nor
the bands.

An exam edit replaces the session, name and position toggle, so it must
name the fields the page loaded (`expected_fields`): if another admin changed
the exam since, the save answers 409 and writes nothing — exam fields or
bands — so a stale page editing only the bands cannot put back an old name,
session or position setting over a correction.

A paper edit replaces the whole sitting (section, subject, date, times, total
and pass marks), so it must name the fields the page loaded
(`expected_fields`): if another admin changed the paper since, the save
answers 409 and writes nothing, so a stale page editing only the date cannot
put back an old total/pass mark (or section/subject) over a correction.

A marks save is a bulk upsert of the whole sheet the page shows, so it must
likewise name the marks the page loaded for the enrollments it sends
(`expected_entries`): if another teacher or admin changed any of those marks
since, the save answers 409 and writes nothing, so a stale sheet cannot put
back old marks over newer ones. Entries for other enrollments are not
compared, so two people editing different students do not false-conflict.

Gated by module `exams` (router mount) and feature flag `exams_results`
(here): both must be on for the school.
"""

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import date, datetime, time
from decimal import ROUND_HALF_UP, Decimal
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Response
from pydantic import AfterValidator, BaseModel, Field, StringConstraints, model_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.flags import require_flag
from app.core.locks import SHORT_LOCK_WAIT
from app.core.rbac import (
    DENIED,
    Access,
    OwnStaff,
    branch_in_scope,
    guard,
    load_access,
    load_own_staff,
    not_found,
)
from app.core.schemas import ApiError, LocalTime
from app.core.tenancy import CurrentTenantDB
from app.modules.exams.common import FLAG
from app.modules.exams.notifications import cancel_exam_result_push, queue_exam_result_push

VIEW = "exams.view"
MANAGE = "exams.manage"
MARKS = "exams.marks"

DEFAULT_BANDS: tuple[tuple[Decimal, str], ...] = (
    (Decimal(90), "A+"),
    (Decimal(80), "A"),
    (Decimal(70), "B"),
    (Decimal(60), "C"),
    (Decimal(50), "D"),
    (Decimal(0), "F"),
)
_LOCKED = "exam is published: unpublish it to make changes"


def _no_nul(value: str) -> str:
    if "\x00" in value:  # Postgres text cannot hold it
        raise ValueError("must not contain a NUL character")
    return value


Name = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=100),
    AfterValidator(_no_nul),
]
BandLabel = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=20),
    AfterValidator(_no_nul),
]
# Columns are numeric(*, 2): reject >2dp at the door (422) instead of letting
# Postgres silently round (99.999 -> 100.00) or collide band mins into a 500.
MarksValue = Annotated[Decimal, Field(ge=0, le=10000, decimal_places=2)]
TotalMarks = Annotated[Decimal, Field(gt=0, le=10000, decimal_places=2)]
Percent = Annotated[Decimal, Field(ge=0, le=100, decimal_places=2)]


class GradeBandIn(BaseModel):
    min_percent: Percent
    label: BandLabel


class GradeBand(BaseModel):
    min_percent: float
    label: str


def _check_bands(bands: list[GradeBandIn]) -> list[GradeBandIn]:
    """Bands sorted high to low; unique mins/labels; a 0 band so all grade."""
    if not bands:
        raise ValueError("give at least one grade band")
    if len({b.min_percent for b in bands}) != len(bands):
        raise ValueError("grade band minimum percentages must be unique")
    if len({b.label.casefold() for b in bands}) != len(bands):
        raise ValueError("grade band labels must be unique")
    if min(b.min_percent for b in bands) != 0:
        raise ValueError("the lowest grade band must start at 0 percent")
    return sorted(bands, key=lambda b: b.min_percent, reverse=True)


class ExamIn(BaseModel):
    session_id: UUID
    name: Name
    position_enabled: bool = True
    grade_bands: Annotated[list[GradeBandIn], Field(max_length=20)] | None = None

    @model_validator(mode="after")
    def _bands(self) -> "ExamIn":
        if self.grade_bands is not None:
            self.grade_bands = _check_bands(self.grade_bands)
        return self


class ExamFields(BaseModel):
    """The session/name/position toggle the edit page loaded."""

    session_id: UUID
    name: Name
    position_enabled: bool


class ExamUpdate(BaseModel):
    """Exam edit. ``expected_fields`` is the session/name/position the page
    loaded: if the stored exam no longer matches, the save is refused
    instead of silently putting back what another save changed. Required,
    so a page cached from before this guard cannot blind-save (422)."""

    session_id: UUID
    name: Name
    position_enabled: bool = True
    expected_fields: ExamFields
    # The edit form saves the bands with the exam, in one transaction, so a
    # stale bands list refuses the whole save. Both or neither: bands without
    # the loaded list would be a blind full-list save.
    grade_bands: Annotated[list[GradeBandIn], Field(min_length=1, max_length=20)] | None = None
    expected_grade_bands: Annotated[list[GradeBandIn], Field(max_length=20)] | None = None

    @model_validator(mode="after")
    def _bands(self) -> "ExamUpdate":
        if (self.grade_bands is None) != (self.expected_grade_bands is None):
            raise ValueError("grade_bands and expected_grade_bands must be sent together")
        if self.grade_bands is not None:
            self.grade_bands = _check_bands(self.grade_bands)
        return self


class GradeBandsIn(BaseModel):
    grade_bands: Annotated[list[GradeBandIn], Field(min_length=1, max_length=20)]
    # The band list the editor loaded. Required, so no caller can save blind
    # over a newer edit. Not shape-checked as a band list: a tampered or
    # out-of-date list simply does not match the stored one and answers 409.
    expected_grade_bands: Annotated[list[GradeBandIn], Field(max_length=20)]

    @model_validator(mode="after")
    def _bands(self) -> "GradeBandsIn":
        self.grade_bands = _check_bands(self.grade_bands)
        return self


class ExamOut(BaseModel):
    id: UUID
    session_id: UUID
    session_name: str
    name: str
    is_published: bool
    published_at: datetime | None
    position_enabled: bool
    grade_bands: list[GradeBand]
    paper_count: int
    created_at: datetime
    updated_at: datetime


class PaperIn(BaseModel):
    section_id: UUID
    subject_id: UUID
    exam_date: date
    start_time: LocalTime
    end_time: LocalTime
    total_marks: TotalMarks
    pass_marks: MarksValue

    @model_validator(mode="after")
    def _shape(self) -> "PaperIn":
        if self.end_time <= self.start_time:
            raise ValueError("end_time must be after start_time")
        if self.pass_marks > self.total_marks:
            raise ValueError("pass_marks must not be more than total_marks")
        return self


class PaperUpdate(PaperIn):
    """Paper edit. ``expected_fields`` is the section/subject/date/times/
    total/pass the page loaded: if the stored paper no longer matches, the
    save is refused instead of silently putting back what another save
    changed. Required, so a page cached from before this guard cannot
    blind-save (422)."""

    expected_fields: PaperIn


class PaperOut(BaseModel):
    id: UUID
    exam_id: UUID
    section_id: UUID
    section_name: str
    class_id: UUID
    class_name: str
    branch_id: UUID
    subject_id: UUID
    subject_name: str
    exam_date: date
    start_time: time
    end_time: time
    total_marks: float
    pass_marks: float
    created_at: datetime
    updated_at: datetime


class MarkIn(BaseModel):
    enrollment_id: UUID
    obtained_marks: MarksValue | None = None  # NULL = not entered / cleared
    is_absent: bool = False  # absent clears obtained_marks server-side


class MarksIn(BaseModel):
    entries: Annotated[list[MarkIn], Field(min_length=1, max_length=500)]
    # The marks the page loaded for exactly the enrollments being saved.
    # Required, so no caller can save blind over a newer edit (a page cached
    # from before this guard answers 422). A list that is not what is stored
    # now — tampered, out of date, or for different enrollments — answers 409.
    expected_entries: Annotated[list[MarkIn], Field(min_length=1, max_length=500)]

    @model_validator(mode="after")
    def _unique(self) -> "MarksIn":
        for rows in (self.entries, self.expected_entries):
            if len({e.enrollment_id for e in rows}) != len(rows):
                raise ValueError("each enrollment may appear only once")
        return self


class MarkEntry(BaseModel):
    enrollment_id: UUID
    student_id: UUID
    student_name: str
    admission_no: str
    roll_no: int | None
    obtained_marks: float | None
    is_absent: bool
    entered_by_staff_id: UUID | None
    entered_by_name: str | None
    updated_at: datetime | None  # NULL = never entered


class PaperMarks(BaseModel):
    """One paper's roster with current marks: the bulk-entry sheet."""

    paper: PaperOut
    entries: list[MarkEntry]


class SubjectResult(BaseModel):
    paper_id: UUID
    subject_id: UUID
    subject_name: str
    exam_date: date
    total_marks: float
    pass_marks: float
    obtained_marks: float | None  # NULL when absent or not entered
    is_absent: bool
    entered: bool  # a mark or an absent was recorded
    percentage: float | None  # NULL when absent or not entered
    grade: str | None
    passed: bool | None  # NULL when not entered


class StudentResult(BaseModel):
    student_id: UUID
    enrollment_id: UUID
    student_name: str
    admission_no: str
    roll_no: int | None
    subjects: list[SubjectResult]
    total_marks: float
    obtained_marks: float  # absent / not entered count as 0
    percentage: float
    grade: str | None  # NULL only when the section has no papers
    position: int | None  # NULL when positions are off or no papers
    marks_complete: bool
    all_passed: bool | None  # NULL while any subject is not entered


class SectionResults(BaseModel):
    """One section's result sheet for an exam (office preview or published)."""

    exam_id: UUID
    exam_name: str
    session_id: UUID
    session_name: str
    is_published: bool
    position_enabled: bool
    section_id: UUID
    section_name: str
    class_id: UUID
    class_name: str
    branch_id: UUID
    grade_bands: list[GradeBand]
    papers: list[PaperOut]
    students: list[StudentResult]


class ResultCard(BaseModel):
    """Everything a printed result card needs for one student (no staff ids)."""

    exam_id: UUID
    exam_name: str
    session_id: UUID
    session_name: str
    is_published: bool
    position_enabled: bool
    student_id: UUID
    student_name: str
    admission_no: str
    roll_no: int | None
    section_id: UUID
    section_name: str
    class_id: UUID
    class_name: str
    branch_id: UUID
    class_size: int
    grade_bands: list[GradeBand]
    subjects: list[SubjectResult]
    total_marks: float
    obtained_marks: float
    percentage: float
    grade: str | None
    position: int | None
    marks_complete: bool
    all_passed: bool | None


class RollSlip(BaseModel):
    """Everything a printed roll slip needs: the child's date sheet."""

    exam_id: UUID
    exam_name: str
    session_id: UUID
    session_name: str
    is_published: bool
    student_id: UUID
    student_name: str
    admission_no: str
    roll_no: int | None
    section_id: UUID
    section_name: str
    class_id: UUID
    class_name: str
    branch_id: UUID
    papers: list[PaperOut]


_EXAM_SELECT = (
    "SELECT e.id, e.session_id, ses.name AS session_name, ses.starts_on, ses.ends_on,"
    " e.name, e.is_published, e.published_at, e.position_enabled,"
    " e.created_at, e.updated_at,"
    " (SELECT count(*) FROM exam_papers p WHERE p.exam_id = e.id) AS paper_count"
    " FROM exams e JOIN academic_sessions ses ON ses.id = e.session_id"
)
_PAPER_SELECT = (
    "SELECT p.id, p.exam_id, p.section_id, sec.name AS section_name, sec.class_id,"
    " c.name AS class_name, c.branch_id, p.subject_id, sub.name AS subject_name,"
    " p.exam_date, p.start_time, p.end_time, p.total_marks, p.pass_marks,"
    " p.created_at, p.updated_at"
    " FROM exam_papers p"
    " JOIN sections sec ON sec.id = p.section_id"
    " JOIN classes c ON c.id = sec.class_id"
    " JOIN subjects sub ON sub.id = p.subject_id"
)
_PAPER_ORDER = " ORDER BY p.exam_date, p.start_time, sub.name, p.id"
# :scope is the reader's branch scope (NULL = all); a subject teacher
# (exams.marks without exams.manage) is narrowed to their assigned papers.
_ASSIGNED_PAPER = (
    "EXISTS (SELECT 1 FROM teaching_assignments ta"
    " WHERE ta.staff_id = :staff AND ta.section_id = p.section_id"
    " AND ta.subject_id = p.subject_id)"
)
_PAPER_LIST_SQL = (
    _PAPER_SELECT + " WHERE p.exam_id = :exam"
    " AND (CAST(:scope AS uuid[]) IS NULL OR c.branch_id = ANY(:scope))"
    " AND (CAST(:sec AS uuid) IS NULL OR p.section_id = :sec)"
    " AND (NOT :teacher_scoped OR " + _ASSIGNED_PAPER + ")" + _PAPER_ORDER
)

_RESP: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "Permission denied, or module/feature off"},
    404: {"model": ApiError, "description": "Not found (also outside your scope)"},
    409: {"model": ApiError, "description": "Published exam is locked, or a duplicate"},
}

router = APIRouter(tags=["exams"], responses=_RESP, dependencies=[Depends(require_flag(FLAG))])


async def _any_of(db: CurrentTenantDB, keys: tuple[str, ...]) -> Access:
    if db.user_id is None:  # unreachable: CurrentTenantDB always authenticates
        raise HTTPException(status_code=401, detail="not authenticated")
    access = await load_access(db.session, db.user_id)
    if not any(access.has(k) for k in keys):
        raise HTTPException(status_code=403, detail=DENIED)
    return access


async def require_exams_reader(db: CurrentTenantDB) -> Access:
    """Exams/date sheet/results: view, manage or marks; scope checked per row."""
    return await _any_of(db, (VIEW, MANAGE, MARKS))


require_exams_reader.permission = VIEW  # type: ignore[attr-defined]  # route-coverage test


async def require_marks_actor(db: CurrentTenantDB) -> Access:
    """Marks sheet read/write: office manage or teacher marks; scope per paper."""
    return await _any_of(db, (MANAGE, MARKS))


require_marks_actor.permission = MARKS  # type: ignore[attr-defined]  # route-coverage test


@contextmanager
def _duplicate_as_409(message: str) -> Iterator[None]:
    try:
        yield
    except IntegrityError as exc:
        raw: Any = exc.orig
        state = getattr(raw, "sqlstate", None) or getattr(raw, "pgcode", None)
        if state != "23505":  # unique violation
            raise
        raise HTTPException(status_code=409, detail=message) from exc


async def exam_row(db: CurrentTenantDB, exam_id: UUID, *, lock: bool = False) -> Any:
    """The exam row; writers lock it so publish/unpublish cannot race an edit
    past the published check (the lock dies with the request transaction)."""
    sql = _EXAM_SELECT + " WHERE e.id = :id" + (" FOR UPDATE OF e" if lock else "")
    row = (await db.session.execute(text(sql), {"id": exam_id})).first()
    if row is None:
        raise not_found("exam")
    return row


async def _bands(db: CurrentTenantDB, exam_id: UUID) -> list[GradeBand]:
    rows = (
        await db.session.execute(
            text(
                "SELECT min_percent, label FROM exam_grade_bands WHERE exam_id = :id"
                " ORDER BY min_percent DESC"
            ),
            {"id": exam_id},
        )
    ).all()
    return [GradeBand(min_percent=float(r.min_percent), label=r.label) for r in rows]


async def _require_bands_unchanged(
    db: CurrentTenantDB, exam_id: UUID, expected: list[GradeBandIn]
) -> None:
    """409 when the stored bands are not the list the page loaded. Callers hold
    the exam-row lock to commit, so the check and the write cannot race another
    save: the second saver waits, then sees the new list and gets 409."""
    rows = (
        await db.session.execute(
            text("SELECT min_percent, label FROM exam_grade_bands WHERE exam_id = :id"),
            {"id": exam_id},
        )
    ).all()
    current = {(Decimal(str(r.min_percent)), r.label) for r in rows}
    if {(b.min_percent, b.label) for b in expected} != current:
        raise HTTPException(
            status_code=409,
            detail="someone else changed this exam's grade bands; reload the page",
        )


def _require_exam_unchanged(exam: Any, expected: ExamFields) -> None:
    """409 when the stored exam fields are not the ones the page loaded.
    Callers hold the exam-row lock to commit, so the check and the write
    cannot race another exam save: the second saver waits, then sees the
    new fields and gets 409."""
    stored = (exam.session_id, exam.name, bool(exam.position_enabled))
    loaded = (expected.session_id, expected.name, expected.position_enabled)
    if stored != loaded:
        raise HTTPException(
            status_code=409,
            detail="someone else changed this exam; reload the page",
        )


def _mark_value(obtained: Decimal | None, is_absent: bool) -> tuple[Decimal | None, bool]:
    """One mark as compared: absent (or never entered / cleared) has no value."""
    return (None, True) if is_absent else (obtained, False)


async def _require_marks_unchanged(db: CurrentTenantDB, paper_id: UUID, body: MarksIn) -> None:
    """409 when the stored marks for the sent enrollments are not the ones the
    page loaded. Callers hold the exam-row lock to commit, so the check and
    the upsert cannot race another marks save on this exam: the second saver
    waits, then sees the new marks and gets 409. Only the sent enrollments
    are compared — a newer mark for a student this save does not touch is
    not a conflict. No stored row means never entered (None, not absent),
    the same value a cleared mark holds."""
    stale = HTTPException(
        status_code=409,
        detail="someone else changed this paper's marks; reload the page",
    )
    if {e.enrollment_id for e in body.expected_entries} != {e.enrollment_id for e in body.entries}:
        raise stale
    rows = (
        await db.session.execute(
            text(
                "SELECT enrollment_id, obtained_marks, is_absent FROM exam_marks"
                " WHERE paper_id = :paper AND enrollment_id = ANY(:enrollments)"
            ),
            {
                "paper": paper_id,
                "enrollments": [e.enrollment_id for e in body.entries],
            },
        )
    ).all()
    current = {
        r.enrollment_id: _mark_value(
            Decimal(str(r.obtained_marks)) if r.obtained_marks is not None else None,
            bool(r.is_absent),
        )
        for r in rows
    }
    for expected in body.expected_entries:
        if current.get(expected.enrollment_id, (None, False)) != _mark_value(
            expected.obtained_marks, expected.is_absent
        ):
            raise stale


async def _replace_bands(db: CurrentTenantDB, exam_id: UUID, bands: list[GradeBandIn]) -> None:
    await db.session.execute(
        text("DELETE FROM exam_grade_bands WHERE exam_id = :id"), {"id": exam_id}
    )
    for band in bands:
        await db.session.execute(
            text(
                "INSERT INTO exam_grade_bands (exam_id, min_percent, label)"
                " VALUES (:exam, :min, :label)"
            ),
            {"exam": exam_id, "min": band.min_percent, "label": band.label},
        )


async def _exam_out(db: CurrentTenantDB, row: Any) -> ExamOut:
    return ExamOut(
        id=row.id,
        session_id=row.session_id,
        session_name=row.session_name,
        name=row.name,
        is_published=row.is_published,
        published_at=row.published_at,
        position_enabled=row.position_enabled,
        grade_bands=await _bands(db, row.id),
        paper_count=int(row.paper_count),
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


async def _section_row(db: CurrentTenantDB, section_id: UUID) -> Any:
    row = (
        await db.session.execute(
            text(
                "SELECT sec.id AS section_id, sec.name AS section_name, sec.class_teacher_id,"
                " c.id AS class_id, c.name AS class_name, c.branch_id"
                " FROM sections sec JOIN classes c ON c.id = sec.class_id WHERE sec.id = :id"
            ),
            {"id": section_id},
        )
    ).first()
    if row is None:
        raise not_found("section")
    return row


async def _own(db: CurrentTenantDB) -> OwnStaff | None:
    return await load_own_staff(db.session, db.user_id) if db.user_id is not None else None


async def _assigned(
    db: CurrentTenantDB, staff_id: UUID, section_id: UUID, subject_id: UUID | None = None
) -> bool:
    row = (
        await db.session.execute(
            text(
                "SELECT 1 FROM teaching_assignments WHERE staff_id = :stf AND section_id = :sec"
                " AND (CAST(:sub AS uuid) IS NULL OR subject_id = :sub)"
            ),
            {"stf": staff_id, "sec": section_id, "sub": subject_id},
        )
    ).first()
    return row is not None


def _teacher_scoped(access: Access) -> bool:
    """Marks without manage = a subject teacher: reads narrow to taught sections."""
    return access.has(MARKS) and not access.has(MANAGE)


async def _can_read_section(db: CurrentTenantDB, access: Access, section: Any) -> bool:
    """Section results / roll slip / result card read rule (see module doc)."""
    if access.has(MANAGE) and branch_in_scope(access, MANAGE, section.branch_id):
        return True
    if _teacher_scoped(access):
        if not branch_in_scope(access, MARKS, section.branch_id):
            return False
        own = await _own(db)
        if own is None or not own.active:
            return False
        return section.class_teacher_id == own.staff_id or await _assigned(
            db, own.staff_id, section.section_id
        )
    return access.has(VIEW) and branch_in_scope(access, VIEW, section.branch_id)


async def _can_read_paper(db: CurrentTenantDB, access: Access, paper: Any) -> bool:
    if access.has(MANAGE) and branch_in_scope(access, MANAGE, paper.branch_id):
        return True
    if _teacher_scoped(access):
        if not branch_in_scope(access, MARKS, paper.branch_id):
            return False
        own = await _own(db)
        return (
            own is not None
            and own.active
            and await _assigned(db, own.staff_id, paper.section_id, paper.subject_id)
        )
    return access.has(VIEW) and branch_in_scope(access, VIEW, paper.branch_id)


async def _marks_actor_staff(db: CurrentTenantDB, access: Access, paper: Any) -> OwnStaff | None:
    """Authorize a marks-sheet read/write; returns the caller's staff record.
    Office manage in branch, else marks + active staff + the exact teaching
    assignment for this section + subject. Anything else is 404."""
    own = await _own(db)
    if access.has(MANAGE) and branch_in_scope(access, MANAGE, paper.branch_id):
        return own
    if (
        access.has(MARKS)
        and branch_in_scope(access, MARKS, paper.branch_id)
        and own is not None
        and own.active
        and await _assigned(db, own.staff_id, paper.section_id, paper.subject_id)
    ):
        return own
    raise not_found("paper")


def _require_unpublished(exam: Any) -> None:
    if exam.is_published:
        raise HTTPException(status_code=409, detail=_LOCKED)


def _require_manage_global(access: Access) -> None:
    """Exam setup is school-wide: a branch-scoped manage grant is not enough."""
    if not access.has_global(MANAGE):
        raise HTTPException(status_code=403, detail=DENIED)


async def _paper_row(db: CurrentTenantDB, exam_id: UUID, paper_id: UUID) -> Any:
    row = (
        await db.session.execute(
            text(_PAPER_SELECT + " WHERE p.exam_id = :exam AND p.id = :id"),
            {"exam": exam_id, "id": paper_id},
        )
    ).first()
    if row is None:
        raise not_found("paper")
    return row


def _paper_out(row: Any) -> PaperOut:
    return PaperOut(
        id=row.id,
        exam_id=row.exam_id,
        section_id=row.section_id,
        section_name=row.section_name,
        class_id=row.class_id,
        class_name=row.class_name,
        branch_id=row.branch_id,
        subject_id=row.subject_id,
        subject_name=row.subject_name,
        exam_date=row.exam_date,
        start_time=row.start_time,
        end_time=row.end_time,
        total_marks=float(row.total_marks),
        pass_marks=float(row.pass_marks),
        created_at=row.created_at,
        updated_at=row.updated_at,
    )


def _require_paper_unchanged(paper: Any, expected: PaperIn) -> None:
    """409 when the stored paper is not the one the page loaded. Callers hold
    the exam-row lock to commit (every paper writer takes it), so the check
    and the write cannot race another paper save: the second saver waits,
    then sees the new fields and gets 409."""
    stored = (
        paper.section_id,
        paper.subject_id,
        paper.exam_date,
        paper.start_time.replace(second=0, microsecond=0),
        paper.end_time.replace(second=0, microsecond=0),
        Decimal(str(paper.total_marks)),
        Decimal(str(paper.pass_marks)),
    )
    loaded = (
        expected.section_id,
        expected.subject_id,
        expected.exam_date,
        expected.start_time,
        expected.end_time,
        expected.total_marks,
        expected.pass_marks,
    )
    if stored != loaded:
        raise HTTPException(
            status_code=409,
            detail="someone else changed this paper; reload the page",
        )


async def _check_paper_target(db: CurrentTenantDB, access: Access, exam: Any, body: PaperIn) -> Any:
    """Section in manage scope (404), subject taught in its class (422),
    paper date inside the exam's session (422). Returns the section row."""
    section = await _section_row(db, body.section_id)
    if not branch_in_scope(access, MANAGE, section.branch_id):
        raise not_found("section")
    subject = (
        await db.session.execute(
            text("SELECT 1 FROM subjects WHERE id = :id"), {"id": body.subject_id}
        )
    ).first()
    if subject is None:
        raise not_found("subject")
    taught = (
        await db.session.execute(
            text("SELECT 1 FROM class_subjects WHERE class_id = :c AND subject_id = :s"),
            {"c": section.class_id, "s": body.subject_id},
        )
    ).first()
    if taught is None:
        raise HTTPException(status_code=422, detail="subject is not taught in this class")
    if not (exam.starts_on <= body.exam_date <= exam.ends_on):
        raise HTTPException(status_code=422, detail="exam_date must be inside the exam's session")
    return section


# ---- Exams (school-wide setup) ----


@router.get("", operation_id="listExams")
async def list_exams(
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_exams_reader)],
    session_id: UUID | None = None,
    published: bool | None = None,
) -> list[ExamOut]:
    rows = (
        await db.session.execute(
            text(
                _EXAM_SELECT + " WHERE (CAST(:ses AS uuid) IS NULL OR e.session_id = :ses)"
                " AND (CAST(:pub AS boolean) IS NULL OR e.is_published = :pub)"
                " ORDER BY ses.starts_on DESC, e.name, e.id"
            ),
            {"ses": session_id, "pub": published},
        )
    ).all()
    return [await _exam_out(db, r) for r in rows]


@router.post("", status_code=201, operation_id="createExam", dependencies=[SHORT_LOCK_WAIT])
async def create_exam(
    body: ExamIn, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> ExamOut:
    _require_manage_global(access)
    session = (
        await db.session.execute(
            text("SELECT 1 FROM academic_sessions WHERE id = :id"), {"id": body.session_id}
        )
    ).first()
    if session is None:
        raise not_found("session")
    with _duplicate_as_409("an exam with that name already exists in this session"):
        exam_id = (
            await db.session.execute(
                text(
                    "INSERT INTO exams (session_id, name, position_enabled)"
                    " VALUES (:ses, :name, :pos) RETURNING id"
                ),
                {"ses": body.session_id, "name": body.name, "pos": body.position_enabled},
            )
        ).scalar_one()
    bands = body.grade_bands or [
        GradeBandIn(min_percent=m, label=label) for m, label in DEFAULT_BANDS
    ]
    for band in bands:
        await db.session.execute(
            text(
                "INSERT INTO exam_grade_bands (exam_id, min_percent, label)"
                " VALUES (:exam, :min, :label)"
            ),
            {"exam": exam_id, "min": band.min_percent, "label": band.label},
        )
    return await _exam_out(db, await exam_row(db, exam_id))


@router.get("/{exam_id}", operation_id="getExam")
async def get_exam(
    exam_id: UUID, db: CurrentTenantDB, access: Annotated[Access, Depends(require_exams_reader)]
) -> ExamOut:
    return await _exam_out(db, await exam_row(db, exam_id))


@router.put("/{exam_id}", operation_id="updateExam", dependencies=[SHORT_LOCK_WAIT])
async def update_exam(
    exam_id: UUID,
    body: ExamUpdate,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> ExamOut:
    """Replace the exam fields (and bands, when sent). The loaded fields
    (`expected_fields`) must still be the stored ones, else 409 and
    nothing is written."""
    _require_manage_global(access)
    exam = await exam_row(db, exam_id, lock=True)
    _require_unpublished(exam)
    # Before any write, under the exam-row lock held above: a stale page
    # refuses whole, so its old session/name/position (or bands) cannot
    # put back over another admin's correction.
    _require_exam_unchanged(exam, body.expected_fields)
    session = (
        await db.session.execute(
            text("SELECT 1 FROM academic_sessions WHERE id = :id"), {"id": body.session_id}
        )
    ).first()
    if session is None:
        raise not_found("session")
    if body.session_id != exam.session_id and int(exam.paper_count) > 0:
        raise HTTPException(
            status_code=409, detail="session cannot change once the exam has papers"
        )
    # Before any write: a stale bands list refuses the whole edit, exam fields
    # included (the exam-row lock above is held to commit).
    if body.grade_bands is not None and body.expected_grade_bands is not None:
        await _require_bands_unchanged(db, exam_id, body.expected_grade_bands)
    with _duplicate_as_409("an exam with that name already exists in this session"):
        await db.session.execute(
            text(
                "UPDATE exams SET session_id = :ses, name = :name,"
                " position_enabled = :pos WHERE id = :id"
            ),
            {
                "ses": body.session_id,
                "name": body.name,
                "pos": body.position_enabled,
                "id": exam_id,
            },
        )
    if body.grade_bands is not None:
        await _replace_bands(db, exam_id, body.grade_bands)
    return await _exam_out(db, await exam_row(db, exam_id))


@router.delete(
    "/{exam_id}", status_code=204, operation_id="deleteExam", dependencies=[SHORT_LOCK_WAIT]
)
async def delete_exam(
    exam_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> Response:
    """Delete an unpublished exam with its papers, marks and bands (audit keeps
    the before images). Published exams must be unpublished first."""
    _require_manage_global(access)
    exam = await exam_row(db, exam_id, lock=True)
    _require_unpublished(exam)
    # Pending result pushes never ring for a deleted exam; sent rows
    # keep their ring-cap anchor with the link nulled (notifications.py).
    await cancel_exam_result_push(db.session, exam_id)
    await db.session.execute(
        text(
            "DELETE FROM exam_marks WHERE paper_id IN"
            " (SELECT id FROM exam_papers WHERE exam_id = :id)"
        ),
        {"id": exam_id},
    )
    await db.session.execute(text("DELETE FROM exam_papers WHERE exam_id = :id"), {"id": exam_id})
    await db.session.execute(
        text("DELETE FROM exam_grade_bands WHERE exam_id = :id"), {"id": exam_id}
    )
    await db.session.execute(text("DELETE FROM exams WHERE id = :id"), {"id": exam_id})
    return Response(status_code=204)


@router.put(
    "/{exam_id}/grade-bands", operation_id="setExamGradeBands", dependencies=[SHORT_LOCK_WAIT]
)
async def set_grade_bands(
    exam_id: UUID,
    body: GradeBandsIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> ExamOut:
    """Replace the exam's grade bands. The loaded list (`expected_grade_bands`)
    must still be the stored one, else 409 and nothing is written."""
    _require_manage_global(access)
    exam = await exam_row(db, exam_id, lock=True)
    _require_unpublished(exam)
    await _require_bands_unchanged(db, exam_id, body.expected_grade_bands)
    await _replace_bands(db, exam_id, body.grade_bands)
    return await _exam_out(db, await exam_row(db, exam_id))


@router.post("/{exam_id}/publish", operation_id="publishExam", dependencies=[SHORT_LOCK_WAIT])
async def publish_exam(
    exam_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> ExamOut:
    """Publish results: parents can read them and every edit locks. Publishing
    an already published exam is a no-op (double-click safe)."""
    # Only the unpublished -> published transition queues the generic
    # parent phone push (notifications.py), in this transaction; the
    # no-op path queues nothing.
    _require_manage_global(access)
    exam = await exam_row(db, exam_id, lock=True)
    if not exam.is_published:
        if int(exam.paper_count) == 0:
            raise HTTPException(status_code=422, detail="add at least one paper before publishing")
        await db.session.execute(
            text("UPDATE exams SET is_published = true, published_at = now() WHERE id = :id"),
            {"id": exam_id},
        )
        await queue_exam_result_push(db.session, exam_id)
    return await _exam_out(db, await exam_row(db, exam_id))


@router.post("/{exam_id}/unpublish", operation_id="unpublishExam", dependencies=[SHORT_LOCK_WAIT])
async def unpublish_exam(
    exam_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> ExamOut:
    """Unpublish: results hide from parents and editing unlocks again."""
    _require_manage_global(access)
    await exam_row(db, exam_id, lock=True)
    await db.session.execute(
        text("UPDATE exams SET is_published = false, published_at = NULL WHERE id = :id"),
        {"id": exam_id},
    )
    return await _exam_out(db, await exam_row(db, exam_id))


# ---- Papers (the date sheet, branch-scoped) ----


@router.get("/{exam_id}/papers", operation_id="listExamPapers")
async def list_papers(
    exam_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_exams_reader)],
    section_id: UUID | None = None,
) -> list[PaperOut]:
    await exam_row(db, exam_id)
    # Branch scope is the union of the reader keys the caller holds.
    scope: list[UUID] | None = None
    union: set[UUID] = set()
    for key in (VIEW, MANAGE, MARKS):
        ids = access.allowed_branch_ids(key)
        if ids is None:
            union = set()
            break
        union |= ids
    else:
        scope = sorted(union)
    own = await _own(db) if _teacher_scoped(access) else None
    rows = (
        await db.session.execute(
            text(_PAPER_LIST_SQL),
            {
                "exam": exam_id,
                "scope": scope,
                "sec": section_id,
                "teacher_scoped": _teacher_scoped(access),
                "staff": own.staff_id if own is not None and own.active else None,
            },
        )
    ).all()
    return [_paper_out(r) for r in rows]


@router.post(
    "/{exam_id}/papers",
    status_code=201,
    operation_id="createExamPaper",
    dependencies=[SHORT_LOCK_WAIT],
)
async def create_paper(
    exam_id: UUID,
    body: PaperIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> PaperOut:
    exam = await exam_row(db, exam_id, lock=True)
    _require_unpublished(exam)
    await _check_paper_target(db, access, exam, body)
    with _duplicate_as_409("this section already has a paper for that subject in this exam"):
        paper_id = (
            await db.session.execute(
                text(
                    "INSERT INTO exam_papers (exam_id, section_id, subject_id, exam_date,"
                    " start_time, end_time, total_marks, pass_marks)"
                    " VALUES (:exam, :sec, :sub, :d, :start, :end, :total, :pass)"
                    " RETURNING id"
                ),
                {
                    "exam": exam_id,
                    "sec": body.section_id,
                    "sub": body.subject_id,
                    "d": body.exam_date,
                    "start": body.start_time,
                    "end": body.end_time,
                    "total": body.total_marks,
                    "pass": body.pass_marks,
                },
            )
        ).scalar_one()
    return _paper_out(await _paper_row(db, exam_id, paper_id))


@router.get("/{exam_id}/papers/{paper_id}", operation_id="getExamPaper")
async def get_paper(
    exam_id: UUID,
    paper_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_exams_reader)],
) -> PaperOut:
    await exam_row(db, exam_id)
    paper = await _paper_row(db, exam_id, paper_id)
    if not await _can_read_paper(db, access, paper):
        raise not_found("paper")
    return _paper_out(paper)


@router.put(
    "/{exam_id}/papers/{paper_id}",
    operation_id="updateExamPaper",
    dependencies=[SHORT_LOCK_WAIT],
)
async def update_paper(
    exam_id: UUID,
    paper_id: UUID,
    body: PaperUpdate,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> PaperOut:
    """Replace one paper. Both branches must be in manage scope; section/subject
    cannot change once marks exist, and total cannot drop below a recorded mark.
    The loaded fields (`expected_fields`) must still be the stored ones, else
    409 and nothing is written."""
    exam = await exam_row(db, exam_id, lock=True)
    _require_unpublished(exam)
    paper = await _paper_row(db, exam_id, paper_id)
    if not branch_in_scope(access, MANAGE, paper.branch_id):
        raise not_found("paper")
    await _check_paper_target(db, access, exam, body)
    marks = (
        await db.session.execute(
            text(
                "SELECT count(*) AS n, max(obtained_marks) AS top FROM exam_marks"
                " WHERE paper_id = :id"
            ),
            {"id": paper_id},
        )
    ).first()
    if marks is not None and int(marks.n) > 0:
        if body.section_id != paper.section_id or body.subject_id != paper.subject_id:
            raise HTTPException(
                status_code=409,
                detail="section and subject cannot change once marks are entered",
            )
        if marks.top is not None and body.total_marks < marks.top:
            raise HTTPException(
                status_code=422, detail="total_marks is below marks already entered"
            )
    # Before any write, under the exam-row lock held above: a stale page
    # refuses whole, so its old total/pass (or section/subject/date/times)
    # cannot put back over another admin's correction.
    _require_paper_unchanged(paper, body.expected_fields)
    with _duplicate_as_409("this section already has a paper for that subject in this exam"):
        await db.session.execute(
            text(
                "UPDATE exam_papers SET section_id = :sec, subject_id = :sub,"
                " exam_date = :d, start_time = :start, end_time = :end,"
                " total_marks = :total, pass_marks = :pass WHERE id = :id"
            ),
            {
                "sec": body.section_id,
                "sub": body.subject_id,
                "d": body.exam_date,
                "start": body.start_time,
                "end": body.end_time,
                "total": body.total_marks,
                "pass": body.pass_marks,
                "id": paper_id,
            },
        )
    return _paper_out(await _paper_row(db, exam_id, paper_id))


@router.delete(
    "/{exam_id}/papers/{paper_id}",
    status_code=204,
    operation_id="deleteExamPaper",
    dependencies=[SHORT_LOCK_WAIT],
)
async def delete_paper(
    exam_id: UUID,
    paper_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> Response:
    exam = await exam_row(db, exam_id, lock=True)
    _require_unpublished(exam)
    paper = await _paper_row(db, exam_id, paper_id)
    if not branch_in_scope(access, MANAGE, paper.branch_id):
        raise not_found("paper")
    await db.session.execute(text("DELETE FROM exam_marks WHERE paper_id = :id"), {"id": paper_id})
    await db.session.execute(text("DELETE FROM exam_papers WHERE id = :id"), {"id": paper_id})
    return Response(status_code=204)


# ---- Marks (bulk entry per paper) ----


async def _paper_marks(db: CurrentTenantDB, exam: Any, paper: Any) -> PaperMarks:
    rows = (
        await db.session.execute(
            text(
                "SELECT e.id AS enrollment_id, e.student_id, e.roll_no,"
                " trim(s.first_name || ' ' || coalesce(s.last_name, '')) AS student_name,"
                " s.admission_no, m.obtained_marks, coalesce(m.is_absent, false) AS is_absent,"
                " m.entered_by_staff_id, st.name AS entered_by_name, m.updated_at"
                " FROM enrollments e"
                " JOIN students s ON s.id = e.student_id"
                " LEFT JOIN exam_marks m ON m.paper_id = :paper AND m.enrollment_id = e.id"
                " LEFT JOIN staff st ON st.id = m.entered_by_staff_id"
                " WHERE e.section_id = :sec AND e.session_id = :ses AND e.status = 'enrolled'"
                " ORDER BY e.roll_no NULLS LAST, student_name, e.id"
            ),
            {"paper": paper.id, "sec": paper.section_id, "ses": exam.session_id},
        )
    ).all()
    return PaperMarks(
        paper=_paper_out(paper),
        entries=[
            MarkEntry(
                enrollment_id=r.enrollment_id,
                student_id=r.student_id,
                student_name=r.student_name,
                admission_no=r.admission_no,
                roll_no=r.roll_no,
                obtained_marks=(float(r.obtained_marks) if r.obtained_marks is not None else None),
                is_absent=r.is_absent,
                entered_by_staff_id=r.entered_by_staff_id,
                entered_by_name=r.entered_by_name,
                updated_at=r.updated_at,
            )
            for r in rows
        ],
    )


@router.get("/{exam_id}/papers/{paper_id}/marks", operation_id="getExamPaperMarks")
async def get_paper_marks(
    exam_id: UUID,
    paper_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_marks_actor)],
) -> PaperMarks:
    """The entry sheet: the section's enrolled roster with current marks."""
    exam = await exam_row(db, exam_id)
    paper = await _paper_row(db, exam_id, paper_id)
    await _marks_actor_staff(db, access, paper)
    return await _paper_marks(db, exam, paper)


@router.put(
    "/{exam_id}/papers/{paper_id}/marks",
    operation_id="saveExamPaperMarks",
    dependencies=[SHORT_LOCK_WAIT],
)
async def save_paper_marks(
    exam_id: UUID,
    paper_id: UUID,
    body: MarksIn,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_marks_actor)],
) -> PaperMarks:
    """Bulk upsert, all-or-nothing: every enrollment must be enrolled in the
    paper's section for the exam's session (422), obtained must not exceed the
    paper total (422), absent clears obtained. Locked while published (409).
    The loaded marks (`expected_entries`) must still be the stored ones for
    the sent enrollments, else 409 and nothing is written."""
    exam = await exam_row(db, exam_id, lock=True)
    paper = await _paper_row(db, exam_id, paper_id)
    own = await _marks_actor_staff(db, access, paper)
    _require_unpublished(exam)
    roster = (
        await db.session.execute(
            text(
                "SELECT id, student_id FROM enrollments"
                " WHERE section_id = :sec AND session_id = :ses AND status = 'enrolled'"
            ),
            {"sec": paper.section_id, "ses": exam.session_id},
        )
    ).all()
    students = {r.id: r.student_id for r in roster}
    for entry in body.entries:
        if entry.enrollment_id not in students:
            raise HTTPException(
                status_code=422,
                detail="an enrollment is not in this paper's section for the exam session",
            )
        if (
            not entry.is_absent
            and entry.obtained_marks is not None
            and entry.obtained_marks > paper.total_marks
        ):
            raise HTTPException(
                status_code=422, detail="obtained_marks must not be more than total_marks"
            )
    # Before any write, under the exam-row lock held to commit: a stale sheet
    # refuses the whole save instead of putting old marks back.
    await _require_marks_unchanged(db, paper_id, body)
    for entry in body.entries:
        await db.session.execute(
            text(
                "INSERT INTO exam_marks (paper_id, enrollment_id, student_id,"
                " obtained_marks, is_absent, entered_by_staff_id)"
                " VALUES (:paper, :enr, :stu, :obtained, :absent, :by)"
                " ON CONFLICT (tenant_id, paper_id, enrollment_id) DO UPDATE SET"
                "   obtained_marks = EXCLUDED.obtained_marks,"
                "   is_absent = EXCLUDED.is_absent,"
                "   entered_by_staff_id = EXCLUDED.entered_by_staff_id"
            ),
            {
                "paper": paper_id,
                "enr": entry.enrollment_id,
                "stu": students[entry.enrollment_id],
                "obtained": None if entry.is_absent else entry.obtained_marks,
                "absent": entry.is_absent,
                "by": own.staff_id if own is not None else None,
            },
        )
    return await _paper_marks(db, exam, paper)


# ---- Results (computed on read) ----


def _percent(obtained: Decimal, total: Decimal) -> Decimal:
    if total <= 0:
        return Decimal(0)
    return obtained * 100 / total


def _rounded(value: Decimal) -> float:
    return float(value.quantize(Decimal("0.01"), rounding=ROUND_HALF_UP))


def _grade(bands: list[GradeBand], percent: Decimal) -> str | None:
    for band in bands:  # high to low; the 0 band catches everything
        if percent >= Decimal(str(band.min_percent)):
            return band.label
    return None


async def build_section_results(db: CurrentTenantDB, exam: Any, section: Any) -> SectionResults:
    """The whole section's result sheet. Caller has authorized the read."""
    papers = (
        await db.session.execute(
            text(_PAPER_SELECT + " WHERE p.exam_id = :exam AND p.section_id = :sec" + _PAPER_ORDER),
            {"exam": exam.id, "sec": section.section_id},
        )
    ).all()
    students = (
        await db.session.execute(
            text(
                "SELECT e.id AS enrollment_id, e.student_id, e.roll_no,"
                " trim(s.first_name || ' ' || coalesce(s.last_name, '')) AS student_name,"
                " s.admission_no"
                " FROM enrollments e JOIN students s ON s.id = e.student_id"
                " WHERE e.section_id = :sec AND e.session_id = :ses AND e.status = 'enrolled'"
                " ORDER BY e.roll_no NULLS LAST, student_name, e.id"
            ),
            {"sec": section.section_id, "ses": exam.session_id},
        )
    ).all()
    marks: dict[tuple[UUID, UUID], Any] = {}
    if papers:
        rows = (
            await db.session.execute(
                text(
                    "SELECT paper_id, enrollment_id, obtained_marks, is_absent FROM exam_marks"
                    " WHERE paper_id = ANY(:papers)"
                ),
                {"papers": [p.id for p in papers]},
            )
        ).all()
        marks = {(r.paper_id, r.enrollment_id): r for r in rows}
    bands = await _bands(db, exam.id)
    total_all = sum((Decimal(p.total_marks) for p in papers), Decimal(0))

    results: list[StudentResult] = []
    for student in students:
        subjects: list[SubjectResult] = []
        obtained_all = Decimal(0)
        complete = bool(papers)
        all_passed: bool | None = True if papers else None
        for paper in papers:
            mark = marks.get((paper.id, student.enrollment_id))
            absent = bool(mark.is_absent) if mark is not None else False
            obtained = mark.obtained_marks if mark is not None else None
            entered = mark is not None and (absent or obtained is not None)
            if not entered:
                complete = False
                all_passed = None
            if obtained is not None:
                obtained_all += Decimal(obtained)
            pct = (
                _percent(Decimal(obtained), Decimal(paper.total_marks))
                if obtained is not None
                else None
            )
            passed = (
                None if not entered else bool(obtained is not None and obtained >= paper.pass_marks)
            )
            if passed is False and all_passed is not None:
                all_passed = False
            subjects.append(
                SubjectResult(
                    paper_id=paper.id,
                    subject_id=paper.subject_id,
                    subject_name=paper.subject_name,
                    exam_date=paper.exam_date,
                    total_marks=float(paper.total_marks),
                    pass_marks=float(paper.pass_marks),
                    obtained_marks=float(obtained) if obtained is not None else None,
                    is_absent=absent,
                    entered=entered,
                    percentage=_rounded(pct) if pct is not None else None,
                    grade=_grade(bands, pct) if pct is not None else None,
                    passed=passed,
                )
            )
        pct_all = _percent(obtained_all, total_all)
        results.append(
            StudentResult(
                student_id=student.student_id,
                enrollment_id=student.enrollment_id,
                student_name=student.student_name,
                admission_no=student.admission_no,
                roll_no=student.roll_no,
                subjects=subjects,
                total_marks=float(total_all),
                obtained_marks=float(obtained_all),
                percentage=_rounded(pct_all),
                grade=_grade(bands, pct_all) if papers else None,
                position=None,
                marks_complete=complete,
                all_passed=all_passed,
            )
        )
    if exam.position_enabled and papers:
        for result in results:  # standard competition ranking: 1, 2, 2, 4
            result.position = 1 + sum(
                1 for other in results if other.obtained_marks > result.obtained_marks
            )
        results.sort(
            key=lambda r: (r.position or 0, r.roll_no is None, r.roll_no or 0, r.student_name)
        )
    return SectionResults(
        exam_id=exam.id,
        exam_name=exam.name,
        session_id=exam.session_id,
        session_name=exam.session_name,
        is_published=exam.is_published,
        position_enabled=exam.position_enabled,
        section_id=section.section_id,
        section_name=section.section_name,
        class_id=section.class_id,
        class_name=section.class_name,
        branch_id=section.branch_id,
        grade_bands=bands,
        papers=[_paper_out(p) for p in papers],
        students=results,
    )


async def student_section(db: CurrentTenantDB, exam: Any, student_id: UUID) -> Any | None:
    """The section the student is enrolled in for the exam's session, or None."""
    return (
        await db.session.execute(
            text(
                "SELECT sec.id AS section_id, sec.name AS section_name, sec.class_teacher_id,"
                " c.id AS class_id, c.name AS class_name, c.branch_id"
                " FROM enrollments e"
                " JOIN sections sec ON sec.id = e.section_id"
                " JOIN classes c ON c.id = sec.class_id"
                " WHERE e.student_id = :stu AND e.session_id = :ses AND e.status = 'enrolled'"
            ),
            {"stu": student_id, "ses": exam.session_id},
        )
    ).first()


def card_from_results(results: SectionResults, student_id: UUID) -> ResultCard | None:
    mine = next((s for s in results.students if s.student_id == student_id), None)
    if mine is None:
        return None
    return ResultCard(
        exam_id=results.exam_id,
        exam_name=results.exam_name,
        session_id=results.session_id,
        session_name=results.session_name,
        is_published=results.is_published,
        position_enabled=results.position_enabled,
        student_id=mine.student_id,
        student_name=mine.student_name,
        admission_no=mine.admission_no,
        roll_no=mine.roll_no,
        section_id=results.section_id,
        section_name=results.section_name,
        class_id=results.class_id,
        class_name=results.class_name,
        branch_id=results.branch_id,
        class_size=len(results.students),
        grade_bands=results.grade_bands,
        subjects=mine.subjects,
        total_marks=mine.total_marks,
        obtained_marks=mine.obtained_marks,
        percentage=mine.percentage,
        grade=mine.grade,
        position=mine.position,
        marks_complete=mine.marks_complete,
        all_passed=mine.all_passed,
    )


async def build_roll_slip(
    db: CurrentTenantDB, exam: Any, section: Any, student_id: UUID
) -> RollSlip | None:
    """The child's date sheet for the exam. Caller has authorized the read."""
    student = (
        await db.session.execute(
            text(
                "SELECT e.roll_no,"
                " trim(s.first_name || ' ' || coalesce(s.last_name, '')) AS student_name,"
                " s.admission_no"
                " FROM enrollments e JOIN students s ON s.id = e.student_id"
                " WHERE e.student_id = :stu AND e.session_id = :ses AND e.status = 'enrolled'"
            ),
            {"stu": student_id, "ses": exam.session_id},
        )
    ).first()
    if student is None:
        return None
    papers = (
        await db.session.execute(
            text(_PAPER_SELECT + " WHERE p.exam_id = :exam AND p.section_id = :sec" + _PAPER_ORDER),
            {"exam": exam.id, "sec": section.section_id},
        )
    ).all()
    return RollSlip(
        exam_id=exam.id,
        exam_name=exam.name,
        session_id=exam.session_id,
        session_name=exam.session_name,
        is_published=exam.is_published,
        student_id=student_id,
        student_name=student.student_name,
        admission_no=student.admission_no,
        roll_no=student.roll_no,
        section_id=section.section_id,
        section_name=section.section_name,
        class_id=section.class_id,
        class_name=section.class_name,
        branch_id=section.branch_id,
        papers=[_paper_out(p) for p in papers],
    )


@router.get("/{exam_id}/sections/{section_id}/results", operation_id="getSectionResults")
async def get_section_results(
    exam_id: UUID,
    section_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_exams_reader)],
) -> SectionResults:
    exam = await exam_row(db, exam_id)
    section = await _section_row(db, section_id)
    if not await _can_read_section(db, access, section):
        raise not_found("section")
    return await build_section_results(db, exam, section)


async def _student_section_scoped(
    db: CurrentTenantDB, access: Access, exam: Any, student_id: UUID
) -> Any:
    section = await student_section(db, exam, student_id)
    if section is None or not await _can_read_section(db, access, section):
        raise not_found("student")
    return section


@router.get("/{exam_id}/students/{student_id}/result-card", operation_id="getResultCard")
async def get_result_card(
    exam_id: UUID,
    student_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_exams_reader)],
) -> ResultCard:
    """Print data for one result card; works unpublished as an office preview."""
    exam = await exam_row(db, exam_id)
    section = await _student_section_scoped(db, access, exam, student_id)
    card = card_from_results(await build_section_results(db, exam, section), student_id)
    if card is None:  # unreachable: the section came from this student's enrollment
        raise not_found("student")
    return card


@router.get("/{exam_id}/students/{student_id}/roll-slip", operation_id="getRollSlip")
async def get_roll_slip(
    exam_id: UUID,
    student_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_exams_reader)],
) -> RollSlip:
    """Print data for one roll slip (the section's date sheet for the child)."""
    exam = await exam_row(db, exam_id)
    section = await _student_section_scoped(db, access, exam, student_id)
    slip = await build_roll_slip(db, exam, section, student_id)
    if slip is None:  # unreachable, as above
        raise not_found("student")
    return slip
