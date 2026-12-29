"""Shared chat rules: eligibility, office hours, sending, reading.

A parent may chat only about a linked child, only with that child's
current class teacher, the subject teachers of the child's current
section, and the office. Eligibility is recomputed from the live
enrollment / assignments / guardian link on every request; a thread
whose counterparty is no longer eligible stays readable by its two
parties (history) but `can_send` goes false and sending answers 404,
so a removed assignment or link ends the conversation at once.

Messages are text only in v1 (no attachments: no upload surface).
Outside office hours a message is still accepted, marked `quiet`, and
its push is delayed to the next opening; the response says so.
"""

from collections.abc import Awaitable, Callable
from dataclasses import dataclass
from datetime import UTC, datetime, time, timedelta
from typing import Annotated, Any, Literal
from uuid import UUID
from zoneinfo import ZoneInfo

from fastapi import HTTPException
from pydantic import AfterValidator, BaseModel, Field, StringConstraints
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncSession

from app.core.ratelimit import FixedWindowLimiter
from app.core.rbac import not_found
from app.core.tenancy import CurrentTenantDB

FLAG = "teacher_parent_chat"
VIEW = "chat.view"  # the teacher's own inbox, send included
MANAGE = "chat.manage"  # the office inbox + chat settings
MODERATE = "chat.moderate"  # every thread in branch scope, block, reports

MAX_BODY = 2000
# Per login, per school. In-process like the other limiters (best-effort
# brake; the immutable message rows are the record).
SEND_LIMITER = FixedWindowLimiter(limit=30, window_seconds=60)
# Reports: one open report per reporter + conversation (+ message) is
# deduped in file_report; this caps distinct reports so the moderation
# queue cannot be flooded (security S5).
REPORT_LIMITER = FixedWindowLimiter(limit=10, window_seconds=3600)

RESP: dict[int | str, dict[str, object]] = {
    403: {"description": "Permission denied, or module/feature off"},
    404: {"description": "Not found (also outside your scope / no longer eligible)"},
    409: {"description": "This conversation is blocked by the office"},
    429: {"description": "Too many messages or reports; wait and retry"},
}


def _no_nul(value: str) -> str:
    if "\x00" in value:  # Postgres text cannot hold it
        raise ValueError("must not contain a NUL character")
    return value


Body = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=MAX_BODY),
    AfterValidator(_no_nul),
]
Reason = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=1000),
    AfterValidator(_no_nul),
]
BlockReason = Annotated[
    str,
    StringConstraints(strip_whitespace=True, min_length=1, max_length=500),
    AfterValidator(_no_nul),
]


class ChatSendIn(BaseModel):
    body: Body


class ChatReportIn(BaseModel):
    message_id: UUID | None = None  # None = report the whole conversation
    reason: Reason


class ChatReadIn(BaseModel):
    up_to_seq: int | None = Field(default=None, ge=0)  # None = everything so far


class ChatMessageOut(BaseModel):
    id: UUID
    conversation_id: UUID
    seq: int
    sender_user_id: UUID
    sender_kind: Literal["parent", "teacher", "office"]
    sender_name: str
    body: str
    quiet: bool
    read_by_other: bool  # the other side's marker has passed this message
    seen_count: int = 0  # group: other participants whose marker passed it
    created_at: datetime


class ChatSendOut(BaseModel):
    message: ChatMessageOut
    quiet: bool  # outside office hours: accepted, push delayed
    next_open_at: datetime | None  # when the push goes out, if quiet


class ChatConversationOut(BaseModel):
    id: UUID
    # Direct threads anchor to one student/parent/branch; group rows
    # (conversation_kind='group') leave student/parent null.
    student_id: UUID | None
    student_name: str
    branch_id: UUID | None
    parent_user_id: UUID | None
    parent_name: str
    counterparty_type: Literal["teacher", "office", "group"]
    staff_id: UUID | None
    counterparty_name: str  # teacher name, "School office", or group title
    conversation_kind: Literal["direct", "group"] = "direct"
    group_kind: Literal["individual", "class_parents", "teachers", "custom"] | None = None
    title: str | None = None
    class_id: UUID | None = None
    section_id: UUID | None = None
    class_name: str | None = None
    section_name: str | None = None
    participant_count: int = 0
    my_kind: Literal["parent", "teacher", "office"] | None = None
    is_blocked: bool
    blocked_reason: str | None  # shown to the parties: why sending stopped
    can_send: bool  # live eligibility + not blocked, for this caller
    unread_count: int
    # Open reports on this thread; only filled for moderators (0 for the
    # parties, so a report against them is not disclosed by the count).
    open_report_count: int = 0
    last_message_body: str | None
    last_message_sender_kind: str | None
    last_message_at: datetime | None
    created_at: datetime


class ChatSettingsOut(BaseModel):
    quiet_enabled: bool
    office_days: list[int]  # ISO weekdays, 1 = Monday .. 7 = Sunday
    office_start: time
    office_end: time
    timezone: str  # tenants.timezone; read-only here
    quiet_now: bool
    next_open_at: datetime | None


