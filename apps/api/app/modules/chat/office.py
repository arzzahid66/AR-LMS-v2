"""Staff side of teacher-parent chat: teacher inbox, office inbox,
settings, moderation.

Mounted at /api/v1/chat behind module `chat`; the `teacher_parent_chat`
flag is required here too. A teacher (`chat.view` + own active staff
record) sees only their own threads. The office (`chat.manage`,
branch-scoped, chat.view not required) works the shared office threads
and reads settings; changing settings needs chat.manage school-wide.
Moderation (`chat.moderate`, branch-scoped) reads every thread through
the /moderation endpoints only — never merged into the staff inbox, so
a moderator cannot mark a thread read or inject a message into a
teacher thread; it blocks / unblocks and resolves reports.
Accountants hold none of these by default. Out-of-scope threads 404.
"""

from datetime import datetime, time
from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import text

from app.core.flags import require_flag
from app.core.rbac import Access, guard, load_access, load_own_staff, not_found
from app.core.tenancy import CurrentTenantDB
from app.modules.chat import common
from app.modules.chat.common import (
    FLAG,
    MANAGE,
    MODERATE,
    VIEW,
    BlockReason,
    ChatConversationOut,
    ChatMessageOut,
    ChatReadIn,
    ChatReportIn,
    ChatSendIn,
    ChatSendOut,
    ChatSettingsOut,
    Reason,
    Scope,
)

router = APIRouter(tags=["chat"], dependencies=[Depends(require_flag(FLAG))], responses=common.RESP)


def _branches(access: Access, key: str) -> frozenset[UUID] | None:
    """Branch scope for a permission: None = not held, empty = all branches."""
    if not access.has(key):
        return None
    allowed = access.allowed_branch_ids(key)
    return frozenset() if allowed is None else frozenset(allowed)


def guard_any(*keys: str) -> Any:
    """403 unless the caller holds any of `keys` (security S6: a
    chat.manage-only office role works the office inbox and reads the
    settings it may change, without needing chat.view). Teacher-own
    threads stay behind chat.view via _caller."""

    async def any_guard(db: CurrentTenantDB) -> Access:
        if db.user_id is None:  # unreachable: CurrentTenantDB authenticates
            raise HTTPException(status_code=401, detail="not authenticated")
        access = await load_access(db.session, db.user_id)
        if not any(access.has(key) for key in keys):
            raise HTTPException(status_code=403, detail="permission denied")
        return access

    any_guard.permission = keys[0]  # type: ignore[attr-defined]  # route-coverage test
    return Depends(any_guard)


async def _caller(db: CurrentTenantDB, access: Access) -> tuple[Scope, UUID | None]:
    own = await load_own_staff(db.session, access.user_id)
    # Inactive staff lose their teacher threads at once (security S2), and
    # moderation is NOT part of the staff inbox scope (security S3):
    # moderators use the /moderation endpoints, so opening a teacher
    # thread here can never mark it read or fake the parent's "Seen".
    own_staff_id = own.staff_id if own is not None and own.active and access.has(VIEW) else None
    scope = Scope(
        participant=True,  # groups this login belongs to (teacher/office)
        own_staff_id=own_staff_id,
        office_branches=_branches(access, MANAGE),
    )
    return scope, own_staff_id


async def _visible(
    db: CurrentTenantDB, access: Access, conversation_id: UUID
) -> tuple[Any, Scope, UUID | None]:
    scope, own_staff_id = await _caller(db, access)
    row = await common.fetch_conversation(
        db.session, scope, conversation_id, viewer_id=access.user_id, side="staff"
    )
    if row is None:
        raise not_found("conversation")
    return row, scope, own_staff_id


async def _out(
    db: CurrentTenantDB,
    access: Access,
    row: Any,
    own_staff_id: UUID | None,
    cache: Any = None,
    *,
    moderator: bool = False,
) -> ChatConversationOut:
    kind = await common.can_send(
        db.session,
        row,
        viewer_id=access.user_id,
        own_staff_id=own_staff_id,
        office_branches=_branches(access, MANAGE),
        cache=cache,
    )
    return common.conversation_out(
        row,
        can_send=kind is not None,
        # Open-report count is a moderation surface only (security S5).
        open_report_count=row.open_report_count if moderator else 0,
    )


