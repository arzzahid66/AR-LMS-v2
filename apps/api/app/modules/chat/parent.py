"""A parent's chat about one linked child.

Mounted by app.main at /api/v1/parent behind module `chat` and flag
`parent_portal`; the `teacher_parent_chat` flag is required here too.
Every route names the child through MyChild (guardian link re-read on
every request). Contacts are computed live: the child's current class
teacher, subject teachers of the child's section, and the office.
Another child, another teacher, or a stale assignment answers 404.
"""

from typing import Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, model_validator

from app.core.flags import require_flag
from app.core.parents import MyChild, no_store
from app.core.rbac import not_found, require_parent
from app.core.tenancy import CurrentTenantDB
from app.modules.chat import common
from app.modules.chat.common import (
    FLAG,
    ChatConversationOut,
    ChatMessageOut,
    ChatReadIn,
    ChatReportIn,
    ChatSendIn,
    ChatSendOut,
    ChatSettingsOut,
    Scope,
)
from app.modules.chat.groups import PollOut, poll_for
from app.modules.chat.office import ChatReadOut

router = APIRouter(
    tags=["parent: chat"],
    # require_parent: group routes name no child, so the parent role
    # itself is the gate (participant checks then decide the rows).
    dependencies=[Depends(require_flag(FLAG)), Depends(require_parent)],
    responses=common.RESP,
)

_SCOPE = Scope(any_scope=True)


def _me(db: CurrentTenantDB) -> UUID:
    if db.user_id is None:  # unreachable: CurrentTenantDB authenticates
        raise HTTPException(status_code=401, detail="not authenticated")
    return db.user_id


class ChatContactOut(BaseModel):
    counterparty_type: Literal["teacher", "office"]
    staff_id: UUID | None
    name: str
    role_label: str  # "Class teacher", "Math teacher", "School office"
    subjects: list[str]
    is_class_teacher: bool
    conversation_id: UUID | None  # existing thread with this parent, if any
    unread_count: int


class ChatContactsOut(BaseModel):
    student_id: UUID
    class_name: str | None
    section_name: str | None
    contacts: list[ChatContactOut]
    settings: ChatSettingsOut


class ChatStartIn(BaseModel):
    counterparty_type: Literal["teacher", "office"]
    staff_id: UUID | None = None

    @model_validator(mode="after")
    def _check(self) -> "ChatStartIn":
        if (self.counterparty_type == "teacher") != (self.staff_id is not None):
            raise ValueError("staff_id is required for a teacher, and only for a teacher")
        return self


async def _threads(db: CurrentTenantDB, student_id: UUID, parent_user_id: UUID) -> list[Any]:
    return await common.fetch_conversations(
        db.session,
        _SCOPE,
        viewer_id=parent_user_id,
        side="parent",
        student_id=student_id,
        parent_user_id=parent_user_id,
        limit=100,
    )


async def _out(db: CurrentTenantDB, row: Any, cache: Any = None) -> ChatConversationOut:
    kind = await common.can_send(
        db.session,
        row,
        viewer_id=row.parent_user_id,
        own_staff_id=None,
        office_branches=None,
        cache=cache,
    )
    return common.conversation_out(row, can_send=kind is not None)


async def _visible(db: CurrentTenantDB, student_id: UUID, conversation_id: UUID) -> Any:
    me = _me(db)
    rows = await common.fetch_conversations(
        db.session,
        _SCOPE,
        viewer_id=me,
        side="parent",
        conversation_id=conversation_id,
        student_id=student_id,
        parent_user_id=me,
        limit=1,
    )
    if not rows:
        raise not_found("conversation")
    return rows[0]


@router.get("/children/{student_id}/chat/contacts", operation_id="getChildChatContacts")
async def get_contacts(
    student_id: MyChild, db: CurrentTenantDB, response: Response
) -> ChatContactsOut:
    """Who this parent may message about this child right now, with the
    school's office hours. Empty contacts when the child is not enrolled
    in the current session."""
    no_store(response)
    me = _me(db)
    settings, local_now = await common.load_settings(db.session)
    place = await common.child_place(db.session, student_id)
    if place is None:
        return ChatContactsOut(
            student_id=student_id,
            class_name=None,
            section_name=None,
            contacts=[],
            settings=common.settings_out(settings, local_now),
        )
    threads = await _threads(db, student_id, me)
    # Contacts point at the live thread at the child's current branch;
    # an old-branch thread is history only after a transfer (security S1).
    current = [t for t in threads if t.branch_id == place.branch_id]
    by_staff = {t.staff_id: t for t in current if t.counterparty_type == "teacher"}
    office_thread = next((t for t in current if t.counterparty_type == "office"), None)
    contacts: list[ChatContactOut] = []
    for teacher in await common.eligible_teachers(db.session, place):
        thread = by_staff.get(teacher.staff_id)
        subjects = sorted(teacher.subjects or [])
        label = (
            "Class teacher"
            if teacher.is_class_teacher
            else f"{', '.join(subjects)} teacher"
            if subjects
            else "Teacher"
        )
        contacts.append(
            ChatContactOut(
                counterparty_type="teacher",
                staff_id=teacher.staff_id,
                name=teacher.name,
                role_label=label,
                subjects=subjects,
                is_class_teacher=teacher.is_class_teacher,
                conversation_id=thread.id if thread else None,
                unread_count=thread.unread_count if thread else 0,
            )
        )
    if await common.office_holders(db.session, place.branch_id):
        contacts.append(
            ChatContactOut(
                counterparty_type="office",
                staff_id=None,
                name="School office",
                role_label="School office",
                subjects=[],
                is_class_teacher=False,
                conversation_id=office_thread.id if office_thread else None,
                unread_count=office_thread.unread_count if office_thread else 0,
            )
        )
    return ChatContactsOut(
        student_id=student_id,
        class_name=place.class_name,
        section_name=place.section_name,
        contacts=contacts,
        settings=common.settings_out(settings, local_now),
    )