@dataclass(frozen=True)
class Settings:
    quiet_enabled: bool
    office_days: tuple[int, ...]
    office_start: time
    office_end: time
    timezone: str


DEFAULT_SETTINGS = Settings(True, (1, 2, 3, 4, 5, 6), time(8, 0), time(16, 0), "Asia/Karachi")


async def load_settings(
    conn: AsyncConnection | AsyncSession,
) -> tuple[Settings, datetime]:
    """The school's office hours (defaults when never set) and its local now."""
    row = (
        await conn.execute(
            text(
                "SELECT t.timezone, (now() AT TIME ZONE t.timezone) AS local_now,"
                " s.quiet_enabled, s.office_days, s.office_start, s.office_end"
                " FROM tenants t LEFT JOIN chat_settings s ON s.tenant_id = t.id"
            )
        )
    ).one()
    if row.quiet_enabled is None:
        settings = Settings(
            DEFAULT_SETTINGS.quiet_enabled,
            DEFAULT_SETTINGS.office_days,
            DEFAULT_SETTINGS.office_start,
            DEFAULT_SETTINGS.office_end,
            row.timezone,
        )
    else:
        settings = Settings(
            row.quiet_enabled,
            tuple(int(d) for d in row.office_days.split(",")),
            row.office_start,
            row.office_end,
            row.timezone,
        )
    return settings, row.local_now


def is_quiet(settings: Settings, local_now: datetime) -> bool:
    if not settings.quiet_enabled:
        return False
    if local_now.isoweekday() not in settings.office_days:
        return True
    return not (settings.office_start <= local_now.time() < settings.office_end)


def next_open(settings: Settings, local_now: datetime) -> datetime | None:
    """The next office opening after a quiet moment, as an aware UTC time."""
    if not is_quiet(settings, local_now):
        return None
    day = local_now.date()
    for offset in range(8):
        candidate_day = day + timedelta(days=offset)
        if candidate_day.isoweekday() not in settings.office_days:
            continue
        opening = datetime.combine(candidate_day, settings.office_start)
        if opening > local_now:
            return opening.replace(tzinfo=ZoneInfo(settings.timezone)).astimezone(UTC)
    return None  # unreachable: office_days is never empty (API-validated)


def settings_out(settings: Settings, local_now: datetime) -> ChatSettingsOut:
    return ChatSettingsOut(
        quiet_enabled=settings.quiet_enabled,
        office_days=list(settings.office_days),
        office_start=settings.office_start,
        office_end=settings.office_end,
        timezone=settings.timezone,
        quiet_now=is_quiet(settings, local_now),
        next_open_at=next_open(settings, local_now),
    )


# ---- Who a parent may talk to about one child (live, every request) ----

_PLACE = (
    "SELECT s.id AS student_id, c.branch_id, sec.id AS section_id,"
    " sec.name AS section_name, sec.class_teacher_id, c.id AS class_id,"
    " c.name AS class_name"
    " FROM students s"
    " JOIN enrollments e ON e.student_id = s.id AND e.status = 'enrolled'"
    " JOIN academic_sessions ses ON ses.id = e.session_id AND ses.is_current"
    " JOIN sections sec ON sec.id = e.section_id"
    " JOIN classes c ON c.id = sec.class_id"
    " WHERE s.id = :student AND s.status = 'active'"
)

# A login holds a chat permission at a branch: an all-branches grant, a
# grant for that branch, or the system admin role (which holds everything).
# Written out in each query below: no formatted SQL in this codebase.


async def child_place(session: AsyncSession, student_id: UUID) -> Any | None:
    """The child's current class/section/branch, or None when the child is
    inactive or not enrolled in the current session."""
    return (await session.execute(text(_PLACE), {"student": student_id})).first()


async def eligible_teachers(session: AsyncSession, place: Any) -> list[Any]:
    """Class teacher + subject teachers of the child's section who can
    actually receive chat: staff active, login active, chat.view held."""
    rows = (
        await session.execute(
            text(
                "SELECT st.id AS staff_id, st.name, st.user_id,"
                " (st.id = CAST(:class_teacher AS uuid)) AS is_class_teacher,"
                " coalesce(array_agg(DISTINCT sub.name) FILTER (WHERE sub.name IS NOT NULL),"
                "   '{}') AS subjects"
                " FROM staff st"
                " JOIN users u ON u.id = st.user_id AND u.status = 'active'"
                " LEFT JOIN teaching_assignments ta"
                "   ON ta.staff_id = st.id AND ta.section_id = :section"
                " LEFT JOIN subjects sub ON sub.id = ta.subject_id"
                " WHERE st.status = 'active'"
                "   AND (st.id = CAST(:class_teacher AS uuid) OR ta.id IS NOT NULL)"
                "   AND EXISTS (SELECT 1 FROM user_roles ur"
                "     JOIN roles r ON r.id = ur.role_id"
                "     LEFT JOIN role_permissions rp ON rp.role_id = r.id"
                "       AND rp.permission_key = :perm"
                "     WHERE ur.user_id = st.user_id"
                "       AND (ur.branch_id IS NULL OR ur.branch_id = :branch)"
                "       AND (rp.permission_key IS NOT NULL"
                "         OR (r.is_system AND r.key = 'admin')))"
                " GROUP BY st.id, st.name, st.user_id"
                " ORDER BY is_class_teacher DESC, st.name, st.id"
            ),
            {
                "class_teacher": place.class_teacher_id,
                "section": place.section_id,
                "branch": place.branch_id,
                "perm": VIEW,
            },
        )
    ).all()
    return list(rows)


