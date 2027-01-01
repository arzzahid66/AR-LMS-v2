"""Daily diary: one homework entry per section + subject + day (Phase 2).

A teacher writes only where they teach and only in a branch their
`diary.write` grant covers: a `teaching_assignments` row for that section +
subject, or as the section's class teacher (any subject of their own section).
The subject must be taught in the section's class (`class_subjects`, else 422).
The office (`diary.manage`, branch-scoped) writes anywhere in scope.
Writing is an upsert on (section, subject, entry_date): saving again edits the
same entry, never a second one. The save must name what the page loaded
(`expected`: null when the slot was empty, else the loaded
homework/note/due_date): if a colleague wrote or corrected the entry since,
the save answers 409 and writes nothing, so a stale page cannot silently put
back old homework over the correction. Entries are editable on the day and the next
day (school timezone); after that they lock (409) and there is no delete in v1.
Future-dated entries are refused (422): the diary records today/yesterday.
Writing an entry also queues one generic phone push per parent who may read
that section's diary, coalesced per section + entry_date + parent so a day's
subjects and edits ring once (notifications.py).

Gated by module `diary` (router mount) and feature flag `daily_diary` (here):
both must be on for the school. Permissions: diary.view (list/read, branch
scope; a write-holding teacher without diary.manage sees only sections they
teach), diary.write (teacher, assignment-checked), diary.manage (office).
"""

from datetime import date, datetime, timedelta
from typing import Annotated, Any
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import AfterValidator, BaseModel, StringConstraints, model_validator
from sqlalchemy import text

from app.core.flags import require_flag
from app.core.locks import SHORT_LOCK_WAIT
from app.core.rbac import (
    DENIED,
    Access,
    branch_in_scope,
    guard,
    load_access,
    load_own_staff,
    not_found,
)
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB
from app.modules.diary.common import FLAG
from app.modules.diary.notifications import queue_diary_push

VIEW = "diary.view"
WRITE = "diary.write"
MANAGE = "diary.manage"


def _no_nul(value: str) -> str:
    if "\x00" in value:  # Postgres text cannot hold it
        raise ValueError("must not contain a NUL character")
    return value


Homework = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=2000),
    AfterValidator(_no_nul),
]
Note = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=1000),
    AfterValidator(_no_nul),
]


class DiaryExpected(BaseModel):
    """The homework/note/due date the edit page loaded for this slot.
    Stripped like the write fields, so the compare is like-for-like."""

    homework: Homework
    note: Note | None
    due_date: date | None


class DiaryIn(BaseModel):
    """Diary write. ``expected`` is what the page loaded for this
    section + subject + day: null when the slot was empty, else the loaded
    fields. Required (but nullable), so a page cached from before this
    guard cannot blind-save (422); if the stored entry no longer matches,
    the save is refused instead of silently overwriting a correction."""

    section_id: UUID
    subject_id: UUID
    entry_date: date
    homework: Homework
    note: Note | None = None
    due_date: date | None = None
    expected: DiaryExpected | None

    @model_validator(mode="after")
    def _due_not_before_entry(self) -> "DiaryIn":
        if self.due_date is not None and self.due_date < self.entry_date:
            raise ValueError("due_date must not be before entry_date")
        return self


class DiaryEntry(BaseModel):
    """Entry fields every reader may see; the parent schema is exactly this."""

    id: UUID
    section_id: UUID
    section_name: str
    class_id: UUID
    class_name: str
    branch_id: UUID
    subject_id: UUID
    subject_name: str
    entry_date: date
    homework: str
    note: str | None
    due_date: date | None
    author_name: str | None
    editable: bool  # inside the edit window (entry day + next day, school time)
    created_at: datetime
    updated_at: datetime


class DiaryOut(DiaryEntry):
    author_staff_id: UUID | None  # staff/office only; never in the parent payload


class DiaryPage(BaseModel):
    items: list[DiaryOut]
    total: int
    page: int
    page_size: int


