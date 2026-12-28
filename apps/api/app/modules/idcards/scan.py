"""Gate scan: a card token (or typed manual code) marks attendance.

`idcards.scan`, branch-scoped: the scanner names their branch, and the card
must belong to it. Entry marks the student present today in their enrolled
section (source 'qr'; an absent/leave mark is corrected, a present/late/
half-day mark is kept) and queues the parent alert through the same
`attendance_alerts` table the sheet save uses — only when the
`attendance_alerts` + `parent_portal` flags are on, and its conflict rule
keeps one alert per child/day/parent. Staff entry marks staff attendance
present with check-in and late minutes from their shift. Exit only logs for
students and stamps staff check-out; it never overwrites a status. A repeat
scan in the same direction within two minutes answers `duplicate` and
changes nothing. Every scan of a known card is logged, accepted or not.

This module imports no other module (RULES R5.1): attendance is written to
the shared core tables with SQL, like the attendance module writes them.
There is no school start-time setting yet, so a student scan is 'P', never
'L' (staff late minutes still come from the shift).
"""

from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, HTTPException
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import text

from app.core.flags import enabled_flags
from app.core.parents import FLAG as PARENT_FLAG
from app.core.ratelimit import FixedWindowLimiter
from app.core.rbac import Access, branch_in_scope, guard, not_found
from app.core.schemas import ApiError
from app.core.tenancy import CurrentTenantDB
from app.modules.idcards.common import (
    DUPLICATE_WINDOW_SECONDS,
    ERRORS,
    SCAN,
    VIEW,
    Page,
    PageSize,
    PersonType,
    manual_code_hash,
    normalize_manual_code,
    parse_token,
    scope_ids,
    sha256_hex,
)

router = APIRouter(tags=["idcards"], responses=ERRORS)

ALERTS_FLAG = "attendance_alerts"
DEFAULT_UNDO_MINUTES = 5  # as attendance/alerts.py

Direction = Literal["entry", "exit"]
Result = Literal[
    "marked_present",
    "already_present",
    "exit_recorded",
    "duplicate",
    "revoked",
    "expired",
    "branch_mismatch",
    "inactive_person",
    "no_enrollment",
]


# Failed scans (invalid credential or a refused known card) are braked per
# tenant+login: invalid scans are unlogged, so without this a brute-force or
# log flood is invisible and unlimited. Successes are never counted, so a
# busy gate is unaffected; the key is hashed inside the limiter.
SCAN_FAILURES = FixedWindowLimiter(limit=20, window_seconds=300)
_FAILURE_RESULTS = frozenset(
    {"revoked", "expired", "branch_mismatch", "inactive_person", "no_enrollment"}
)


class ScanIn(BaseModel):
    token: str | None = Field(default=None, max_length=500)
    manual_code: str | None = Field(default=None, max_length=50)
    branch_id: UUID
    direction: Direction

    @model_validator(mode="after")
    def _exactly_one_credential(self) -> "ScanIn":
        if bool(self.token) == bool(self.manual_code):
            raise ValueError("give exactly one of token or manual_code")
        return self


class ScanOut(BaseModel):
    result: Result
    direction: Direction
    person_type: PersonType
    person_name: str
    person_no: str
    class_name: str | None
    section_name: str | None
    attendance_status: str | None  # today's status after the scan, if any
    scanned_at: datetime


class ScanLogItem(BaseModel):
    id: UUID
    card_id: UUID
    person_type: PersonType
    person_name: str
    person_no: str
    branch_id: UUID
    branch_name: str
    scanned_by_name: str | None
    direction: Direction
    method: Literal["qr", "manual"]
    result: Result
    scanned_at: datetime


class ScanLogPage(BaseModel):
    items: list[ScanLogItem]
    total: int
    page: int
    page_size: int