async def office_holders(session: AsyncSession, branch_id: UUID) -> list[UUID]:
    """Active logins that can work the office inbox at this branch."""
    rows = (
        await session.execute(
            text(
                "SELECT u.id FROM users u WHERE u.status = 'active'"
                " AND EXISTS (SELECT 1 FROM user_roles ur"
                "   JOIN roles r ON r.id = ur.role_id"
                "   LEFT JOIN role_permissions rp ON rp.role_id = r.id"
                "     AND rp.permission_key = :perm"
                "   WHERE ur.user_id = u.id"
                "     AND (ur.branch_id IS NULL OR ur.branch_id = :branch)"
                "     AND (rp.permission_key IS NOT NULL"
                "       OR (r.is_system AND r.key = 'admin')))"
                " ORDER BY u.id LIMIT 20"
            ),
            {"branch": branch_id, "perm": MANAGE},
        )
    ).scalars()
    return list(rows)


async def guardian_linked(session: AsyncSession, student_id: UUID, user_id: UUID) -> bool:
    row = (
        await session.execute(
            text(
                "SELECT 1 FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id"
                " WHERE sg.student_id = :s AND g.user_id = :u LIMIT 1"
            ),
            {"s": student_id, "u": user_id},
        )
    ).first()
    return row is not None


async def teacher_can_receive(session: AsyncSession, student_id: UUID, staff_id: UUID) -> bool:
    """Live check: this staff member currently teaches this child's section
    (class or subject) and can receive chat."""
    place = await child_place(session, student_id)
    if place is None:
        return False
    return any(t.staff_id == staff_id for t in await eligible_teachers(session, place))


# ---- Conversations ----

