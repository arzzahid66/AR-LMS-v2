"""Leave requests for staff: a staff member asks from their own login, the office decides
(flag `staff_leave`). Mirrors student leave (leave.py).

A request belongs to the person, not to a branch: whoever holds `staff.view` /
`staff.manage` in the branch the person is in now sees and decides it. Nobody decides their
own request. A decision never touches attendance: the staff sheet only shows it (staff.py).
Writes about one person take turns, and the database also refuses overlapping requests.
Reason and note are private: they are in these responses only, never in logs.
"""

from datetime import date, datetime, timedelta
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query
from pydantic import AfterValidator, BaseModel, Field, StringConstraints
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError

from app.core.flags import require_flag
from app.core.locks import SHORT_LOCK_WAIT
from app.core.parents import no_store
from app.core.rbac import (
    DENIED,
    Access,
    OwnStaff,
    guard,
    load_access,
    load_own_staff,
    not_found,
    require_staff,
)
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB
from app.modules.attendance.records import STAFF_LEAVE_FLAG, school_today
from app.modules.attendance.staff import MANAGE, VIEW

DAYS_BACK = 3
DAYS_AHEAD = 60
MAX_DAYS = 30
MAX_WAITING = 5  # per person
MAX_PER_DAY = 10  # new requests of one login


def _no_nul(value: str) -> str:
    if "\x00" in value:  # Postgres text cannot hold it
        raise ValueError("must not contain a NUL character")
    return value


Reason = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=3, max_length=500),
    AfterValidator(_no_nul),
]
Note = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=500),
    AfterValidator(_no_nul),
]
LeaveStatus = Literal["pending", "approved", "rejected", "withdrawn"]


class StaffLeaveAsk(BaseModel):
    from_date: date
    to_date: date
    reason: Reason


class MyStaffLeaveRequest(BaseModel):
    id: UUID
    from_date: date
    to_date: date
    days: int
    reason: str
    status: LeaveStatus
    note: str | None  # the school's reason for a rejection
    asked_at: datetime
    decided_at: datetime | None  # approved or rejected
    can_withdraw: bool


class MyStaffLeaveRequests(BaseModel):
    today: date
    can_request: bool  # an active staff record
    earliest: date | None  # the days that can be asked for; null when can_request is false
    latest: date | None
    max_days: int
    items: list[MyStaffLeaveRequest]  # newest first
    total: int
    page: int
    page_size: int


class StaffLeaveRequest(BaseModel):
    id: UUID
    staff_id: UUID
    employee_no: str
    name: str
    designation: str | None
    branch_id: UUID  # the person's branch now
    from_date: date
    to_date: date
    days: int
    reason: str
    status: LeaveStatus
    note: str | None
    asked_at: datetime
    decided_at: datetime | None
    version: int  # send it back with a decision
    own_request: bool  # the caller's own: they may not decide it
    can_decide: bool


class StaffLeaveRequests(BaseModel):
    today: date
    waiting: int  # requests that can still be decided, whatever the filter
    items: list[StaffLeaveRequest]  # waiting first (oldest first), then newest first
    total: int
    page: int
    page_size: int


class StaffLeaveDecision(BaseModel):
    decision: Literal["approved", "rejected"]
    note: Note | None = None  # required to reject; ignored when approving
    version: int = Field(ge=1, le=2**31 - 1)


Page = Annotated[int, Query(ge=1, le=10000)]
_OVERLAP = "these days overlap another waiting or approved request of yours"
_OVERLAP_OFFICE = "these days overlap another waiting or approved request for this person"
_CHANGED = "this request was changed by someone else; reload it"


async def _lock(db: CurrentTenantDB, key: str) -> None:
    """Held until the request's transaction ends."""
    await db.session.execute(
        text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"), {"k": key}
    )


async def _write(
    db: CurrentTenantDB, sql: str, params: dict[str, Any], overlap: str
) -> UUID | None:
    try:
        result = await db.session.execute(text(sql), params)
    except DBAPIError as exc:
        if getattr(exc.orig, "sqlstate", None) != "23P01":  # exclusion_violation
            raise
        raise HTTPException(status_code=409, detail=overlap) from None
    row_id: UUID | None = result.scalar_one_or_none()
    return row_id


def _days(first: date, last: date) -> int:
    return (last - first).days + 1


# ---- The staff member ----

my_router = APIRouter(
    prefix="/staff/my-leave-requests",
    tags=["attendance: staff leave"],
    dependencies=[Depends(no_store), Depends(require_flag(STAFF_LEAVE_FLAG))],
)

