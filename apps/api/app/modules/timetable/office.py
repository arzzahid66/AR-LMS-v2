"""Weekly timetable: periods per section, clash-free (Phase 2).

One entry is one weekly period of one section: weekday (1 = Monday .. 7 =
Sunday), period number, wall-clock start/end, subject + teacher, optional
room, or a break (no subject/teacher, optional label like "Lunch"). The office
(`timetable.manage`, branch-scoped) creates/edits/deletes entries; the subject
must be taught in the section's class (`class_subjects`, else 422) and the
teacher must be active staff of the section's branch (else 422). Ids outside
the caller's branch scope answer 404, never 403 (teaching-assignments pattern).

Clashes are refused by the database itself (migration 0035 exclusion
constraints): one section or one teacher cannot overlap themselves on a
weekday; back-to-back periods are fine. The service only translates the
constraint into a 409 naming the clash. One entry per section + weekday +
period number (unique constraint, also 409).

Gated by module `timetable` (router mount) and feature flag `timetable`
(here): both must be on for the school. Permissions: timetable.view (office
list/section week, branch scope; a teacher's own week/today), timetable.manage
(office writes). Parents read through guardian links (parent.py).
"""

from collections.abc import Iterator
from contextlib import contextmanager
from datetime import date, datetime, time
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import AfterValidator, BaseModel, Field, StringConstraints, model_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.flags import require_flag
from app.core.locks import SHORT_LOCK_WAIT
from app.core.rbac import (
    DENIED,
    Access,
    branch_in_scope,
    guard,
    load_own_staff,
    not_found,
)
from app.core.schemas import ApiError, LocalTime
from app.core.tenancy import CurrentTenantDB

FLAG = "timetable"
VIEW = "timetable.view"
MANAGE = "timetable.manage"

Weekday = Annotated[int, Field(ge=1, le=7)]  # 1 = Monday .. 7 = Sunday (ISO)
PeriodNo = Annotated[int, Field(ge=1, le=20)]


def _no_nul(value: str) -> str:
    if "\x00" in value:  # Postgres text cannot hold it
        raise ValueError("must not contain a NUL character")
    return value


Room = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=50),
    AfterValidator(_no_nul),
]
Label = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=100),
    AfterValidator(_no_nul),
]


class TimetableIn(BaseModel):
    section_id: UUID
    weekday: Weekday
    period_no: PeriodNo
    start_time: LocalTime
    end_time: LocalTime
    subject_id: UUID | None = None  # required unless is_break
    staff_id: UUID | None = None  # the teacher; required unless is_break
    room: Room | None = None
    is_break: bool = False
    label: Label | None = None  # e.g. "Lunch" on a break

    @model_validator(mode="after")
    def _shape(self) -> "TimetableIn":
        if self.end_time <= self.start_time:
            raise ValueError("end_time must be after start_time")
        if self.is_break and (self.subject_id is not None or self.staff_id is not None):
            raise ValueError("a break has no subject or teacher")
        if not self.is_break and (self.subject_id is None or self.staff_id is None):
            raise ValueError("a lesson needs a subject and a teacher")
        return self


class TimetableEntry(BaseModel):
    """Entry fields every reader may see; the parent schema narrows this."""

    id: UUID
    section_id: UUID
    section_name: str
    class_id: UUID
    class_name: str
    branch_id: UUID
    weekday: int
    period_no: int
    start_time: time
    end_time: time
    subject_id: UUID | None
    subject_name: str | None
    staff_id: UUID | None
    staff_name: str | None
    room: str | None
    is_break: bool
    label: str | None
    created_at: datetime
    updated_at: datetime


class SectionWeek(BaseModel):
    """One section's whole week: the office grid and the print payload."""

    section_id: UUID
    section_name: str
    class_id: UUID
    class_name: str
    branch_id: UUID
    entries: list[TimetableEntry]


class MyToday(BaseModel):
    date: date  # today in the school's timezone
    weekday: int  # ISO weekday of that date, 1 = Monday
    entries: list[TimetableEntry]