@router.get("/conversations", operation_id="listChatConversations")
async def list_conversations(
    db: CurrentTenantDB,
    access: Annotated[Access, guard_any(VIEW, MANAGE)],
    response: Response,
    kind: Literal["teacher", "office", "group"] | None = None,
    unread_only: bool = False,
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> list[ChatConversationOut]:
    """The caller's inbox: own teacher threads (chat.view, active staff)
    plus, for chat.manage holders, office threads in branch scope.
    Moderation has its own endpoints and is never merged in here."""
    response.headers["Cache-Control"] = "no-store"
    scope, own_staff_id = await _caller(db, access)
    rows = await common.fetch_conversations(
        db.session,
        scope,
        viewer_id=access.user_id,
        side="staff",
        kind=kind,
        unread_only=unread_only,
        limit=limit,
        offset=offset,
    )
    cache = common.new_cache()
    return [await _out(db, access, row, own_staff_id, cache) for row in rows]


@router.get("/conversations/{conversation_id}", operation_id="getChatConversation")
async def get_conversation(
    conversation_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard_any(VIEW, MANAGE)],
    response: Response,
) -> ChatConversationOut:
    response.headers["Cache-Control"] = "no-store"
    row, _, own_staff_id = await _visible(db, access, conversation_id)
    return await _out(db, access, row, own_staff_id)


@router.get("/conversations/{conversation_id}/messages", operation_id="listChatMessages")
async def list_messages(
    conversation_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard_any(VIEW, MANAGE)],
    response: Response,
    before_seq: int | None = Query(default=None, ge=1),
    limit: int = Query(default=50, ge=1, le=100),
) -> list[ChatMessageOut]:
    response.headers["Cache-Control"] = "no-store"
    row, _, _ = await _visible(db, access, conversation_id)
    return await common.list_messages(db.session, row, before_seq=before_seq, limit=limit)


@router.post(
    "/conversations/{conversation_id}/messages",
    status_code=201,
    operation_id="sendChatMessage",
)
async def send_message(
    conversation_id: UUID,
    body: ChatSendIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard_any(VIEW, MANAGE)],
) -> ChatSendOut:
    """Reply as the teacher (own thread, still teaching the child) or as
    the office (office thread in chat.manage scope). Anyone else: 404."""
    row, _, own_staff_id = await _visible(db, access, conversation_id)

    async def recheck() -> bool:
        kind = await common.can_send(
            db.session,
            row,
            viewer_id=access.user_id,
            own_staff_id=own_staff_id,
            office_branches=_branches(access, MANAGE),
        )
        return kind is not None

    kind = await common.can_send(
        db.session,
        row,
        viewer_id=access.user_id,
        own_staff_id=own_staff_id,
        office_branches=_branches(access, MANAGE),
    )
    if kind is None or kind == "parent":
        if row.is_blocked:
            raise HTTPException(
                status_code=409, detail="this conversation is blocked by the office"
            )
        raise not_found("conversation")
    sender_name = row.counterparty_name if kind == "teacher" else "School office"
    if row.conversation_kind == "group":
        sender_name = (
            await db.session.execute(
                text(
                    "SELECT display_name FROM chat_participants"
                    " WHERE conversation_id = :cid AND user_id = :uid"
                ),
                {"cid": conversation_id, "uid": access.user_id},
            )
        ).scalar_one_or_none() or sender_name
    return await common.send_message(
        db, row, sender_kind=kind, sender_name=sender_name, body=body.body, recheck=recheck
    )


class ChatReadOut(BaseModel):
    conversation_id: UUID
    last_read_seq: int
    unread_count: int


