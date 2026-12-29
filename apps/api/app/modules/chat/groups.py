"""Office-started conversations: search, individual / class-parents /
teachers / custom groups, participant add/remove, polling.

The office (`chat.manage`, branch-scoped) may start a conversation at
any time — office hours never block or quiet the office. A group is a
chat_conversations row (conversation_kind='group') plus
chat_participants; messages/reads/reports/block/push are the shared
tables (see migration 0056). Teachers and parents reply in groups they
belong to; only the office creates groups or changes membership. The
office can read every group in its branch scope (safety line shown in
the UI), and moderation keeps its read-only/block/report powers.

Realtime is polling (Vercel-friendly, no socket to keep alive): the web
client refreshes thread + list every few seconds while visible, and
the /poll endpoints below return only messages after `since_seq` plus
fresh unread/seen state for clients that want the light payload.
"""

from typing import Annotated, Any, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, HTTPException, Query, Response
from pydantic import BaseModel, Field
from sqlalchemy import text

from app.core.flags import require_flag
from app.core.rbac import Access, guard, load_access, not_found
from app.core.tenancy import CurrentTenantDB
from app.modules.chat import common
from app.modules.chat.common import (
    FLAG,
    MANAGE,
    VIEW,
    Body,
    ChatConversationOut,
    ChatMessageOut,
    Scope,
)

router = APIRouter(tags=["chat"], dependencies=[Depends(require_flag(FLAG))], responses=common.RESP)

Kind = Literal["parent", "teacher", "office"]
GroupKind = Literal["individual", "class_parents", "teachers", "custom"]
MAX_PARTICIPANTS = 300


class ParticipantIn(BaseModel):
    user_id: UUID
    kind: Kind


class GroupCreateIn(BaseModel):
    kind: GroupKind
    title: str | None = Field(default=None, max_length=120)
    participants: list[ParticipantIn] = Field(default_factory=list, max_length=MAX_PARTICIPANTS)
    class_id: UUID | None = None
    section_id: UUID | None = None
    first_message: Body | None = None


class ParticipantsIn(BaseModel):
    participants: list[ParticipantIn] = Field(min_length=1, max_length=MAX_PARTICIPANTS)


class ParticipantOut(BaseModel):
    user_id: UUID
    kind: Kind
    name: str
    is_active: bool


class SearchItemOut(BaseModel):
    kind: Literal["parent", "teacher", "class", "section"]
    user_id: UUID | None = None
    name: str
    subtitle: str
    student_id: UUID | None = None
    class_id: UUID | None = None
    section_id: UUID | None = None
    branch_id: UUID | None = None
    parent_count: int = 0
    teacher_count: int = 0


class PollOut(BaseModel):
    conversation: ChatConversationOut
    messages: list[ChatMessageOut]
    unread_count: int
    last_seq: int


class UnreadSummaryOut(BaseModel):
    total_unread: int
    conversations: list[ChatConversationOut]


def guard_any(*keys: str) -> Any:
    """403 unless the caller holds any of `keys` (office.guard_any twin,
    kept here to avoid a circular import)."""

    async def any_guard(db: CurrentTenantDB) -> Access:
        if db.user_id is None:
            raise HTTPException(status_code=401, detail="not authenticated")
        access = await load_access(db.session, db.user_id)
        if not any(access.has(key) for key in keys):
            raise HTTPException(status_code=403, detail="permission denied")
        return access

    any_guard.permission = keys[0]  # type: ignore[attr-defined]
    return Depends(any_guard)


def _branches(access: Access) -> frozenset[UUID] | None:
    if not access.has(MANAGE):
        return None
    allowed = access.allowed_branch_ids(MANAGE)
    return frozenset() if allowed is None else frozenset(allowed)


def _in_scope(branches: frozenset[UUID], branch_id: UUID | None) -> bool:
    return len(branches) == 0 or branch_id is None or branch_id in branches


def _escape(q: str) -> str:
    return q.replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")


# ---- Who may be added (validated server-side, every time) ----