Mine = Annotated[OwnStaff, Depends(require_staff)]


def _window(own: OwnStaff, today: date) -> tuple[date, date] | None:
    """The days this person can ask for now, or None. No session bound: staff work
    between sessions too (staff.py)."""
    if not own.active:
        return None
    first = today - timedelta(days=DAYS_BACK)
    if own.joined_on is not None:
        first = max(first, own.joined_on)
    last = today + timedelta(days=DAYS_AHEAD)
    return (first, last) if first <= last else None


def _mine(r: Any, today: date, active: bool) -> MyStaffLeaveRequest:
    return MyStaffLeaveRequest(
        id=r.id,
        from_date=r.from_date,
        to_date=r.to_date,
        days=_days(r.from_date, r.to_date),
        reason=r.reason,
        status=r.status,
        note=r.note,
        asked_at=r.created_at,
        decided_at=r.updated_at if r.status in ("approved", "rejected") else None,
        can_withdraw=active
        and (r.status == "pending" or (r.status == "approved" and today <= r.from_date)),
    )


_MINE = (
    "SELECT id, from_date, to_date, reason, status, note, created_at, updated_at"
    " FROM staff_leave_requests WHERE staff_id = :s"
)


async def _still_mine(db: CurrentTenantDB, staff_id: UUID) -> OwnStaff:
    """The staff link again, after waiting for a lock: it may be gone or moved by now."""
    if db.user_id is None:  # unreachable: require_staff already authenticated the caller
        raise HTTPException(status_code=403, detail=DENIED)
    own = await load_own_staff(db.session, db.user_id)
    if own is None or own.staff_id != staff_id:
        raise HTTPException(status_code=403, detail=DENIED)
    return own


async def _my_request(
    db: CurrentTenantDB, own: OwnStaff, request_id: UUID
) -> MyStaffLeaveRequest | None:
    row = (
        await db.session.execute(
            text(_MINE + " AND id = :id"), {"s": own.staff_id, "id": request_id}
        )
    ).first()
    if row is None:
        return None
    return _mine(row, await school_today(db), own.active)


async def _written(
    db: CurrentTenantDB, own: OwnStaff, request_id: UUID | None
) -> MyStaffLeaveRequest:
    row = await _my_request(db, own, request_id) if request_id else None
    if row is None:  # unreachable: it was just written
        raise not_found("leave request")
    return row


@my_router.get("", operation_id="listMyStaffLeaveRequests")
async def list_my_staff_leave_requests(
    own: Mine,
    db: CurrentTenantDB,
    page: Page = 1,
    page_size: Annotated[int, Query(ge=1, le=50)] = 20,
) -> MyStaffLeaveRequests:
    today = await school_today(db)
    window = _window(own, today)
    total: int = (
        await db.session.execute(
            text("SELECT count(*) FROM staff_leave_requests WHERE staff_id = :s"),
            {"s": own.staff_id},
        )
    ).scalar_one()
    rows = await db.session.execute(
        text(_MINE + " ORDER BY created_at DESC, id DESC LIMIT :n OFFSET :o"),
        {"s": own.staff_id, "n": page_size, "o": (page - 1) * page_size},
    )
    return MyStaffLeaveRequests(
        today=today,
        can_request=window is not None,
        earliest=window[0] if window else None,
        latest=window[1] if window else None,
        max_days=MAX_DAYS,
        items=[_mine(r, today, own.active) for r in rows],
        total=total,
        page=page,
        page_size=page_size,
    )