_CONV_QUERY = (
    "SELECT c.id, c.student_id, c.branch_id, c.parent_user_id, c.counterparty_type,"
    " c.staff_id, c.is_blocked, c.blocked_reason, c.last_message_at, c.created_at,"
    " c.conversation_kind, c.group_kind, c.title, c.class_id, c.section_id,"
    " cl.name AS class_name, sec.name AS section_name,"
    " coalesce(btrim(s.first_name || ' ' || coalesce(s.last_name, '')), '')"
    "   AS student_name,"
    " coalesce((SELECT btrim(g.first_name || ' ' || coalesce(g.last_name, ''))"
    "   FROM student_guardians sg JOIN guardians g ON g.id = sg.guardian_id"
    "   WHERE sg.student_id = c.student_id AND g.user_id = c.parent_user_id"
    "   ORDER BY sg.is_primary DESC LIMIT 1), c.title, 'Parent') AS parent_name,"
    " coalesce(st.name, c.title, 'School office') AS counterparty_name,"
    " st.user_id AS staff_user_id,"
    " (SELECT count(*) FROM chat_participants pp"
    "   WHERE pp.conversation_id = c.id AND pp.is_active) AS participant_count,"
    " (SELECT pp.participant_kind FROM chat_participants pp"
    "   WHERE pp.conversation_id = c.id AND pp.user_id = :viewer AND pp.is_active"
    "   LIMIT 1) AS my_kind,"
    " lm.body AS last_message_body, lm.sender_kind AS last_message_sender_kind,"
    " (SELECT count(*) FROM chat_messages m WHERE m.conversation_id = c.id"
    "   AND m.seq > coalesce(rd.last_read_seq, 0)"
    "   AND (CASE WHEN c.conversation_kind = 'group'"
    "        THEN m.sender_user_id <> :viewer"
    "        WHEN CAST(:side AS text) = 'parent'"
    "        THEN m.sender_kind <> 'parent' ELSE m.sender_kind = 'parent' END)"
    " ) AS unread_count,"
    # "Seen" is party-only (security S3): for the parent, only the teacher
    # login (teacher thread) or a current chat.manage holder at the
    # conversation branch (office thread) counts; a moderator opening the
    # thread never fakes the receipt. For staff, only the parent counts.
    # In a group, any other active participant's marker counts.
    " coalesce((SELECT max(r2.last_read_seq) FROM chat_reads r2"
    "   WHERE r2.conversation_id = c.id"
    "   AND (CASE WHEN c.conversation_kind = 'group'"
    "        THEN r2.user_id <> :viewer AND EXISTS (SELECT 1 FROM chat_participants pp"
    "          WHERE pp.conversation_id = c.id AND pp.user_id = r2.user_id"
    "            AND pp.is_active)"
    "        WHEN CAST(:side AS text) <> 'parent'"
    "        THEN r2.user_id = c.parent_user_id"
    "        WHEN c.counterparty_type = 'teacher'"
    "        THEN r2.user_id = st.user_id"
    "        ELSE EXISTS (SELECT 1 FROM user_roles ur"
    "          JOIN roles r ON r.id = ur.role_id"
    "          LEFT JOIN role_permissions rp ON rp.role_id = r.id"
    "            AND rp.permission_key = 'chat.manage'"
    "          WHERE ur.user_id = r2.user_id"
    "            AND (ur.branch_id IS NULL OR ur.branch_id = c.branch_id)"
    "            AND (rp.permission_key IS NOT NULL"
    "              OR (r.is_system AND r.key = 'admin'))) END)"
    " ), 0) AS other_read_seq,"
    " (SELECT count(*) FROM chat_reports rep WHERE rep.conversation_id = c.id"
    "   AND rep.status = 'open') AS open_report_count"
    " FROM chat_conversations c"
    " LEFT JOIN students s ON s.id = c.student_id"
    " LEFT JOIN staff st ON st.id = c.staff_id"
    " LEFT JOIN classes cl ON cl.id = c.class_id"
    " LEFT JOIN sections sec ON sec.id = c.section_id"
    " LEFT JOIN chat_reads rd ON rd.conversation_id = c.id AND rd.user_id = :viewer"
    " LEFT JOIN LATERAL (SELECT body, sender_kind FROM chat_messages"
    "   WHERE conversation_id = c.id ORDER BY seq DESC LIMIT 1) lm ON true"
    " WHERE (CAST(:cid AS uuid) IS NULL OR c.id = :cid)"
    " AND (CAST(:student AS uuid) IS NULL OR c.student_id = :student)"
    " AND (CAST(:parent AS uuid) IS NULL OR c.parent_user_id = :parent)"
    " AND (CAST(:kind AS text) IS NULL OR c.counterparty_type = :kind"
    "   OR (CAST(:kind AS text) = 'office' AND c.conversation_kind = 'group'"
    "     AND CAST(:office AS boolean)))"
    " AND (NOT CAST(:groups_only AS boolean) OR c.conversation_kind = 'group')"
    " AND (NOT CAST(:blocked_only AS boolean) OR c.is_blocked)"
    " AND (NOT CAST(:unread_only AS boolean) OR EXISTS ("
    "   SELECT 1 FROM chat_messages um WHERE um.conversation_id = c.id"
    "   AND um.seq > coalesce(rd.last_read_seq, 0)"
    "   AND (CASE WHEN c.conversation_kind = 'group'"
    "        THEN um.sender_user_id <> :viewer"
    "        WHEN CAST(:side AS text) = 'parent'"
    "        THEN um.sender_kind <> 'parent' ELSE um.sender_kind = 'parent' END)))"
    " AND (CAST(:any_scope AS boolean)"
    "   OR (CAST(:participant AS boolean) AND c.conversation_kind = 'group'"
    "     AND EXISTS (SELECT 1 FROM chat_participants pp"
    "       WHERE pp.conversation_id = c.id AND pp.user_id = :viewer AND pp.is_active))"
    "   OR (CAST(:own_staff AS uuid) IS NOT NULL AND c.staff_id = :own_staff)"
    "   OR (CAST(:office AS boolean) AND c.counterparty_type = 'office'"
    "     AND (CAST(:office_all AS boolean) OR c.branch_id = ANY(:office_branches)))"
    # Office (chat.manage) works every group in branch scope, participant
    # or not: the safety line is that the office can read these threads.
    "   OR (CAST(:office AS boolean) AND c.conversation_kind = 'group'"
    "     AND (CAST(:office_all AS boolean) OR c.branch_id IS NULL"
    "       OR c.branch_id = ANY(:office_branches)))"
    "   OR (CAST(:moderate AS boolean)"
    "     AND (CAST(:mod_all AS boolean) OR c.branch_id IS NULL"
    "       OR c.branch_id = ANY(:mod_branches))))"
    " ORDER BY c.last_message_at DESC NULLS LAST, c.created_at DESC, c.id"
    " LIMIT :limit OFFSET :offset"
)


@dataclass(frozen=True)
class Scope:
    """Which conversations a caller may see. `any_scope` is the parent's
    own threads (already narrowed by student + parent login)."""

    any_scope: bool = False
    participant: bool = False  # groups where the viewer is an active participant
    own_staff_id: UUID | None = None
    office_branches: frozenset[UUID] | None = None  # None = no office inbox
    moderate_branches: frozenset[UUID] | None = None  # None = not a moderator