_PARENT_SQL = (
    "SELECT DISTINCT g.user_id,"
    " btrim(g.first_name || ' ' || coalesce(g.last_name, '')) AS name,"
    " s.branch_id"
    " FROM guardians g JOIN users u ON u.id = g.user_id AND u.status = 'active'"
    " JOIN student_guardians sg ON sg.guardian_id = g.id"
    " JOIN students s ON s.id = sg.student_id AND s.status = 'active'"
    " JOIN enrollments e ON e.student_id = s.id AND e.status = 'enrolled'"
    " JOIN academic_sessions ses ON ses.id = e.session_id AND ses.is_current"
    " WHERE g.user_id = ANY(:ids)"
)
_TEACHER_SQL = (
    "SELECT st.user_id, st.name, st.branch_id FROM staff st"
    " JOIN users u ON u.id = st.user_id AND u.status = 'active'"
    " WHERE st.status = 'active' AND st.user_id = ANY(:ids)"
    " AND EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id"
    "   LEFT JOIN role_permissions rp ON rp.role_id = r.id"
    "     AND rp.permission_key = 'chat.view'"
    "   WHERE ur.user_id = st.user_id"
    "     AND (ur.branch_id IS NULL OR ur.branch_id = st.branch_id)"
    "     AND (rp.permission_key IS NOT NULL OR (r.is_system AND r.key = 'admin')))"
)
_OFFICE_SQL = (
    "SELECT u.id AS user_id, 'School office' AS name,"
    " (SELECT min(ur.branch_id::text)::uuid FROM user_roles ur"
    "   JOIN roles r ON r.id = ur.role_id"
    "   LEFT JOIN role_permissions rp ON rp.role_id = r.id"
    "     AND rp.permission_key = 'chat.manage'"
    "   WHERE ur.user_id = u.id AND ur.branch_id IS NOT NULL"
    "     AND (rp.permission_key IS NOT NULL OR (r.is_system AND r.key = 'admin'))"
    " ) AS branch_id"
    " FROM users u WHERE u.status = 'active' AND u.id = ANY(:ids)"
    " AND EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id"
    "   LEFT JOIN role_permissions rp ON rp.role_id = r.id"
    "     AND rp.permission_key = 'chat.manage'"
    "   WHERE ur.user_id = u.id"
    "     AND (rp.permission_key IS NOT NULL OR (r.is_system AND r.key = 'admin')))"
)


async def resolve_participants(
    db: CurrentTenantDB, wanted: list[ParticipantIn], branches: frozenset[UUID]
) -> list[tuple[UUID, Kind, str]]:
    """Validate each (user, kind) against live eligibility + branch scope.
    Any ineligible or out-of-scope person 404s the whole request."""
    by_kind: dict[Kind, list[UUID]] = {"parent": [], "teacher": [], "office": []}
    for item in wanted:
        by_kind[item.kind].append(item.user_id)
    found: dict[tuple[UUID, Kind], tuple[str, set[UUID | None]]] = {}
    queries: tuple[tuple[Kind, str], ...] = (
        ("parent", _PARENT_SQL),
        ("teacher", _TEACHER_SQL),
        ("office", _OFFICE_SQL),
    )
    for kind, sql in queries:
        ids = sorted(set(by_kind[kind]))
        if not ids:
            continue
        for row in (await db.session.execute(text(sql), {"ids": ids})).all():
            name, seen = found.get((row.user_id, kind), (row.name, set()))
            seen.add(row.branch_id)
            found[(row.user_id, kind)] = (name, seen)
    out: list[tuple[UUID, Kind, str]] = []
    seen_keys: set[tuple[UUID, Kind]] = set()
    for item in wanted:
        key = (item.user_id, item.kind)
        if key in seen_keys:
            continue
        seen_keys.add(key)
        entry = found.get(key)
        if entry is None or not any(_in_scope(branches, b) for b in entry[1]):
            raise not_found("participant")
        out.append((item.user_id, item.kind, entry[0]))
    return out


async def _class_place(db: CurrentTenantDB, class_id: UUID | None, section_id: UUID | None) -> Any:
    row = (
        await db.session.execute(
            text(
                "SELECT c.id AS class_id, c.name AS class_name, c.branch_id,"
                " sec.id AS section_id, sec.name AS section_name"
                " FROM classes c LEFT JOIN sections sec ON sec.id = CAST(:section AS uuid)"
                "   AND sec.class_id = c.id"
                " WHERE c.id = :class"
            ),
            {"class": class_id, "section": section_id},
        )
    ).first()
    if row is None or (section_id is not None and row.section_id is None):
        raise not_found("class")
    return row