_SELECT = (
    "SELECT t.id, t.section_id, sec.name AS section_name, sec.class_id,"
    " c.name AS class_name, c.branch_id, t.weekday, t.period_no,"
    " t.start_time, t.end_time, t.subject_id, sub.name AS subject_name,"
    " t.staff_id, st.name AS staff_name, t.room, t.is_break, t.label,"
    " t.created_at, t.updated_at"
    " FROM timetable_entries t"
    " JOIN sections sec ON sec.id = t.section_id"
    " JOIN classes c ON c.id = sec.class_id"
    " LEFT JOIN subjects sub ON sub.id = t.subject_id"
    " LEFT JOIN staff st ON st.id = t.staff_id"
)
_ORDER = " ORDER BY t.weekday, t.period_no, t.start_time, t.id"
# :scope is the timetable.view branch scope (NULL = all branches)
_SCOPE_WHERE = "(CAST(:scope AS uuid[]) IS NULL OR c.branch_id = ANY(:scope))"

_RESP: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "Permission denied, or module/feature off"},
    404: {"model": ApiError, "description": "Not found (also outside your scope)"},
    409: {"model": ApiError, "description": "Clash: section/teacher overlap or period taken"},
}

router = APIRouter(tags=["timetable"], responses=_RESP, dependencies=[Depends(require_flag(FLAG))])

_CLASHES = {
    "timetable_entries_section_no_overlap": "this section already has a period at that time",
    "timetable_entries_teacher_no_overlap": "this teacher already has a period at that time",
    "timetable_entries_section_period_key": "this section already has that period number that day",
}


@contextmanager
def _clash_as_409() -> Iterator[None]:
    """Turn the DB clash/unique violations into 409s naming the clash. The
    request transaction is rolled back by the dependency."""
    try:
        yield
    except IntegrityError as exc:
        raw: Any = exc.orig
        state = getattr(raw, "sqlstate", None) or getattr(raw, "pgcode", None)
        if state not in ("23505", "23P01"):  # unique / exclusion violation
            raise
        detail = str(raw)
        for fragment, message in _CLASHES.items():
            if fragment in detail:
                raise HTTPException(status_code=409, detail=message) from exc
        raise HTTPException(status_code=409, detail="conflicts with existing timetable") from exc


def _scope(access: Access, key: str = VIEW) -> list[UUID] | None:
    ids = access.allowed_branch_ids(key)
    return None if ids is None else sorted(ids)


async def _section(db: CurrentTenantDB, access: Access, section_id: UUID, key: str) -> Any:
    """The section row (class + branch + names), or 404 missing / outside `key` scope."""
    row = (
        await db.session.execute(
            text(
                "SELECT sec.id AS section_id, sec.name AS section_name,"
                " c.id AS class_id, c.name AS class_name, c.branch_id"
                " FROM sections sec JOIN classes c ON c.id = sec.class_id WHERE sec.id = :id"
            ),
            {"id": section_id},
        )
    ).first()
    if row is None or not branch_in_scope(access, key, row.branch_id):
        raise not_found("section")
    return row


async def _check_lesson(
    db: CurrentTenantDB, access: Access, body: TimetableIn, class_id: UUID, branch_id: UUID
) -> None:
    """Subject taught in the class; teacher visible, active, of the branch.
    Breaks name neither and skip this. Teaching-assignments rules."""
    if body.is_break:
        return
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
            {"c": class_id, "s": body.subject_id},
        )
    ).first()
    if taught is None:
        raise HTTPException(status_code=422, detail="subject is not taught in this class")
    staff = (
        await db.session.execute(
            text("SELECT branch_id, status FROM staff WHERE id = :id"), {"id": body.staff_id}
        )
    ).first()
    if staff is None or not branch_in_scope(access, MANAGE, staff.branch_id):
        raise not_found("staff")
    if UUID(str(staff.branch_id)) != branch_id:
        raise HTTPException(status_code=422, detail="teacher must belong to the section's branch")
    if staff.status != "active":
        raise HTTPException(status_code=422, detail="teacher must be active staff")