def _is_party(access: Access, row: Any, own_staff_id: UUID | None) -> bool:
    """A party to the thread: its teacher, or the office side of an office
    thread inside the caller's chat.manage branches. A moderator who is
    neither is not a party and must not mark read (security S3)."""
    if row.conversation_kind == "group":
        if row.my_kind is not None:
            return True
        branches = _branches(access, MANAGE)
        return branches is not None and (
            len(branches) == 0 or row.branch_id is None or row.branch_id in branches
        )
    if row.counterparty_type == "teacher":
        return own_staff_id is not None and row.staff_id == own_staff_id
    branches = _branches(access, MANAGE)
    return branches is not None and (len(branches) == 0 or row.branch_id in branches)


@router.post("/conversations/{conversation_id}/read", operation_id="markChatRead")
async def mark_read(
    conversation_id: UUID,
    body: ChatReadIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard_any(VIEW, MANAGE)],
) -> ChatReadOut:
    row, scope, own_staff_id = await _visible(db, access, conversation_id)
    if not _is_party(access, row, own_staff_id):
        raise not_found("conversation")
    marker = await common.mark_read(db.session, conversation_id, access.user_id, body.up_to_seq)
    fresh = await common.fetch_conversation(
        db.session, scope, conversation_id, viewer_id=access.user_id, side="staff"
    )
    return ChatReadOut(
        conversation_id=conversation_id,
        last_read_seq=marker,
        unread_count=fresh.unread_count if fresh else 0,
    )


class ChatReportOut(BaseModel):
    id: UUID
    conversation_id: UUID
    message_id: UUID | None
    reported_by: UUID
    reason: str
    status: Literal["open", "resolved"]
    resolved_by: UUID | None
    resolved_at: datetime | None
    resolution_note: str | None
    student_name: str
    branch_id: UUID | None
    created_at: datetime


@router.post("/conversations/{conversation_id}/report", status_code=201, operation_id="reportChat")
async def report(
    conversation_id: UUID,
    body: ChatReportIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard_any(VIEW, MANAGE)],
) -> dict[str, UUID]:
    """Report a message (or the thread) to the office moderation queue.
    Parties only: a non-party moderator already has the moderation queue."""
    row, _, own_staff_id = await _visible(db, access, conversation_id)
    if not _is_party(access, row, own_staff_id):
        raise not_found("conversation")
    report_id = await common.file_report(
        db.session,
        tenant_id=db.tenant_id,
        conversation_id=conversation_id,
        reported_by=access.user_id,
        body=body,
    )
    return {"id": report_id}


# ---- Settings (office hours) ----


class ChatSettingsIn(BaseModel):
    quiet_enabled: bool
    office_days: list[int] = Field(min_length=1, max_length=7)
    office_start: time
    office_end: time

    @model_validator(mode="after")
    def _check(self) -> "ChatSettingsIn":
        if sorted(set(self.office_days)) != sorted(self.office_days) or any(
            d < 1 or d > 7 for d in self.office_days
        ):
            raise ValueError("office_days must be ISO weekdays 1-7, each once")
        if self.office_start >= self.office_end:
            raise ValueError("office_start must be before office_end")
        return self


@router.get("/settings", operation_id="getChatSettings")
async def get_settings(
    db: CurrentTenantDB, _: Annotated[Access, guard_any(VIEW, MANAGE)]
) -> ChatSettingsOut:
    settings, local_now = await common.load_settings(db.session)
    return common.settings_out(settings, local_now)


@router.put("/settings", operation_id="updateChatSettings")
async def update_settings(
    body: ChatSettingsIn,
    db: CurrentTenantDB,
    _: Annotated[Access, guard(MANAGE, school_wide=True)],
) -> ChatSettingsOut:
    """Office hours for the whole school: chat.manage school-wide only
    (admin/principal by default), never a branch-scoped grant."""
    await db.session.execute(
        text(
            "INSERT INTO chat_settings"
            " (quiet_enabled, office_days, office_start, office_end)"
            " VALUES (:quiet, :days, :start, :end)"
            " ON CONFLICT (tenant_id) DO UPDATE SET quiet_enabled = excluded.quiet_enabled,"
            "   office_days = excluded.office_days, office_start = excluded.office_start,"
            "   office_end = excluded.office_end"
        ),
        {
            "quiet": body.quiet_enabled,
            "days": ",".join(str(d) for d in sorted(body.office_days)),
            "start": body.office_start,
            "end": body.office_end,
        },
    )
    settings, local_now = await common.load_settings(db.session)
    return common.settings_out(settings, local_now)