async def _class_parents(
    db: CurrentTenantDB, class_id: UUID, section_id: UUID | None
) -> list[tuple[UUID, Kind, str]]:
    rows = (
        await db.session.execute(
            text(
                "SELECT DISTINCT g.user_id,"
                " btrim(g.first_name || ' ' || coalesce(g.last_name, '')) AS name"
                " FROM enrollments e"
                " JOIN academic_sessions ses ON ses.id = e.session_id AND ses.is_current"
                " JOIN sections sec ON sec.id = e.section_id AND sec.class_id = :class"
                " JOIN students s ON s.id = e.student_id AND s.status = 'active'"
                " JOIN student_guardians sg ON sg.student_id = s.id"
                " JOIN guardians g ON g.id = sg.guardian_id AND g.user_id IS NOT NULL"
                " JOIN users u ON u.id = g.user_id AND u.status = 'active'"
                " WHERE e.status = 'enrolled'"
                " AND (CAST(:section AS uuid) IS NULL OR e.section_id = :section)"
                " ORDER BY name LIMIT :limit"
            ),
            {"class": class_id, "section": section_id, "limit": MAX_PARTICIPANTS},
        )
    ).all()
    return [(r.user_id, "parent", r.name) for r in rows]


async def _teachers_of(
    db: CurrentTenantDB,
    class_id: UUID | None,
    section_id: UUID | None,
    branches: frozenset[UUID],
) -> list[tuple[UUID, Kind, str]]:
    rows = (
        await db.session.execute(
            text(
                "SELECT DISTINCT st.user_id, st.name FROM staff st"
                " JOIN users u ON u.id = st.user_id AND u.status = 'active'"
                " WHERE st.status = 'active' AND st.user_id IS NOT NULL"
                " AND (CAST(:all AS boolean) OR st.branch_id = ANY(:branches))"
                " AND EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id"
                "   LEFT JOIN role_permissions rp ON rp.role_id = r.id"
                "     AND rp.permission_key = 'chat.view'"
                "   WHERE ur.user_id = st.user_id"
                "     AND (ur.branch_id IS NULL OR ur.branch_id = st.branch_id)"
                "     AND (rp.permission_key IS NOT NULL"
                "       OR (r.is_system AND r.key = 'admin')))"
                " AND (CAST(:class AS uuid) IS NULL OR EXISTS ("
                "   SELECT 1 FROM sections sec WHERE sec.class_id = :class"
                "   AND (CAST(:section AS uuid) IS NULL OR sec.id = :section)"
                "   AND (sec.class_teacher_id = st.id OR EXISTS ("
                "     SELECT 1 FROM teaching_assignments ta"
                "     WHERE ta.staff_id = st.id AND ta.section_id = sec.id))))"
                " ORDER BY st.name LIMIT :limit"
            ),
            {
                "class": class_id,
                "section": section_id,
                "all": len(branches) == 0,
                "branches": sorted(branches),
                "limit": MAX_PARTICIPANTS,
            },
        )
    ).all()
    return [(r.user_id, "teacher", r.name) for r in rows]


async def _add_participants(
    db: CurrentTenantDB,
    conversation_id: UUID,
    people: list[tuple[UUID, Kind, str]],
    *,
    reactivate: bool,
) -> None:
    # Two literal statements (no formatted SQL in this codebase):
    # reactivate = explicit add brings a removed person back; otherwise
    # a removed person stays removed when a class group re-syncs.
    sql = (
        "INSERT INTO chat_participants"
        " (conversation_id, user_id, participant_kind, display_name)"
        " VALUES (:cid, :uid, :kind, :name) ON CONFLICT"
        " (tenant_id, conversation_id, user_id) DO UPDATE SET"
        " participant_kind = excluded.participant_kind,"
        " display_name = excluded.display_name, is_active = true, removed_at = NULL"
        if reactivate
        else "INSERT INTO chat_participants"
        " (conversation_id, user_id, participant_kind, display_name)"
        " VALUES (:cid, :uid, :kind, :name) ON CONFLICT"
        " (tenant_id, conversation_id, user_id) DO NOTHING"
    )
    for user_id, kind, name in people:
        await db.session.execute(
            text(sql),
            {"cid": conversation_id, "uid": user_id, "kind": kind, "name": name},
        )