async def _one(db: CurrentTenantDB, entry_id: UUID) -> TimetableEntry:
    row = (await db.session.execute(text(_SELECT + " WHERE t.id = :id"), {"id": entry_id})).first()
    if row is None:  # deleted between the scope check and here; same answer either way
        raise not_found("timetable entry")
    return TimetableEntry(**row._asdict())


async def _entry_branch(db: CurrentTenantDB, access: Access, entry_id: UUID, key: str) -> UUID:
    row = (
        await db.session.execute(
            text(
                "SELECT c.branch_id FROM timetable_entries t"
                " JOIN sections sec ON sec.id = t.section_id"
                " JOIN classes c ON c.id = sec.class_id WHERE t.id = :id"
            ),
            {"id": entry_id},
        )
    ).first()
    if row is None or not branch_in_scope(access, key, row.branch_id):
        raise not_found("timetable entry")
    return UUID(str(row.branch_id))


def _params(body: TimetableIn) -> dict[str, Any]:
    return {
        "sec": body.section_id,
        "wd": body.weekday,
        "pno": body.period_no,
        "start": body.start_time,
        "end": body.end_time,
        "sub": body.subject_id,
        "stf": body.staff_id,
        "room": body.room,
        "brk": body.is_break,
        "label": body.label,
    }


@router.get("", operation_id="listTimetableEntries")
async def list_timetable_entries(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    section_id: UUID | None = None,
    staff_id: UUID | None = None,
    weekday: Annotated[int | None, Query(ge=1, le=7)] = None,
) -> list[TimetableEntry]:
    """Entries in the caller's view branches, filtered as asked, week order."""
    if section_id is not None:
        await _section(db, access, section_id, VIEW)
    if staff_id is not None:
        staff = (
            await db.session.execute(
                text("SELECT branch_id FROM staff WHERE id = :id"), {"id": staff_id}
            )
        ).first()
        if staff is None or not branch_in_scope(access, VIEW, staff.branch_id):
            raise not_found("staff")
    rows = (
        await db.session.execute(
            text(
                _SELECT
                + " WHERE "
                + _SCOPE_WHERE
                + " AND (CAST(:sec AS uuid) IS NULL OR t.section_id = :sec)"
                " AND (CAST(:stf AS uuid) IS NULL OR t.staff_id = :stf)"
                " AND (CAST(:wd AS smallint) IS NULL OR t.weekday = :wd)" + _ORDER
            ),
            {"scope": _scope(access), "sec": section_id, "stf": staff_id, "wd": weekday},
        )
    ).all()
    return [TimetableEntry(**r._asdict()) for r in rows]