async def _log(
    db: CurrentTenantDB,
    card_id: UUID,
    branch_id: UUID,
    user_id: UUID,
    direction: str,
    method: str,
    result: str,
) -> datetime:
    scanned_at: datetime = (
        await db.session.execute(
            text(
                "INSERT INTO qr_scan_log (card_id, branch_id, scanned_by, direction,"
                " method, result) VALUES (:c, :b, :u, :d, :m, :r) RETURNING scanned_at"
            ),
            {"c": card_id, "b": branch_id, "u": user_id, "d": direction, "m": method, "r": result},
        )
    ).scalar_one()
    return scanned_at


async def _queue_parent_alert(db: CurrentTenantDB, day: date, enrollment_id: UUID) -> None:
    """The attendance module's queue insert, on the shared table: one row per
    child/day/parent, last status wins inside the undo window, same status
    again sends nothing. No-op unless both alert flags are on."""
    if not {ALERTS_FLAG, PARENT_FLAG} <= set(await enabled_flags(db.session)):
        return
    await db.session.execute(
        text(
            "WITH marks AS MATERIALIZED ("
            "  SELECT e.student_id, a.date, a.status FROM student_attendance a"
            "  JOIN enrollments e ON e.id = a.enrollment_id"
            "  WHERE a.date = :d AND a.enrollment_id = :eid)"
            " INSERT INTO attendance_alerts (student_id, date, user_id, status, due_at)"
            " SELECT DISTINCT m.student_id, m.date, u.id, m.status, now() + make_interval("
            "   mins => coalesce((SELECT undo_minutes FROM attendance_settings), :undo))"
            " FROM marks m"
            " JOIN student_guardians sg ON sg.student_id = m.student_id"
            " JOIN guardians g ON g.id = sg.guardian_id"
            " JOIN users u ON u.id = g.user_id AND u.status = 'active'"
            " WHERE m.status <> 'LV' OR EXISTS (SELECT 1 FROM attendance_alerts x"
            "   WHERE x.student_id = m.student_id AND x.date = m.date AND x.user_id = u.id)"
            " ORDER BY m.student_id, u.id"
            " ON CONFLICT (tenant_id, student_id, date, user_id) DO UPDATE SET"
            "   status = excluded.status, due_at = excluded.due_at, state = 'pending',"
            "   attempts = 0"
            " WHERE attendance_alerts.status <> excluded.status"
        ),
        {"d": day, "eid": enrollment_id, "undo": DEFAULT_UNDO_MINUTES},
    )


async def _student_scan(
    db: CurrentTenantDB, access: Access, card: object, body: ScanIn
) -> tuple[Result, str | None, str | None, str | None]:
    """(result, attendance_status, class_name, section_name)"""
    row = (
        await db.session.execute(
            text(
                "SELECT e.id AS enrollment_id, e.section_id, cls.name AS class_name,"
                " sec.name AS section_name, cls.branch_id,"
                " (now() AT TIME ZONE t.timezone)::date AS today,"
                " a.status AS current_status"
                " FROM students st CROSS JOIN tenants t"
                " LEFT JOIN academic_sessions s ON s.is_current"
                " LEFT JOIN enrollments e ON e.student_id = st.id AND e.session_id = s.id"
                "   AND e.status = 'enrolled'"
                " LEFT JOIN sections sec ON sec.id = e.section_id"
                " LEFT JOIN classes cls ON cls.id = sec.class_id"
                " LEFT JOIN student_attendance a ON a.enrollment_id = e.id"
                "   AND a.date = (now() AT TIME ZONE t.timezone)::date"
                " WHERE st.id = :pid"
            ),
            {"pid": card.student_id},  # type: ignore[attr-defined]
        )
    ).first()
    if row is None:  # the card's person row exists (FK)
        raise RuntimeError("card person vanished")
    if body.direction == "exit":
        return "exit_recorded", row.current_status, row.class_name, row.section_name
    if row.enrollment_id is None:
        return "no_enrollment", None, None, None
    if row.branch_id != body.branch_id:
        return "branch_mismatch", row.current_status, row.class_name, row.section_name
    if row.current_status in ("P", "L", "HD"):
        return "already_present", row.current_status, row.class_name, row.section_name
    # No mark yet, or absent/on-leave: the child is at the gate, mark present.
    # An existing mark keeps its section (RULES R7.5); only status/source move.
    await db.session.execute(
        text(
            "INSERT INTO student_attendance"
            " (enrollment_id, section_id, date, status, source, marked_by, marked_at)"
            " VALUES (:eid, :sec, :d, 'P', 'qr', :uid, now())"
            " ON CONFLICT (tenant_id, enrollment_id, date) DO UPDATE SET"
            "   status = 'P', source = 'qr', marked_by = excluded.marked_by,"
            "   marked_at = excluded.marked_at"
        ),
        {"eid": row.enrollment_id, "sec": row.section_id, "d": row.today, "uid": access.user_id},
    )
    await _queue_parent_alert(db, row.today, row.enrollment_id)
    return "marked_present", "P", row.class_name, row.section_name