async def _fetch(db: CurrentTenantDB, scope: Scope, cid: UUID, viewer: UUID, side: Any) -> Any:
    row = await common.fetch_conversation(db.session, scope, cid, viewer_id=viewer, side=side)
    if row is None:
        raise not_found("conversation")
    return row


def staff_scope(access: Access) -> Scope:
    return Scope(participant=True, office_branches=_branches(access))


async def _out(db: CurrentTenantDB, access: Access, row: Any) -> ChatConversationOut:
    kind = await common.can_send(
        db.session,
        row,
        viewer_id=access.user_id,
        own_staff_id=None,
        office_branches=_branches(access),
    )
    return common.conversation_out(row, can_send=kind is not None)


# ---- Search (office only): parent name / child name / class / teacher ----


@router.get("/search", operation_id="searchChatPeople")
async def search_people(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
    response: Response,
    q: str = Query(default="", max_length=100),
    type: Literal["parents", "teachers", "classes"] = "parents",
) -> list[SearchItemOut]:
    response.headers["Cache-Control"] = "no-store"
    branches = _branches(access) or frozenset()
    like = f"%{_escape(q.strip())}%"
    params: dict[str, Any] = {
        "like": like,
        "all": len(branches) == 0,
        "branches": sorted(branches),
    }
    if type == "parents":
        rows = (
            await db.session.execute(
                text(
                    "SELECT g.user_id,"
                    " btrim(g.first_name || ' ' || coalesce(g.last_name, '')) AS name,"
                    " btrim(s.first_name || ' ' || coalesce(s.last_name, '')) AS child,"
                    " s.id AS student_id, c.id AS class_id, c.name AS class_name,"
                    " sec.id AS section_id, sec.name AS section_name, s.branch_id"
                    " FROM guardians g"
                    " JOIN users u ON u.id = g.user_id AND u.status = 'active'"
                    " JOIN student_guardians sg ON sg.guardian_id = g.id"
                    " JOIN students s ON s.id = sg.student_id AND s.status = 'active'"
                    " JOIN enrollments e ON e.student_id = s.id AND e.status = 'enrolled'"
                    " JOIN academic_sessions ses ON ses.id = e.session_id AND ses.is_current"
                    " JOIN sections sec ON sec.id = e.section_id"
                    " JOIN classes c ON c.id = sec.class_id"
                    " WHERE (CAST(:all AS boolean) OR s.branch_id = ANY(:branches))"
                    " AND (btrim(g.first_name || ' ' || coalesce(g.last_name, ''))"
                    "        ILIKE :like ESCAPE '\\'"
                    "   OR btrim(s.first_name || ' ' || coalesce(s.last_name, ''))"
                    "        ILIKE :like ESCAPE '\\'"
                    "   OR c.name ILIKE :like ESCAPE '\\'"
                    "   OR sec.name ILIKE :like ESCAPE '\\')"
                    " ORDER BY name, child LIMIT 30"
                ),
                params,
            )
        ).all()
        return [
            SearchItemOut(
                kind="parent",
                user_id=r.user_id,
                name=r.name,
                subtitle=f"{r.child} · {r.class_name} {r.section_name}",
                student_id=r.student_id,
                class_id=r.class_id,
                section_id=r.section_id,
                branch_id=r.branch_id,
            )
            for r in rows
        ]
    if type == "teachers":
        rows = (
            await db.session.execute(
                text(
                    "SELECT st.user_id, st.name, st.designation, st.branch_id"
                    " FROM staff st JOIN users u ON u.id = st.user_id"
                    "   AND u.status = 'active'"
                    " WHERE st.status = 'active' AND st.user_id IS NOT NULL"
                    " AND (CAST(:all AS boolean) OR st.branch_id = ANY(:branches))"
                    " AND (st.name ILIKE :like ESCAPE '\\'"
                    "   OR coalesce(st.designation, '') ILIKE :like ESCAPE '\\')"
                    " AND EXISTS (SELECT 1 FROM user_roles ur"
                    "   JOIN roles r ON r.id = ur.role_id"
                    "   LEFT JOIN role_permissions rp ON rp.role_id = r.id"
                    "     AND rp.permission_key = 'chat.view'"
                    "   WHERE ur.user_id = st.user_id"
                    "     AND (ur.branch_id IS NULL OR ur.branch_id = st.branch_id)"
                    "     AND (rp.permission_key IS NOT NULL"
                    "       OR (r.is_system AND r.key = 'admin')))"
                    " ORDER BY st.name LIMIT 30"
                ),
                params,
            )
        ).all()
        return [
            SearchItemOut(
                kind="teacher",
                user_id=r.user_id,
                name=r.name,
                subtitle=r.designation or "Teacher",
                branch_id=r.branch_id,
            )
            for r in rows
        ]
    rows = (
        await db.session.execute(
            text(
                "SELECT c.id AS class_id, c.name AS class_name, c.branch_id,"
                " sec.id AS section_id, sec.name AS section_name,"
                " (SELECT count(DISTINCT g.user_id) FROM enrollments e"
                "   JOIN academic_sessions ses ON ses.id = e.session_id AND ses.is_current"
                "   JOIN sections s2 ON s2.id = e.section_id AND s2.class_id = c.id"
                "   JOIN students st2 ON st2.id = e.student_id AND st2.status = 'active'"
                "   JOIN student_guardians sg ON sg.student_id = st2.id"
                "   JOIN guardians g ON g.id = sg.guardian_id AND g.user_id IS NOT NULL"
                "   WHERE e.status = 'enrolled'"
                "     AND (sec.id IS NULL OR e.section_id = sec.id)) AS parent_count"
                " FROM classes c LEFT JOIN sections sec ON sec.class_id = c.id"
                " WHERE (CAST(:all AS boolean) OR c.branch_id = ANY(:branches))"
                " AND (c.name ILIKE :like ESCAPE '\\'"
                "   OR coalesce(sec.name, '') ILIKE :like ESCAPE '\\')"
                " ORDER BY c.level_order, c.name, sec.name LIMIT 60"
            ),
            params,
        )
    ).all()
    items: list[SearchItemOut] = []
    seen_classes: set[UUID] = set()
    for r in rows:
        if r.class_id not in seen_classes:
            seen_classes.add(r.class_id)
            total = sum(x.parent_count for x in rows if x.class_id == r.class_id)
            items.append(
                SearchItemOut(
                    kind="class",
                    name=r.class_name,
                    subtitle=f"{total} parents",
                    class_id=r.class_id,
                    branch_id=r.branch_id,
                    parent_count=int(total),
                )
            )
        if r.section_id is not None:
            items.append(
                SearchItemOut(
                    kind="section",
                    name=f"{r.class_name} {r.section_name}",
                    subtitle=f"{r.parent_count} parents",
                    class_id=r.class_id,
                    section_id=r.section_id,
                    branch_id=r.branch_id,
                    parent_count=int(r.parent_count),
                )
            )
    return items[:40]