@my_router.post(
    "",
    operation_id="createMyStaffLeaveRequest",
    status_code=201,
    dependencies=[SHORT_LOCK_WAIT],
    responses={
        409: {
            "model": ApiError,
            "description": "Overlaps a request, too many waiting, or not active staff",
        },
        429: {"model": ApiError, "description": "Daily limit of this login reached"},
    },
)
async def create_my_staff_leave_request(
    own: Mine, body: StaffLeaveAsk, db: CurrentTenantDB
) -> MyStaffLeaveRequest:
    # the person first, then the login: always this order, so no two requests can deadlock
    await _lock(db, f"staff-leave:{own.staff_id}")
    await _lock(db, f"staff-leave-by:{db.user_id}")
    own = await _still_mine(db, own.staff_id)
    today = await school_today(db)
    window = _window(own, today)
    if window is None:
        raise HTTPException(status_code=409, detail="leave cannot be asked for now")
    if body.to_date < body.from_date:
        raise HTTPException(status_code=422, detail="the last day is before the first day")
    if body.from_date < window[0] or body.to_date > window[1]:
        raise HTTPException(
            status_code=422,
            detail=f"choose days from {window[0].isoformat()} to {window[1].isoformat()}",
        )
    if _days(body.from_date, body.to_date) > MAX_DAYS:
        raise HTTPException(status_code=422, detail=f"at most {MAX_DAYS} days at a time")
    counts = (
        await db.session.execute(
            text(
                "SELECT"
                " (SELECT count(*) FROM staff_leave_requests"
                "   WHERE staff_id = :s AND status = 'pending') AS waiting,"
                " (SELECT count(*) FROM staff_leave_requests r, tenants t"
                "   WHERE r.created_by = :me AND r.created_at >="
                "   (now() AT TIME ZONE t.timezone)::date::timestamp AT TIME ZONE t.timezone"
                " ) AS today"
            ),
            {"s": own.staff_id, "me": db.user_id},
        )
    ).one()
    if counts.waiting >= MAX_WAITING:
        raise HTTPException(
            status_code=409, detail="too many requests are waiting for the school already"
        )
    if counts.today >= MAX_PER_DAY:
        raise HTTPException(status_code=429, detail="too many requests today; try tomorrow")
    request_id = await _write(
        db,
        "INSERT INTO staff_leave_requests (staff_id, from_date, to_date, reason)"
        " VALUES (:s, :f, :t, :r) RETURNING id",
        {"s": own.staff_id, "f": body.from_date, "t": body.to_date, "r": body.reason},
        _OVERLAP,
    )
    return await _written(db, own, request_id)


@my_router.post(
    "/{request_id}/withdraw",
    operation_id="withdrawMyStaffLeaveRequest",
    dependencies=[SHORT_LOCK_WAIT],
    responses={409: {"model": ApiError, "description": "Can no longer be withdrawn"}},
)
async def withdraw_my_staff_leave_request(
    own: Mine, request_id: UUID, db: CurrentTenantDB
) -> MyStaffLeaveRequest:
    """Safe to repeat."""
    await _lock(db, f"staff-leave:{own.staff_id}")
    own = await _still_mine(db, own.staff_id)
    found = await _my_request(db, own, request_id)
    if found is None:
        raise not_found("leave request")
    if found.status == "withdrawn":
        return found
    if not found.can_withdraw:
        raise HTTPException(status_code=409, detail="this request can no longer be withdrawn")
    await db.session.execute(
        text(
            "UPDATE staff_leave_requests SET status = 'withdrawn', note = NULL,"
            " version = version + 1 WHERE id = :id"
        ),
        {"id": request_id},
    )
    return await _written(db, own, request_id)


# ---- The office ----

router = APIRouter(
    prefix="/staff/leave-requests",
    tags=["attendance: staff leave"],
    dependencies=[Depends(no_store), Depends(require_flag(STAFF_LEAVE_FLAG))],
)

# The person's branch now decides whose request it is.
_FROM = " FROM staff_leave_requests r JOIN staff s ON s.id = r.staff_id"
_SCOPED = _FROM + " WHERE (CAST(:scope AS uuid[]) IS NULL OR s.branch_id = ANY(:scope))"
# Plain literals only, so that no value can ever be formatted into the SQL.
_ROW = (
    "SELECT r.id, r.staff_id, s.employee_no, s.name, s.designation, s.branch_id,"
    " r.from_date, r.to_date, r.reason, r.status, r.note, r.created_at, r.updated_at,"
    " r.version, r.created_by, s.user_id AS staff_user_id,"
    " s.status = 'active' AS live"
)
# `waiting` counts what can still be decided, whatever the filter.
_COUNTS = (
    "SELECT count(*) FILTER (WHERE CAST(:status AS text) IS NULL OR r.status = :status) AS total,"
    " count(*) FILTER (WHERE r.status = 'pending' AND s.status = 'active') AS waiting"
)
_PAGE = (
    " AND (CAST(:status AS text) IS NULL OR r.status = :status)"
    " ORDER BY r.status <> 'pending',"
    " CASE WHEN r.status = 'pending' THEN r.created_at END, r.created_at DESC, r.id"
    " LIMIT :n OFFSET :o"
)


def _own_request(r: Any, user_id: UUID) -> bool:
    return bool(r.staff_user_id == user_id or r.created_by == user_id)


def _undecidable(r: Any, today: date) -> str | None:
    if not r.live:
        return "the staff member is not active now"
    if r.status == "withdrawn":
        return "the staff member withdrew this request"
    if r.status != "pending" and r.to_date < today:
        return "the last day has passed, so the decision stays"
    return None