def _scope_params(scope: Scope) -> dict[str, Any]:
    return {
        "any_scope": scope.any_scope,
        "participant": scope.participant,
        "own_staff": scope.own_staff_id,
        "office": scope.office_branches is not None,
        "office_all": scope.office_branches is not None and len(scope.office_branches) == 0,
        "office_branches": sorted(scope.office_branches or []),
        "moderate": scope.moderate_branches is not None,
        "mod_all": scope.moderate_branches is not None and len(scope.moderate_branches) == 0,
        "mod_branches": sorted(scope.moderate_branches or []),
    }


async def fetch_conversations(
    session: AsyncSession,
    scope: Scope,
    *,
    viewer_id: UUID,
    side: Literal["parent", "staff"],
    conversation_id: UUID | None = None,
    student_id: UUID | None = None,
    parent_user_id: UUID | None = None,
    kind: Literal["teacher", "office", "group"] | None = None,
    groups_only: bool = False,
    unread_only: bool = False,
    blocked_only: bool = False,
    limit: int = 100,
    offset: int = 0,
) -> list[Any]:
    rows = (
        await session.execute(
            text(_CONV_QUERY),
            {
                **_scope_params(scope),
                "viewer": viewer_id,
                "side": side,
                "cid": conversation_id,
                "student": student_id,
                "parent": parent_user_id,
                "kind": kind,
                "groups_only": groups_only,
                "unread_only": unread_only,
                "blocked_only": blocked_only,
                "limit": limit,
                "offset": offset,
            },
        )
    ).all()
    return list(rows)


async def fetch_conversation(
    session: AsyncSession,
    scope: Scope,
    conversation_id: UUID,
    *,
    viewer_id: UUID,
    side: Literal["parent", "staff"],
) -> Any | None:
    rows = await fetch_conversations(
        session, scope, viewer_id=viewer_id, side=side, conversation_id=conversation_id, limit=1
    )
    return rows[0] if rows else None


def conversation_out(
    row: Any, *, can_send: bool, open_report_count: int = 0
) -> ChatConversationOut:
    return ChatConversationOut(
        id=row.id,
        student_id=row.student_id,
        student_name=row.student_name,
        branch_id=row.branch_id,
        parent_user_id=row.parent_user_id,
        parent_name=row.parent_name,
        counterparty_type=row.counterparty_type,
        staff_id=row.staff_id,
        counterparty_name=row.counterparty_name,
        conversation_kind=row.conversation_kind,
        group_kind=row.group_kind,
        title=row.title,
        class_id=row.class_id,
        section_id=row.section_id,
        class_name=row.class_name,
        section_name=row.section_name,
        participant_count=row.participant_count,
        my_kind=row.my_kind,
        is_blocked=row.is_blocked,
        blocked_reason=row.blocked_reason,
        can_send=can_send and not row.is_blocked,
        unread_count=row.unread_count,
        open_report_count=open_report_count,
        last_message_body=row.last_message_body,
        last_message_sender_kind=row.last_message_sender_kind,
        last_message_at=row.last_message_at,
        created_at=row.created_at,
    )


async def get_or_create_conversation(
    session: AsyncSession,
    *,
    student_id: UUID,
    branch_id: UUID,
    parent_user_id: UUID,
    counterparty_type: Literal["teacher", "office"],
    staff_id: UUID | None,
) -> tuple[UUID, bool]:
    """The one thread for this parent + child + counterparty at the
    child's current branch (created flag). After a branch transfer the
    old-branch thread stays as read-only history and a new thread opens
    at the new branch (security S1)."""
    params = {
        "student": student_id,
        "branch": branch_id,
        "parent": parent_user_id,
        "kind": counterparty_type,
        "staff": staff_id,
    }
    existing = (
        await session.execute(
            text(
                "SELECT id FROM chat_conversations WHERE student_id = :student"
                " AND branch_id = :branch"
                " AND parent_user_id = :parent AND counterparty_type = :kind"
                " AND staff_id IS NOT DISTINCT FROM CAST(:staff AS uuid)"
            ),
            params,
        )
    ).scalar_one_or_none()
    if existing is not None:
        return existing, False
    created = (
        await session.execute(
            text(
                "INSERT INTO chat_conversations"
                " (student_id, branch_id, parent_user_id, counterparty_type, staff_id)"
                " VALUES (:student, :branch, :parent, :kind, :staff)"
                " ON CONFLICT DO NOTHING RETURNING id"
            ),
            params,
        )
    ).scalar_one_or_none()
    if created is not None:
        return created, True
    # A parallel request created it first (partial unique index).
    existing = (
        await session.execute(
            text(
                "SELECT id FROM chat_conversations WHERE student_id = :student"
                " AND branch_id = :branch"
                " AND parent_user_id = :parent AND counterparty_type = :kind"
                " AND staff_id IS NOT DISTINCT FROM CAST(:staff AS uuid)"
            ),
            params,
        )
    ).scalar_one()
    return existing, False