# ---- Create ----


@router.post("/groups", status_code=201, operation_id="createChatGroup")
async def create_group(
    body: GroupCreateIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
    response: Response,
) -> ChatConversationOut:
    """Office starts a conversation, any time. Class-parents and
    teachers groups are persistent per class/section (re-opening syncs
    new members in, never resurrects someone the office removed);
    individual reuses the existing pair thread; custom is always new."""
    response.headers["Cache-Control"] = "no-store"
    branches = _branches(access) or frozenset()
    place = None
    if body.class_id is not None or body.section_id is not None:
        if body.class_id is None:
            raise not_found("class")
        place = await _class_place(db, body.class_id, body.section_id)
        if not _in_scope(branches, place.branch_id):
            raise not_found("class")

    people: list[tuple[UUID, Kind, str]] = []
    title = (body.title or "").strip()
    if body.kind == "class_parents":
        if place is None:
            raise HTTPException(status_code=422, detail="class_id is required")
        people = await _class_parents(db, place.class_id, place.section_id)
        title = title or (
            f"{place.class_name} {place.section_name} parents"
            if place.section_name
            else f"{place.class_name} parents"
        )
    elif body.kind == "teachers":
        people = await _teachers_of(
            db, place.class_id if place else None, place.section_id if place else None, branches
        )
        title = title or (
            f"{place.class_name} {place.section_name} teachers"
            if place and place.section_name
            else f"{place.class_name} teachers"
            if place
            else "All teachers"
        )
    people += await resolve_participants(db, body.participants, branches)
    # The creator always speaks as the office in what they start.
    people = [p for p in people if p[0] != access.user_id]
    people.append((access.user_id, "office", "School office"))
    if body.kind == "individual" and len(people) != 2:
        raise HTTPException(
            status_code=422, detail="an individual conversation needs exactly one person"
        )
    if body.kind == "custom" and len(people) < 2:
        raise HTTPException(status_code=422, detail="add at least one person")
    if not title:
        title = people[0][2] if body.kind == "individual" else "Group conversation"
    branch_id = place.branch_id if place else None

    existing_id: UUID | None = None
    if body.kind in ("class_parents", "teachers") and place is not None:
        existing_id = (
            await db.session.execute(
                text(
                    "SELECT id FROM chat_conversations"
                    " WHERE conversation_kind = 'group' AND group_kind = :kind"
                    " AND class_id = :class"
                    " AND section_id IS NOT DISTINCT FROM CAST(:section AS uuid)"
                ),
                {"kind": body.kind, "class": place.class_id, "section": place.section_id},
            )
        ).scalar_one_or_none()
    elif body.kind == "individual":
        other = people[0][0]
        existing_id = (
            await db.session.execute(
                text(
                    "SELECT c.id FROM chat_conversations c"
                    " WHERE c.conversation_kind = 'group' AND c.group_kind = 'individual'"
                    " AND EXISTS (SELECT 1 FROM chat_participants pp"
                    "   WHERE pp.conversation_id = c.id AND pp.user_id = :me AND pp.is_active)"
                    " AND EXISTS (SELECT 1 FROM chat_participants pp"
                    "   WHERE pp.conversation_id = c.id AND pp.user_id = :other AND pp.is_active)"
                    " ORDER BY c.created_at LIMIT 1"
                ),
                {"me": access.user_id, "other": other},
            )
        ).scalar_one_or_none()

    if existing_id is not None:
        conversation_id = existing_id
        response.status_code = 200
        # Sync in people who were never members; removed stays removed.
        await _add_participants(db, conversation_id, people, reactivate=False)
    else:
        conversation_id = (
            await db.session.execute(
                text(
                    "INSERT INTO chat_conversations"
                    " (branch_id, counterparty_type, conversation_kind, group_kind,"
                    "  title, class_id, section_id)"
                    " VALUES (:branch, 'group', 'group', :kind, :title, :class, :section)"
                    " RETURNING id"
                ),
                {
                    "branch": branch_id,
                    "kind": body.kind,
                    "title": title[:120],
                    "class": place.class_id if place else None,
                    "section": place.section_id if place else None,
                },
            )
        ).scalar_one()
        await _add_participants(db, conversation_id, people, reactivate=True)

    row = await _fetch(db, staff_scope(access), conversation_id, access.user_id, "staff")
    if body.first_message:
        if row.is_blocked:
            raise HTTPException(
                status_code=409, detail="this conversation is blocked by the office"
            )

        async def recheck() -> bool:
            return True  # creator participant, validated above

        await common.send_message(
            db,
            row,
            sender_kind="office",
            sender_name="School office",
            body=body.first_message,
            recheck=recheck,
        )
        row = await _fetch(db, staff_scope(access), conversation_id, access.user_id, "staff")
    return await _out(db, access, row)