def _office_row(
    r: Any, today: date, access: Access, manage_scope: set[UUID] | None
) -> StaffLeaveRequest:
    own = _own_request(r, access.user_id)
    return StaffLeaveRequest(
        id=r.id,
        staff_id=r.staff_id,
        employee_no=r.employee_no,
        name=r.name,
        designation=r.designation,
        branch_id=r.branch_id,
        from_date=r.from_date,
        to_date=r.to_date,
        days=_days(r.from_date, r.to_date),
        reason=r.reason,
        status=r.status,
        note=r.note,
        asked_at=r.created_at,
        decided_at=r.updated_at if r.status in ("approved", "rejected") else None,
        version=r.version,
        own_request=own,
        can_decide=(manage_scope is None or r.branch_id in manage_scope)
        and not own
        and _undecidable(r, today) is None,
    )


@router.get("", operation_id="listStaffLeaveRequests")
async def list_staff_leave_requests(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    status: LeaveStatus | None = None,
    page: Page = 1,
    page_size: Annotated[int, Query(ge=1, le=200)] = 50,
) -> StaffLeaveRequests:
    """The office of each branch gets that branch's people; all-branches gets everyone."""
    today = await school_today(db)
    scope = access.allowed_branch_ids(VIEW)
    params: dict[str, Any] = {
        "scope": None if scope is None else sorted(scope),
        "status": status,
    }
    counts = (await db.session.execute(text(_COUNTS + _SCOPED), params)).one()
    found = await db.session.execute(
        text(_ROW + _SCOPED + _PAGE),
        {**params, "n": page_size, "o": (page - 1) * page_size},
    )
    manage_scope = access.allowed_branch_ids(MANAGE)
    return StaffLeaveRequests(
        today=today,
        waiting=counts.waiting,
        items=[_office_row(r, today, access, manage_scope) for r in found],
        total=counts.total,
        page=page,
        page_size=page_size,
    )


@router.put(
    "/{request_id}/decision",
    operation_id="decideStaffLeaveRequest",
    dependencies=[SHORT_LOCK_WAIT],
    responses={
        409: {
            "model": ApiError,
            "description": "Changed by someone else (reload), withdrawn, past, not active, or"
            " overlaps another request",
        }
    },
)
async def decide_staff_leave_request(
    request_id: UUID,
    body: StaffLeaveDecision,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> StaffLeaveRequest:
    """Approve or reject, or change that decision. Attendance marks are not touched."""
    if body.decision == "rejected" and body.note is None:
        raise HTTPException(status_code=422, detail="a rejection needs a note for the staff member")
    person = (
        await db.session.execute(
            text("SELECT staff_id FROM staff_leave_requests WHERE id = :id"),
            {"id": request_id},
        )
    ).scalar_one_or_none()
    if person is None:
        raise not_found("leave request")
    # Wait for the person's turn first: everything below is read as it is after the wait.
    await _lock(db, f"staff-leave:{person}")
    access = await load_access(db.session, access.user_id)
    if not access.has(MANAGE):
        raise HTTPException(status_code=403, detail=DENIED)
    today = await school_today(db)
    scope = access.allowed_branch_ids(MANAGE)
    params: dict[str, Any] = {
        "scope": None if scope is None else sorted(scope),
        "id": request_id,
    }
    row = (await db.session.execute(text(_ROW + _SCOPED + " AND r.id = :id"), params)).first()
    if row is None:
        raise not_found("leave request")
    if _own_request(row, access.user_id):
        raise HTTPException(status_code=403, detail="you cannot decide your own leave request")
    if row.version != body.version:
        raise HTTPException(status_code=409, detail=_CHANGED)
    if why := _undecidable(row, today):
        raise HTTPException(status_code=409, detail=why)
    done = await _write(
        db,
        "UPDATE staff_leave_requests SET status = :st, note = :note, version = version + 1"
        " WHERE id = :id AND version = :v RETURNING id",
        {
            "st": body.decision,
            "note": body.note if body.decision == "rejected" else None,
            "id": request_id,
            "v": body.version,
        },
        _OVERLAP_OFFICE,
    )
    if done is None:  # someone else got there between the read and the write
        raise HTTPException(status_code=409, detail=_CHANGED)
    # read back without the scope: the person may be moved at any moment, the decision is made
    updated = (await db.session.execute(text(_ROW + _FROM + " WHERE r.id = :id"), params)).one()
    return _office_row(updated, today, access, scope)