async def list_messages(
    session: AsyncSession,
    conversation: Any,
    *,
    before_seq: int | None,
    limit: int,
    after_seq: int | None = None,
) -> list[ChatMessageOut]:
    """Newest page before `before_seq`, or (polling) everything after
    `after_seq` oldest-first, capped at `limit`."""
    rows = (
        await session.execute(
            text(
                "SELECT m.id, m.conversation_id, m.seq, m.sender_user_id, m.sender_kind,"
                " m.body, m.quiet, m.created_at,"
                " coalesce((SELECT pp.display_name FROM chat_participants pp"
                "   WHERE pp.conversation_id = m.conversation_id"
                "     AND pp.user_id = m.sender_user_id LIMIT 1),"
                "   CASE m.sender_kind WHEN 'parent' THEN :parent_name"
                "     WHEN 'teacher' THEN :teacher_name ELSE 'School office' END)"
                "   AS sender_name,"
                " (SELECT count(*) FROM chat_participants pp"
                "   JOIN chat_reads r2 ON r2.conversation_id = pp.conversation_id"
                "     AND r2.user_id = pp.user_id"
                "   WHERE pp.conversation_id = m.conversation_id AND pp.is_active"
                "     AND pp.user_id <> m.sender_user_id"
                "     AND r2.last_read_seq >= m.seq) AS seen_count"
                " FROM chat_messages m WHERE m.conversation_id = :cid"
                " AND (CAST(:before AS int) IS NULL OR m.seq < :before)"
                " AND (CAST(:after AS int) IS NULL OR m.seq > :after)"
                " ORDER BY CASE WHEN CAST(:after AS int) IS NULL"
                "   THEN m.seq END DESC, m.seq ASC LIMIT :limit"
            ),
            {
                "cid": conversation.id,
                "before": before_seq,
                "after": after_seq,
                "limit": limit,
                "parent_name": conversation.parent_name,
                "teacher_name": conversation.counterparty_name,
            },
        )
    ).all()
    out = [
        ChatMessageOut(
            id=r.id,
            conversation_id=r.conversation_id,
            seq=r.seq,
            sender_user_id=r.sender_user_id,
            sender_kind=r.sender_kind,
            sender_name=r.sender_name,
            body=r.body,
            quiet=r.quiet,
            read_by_other=r.seq <= conversation.other_read_seq or r.seen_count > 0,
            seen_count=r.seen_count,
            created_at=r.created_at,
        )
        for r in rows
    ]
    if after_seq is None:
        out.reverse()  # oldest first for reading; paging walks backwards
    return out


async def mark_read(
    session: AsyncSession, conversation_id: UUID, user_id: UUID, up_to_seq: int | None
) -> int:
    """Advance the caller's marker (never backwards). Returns the marker."""
    row = (
        await session.execute(
            text(
                "INSERT INTO chat_reads (conversation_id, user_id, last_read_seq)"
                " SELECT :cid, :uid, least(coalesce(CAST(:up_to AS int),"
                "   (SELECT coalesce(max(seq), 0) FROM chat_messages"
                "     WHERE conversation_id = :cid)),"
                "   (SELECT coalesce(max(seq), 0) FROM chat_messages"
                "     WHERE conversation_id = :cid))"
                " ON CONFLICT (tenant_id, conversation_id, user_id) DO UPDATE SET"
                "   last_read_seq = greatest(chat_reads.last_read_seq, excluded.last_read_seq)"
                " RETURNING last_read_seq"
            ),
            {"cid": conversation_id, "uid": user_id, "up_to": up_to_seq},
        )
    ).scalar_one()
    return int(row)


async def file_report(
    session: AsyncSession,
    *,
    tenant_id: UUID,
    conversation_id: UUID,
    reported_by: UUID,
    body: ChatReportIn,
) -> UUID:
    """File a report, deduped: one open report per reporter + conversation
    (+ message) — a repeat returns the existing report instead of flooding
    the moderation queue. Distinct reports are rate-limited (security S5)."""
    if body.message_id is not None:
        found = (
            await session.execute(
                text("SELECT 1 FROM chat_messages WHERE id = :mid AND conversation_id = :cid"),
                {"mid": body.message_id, "cid": conversation_id},
            )
        ).first()
        if found is None:
            raise not_found("message")
    params = {"cid": conversation_id, "mid": body.message_id, "by": reported_by}
    existing: UUID | None = (
        await session.execute(
            text(
                "SELECT id FROM chat_reports WHERE conversation_id = :cid"
                " AND reported_by = :by AND status = 'open'"
                " AND message_id IS NOT DISTINCT FROM CAST(:mid AS uuid)"
            ),
            params,
        )
    ).scalar_one_or_none()
    if existing is not None:
        return existing
    key = f"{tenant_id}:{reported_by}"
    if not REPORT_LIMITER.allow(key):
        raise HTTPException(
            status_code=429,
            detail="too many reports; please wait and retry",
            headers={"Retry-After": str(REPORT_LIMITER.retry_after(key))},
        )
    report_id: UUID | None = (
        await session.execute(
            text(
                "INSERT INTO chat_reports (conversation_id, message_id, reported_by, reason)"
                " VALUES (:cid, :mid, :by, :reason) ON CONFLICT DO NOTHING RETURNING id"
            ),
            {**params, "reason": body.reason},
        )
    ).scalar_one_or_none()
    if report_id is not None:
        return report_id
    # A parallel request filed the same open report first (partial unique index).
    raced: UUID = (
        await session.execute(
            text(
                "SELECT id FROM chat_reports WHERE conversation_id = :cid"
                " AND reported_by = :by AND status = 'open'"
                " AND message_id IS NOT DISTINCT FROM CAST(:mid AS uuid)"
            ),
            params,
        )
    ).scalar_one()
    return raced