@router.post(
    "/children/{student_id}/chat/conversations",
    operation_id="startChildChatConversation",
)
async def start_conversation(
    student_id: MyChild, body: ChatStartIn, db: CurrentTenantDB, response: Response
) -> ChatConversationOut:
    """Open (or return) the thread with one eligible counterparty.
    201 when created, 200 when it already existed."""
    no_store(response)
    me = _me(db)
    place = await common.child_place(db.session, student_id)
    if place is None:
        raise not_found("child")
    if body.counterparty_type == "teacher":
        teachers = await common.eligible_teachers(db.session, place)
        if body.staff_id not in {t.staff_id for t in teachers}:
            raise not_found("teacher")
    elif not await common.office_holders(db.session, place.branch_id):
        raise not_found("office")
    conversation_id, created = await common.get_or_create_conversation(
        db.session,
        student_id=student_id,
        branch_id=place.branch_id,
        parent_user_id=me,
        counterparty_type=body.counterparty_type,
        staff_id=body.staff_id,
    )
    response.status_code = 201 if created else 200
    row = await _visible(db, student_id, conversation_id)
    return await _out(db, row)


@router.get("/children/{student_id}/chat/conversations", operation_id="listChildChatConversations")
async def list_conversations(
    student_id: MyChild, db: CurrentTenantDB, response: Response
) -> list[ChatConversationOut]:
    """This parent's threads about this child (history included, even
    when a counterparty is no longer eligible: can_send says so)."""
    no_store(response)
    me = _me(db)
    rows = await _threads(db, student_id, me)
    cache = common.new_cache()
    return [await _out(db, row, cache) for row in rows]


@router.get(
    "/children/{student_id}/chat/conversations/{conversation_id}",
    operation_id="getChildChatConversation",
)
async def get_conversation(
    student_id: MyChild, conversation_id: UUID, db: CurrentTenantDB, response: Response
) -> ChatConversationOut:
    no_store(response)
    return await _out(db, await _visible(db, student_id, conversation_id))


@router.get(
    "/children/{student_id}/chat/conversations/{conversation_id}/messages",
    operation_id="listChildChatMessages",
)
async def list_messages(
    student_id: MyChild,
    conversation_id: UUID,
    db: CurrentTenantDB,
    response: Response,
    before_seq: int | None = Query(default=None, ge=1),
    limit: int = Query(default=50, ge=1, le=100),
) -> list[ChatMessageOut]:
    no_store(response)
    row = await _visible(db, student_id, conversation_id)
    return await common.list_messages(db.session, row, before_seq=before_seq, limit=limit)


@router.post(
    "/children/{student_id}/chat/conversations/{conversation_id}/messages",
    status_code=201,
    operation_id="sendChildChatMessage",
)
async def send_message(
    student_id: MyChild, conversation_id: UUID, body: ChatSendIn, db: CurrentTenantDB
) -> ChatSendOut:
    row = await _visible(db, student_id, conversation_id)
    me = _me(db)

    async def recheck() -> bool:
        kind = await common.can_send(
            db.session,
            row,
            viewer_id=me,
            own_staff_id=None,
            office_branches=None,
        )
        return kind == "parent"

    kind = await common.can_send(
        db.session, row, viewer_id=me, own_staff_id=None, office_branches=None
    )
    if kind != "parent":
        if row.is_blocked:
            raise HTTPException(
                status_code=409, detail="this conversation is blocked by the office"
            )
        raise not_found("conversation")
    return await common.send_message(
        db,
        row,
        sender_kind="parent",
        sender_name=row.parent_name,
        body=body.body,
        recheck=recheck,
    )


@router.post(
    "/children/{student_id}/chat/conversations/{conversation_id}/read",
    operation_id="markChildChatRead",
)
async def mark_read(
    student_id: MyChild, conversation_id: UUID, body: ChatReadIn, db: CurrentTenantDB
) -> ChatReadOut:
    await _visible(db, student_id, conversation_id)
    me = _me(db)
    marker = await common.mark_read(db.session, conversation_id, me, body.up_to_seq)
    fresh = await _visible(db, student_id, conversation_id)
    return ChatReadOut(
        conversation_id=conversation_id, last_read_seq=marker, unread_count=fresh.unread_count
    )