# ---- Moderation (chat.moderate, branch-scoped, read-only + block) ----


@router.get("/moderation/conversations", operation_id="listModerationConversations")
async def moderation_conversations(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MODERATE)],
    response: Response,
    blocked_only: bool = False,
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> list[ChatConversationOut]:
    """Every thread in the moderator's branches, newest activity first."""
    response.headers["Cache-Control"] = "no-store"
    scope = Scope(moderate_branches=_branches(access, MODERATE))
    rows = await common.fetch_conversations(
        db.session,
        scope,
        viewer_id=access.user_id,
        side="staff",
        blocked_only=blocked_only,
        limit=limit,
        offset=offset,
    )
    cache = common.new_cache()
    return [await _out(db, access, row, None, cache, moderator=True) for row in rows]


class ChatBlockIn(BaseModel):
    reason: BlockReason


@router.post("/conversations/{conversation_id}/block", operation_id="blockChatConversation")
async def block(
    conversation_id: UUID,
    body: ChatBlockIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MODERATE)],
) -> ChatConversationOut:
    """Block new messages in this thread (history stays readable)."""
    scope = Scope(moderate_branches=_branches(access, MODERATE))
    row = await common.fetch_conversation(
        db.session, scope, conversation_id, viewer_id=access.user_id, side="staff"
    )
    if row is None:
        raise not_found("conversation")
    if not row.is_blocked:
        await db.session.execute(
            text(
                "UPDATE chat_conversations SET is_blocked = true, blocked_by = :by,"
                " blocked_at = now(), blocked_reason = :reason WHERE id = :cid"
            ),
            {"by": access.user_id, "reason": body.reason, "cid": conversation_id},
        )
    fresh = await common.fetch_conversation(
        db.session, scope, conversation_id, viewer_id=access.user_id, side="staff"
    )
    if fresh is None:
        raise not_found("conversation")
    return await _out(db, access, fresh, None, moderator=True)


@router.post("/conversations/{conversation_id}/unblock", operation_id="unblockChatConversation")
async def unblock(
    conversation_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MODERATE)],
) -> ChatConversationOut:
    scope = Scope(moderate_branches=_branches(access, MODERATE))
    row = await common.fetch_conversation(
        db.session, scope, conversation_id, viewer_id=access.user_id, side="staff"
    )
    if row is None:
        raise not_found("conversation")
    if row.is_blocked:
        await db.session.execute(
            text(
                "UPDATE chat_conversations SET is_blocked = false, blocked_by = NULL,"
                " blocked_at = NULL, blocked_reason = NULL WHERE id = :cid"
            ),
            {"cid": conversation_id},
        )
    fresh = await common.fetch_conversation(
        db.session, scope, conversation_id, viewer_id=access.user_id, side="staff"
    )
    if fresh is None:
        raise not_found("conversation")
    return await _out(db, access, fresh, None, moderator=True)