_SELECT = (
    "SELECT d.id, d.section_id, sec.name AS section_name, sec.class_id,"
    " c.name AS class_name, c.branch_id, d.subject_id, sub.name AS subject_name,"
    " d.entry_date, d.homework, d.note, d.due_date, d.author_staff_id,"
    " st.name AS author_name,"
    " d.entry_date <= :today AND :today <= d.entry_date + 1 AS editable,"
    " d.created_at, d.updated_at"
    " FROM diary_entries d"
    " JOIN sections sec ON sec.id = d.section_id"
    " JOIN classes c ON c.id = sec.class_id"
    " JOIN subjects sub ON sub.id = d.subject_id"
    " LEFT JOIN staff st ON st.id = d.author_staff_id"
)
_ORDER = " ORDER BY d.entry_date DESC, sub.name, d.id"
_COUNT = (
    "SELECT count(*) FROM diary_entries d"
    " JOIN sections sec ON sec.id = d.section_id JOIN classes c ON c.id = sec.class_id"
    " WHERE "
)

# :scope is the diary.view branch scope (NULL = all branches). A teacher
# (diary.write without diary.manage) is narrowed further to sections they teach:
# class teacher of the section, or a teaching assignment in it (any subject, so
# they can read the section's whole day). :staff is NULL for non-staff logins.
_SCOPE_WHERE = (
    "(CAST(:scope AS uuid[]) IS NULL OR c.branch_id = ANY(:scope))"
    " AND (NOT :teacher_scoped OR sec.class_teacher_id = :staff OR EXISTS ("
    "   SELECT 1 FROM teaching_assignments ta"
    "   WHERE ta.section_id = d.section_id AND ta.staff_id = :staff))"
)
_LIST_WHERE = (
    _SCOPE_WHERE + " AND (CAST(:section AS uuid) IS NULL OR d.section_id = :section)"
    " AND (CAST(:subject AS uuid) IS NULL OR d.subject_id = :subject)"
    " AND (CAST(:date_from AS date) IS NULL OR d.entry_date >= :date_from)"
    " AND (CAST(:date_to AS date) IS NULL OR d.entry_date <= :date_to)"
)

_RESP: dict[int | str, dict[str, object]] = {
    403: {"model": ApiError, "description": "Permission denied, or module/feature off"},
    404: {"model": ApiError, "description": "Not found (also outside your scope)"},
    409: {"model": ApiError, "description": "Entry locked, or changed since the page loaded"},
}

router = APIRouter(tags=["diary"], responses=_RESP, dependencies=[Depends(require_flag(FLAG))])

Page = Annotated[int, Query(ge=1, le=10000)]
PageSize = Annotated[int, Query(ge=1, le=100)]


async def require_diary_writer(db: CurrentTenantDB) -> Access:
    """Any-of guard for the upsert: diary.write (teacher) or diary.manage (office);
    which sections each may touch is checked against the body, not here."""
    if db.user_id is None:  # unreachable: CurrentTenantDB always authenticates
        raise HTTPException(status_code=401, detail="not authenticated")
    access = await load_access(db.session, db.user_id)
    if not (access.has(WRITE) or access.has(MANAGE)):
        raise HTTPException(status_code=403, detail=DENIED)
    return access


require_diary_writer.permission = WRITE  # type: ignore[attr-defined]  # route-coverage test


async def school_today(db: CurrentTenantDB) -> date:
    """Today in the school's timezone (tenants.timezone), never the server's."""
    row = (
        await db.session.execute(
            text(
                "SELECT (now() AT TIME ZONE timezone)::date FROM tenants"
                " WHERE id = nullif(current_setting('app.tenant_id', true), '')::uuid"
            )
        )
    ).scalar_one()
    return row  # type: ignore[no-any-return]


def page_sql(where: str) -> tuple[str, str]:
    """(list, count) SQL for one constant WHERE clause of this module; values stay bound."""
    return (_SELECT + " WHERE " + where + _ORDER + " LIMIT :n OFFSET :o", _COUNT + where)