@router.post(
    "/children/{student_id}/chat/conversations/{conversation_id}/report",
    status_code=201,
    operation_id="reportChildChat",
)
async def report(
    student_id: MyChild, conversation_id: UUID, body: ChatReportIn, db: CurrentTenantDB
) -> dict[str, UUID]:
    await _visible(db, student_id, conversation_id)
    me = _me(db)
    report_id = await common.file_report(
        db.session,
        tenant_id=db.tenant_id,
        conversation_id=conversation_id,
        reported_by=me,
        body=body,
    )
    return {"id": report_id}


# ---- Groups the office started (not tied to one child) ----

_GROUP_SCOPE = Scope(participant=True)


async def _group_visible(db: CurrentTenantDB, conversation_id: UUID) -> Any:
    me = _me(db)
    rows = await common.fetch_conversations(
        db.session,
        _GROUP_SCOPE,
        viewer_id=me,
        side="parent",
        conversation_id=conversation_id,
        groups_only=True,
        limit=1,
    )
    if not rows:
        raise not_found("conversation")
    return rows[0]


def _group_out(row: Any) -> ChatConversationOut:
    return common.conversation_out(row, can_send=row.my_kind is not None)


@router.get("/chat/groups", operation_id="listParentChatGroups")
async def list_groups(db: CurrentTenantDB, response: Response) -> list[ChatConversationOut]:
    """Groups/individual threads the office started with this parent."""
    no_store(response)
    me = _me(db)
    rows = await common.fetch_conversations(
        db.session, _GROUP_SCOPE, viewer_id=me, side="parent", groups_only=True, limit=100
    )
    return [_group_out(row) for row in rows]


@router.get("/chat/groups/{conversation_id}", operation_id="getParentChatGroup")
async def get_group(
    conversation_id: UUID, db: CurrentTenantDB, response: Response
) -> ChatConversationOut:
    no_store(response)
    return _group_out(await _group_visible(db, conversation_id))


@router.get("/chat/groups/{conversation_id}/messages", operation_id="listParentChatGroupMessages")
async def list_group_messages(
    conversation_id: UUID,
    db: CurrentTenantDB,
    response: Response,
    before_seq: int | None = Query(default=None, ge=1),
    limit: int = Query(default=50, ge=1, le=100),
) -> list[ChatMessageOut]:
    no_store(response)
    row = await _group_visible(db, conversation_id)
    return await common.list_messages(db.session, row, before_seq=before_seq, limit=limit)


@router.post(
    "/chat/groups/{conversation_id}/messages",
    status_code=201,
    operation_id="sendParentChatGroupMessage",
)
async def send_group_message(
    conversation_id: UUID, body: ChatSendIn, db: CurrentTenantDB
) -> ChatSendOut:
    row = await _group_visible(db, conversation_id)
    me = _me(db)

    async def recheck() -> bool:
        kind = await common.can_send(
            db.session, row, viewer_id=me, own_staff_id=None, office_branches=None
        )
        return kind == "parent"

    if row.my_kind != "parent":
        raise not_found("conversation")
    if row.is_blocked:
        raise HTTPException(status_code=409, detail="this conversation is blocked by the office")
    return await common.send_message(
        db,
        row,
        sender_kind="parent",
        sender_name=row.parent_name,
        body=body.body,
        recheck=recheck,
    )


@router.post("/chat/groups/{conversation_id}/read", operation_id="markParentChatGroupRead")
async def mark_group_read(
    conversation_id: UUID, body: ChatReadIn, db: CurrentTenantDB
) -> ChatReadOut:
    await _group_visible(db, conversation_id)
    me = _me(db)
    marker = await common.mark_read(db.session, conversation_id, me, body.up_to_seq)
    fresh = await _group_visible(db, conversation_id)
    return ChatReadOut(
        conversation_id=conversation_id, last_read_seq=marker, unread_count=fresh.unread_count
    )


@router.post(
    "/chat/groups/{conversation_id}/report",
    status_code=201,
    operation_id="reportParentChatGroup",
)
async def report_group(
    conversation_id: UUID, body: ChatReportIn, db: CurrentTenantDB
) -> dict[str, UUID]:
    await _group_visible(db, conversation_id)
    report_id = await common.file_report(
        db.session,
        tenant_id=db.tenant_id,
        conversation_id=conversation_id,
        reported_by=_me(db),
        body=body,
    )
    return {"id": report_id}


@router.get("/chat/groups/{conversation_id}/poll", operation_id="pollParentChatGroup")
async def poll_group(
    conversation_id: UUID,
    db: CurrentTenantDB,
    response: Response,
    since_seq: int = Query(default=0, ge=0),
) -> PollOut:
    """Realtime poll: messages after since_seq + unread/seen state."""
    no_store(response)
    return await poll_for(db, _GROUP_SCOPE, conversation_id, _me(db), "parent", since_seq)