@router.get("/section/{section_id}", operation_id="getSectionTimetable")
async def get_section_timetable(
    section_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> SectionWeek:
    """One section's whole week with its class/branch names (grid + print)."""
    section = await _section(db, access, section_id, VIEW)
    rows = (
        await db.session.execute(
            text(_SELECT + " WHERE t.section_id = :sec" + _ORDER), {"sec": section_id}
        )
    ).all()
    return SectionWeek(
        section_id=section.section_id,
        section_name=section.section_name,
        class_id=section.class_id,
        class_name=section.class_name,
        branch_id=section.branch_id,
        entries=[TimetableEntry(**r._asdict()) for r in rows],
    )


async def _own_staff_id(db: CurrentTenantDB) -> UUID:
    """The caller's own active staff record, else 403: /me is own-record only."""
    own = await load_own_staff(db.session, db.user_id) if db.user_id is not None else None
    if own is None or not own.active:
        raise HTTPException(status_code=403, detail=DENIED)
    return own.staff_id


@router.get("/me", operation_id="getMyTimetable")
async def get_my_timetable(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    weekday: Annotated[int | None, Query(ge=1, le=7)] = None,
) -> list[TimetableEntry]:
    """The signed-in teacher's own periods (whole week, or one weekday)."""
    staff_id = await _own_staff_id(db)
    rows = (
        await db.session.execute(
            text(
                _SELECT + " WHERE t.staff_id = :stf"
                " AND (CAST(:wd AS smallint) IS NULL OR t.weekday = :wd)" + _ORDER
            ),
            {"stf": staff_id, "wd": weekday},
        )
    ).all()
    return [TimetableEntry(**r._asdict()) for r in rows]


@router.get("/me/today", operation_id="getMyTimetableToday")
async def get_my_timetable_today(
    db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> MyToday:
    """The signed-in teacher's periods today, on the school's clock."""
    staff_id = await _own_staff_id(db)
    today = (
        await db.session.execute(
            text(
                "SELECT (now() AT TIME ZONE timezone)::date FROM tenants"
                " WHERE id = nullif(current_setting('app.tenant_id', true), '')::uuid"
            )
        )
    ).scalar_one()
    weekday = today.isoweekday()
    rows = (
        await db.session.execute(
            text(_SELECT + " WHERE t.staff_id = :stf AND t.weekday = :wd" + _ORDER),
            {"stf": staff_id, "wd": weekday},
        )
    ).all()
    return MyToday(
        date=today, weekday=weekday, entries=[TimetableEntry(**r._asdict()) for r in rows]
    )


@router.get("/{entry_id}", operation_id="getTimetableEntry")
async def get_timetable_entry(
    entry_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> TimetableEntry:
    await _entry_branch(db, access, entry_id, VIEW)
    return await _one(db, entry_id)


@router.post(
    "", status_code=201, operation_id="createTimetableEntry", dependencies=[SHORT_LOCK_WAIT]
)
async def create_timetable_entry(
    body: TimetableIn, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> TimetableEntry:
    section = await _section(db, access, body.section_id, MANAGE)
    await _check_lesson(db, access, body, section.class_id, section.branch_id)
    with _clash_as_409():
        entry_id = (
            await db.session.execute(
                text(
                    "INSERT INTO timetable_entries"
                    " (section_id, weekday, period_no, start_time, end_time,"
                    "  subject_id, staff_id, room, is_break, label)"
                    " VALUES (:sec, :wd, :pno, :start, :end, :sub, :stf, :room, :brk, :label)"
                    " RETURNING id"
                ),
                _params(body),
            )
        ).scalar_one()
    return await _one(db, entry_id)


@router.put("/{entry_id}", operation_id="updateTimetableEntry", dependencies=[SHORT_LOCK_WAIT])
async def update_timetable_entry(
    entry_id: UUID,
    body: TimetableIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> TimetableEntry:
    """Replace one entry whole (it may move section/weekday/period). Both the
    entry's current branch and the target section must be in manage scope."""
    await _entry_branch(db, access, entry_id, MANAGE)
    section = await _section(db, access, body.section_id, MANAGE)
    await _check_lesson(db, access, body, section.class_id, section.branch_id)
    with _clash_as_409():
        await db.session.execute(
            text(
                "UPDATE timetable_entries SET section_id = :sec, weekday = :wd,"
                " period_no = :pno, start_time = :start, end_time = :end,"
                " subject_id = :sub, staff_id = :stf, room = :room,"
                " is_break = :brk, label = :label WHERE id = :id"
            ),
            {**_params(body), "id": entry_id},
        )
    return await _one(db, entry_id)


@router.delete(
    "/{entry_id}",
    status_code=204,
    operation_id="deleteTimetableEntry",
    dependencies=[SHORT_LOCK_WAIT],
)
async def delete_timetable_entry(
    entry_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(MANAGE)]
) -> Response:
    await _entry_branch(db, access, entry_id, MANAGE)
    await db.session.execute(text("DELETE FROM timetable_entries WHERE id = :id"), {"id": entry_id})
    return Response(status_code=204)