async def run_page[ItemT: BaseModel, PageT: BaseModel](
    db: CurrentTenantDB,
    sql: tuple[str, str],
    params: dict[str, Any],
    page: int,
    page_size: int,
    item_model: type[ItemT],
    page_model: type[PageT],
) -> PageT:
    total = (await db.session.execute(text(sql[1]), params)).scalar_one()
    rows = (
        await db.session.execute(
            text(sql[0]),
            {
                **params,
                "today": await school_today(db),
                "n": page_size,
                "o": (page - 1) * page_size,
            },
        )
    ).all()
    return page_model(
        items=[item_model(**r._asdict()) for r in rows],
        total=int(total),
        page=page,
        page_size=page_size,
    )


async def _scope_params(db: CurrentTenantDB, access: Access) -> dict[str, Any]:
    ids = access.allowed_branch_ids(VIEW)
    teacher_scoped = access.has(WRITE) and not access.has(MANAGE)
    staff_id: UUID | None = None
    if teacher_scoped and db.user_id is not None:
        own = await load_own_staff(db.session, db.user_id)
        staff_id = own.staff_id if own is not None and own.active else None
    return {
        "scope": None if ids is None else sorted(ids),
        "teacher_scoped": teacher_scoped,
        "staff": staff_id,
    }


@router.get("", operation_id="listDiaryEntries")
async def list_diary_entries(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    page: Page = 1,
    page_size: PageSize = 50,
    section_id: UUID | None = None,
    subject_id: UUID | None = None,
    date_from: date | None = None,
    date_to: date | None = None,
) -> DiaryPage:
    params = {
        **await _scope_params(db, access),
        "section": section_id,
        "subject": subject_id,
        "date_from": date_from,
        "date_to": date_to,
    }
    return await run_page(db, page_sql(_LIST_WHERE), params, page, page_size, DiaryOut, DiaryPage)


@router.get("/{entry_id}", operation_id="getDiaryEntry")
async def get_diary_entry(
    entry_id: UUID, db: CurrentTenantDB, access: Annotated[Access, guard(VIEW)]
) -> DiaryOut:
    row = (
        await db.session.execute(
            text(_SELECT + " WHERE d.id = :id AND " + _SCOPE_WHERE),
            {
                **await _scope_params(db, access),
                "id": entry_id,
                "today": await school_today(db),
            },
        )
    ).first()
    if row is None:
        raise not_found("diary entry")
    return DiaryOut(**row._asdict())


_CHANGED = "someone else changed this diary entry; reload the page"


async def _require_entry_unchanged(db: CurrentTenantDB, body: DiaryIn) -> None:
    """409 when the stored entry is not the one the page loaded.

    Serialised per slot with an advisory lock held to commit: a row lock
    alone cannot cover the create case (no row to lock yet), so two pages
    that both loaded an empty slot would race past the compare into the
    blind upsert. With the slot lock the second saver waits, then sees
    the first entry and gets 409. Callers run permission/scope and
    edit-window checks first, so a refusal here leaks nothing to a caller
    who may not write this slot.
    """
    await db.session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"),
        {"k": f"diary:{body.section_id}:{body.subject_id}:{body.entry_date}"},
    )
    row = (
        await db.session.execute(
            text(
                "SELECT homework, note, due_date FROM diary_entries"
                " WHERE section_id = :sec AND subject_id = :sub AND entry_date = :d"
                " FOR UPDATE"
            ),
            {"sec": body.section_id, "sub": body.subject_id, "d": body.entry_date},
        )
    ).first()
    if body.expected is None:
        if row is not None:  # page loaded an empty slot; someone wrote since
            raise HTTPException(status_code=409, detail=_CHANGED)
        return
    loaded = (body.expected.homework, body.expected.note, body.expected.due_date)
    if row is None or (row.homework, row.note, row.due_date) != loaded:
        raise HTTPException(status_code=409, detail=_CHANGED)