# ---- Participants (office manages; members may read the list) ----


async def _group_row(db: CurrentTenantDB, access: Access, cid: UUID) -> Any:
    row = await _fetch(db, staff_scope(access), cid, access.user_id, "staff")
    if row.conversation_kind != "group":
        raise not_found("conversation")
    return row


@router.get("/groups/{conversation_id}/participants", operation_id="listChatParticipants")
async def list_participants(
    conversation_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
    response: Response,
) -> list[ParticipantOut]:
    response.headers["Cache-Control"] = "no-store"
    await _group_row(db, access, conversation_id)
    rows = (
        await db.session.execute(
            text(
                "SELECT user_id, participant_kind, display_name, is_active"
                " FROM chat_participants WHERE conversation_id = :cid"
                " ORDER BY is_active DESC, participant_kind, display_name"
            ),
            {"cid": conversation_id},
        )
    ).all()
    return [
        ParticipantOut(
            user_id=r.user_id, kind=r.participant_kind, name=r.display_name, is_active=r.is_active
        )
        for r in rows
    ]


@router.post("/groups/{conversation_id}/participants", operation_id="addChatParticipants")
async def add_participants(
    conversation_id: UUID,
    body: ParticipantsIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
    response: Response,
) -> list[ParticipantOut]:
    response.headers["Cache-Control"] = "no-store"
    await _group_row(db, access, conversation_id)
    branches = _branches(access) or frozenset()
    people = await resolve_participants(db, body.participants, branches)
    await _add_participants(db, conversation_id, people, reactivate=True)
    return await list_participants(conversation_id, db, access, response)