async def _staff_scan(
    db: CurrentTenantDB, access: Access, card: object, body: ScanIn
) -> tuple[Result, str | None]:
    row = (
        await db.session.execute(
            text(
                "SELECT sf.branch_id AS staff_branch_id, sf.shift_start, sf.shift_end,"
                " (now() AT TIME ZONE t.timezone)::date AS today,"
                " (now() AT TIME ZONE t.timezone)::time AS now_time,"
                " a.status AS current_status, a.check_in, a.check_out"
                " FROM staff sf CROSS JOIN tenants t"
                " LEFT JOIN staff_attendance a ON a.staff_id = sf.id"
                "   AND a.date = (now() AT TIME ZONE t.timezone)::date"
                " WHERE sf.id = :pid"
            ),
            {"pid": card.staff_id},  # type: ignore[attr-defined]
        )
    ).first()
    if row is None:  # the card's person row exists (FK)
        raise RuntimeError("card person vanished")
    if row.staff_branch_id != body.branch_id:
        # Transferred since the card was issued: refuse with no attendance
        # or check-out write (the student enrollment branch is checked too).
        return "branch_mismatch", row.current_status
    if body.direction == "exit":
        if (
            row.current_status in ("P", "L", "HD")
            and (row.check_out is None or row.now_time > row.check_out)
            and (row.check_in is None or row.now_time >= row.check_in)
        ):
            await db.session.execute(
                text(
                    "UPDATE staff_attendance SET check_out = :t, version = version + 1"
                    " WHERE staff_id = :pid AND date = :d"
                ),
                {"t": row.now_time, "pid": card.staff_id, "d": row.today},  # type: ignore[attr-defined]
            )
        return "exit_recorded", row.current_status
    if row.current_status in ("P", "L", "HD"):
        return "already_present", row.current_status
    late = None
    if row.shift_start is not None:
        late = max(
            0,
            (row.now_time.hour * 60 + row.now_time.minute)
            - (row.shift_start.hour * 60 + row.shift_start.minute),
        )
    await db.session.execute(
        text(
            "INSERT INTO staff_attendance (staff_id, branch_id, date, status, check_in,"
            " shift_start, shift_end, late_minutes, source, version, marked_by, marked_at,"
            " self_marked)"
            " VALUES (:pid, :b, :d, 'P', :t, :ss, :se, :late, 'qr', 1, :uid, now(),"
            "   coalesce((SELECT user_id = :uid FROM staff WHERE id = :pid), false))"
            " ON CONFLICT (tenant_id, staff_id, date) DO UPDATE SET"
            # clear any stale check-out: it predates this check-in and would
            # trip check_out >= check_in
            "   status = 'P', check_in = excluded.check_in, check_out = NULL,"
            "   late_minutes = excluded.late_minutes,"
            "   source = 'qr', version = staff_attendance.version + 1,"
            "   marked_by = excluded.marked_by, marked_at = excluded.marked_at,"
            "   self_marked = excluded.self_marked OR staff_attendance.self_marked"
        ),
        {
            "pid": card.staff_id,  # type: ignore[attr-defined]
            "b": body.branch_id,
            "d": row.today,
            "t": row.now_time,
            "ss": row.shift_start,
            "se": row.shift_end,
            "late": late,
            "uid": access.user_id,
        },
    )
    return "marked_present", "P"