async def send_message(
    db: CurrentTenantDB,
    conversation: Any,
    *,
    sender_kind: Literal["parent", "teacher", "office"],
    sender_name: str,
    body: str,
    recheck: Callable[[], Awaitable[bool]],
) -> ChatSendOut:
    """Append one message. `recheck` re-runs live eligibility under the
    conversation lock, so an assignment/link removed mid-request still
    stops the send (404). Blocked answers 409."""
    if db.user_id is None:  # unreachable: CurrentTenantDB authenticates
        raise HTTPException(status_code=401, detail="not authenticated")
    key = f"{db.tenant_id}:{db.user_id}"
    if not SEND_LIMITER.allow(key):
        raise HTTPException(
            status_code=429,
            detail="too many messages; please wait a minute",
            headers={"Retry-After": str(SEND_LIMITER.retry_after(key))},
        )
    session = db.session
    locked = (
        await session.execute(
            text("SELECT is_blocked FROM chat_conversations WHERE id = :cid FOR UPDATE"),
            {"cid": conversation.id},
        )
    ).first()
    if locked is None:
        raise not_found("conversation")
    if locked.is_blocked:
        raise HTTPException(status_code=409, detail="this conversation is blocked by the office")
    if not await recheck():
        raise not_found("conversation")
    settings, local_now = await load_settings(session)
    # Office-hours quiet never applies to the office itself: the office
    # may start/reply at any time and recipients are alerted at once.
    quiet = sender_kind != "office" and is_quiet(settings, local_now)
    opens = next_open(settings, local_now) if quiet else None
    row = (
        await session.execute(
            text(
                "INSERT INTO chat_messages"
                " (conversation_id, seq, sender_user_id, sender_kind, body, quiet)"
                " SELECT :cid, coalesce(max(seq), 0) + 1, :sender, :kind, :body, :quiet"
                " FROM chat_messages WHERE conversation_id = :cid"
                " RETURNING id, seq, created_at"
            ),
            {
                "cid": conversation.id,
                "sender": db.user_id,
                "kind": sender_kind,
                "body": body,
                "quiet": quiet,
            },
        )
    ).one()
    await session.execute(
        text("UPDATE chat_conversations SET last_message_at = now() WHERE id = :cid"),
        {"cid": conversation.id},
    )
    # The sender has read their own message; their unread stays about replies.
    await mark_read(session, conversation.id, db.user_id, row.seq)
    due_at = opens if quiet and opens is not None else datetime.now(UTC)
    await _enqueue_push(
        session,
        conversation=conversation,
        message_id=row.id,
        sender_kind=sender_kind,
        sender_user_id=db.user_id,
        due_at=due_at,
    )
    return ChatSendOut(
        message=ChatMessageOut(
            id=row.id,
            conversation_id=conversation.id,
            seq=row.seq,
            sender_user_id=db.user_id,
            sender_kind=sender_kind,
            sender_name=sender_name,
            body=body,
            quiet=quiet,
            read_by_other=False,
            created_at=row.created_at,
        ),
        quiet=quiet,
        next_open_at=opens if quiet else None,
    )