@router.delete(
    "/groups/{conversation_id}/participants/{user_id}",
    operation_id="removeChatParticipant",
)
async def remove_participant(
    conversation_id: UUID,
    user_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
    response: Response,
) -> list[ParticipantOut]:
    """Soft-remove: they stop seeing/sending at once; past messages keep
    their name. The last active participant cannot be removed."""
    response.headers["Cache-Control"] = "no-store"
    await _group_row(db, access, conversation_id)
    active = (
        await db.session.execute(
            text(
                "SELECT count(*) FROM chat_participants WHERE conversation_id = :cid AND is_active"
            ),
            {"cid": conversation_id},
        )
    ).scalar_one()
    target = (
        await db.session.execute(
            text(
                "SELECT is_active FROM chat_participants"
                " WHERE conversation_id = :cid AND user_id = :uid"
            ),
            {"cid": conversation_id, "uid": user_id},
        )
    ).scalar_one_or_none()
    if target is None:
        raise not_found("participant")
    if target and active <= 1:
        raise HTTPException(status_code=409, detail="a conversation needs one participant")
    if target:
        await db.session.execute(
            text(
                "UPDATE chat_participants SET is_active = false, removed_at = now()"
                " WHERE conversation_id = :cid AND user_id = :uid"
            ),
            {"cid": conversation_id, "uid": user_id},
        )
    return await list_participants(conversation_id, db, access, response)


# ---- Polling (realtime) ----


async def poll_for(
    db: CurrentTenantDB, scope: Scope, cid: UUID, viewer: UUID, side: Any, since_seq: int
) -> PollOut:
    row = await _fetch(db, scope, cid, viewer, side)
    messages = await common.list_messages(
        db.session, row, before_seq=None, limit=100, after_seq=since_seq
    )
    last = (
        await db.session.execute(
            text("SELECT coalesce(max(seq), 0) FROM chat_messages WHERE conversation_id = :cid"),
            {"cid": cid},
        )
    ).scalar_one()
    return PollOut(
        conversation=common.conversation_out(row, can_send=not row.is_blocked),
        messages=messages,
        unread_count=row.unread_count,
        last_seq=int(last),
    )


@router.get("/conversations/{conversation_id}/poll", operation_id="pollChatConversation")
async def poll_conversation(
    conversation_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard_any(VIEW, MANAGE)],
    response: Response,
    since_seq: int = Query(default=0, ge=0),
) -> PollOut:
    """Light realtime poll for staff: new messages + unread/seen state."""
    response.headers["Cache-Control"] = "no-store"
    scope = Scope(participant=True, office_branches=_branches(access))
    return await poll_for(db, scope, conversation_id, access.user_id, "staff", since_seq)


@router.get("/unread-summary", operation_id="chatUnreadSummary")
async def unread_summary(
    db: CurrentTenantDB,
    access: Annotated[Access, guard_any(VIEW, MANAGE)],
    response: Response,
) -> UnreadSummaryOut:
    response.headers["Cache-Control"] = "no-store"
    rows = await common.fetch_conversations(
        db.session,
        staff_scope(access),
        viewer_id=access.user_id,
        side="staff",
        limit=100,
    )
    items = [await _out(db, access, row) for row in rows]
    return UnreadSummaryOut(total_unread=sum(i.unread_count for i in items), conversations=items)