@router.put("", operation_id="upsertDiaryEntry", dependencies=[SHORT_LOCK_WAIT])
async def upsert_diary_entry(
    body: DiaryIn,
    db: CurrentTenantDB,
    access: Annotated[Access, Depends(require_diary_writer)],
) -> DiaryOut:
    """Create or edit the one entry for section + subject + entry_date.
    The loaded entry (`expected`) must still be the stored one, else 409
    and nothing is written (no push queued either)."""
    section = (
        await db.session.execute(
            text(
                "SELECT sec.class_id, sec.class_teacher_id, c.branch_id FROM sections sec"
                " JOIN classes c ON c.id = sec.class_id WHERE sec.id = :id"
            ),
            {"id": body.section_id},
        )
    ).first()
    if section is None:
        raise not_found("section")
    subject = (
        await db.session.execute(
            text("SELECT 1 FROM subjects WHERE id = :id"), {"id": body.subject_id}
        )
    ).first()
    if subject is None:
        raise not_found("subject")

    own = await load_own_staff(db.session, db.user_id) if db.user_id is not None else None
    office = access.has(MANAGE) and branch_in_scope(access, MANAGE, section.branch_id)
    teacher = False
    if (
        not office
        and branch_in_scope(access, WRITE, section.branch_id)
        and own is not None
        and own.active
    ):
        if section.class_teacher_id == own.staff_id:
            teacher = True
        else:
            assigned = (
                await db.session.execute(
                    text(
                        "SELECT 1 FROM teaching_assignments"
                        " WHERE section_id = :sec AND subject_id = :sub AND staff_id = :staff"
                    ),
                    {"sec": body.section_id, "sub": body.subject_id, "staff": own.staff_id},
                )
            ).first()
            teacher = assigned is not None
    if not (office or teacher):
        raise not_found("section")  # outside the caller's scope: no existence leak
    taught = (
        await db.session.execute(
            text("SELECT 1 FROM class_subjects WHERE class_id = :c AND subject_id = :s"),
            {"c": section.class_id, "s": body.subject_id},
        )
    ).first()
    if taught is None:
        raise HTTPException(status_code=422, detail="subject is not taught in this class")

    today = await school_today(db)
    if body.entry_date > today:
        raise HTTPException(status_code=422, detail="entry_date must not be in the future")
    if today > body.entry_date + timedelta(days=1):
        raise HTTPException(
            status_code=409, detail="diary entry is locked: editable on the day and the next day"
        )

    # After permission/scope/taught/future/edit-window checks, before any
    # write: a stale page refuses whole, so its old homework/note/due date
    # cannot put back over a colleague's same-day correction.
    await _require_entry_unchanged(db, body)

    entry_id = (
        await db.session.execute(
            text(
                "INSERT INTO diary_entries"
                " (section_id, subject_id, entry_date, homework, note, due_date, author_staff_id)"
                " VALUES (:sec, :sub, :d, :hw, :note, :due, :author)"
                " ON CONFLICT (tenant_id, section_id, subject_id, entry_date)"
                " DO UPDATE SET homework = EXCLUDED.homework, note = EXCLUDED.note,"
                "   due_date = EXCLUDED.due_date"
                " RETURNING id"
            ),
            {
                "sec": body.section_id,
                "sub": body.subject_id,
                "d": body.entry_date,
                "hw": body.homework,
                "note": body.note,
                "due": body.due_date,
                "author": own.staff_id if own is not None else None,
            },
        )
    ).scalar_one()
    # Same transaction: the section's parents ring once for this
    # entry_date, however many subjects/edits follow (notifications.py).
    await queue_diary_push(db.session, body.section_id, body.entry_date)
    row = (
        await db.session.execute(
            text(_SELECT + " WHERE d.id = :id"), {"id": entry_id, "today": today}
        )
    ).first()
    if row is None:  # unreachable: just written in this transaction
        raise not_found("diary entry")
    return DiaryOut(**row._asdict())