@router.post(
    "/scan",
    operation_id="idcardsScan",
    responses={429: {"model": ApiError, "description": "Too many failed scans; see Retry-After"}},
)
async def scan(
    body: ScanIn, db: CurrentTenantDB, access: Annotated[Access, guard(SCAN)]
) -> ScanOut:
    if not branch_in_scope(access, SCAN, body.branch_id):
        raise not_found("branch")
    limit_key = f"idcards-scan:{db.tenant_id}:{access.user_id}"
    if not SCAN_FAILURES.check(limit_key):
        raise HTTPException(
            status_code=429,
            detail="too many failed scans; wait a few minutes and try again",
            headers={"Retry-After": str(SCAN_FAILURES.retry_after(limit_key))},
        )
    method = "qr" if body.token else "manual"
    card_id: UUID | None = None
    token_hash: str | None = None
    code_hash: str | None = None
    if body.token:
        card_id = parse_token(body.token)
        if card_id is None:
            SCAN_FAILURES.record(limit_key)
            raise HTTPException(status_code=422, detail="invalid card")
        token_hash = sha256_hex(body.token.strip())
    else:
        code_hash = manual_code_hash(normalize_manual_code(body.manual_code or ""))
    # Lock the card row: parallel scans of one card queue up, so the duplicate
    # guard and the attendance write never race.
    card = (
        await db.session.execute(
            text(
                "SELECT c.id, c.person_type, c.student_id, c.staff_id, c.branch_id,"
                " c.status, c.expires_on,"
                " coalesce(trim(st.first_name || ' ' || coalesce(st.last_name, '')), sf.name)"
                "   AS person_name,"
                " coalesce(st.admission_no, sf.employee_no) AS person_no,"
                " coalesce(st.status, sf.status) = 'active' AS active,"
                " (now() AT TIME ZONE t.timezone)::date AS today"
                " FROM id_cards c CROSS JOIN tenants t"
                " LEFT JOIN students st ON st.id = c.student_id"
                " LEFT JOIN staff sf ON sf.id = c.staff_id"
                " WHERE (CAST(:cid AS uuid) IS NULL OR c.id = :cid)"
                " AND (CAST(:th AS text) IS NULL OR c.token_hash = :th)"
                " AND (CAST(:ch AS text) IS NULL OR c.manual_code_hash = :ch)"
                " FOR UPDATE OF c"
            ),
            {"cid": card_id, "th": token_hash, "ch": code_hash},
        )
    ).first()
    if card is None:  # unknown, tampered, regenerated away, or another school's
        SCAN_FAILURES.record(limit_key)
        raise HTTPException(status_code=422, detail="invalid card")

    async def finish(
        result: Result, status: str | None, class_name: str | None, section_name: str | None
    ) -> ScanOut:
        if result in _FAILURE_RESULTS:
            SCAN_FAILURES.record(limit_key)
        scanned_at = await _log(
            db, card.id, body.branch_id, access.user_id, body.direction, method, result
        )
        return ScanOut(
            result=result,
            direction=body.direction,
            person_type=card.person_type,
            person_name=card.person_name,
            person_no=card.person_no,
            class_name=class_name,
            section_name=section_name,
            attendance_status=status,
            scanned_at=scanned_at,
        )

    if card.status != "active":
        return await finish("revoked", None, None, None)
    if card.expires_on is not None and card.expires_on < card.today:
        return await finish("expired", None, None, None)
    if not card.active:
        return await finish("inactive_person", None, None, None)
    if card.branch_id != body.branch_id:
        return await finish("branch_mismatch", None, None, None)
    duplicate = (
        await db.session.execute(
            text(
                "SELECT 1 FROM qr_scan_log WHERE card_id = :c AND direction = :d"
                " AND result IN ('marked_present', 'already_present', 'exit_recorded')"
                " AND scanned_at > now() - make_interval(secs => :w) LIMIT 1"
            ),
            {"c": card.id, "d": body.direction, "w": DUPLICATE_WINDOW_SECONDS},
        )
    ).first()
    if duplicate:
        return await finish("duplicate", None, None, None)
    if card.person_type == "student":
        result, status, class_name, section_name = await _student_scan(db, access, card, body)
    else:
        result, status = await _staff_scan(db, access, card, body)
        class_name = section_name = None
    return await finish(result, status, class_name, section_name)