@router.get("/moderation/reports", operation_id="listChatReports")
async def list_reports(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MODERATE)],
    response: Response,
    status: Literal["open", "resolved"] = "open",
    limit: int = Query(default=50, ge=1, le=100),
    offset: int = Query(default=0, ge=0),
) -> list[ChatReportOut]:
    response.headers["Cache-Control"] = "no-store"
    branches = _branches(access, MODERATE)
    rows = (
        await db.session.execute(
            text(
                "SELECT r.id, r.conversation_id, r.message_id, r.reported_by, r.reason,"
                " r.status, r.resolved_by, r.resolved_at, r.resolution_note,"
                " r.created_at, c.branch_id,"
                " coalesce(btrim(s.first_name || ' ' || coalesce(s.last_name, '')),"
                "   c.title, '') AS student_name"
                " FROM chat_reports r"
                " JOIN chat_conversations c ON c.id = r.conversation_id"
                " LEFT JOIN students s ON s.id = c.student_id"
                " WHERE r.status = :status"
                " AND (CAST(:all AS boolean) OR c.branch_id IS NULL"
                "   OR c.branch_id = ANY(:branches))"
                " ORDER BY r.created_at, r.id LIMIT :limit OFFSET :offset"
            ),
            {
                "status": status,
                "all": branches is not None and len(branches) == 0,
                "branches": sorted(branches or []),
                "limit": limit,
                "offset": offset,
            },
        )
    ).all()
    return [ChatReportOut.model_validate(r._asdict()) for r in rows]


class ChatResolveIn(BaseModel):
    note: Reason | None = None


@router.post("/moderation/reports/{report_id}/resolve", operation_id="resolveChatReport")
async def resolve_report(
    report_id: UUID,
    body: ChatResolveIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MODERATE)],
) -> ChatReportOut:
    branches = _branches(access, MODERATE)
    row = (
        await db.session.execute(
            text(
                "SELECT r.status, c.branch_id FROM chat_reports r"
                " JOIN chat_conversations c ON c.id = r.conversation_id WHERE r.id = :rid"
            ),
            {"rid": report_id},
        )
    ).first()
    if row is None or not (
        branches is not None
        and (len(branches) == 0 or row.branch_id is None or row.branch_id in branches)
    ):
        raise not_found("report")
    if row.status == "open":
        await db.session.execute(
            text(
                "UPDATE chat_reports SET status = 'resolved', resolved_by = :by,"
                " resolved_at = now(), resolution_note = :note WHERE id = :rid"
            ),
            {"by": access.user_id, "note": body.note, "rid": report_id},
        )
    fresh = (
        await db.session.execute(
            text(
                "SELECT r.id, r.conversation_id, r.message_id, r.reported_by, r.reason,"
                " r.status, r.resolved_by, r.resolved_at, r.resolution_note,"
                " r.created_at, c.branch_id,"
                " coalesce(btrim(s.first_name || ' ' || coalesce(s.last_name, '')),"
                "   c.title, '') AS student_name"
                " FROM chat_reports r"
                " JOIN chat_conversations c ON c.id = r.conversation_id"
                " LEFT JOIN students s ON s.id = c.student_id WHERE r.id = :rid"
            ),
            {"rid": report_id},
        )
    ).one()
    return ChatReportOut.model_validate(fresh._asdict())


@router.get("/moderation/conversations/{conversation_id}", operation_id="getModerationConversation")
async def moderation_conversation(
    conversation_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MODERATE)],
    response: Response,
) -> ChatConversationOut:
    """Read-only moderation view of one thread (can_send is false unless
    the moderator is also the office/teacher party)."""
    response.headers["Cache-Control"] = "no-store"
    scope = Scope(moderate_branches=_branches(access, MODERATE))
    row = await common.fetch_conversation(
        db.session, scope, conversation_id, viewer_id=access.user_id, side="staff"
    )
    if row is None:
        raise not_found("conversation")
    return await _out(db, access, row, None, moderator=True)


@router.get(
    "/moderation/conversations/{conversation_id}/messages",
    operation_id="listModerationMessages",
)
async def moderation_messages(
    conversation_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MODERATE)],
    response: Response,
    before_seq: int | None = Query(default=None, ge=1),
    limit: int = Query(default=50, ge=1, le=100),
) -> list[ChatMessageOut]:
    response.headers["Cache-Control"] = "no-store"
    scope = Scope(moderate_branches=_branches(access, MODERATE))
    row = await common.fetch_conversation(
        db.session, scope, conversation_id, viewer_id=access.user_id, side="staff"
    )
    if row is None:
        raise not_found("conversation")
    return await common.list_messages(db.session, row, before_seq=before_seq, limit=limit)