async def _enqueue_push(
    session: AsyncSession,
    *,
    conversation: Any,
    message_id: UUID,
    sender_kind: Literal["parent", "teacher", "office"],
    sender_user_id: UUID,
    due_at: datetime,
) -> None:
    """Queue one generic push per recipient login (attendance-alerts queue
    pattern). No message text ever enters the queue or the payload; quiet
    hours only move `due_at` to the next opening."""
    if getattr(conversation, "conversation_kind", "direct") == "group":
        rows = (
            await session.execute(
                text(
                    "SELECT user_id, participant_kind FROM chat_participants"
                    " WHERE conversation_id = :cid AND is_active"
                    " AND user_id <> :sender ORDER BY user_id LIMIT 300"
                ),
                {"cid": conversation.id, "sender": sender_user_id},
            )
        ).all()
        recipients = [(r.user_id, r.participant_kind) for r in rows]
    elif sender_kind == "parent":
        if conversation.counterparty_type == "teacher":
            recipients = (
                [(conversation.staff_user_id, "teacher")]
                if conversation.staff_user_id is not None
                else []
            )
        else:
            recipients = [
                (uid, "office") for uid in await office_holders(session, conversation.branch_id)
            ]
    else:
        recipients = [(conversation.parent_user_id, "parent")]
    for user_id, kind in recipients:
        # Coalesce (security S5): a burst of messages rings each recipient
        # once per conversation — supersede their older unclaimed pending
        # rows for this thread; the newest row carries the alert.
        await session.execute(
            text(
                "UPDATE chat_notifications SET state = 'skipped'"
                " WHERE conversation_id = :cid AND recipient_user_id = :uid"
                " AND state = 'pending'"
                " AND (claimed_until IS NULL OR claimed_until < now())"
            ),
            {"cid": conversation.id, "uid": user_id},
        )
        await session.execute(
            text(
                "INSERT INTO chat_notifications"
                " (conversation_id, message_id, recipient_user_id, recipient_kind, due_at)"
                " VALUES (:cid, :mid, :uid, :kind, :due) ON CONFLICT DO NOTHING"
            ),
            {
                "cid": conversation.id,
                "mid": message_id,
                "uid": user_id,
                "kind": kind,
                "due": due_at,
            },
        )


# ---- May this caller send in this thread right now? (live eligibility) ----


@dataclass
class _EligibilityCache:
    places: dict[UUID, Any | None]
    teachers: dict[UUID, set[UUID]]
    holders: dict[UUID, bool]
    linked: dict[tuple[UUID, UUID], bool]


def new_cache() -> _EligibilityCache:
    return _EligibilityCache({}, {}, {}, {})


async def _place(session: AsyncSession, cache: _EligibilityCache, student_id: UUID) -> Any | None:
    if student_id not in cache.places:
        cache.places[student_id] = await child_place(session, student_id)
    return cache.places[student_id]


async def can_send(
    session: AsyncSession,
    row: Any,
    *,
    viewer_id: UUID,
    own_staff_id: UUID | None,
    office_branches: frozenset[UUID] | None,
    cache: _EligibilityCache | None = None,
) -> Literal["parent", "teacher", "office"] | None:
    """The sender kind this caller may use in this thread, or None.

    Parent: their own thread, child still enrolled, counterparty still
    eligible. Teacher: their own thread and they still teach the child's
    section. Office: an office thread inside their chat.manage branches.
    A moderator who is none of those reads only. Blocked: nobody."""
    if row.is_blocked:
        return None
    if getattr(row, "conversation_kind", "direct") == "group":
        # Membership is the eligibility: the office adds/removes people,
        # and a removed participant stops sending at once. A chat.manage
        # holder in branch scope may also write as the office (safety
        # line: the office can read and step into any group).
        kind = (
            await session.execute(
                text(
                    "SELECT participant_kind FROM chat_participants"
                    " WHERE conversation_id = :cid AND user_id = :uid AND is_active"
                ),
                {"cid": row.id, "uid": viewer_id},
            )
        ).scalar_one_or_none()
        if kind == "parent":
            return "parent"
        if kind == "teacher":
            return "teacher"
        if kind == "office":
            return "office"
        if office_branches is not None and (
            len(office_branches) == 0 or row.branch_id is None or row.branch_id in office_branches
        ):
            return "office"
        return None
    cache = cache or new_cache()
    place = await _place(session, cache, row.student_id)
    if place is None:
        return None
    if row.branch_id != place.branch_id:
        # The child moved branch: this thread is read-only history for
        # everyone; the live thread is the new branch's (security S1).
        return None
    link_key = (row.student_id, row.parent_user_id)
    if link_key not in cache.linked:
        cache.linked[link_key] = await guardian_linked(session, *link_key)
    if not cache.linked[link_key]:
        return None
    if viewer_id == row.parent_user_id:
        if row.counterparty_type == "office":
            if place.branch_id not in cache.holders:
                cache.holders[place.branch_id] = bool(
                    await office_holders(session, place.branch_id)
                )
            return "parent" if cache.holders[place.branch_id] else None
        if row.student_id not in cache.teachers:
            cache.teachers[row.student_id] = {
                t.staff_id for t in await eligible_teachers(session, place)
            }
        return "parent" if row.staff_id in cache.teachers[row.student_id] else None
    if (
        row.counterparty_type == "teacher"
        and own_staff_id is not None
        and row.staff_id == own_staff_id
    ):
        if row.student_id not in cache.teachers:
            cache.teachers[row.student_id] = {
                t.staff_id for t in await eligible_teachers(session, place)
            }
        return "teacher" if own_staff_id in cache.teachers[row.student_id] else None
    if row.counterparty_type == "office" and office_branches is not None:
        if len(office_branches) == 0 or row.branch_id in office_branches:
            return "office"
    return None