class IdcardPickerBranch(BaseModel):
    id: UUID
    name: str


class IdcardsPickers(BaseModel):
    branches: list[IdcardPickerBranch]


@router.get("/pickers", operation_id="idcardsPickers")
async def pickers(db: CurrentTenantDB, access: Annotated[Access, guard(SCAN)]) -> IdcardsPickers:
    """Branch choices for the gate screen, in scan scope only (payroll
    pickers precedent). A scan-only gate login holds neither branches.view
    nor idcards.view, so deriving branches from card/scan rows left an
    all/multi-branch gate role with no picker at all."""
    scope = scope_ids(access, SCAN)
    rows = (
        await db.session.execute(
            text(
                "SELECT id, name FROM branches WHERE is_active"
                " AND (CAST(:scope AS uuid[]) IS NULL OR id = ANY(:scope))"
                " ORDER BY is_main DESC, name, id"
            ),
            {"scope": scope},
        )
    ).all()
    return IdcardsPickers(branches=[IdcardPickerBranch.model_validate(r._asdict()) for r in rows])


@router.get("/scans", operation_id="idcardsListScans")
async def list_scans(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    branch_id: UUID | None = None,
    day: date | None = None,
    direction: Direction | None = None,
    result: Result | None = None,
    page: Page = 1,
    page_size: PageSize = 50,
) -> ScanLogPage:
    where = (
        " WHERE (CAST(:scope AS uuid[]) IS NULL OR l.branch_id = ANY(:scope))"
        " AND (CAST(:bid AS uuid) IS NULL OR l.branch_id = :bid)"
        " AND (CAST(:day AS date) IS NULL"
        "      OR (l.scanned_at AT TIME ZONE t.timezone)::date = :day)"
        " AND (CAST(:dir AS text) IS NULL OR l.direction = :dir)"
        " AND (CAST(:res AS text) IS NULL OR l.result = :res)"
    )
    from_ = (
        " FROM qr_scan_log l CROSS JOIN tenants t"
        " JOIN id_cards c ON c.id = l.card_id"
        " JOIN branches b ON b.id = l.branch_id"
        " LEFT JOIN students st ON st.id = c.student_id"
        " LEFT JOIN staff sf ON sf.id = c.staff_id"
        " LEFT JOIN staff scanner ON scanner.user_id = l.scanned_by"
    )
    params = {
        "scope": scope_ids(access, VIEW),
        "bid": branch_id,
        "day": day,
        "dir": direction,
        "res": result,
    }
    total = (await db.session.execute(text("SELECT count(*)" + from_ + where), params)).scalar_one()
    rows = await db.session.execute(
        text(
            "SELECT l.id, l.card_id, c.person_type,"
            " coalesce(trim(st.first_name || ' ' || coalesce(st.last_name, '')), sf.name)"
            "   AS person_name,"
            " coalesce(st.admission_no, sf.employee_no) AS person_no,"
            " l.branch_id, b.name AS branch_name, scanner.name AS scanned_by_name,"
            " l.direction, l.method, l.result, l.scanned_at"
            + from_
            + where
            + " ORDER BY l.scanned_at DESC, l.id DESC LIMIT :lim OFFSET :off"
        ),
        {**params, "lim": page_size, "off": (page - 1) * page_size},
    )
    return ScanLogPage(
        items=[ScanLogItem(**r._asdict()) for r in rows],
        total=total,
        page=page,
        page_size=page_size,
    )
