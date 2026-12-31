"""Chat push delivery: the worker half of the `chat_notifications` queue.

Sending a message only writes queue rows (common._enqueue_push, in the
send's transaction). The worker claims due rows per school (SKIP LOCKED
+ lease, attendance-alerts pattern), sends a generic Web Push — school
name + "new message", never the message text or a child's name — and
marks the row. Quiet hours delay: a row that comes due inside quiet
hours (settings changed since enqueue) is rescheduled to the next
opening instead of sent. A recipient who already read the message, a
blocked conversation, or the module/flag switched off all skip the
push; nothing is sent after 3 days (expired). Recipient eligibility is
rechecked at claim (security S4): a queued push never rings a parent
whose link/role/parent_portal went away, a teacher who no longer
teaches the child at the thread's branch (or lost chat.view / active
staff), or an office holder who lost chat.manage at that branch.
"""

import asyncio
import json
import logging
import random
import time
from dataclasses import dataclass, field
from datetime import timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine

from app.core import push, push_text
from app.core.flags import enabled_flags
from app.core.tenancy import set_job_context
from app.modules.chat.common import FLAG, is_quiet, load_settings, next_open

logger = logging.getLogger("app.chat.notifications")

MAX_ATTEMPTS = 5
BACKOFF_MINUTES = (1, 5, 15, 30)
BATCH = 20
LEASE_MINUTES = 5
RUN_SECONDS = 45.0
EXPIRE_DAYS = 3
BODY = push_text.BODIES["chat"]["en"]  # sent in the school default language (core.push_text)


@dataclass
class _Message:
    notification_id: UUID
    payload: bytes
    topic: str
    phones: list[push.Phone]
    results: list[push.Sent | None] = field(default_factory=list)


@dataclass
class _Batch:
    token: UUID
    messages: list[_Message]
    more: bool


async def _context(conn: AsyncConnection, tenant_id: UUID) -> None:
    await set_job_context(conn, tenant_id)
    await conn.execute(text("SET LOCAL statement_timeout = '30s'"))


_DUE = text(
    "SELECT n.id, n.conversation_id, n.recipient_user_id, n.recipient_kind,"
    " n.attempts, n.created_at, c.student_id, c.conversation_kind, c.is_blocked, m.seq"
    " FROM chat_notifications n"
    " JOIN chat_conversations c ON c.id = n.conversation_id"
    " JOIN chat_messages m ON m.id = n.message_id"
    " WHERE n.state = 'pending' AND n.due_at <= now()"
    " AND (n.claimed_until IS NULL OR n.claimed_until < now())"
    " ORDER BY n.due_at, n.id LIMIT :n FOR NO KEY UPDATE OF n SKIP LOCKED"
)


def _url(kind: str, student_id: UUID | None, conversation_id: UUID | None = None) -> str:
    if kind == "parent":
        if student_id is None and conversation_id is not None:
            return f"/parent/chat/{conversation_id}"
        return f"/parent/chat?child={student_id}"
    return "/teacher/chat" if kind == "teacher" else "/admin/chat"


async def _claim(engine: AsyncEngine, tenant_id: UUID, can_send: bool) -> _Batch | None:
    async with engine.begin() as conn:
        await _context(conn, tenant_id)
        if (await conn.execute(text("SELECT current_user"))).scalar_one() != "fss_app":
            raise RuntimeError("chat pushes must be sent as fss_app")  # RLS scopes queries
        school = (
            await conn.execute(
                text(
                    "SELECT t.name, t.status, b.logo_key,"
                    " coalesce(b.default_locale, 'en') AS default_locale FROM tenants t"
                    " LEFT JOIN tenant_branding b ON b.tenant_id = t.id"
                )
            )
        ).one()
        await conn.execute(
            text(
                "UPDATE chat_notifications SET state = 'expired', claim = NULL,"
                " claimed_until = NULL WHERE state = 'pending'"
                " AND created_at < now() - make_interval(days => :days)"
            ),
            {"days": EXPIRE_DAYS},
        )
        module_on = (
            await conn.execute(text("SELECT enabled FROM tenant_modules WHERE module_key = 'chat'"))
        ).scalar_one_or_none()
        flags = await enabled_flags(conn)
        on = bool(module_on) and FLAG in flags
        portal_on = "parent_portal" in flags
        on = on and school.status != "suspended"
        if on and not can_send:
            return None  # push not set up: rows wait, then expire
        due = (await conn.execute(_DUE, {"n": BATCH})).all()
        if not due:
            return None
        settings, local_now = await load_settings(conn)
        quiet = is_quiet(settings, local_now)
        opens = next_open(settings, local_now)
        details = {
            r.id: r
            for r in await conn.execute(
                text(
                    "SELECT n.id,"
                    " u.status = 'active'"
                    "   AND NOT coalesce(u.temp_password_expires_at <= now(), false)"
                    "   AS login_ok,"
                    " coalesce((SELECT max(rd.last_read_seq) FROM chat_reads rd"
                    "   WHERE rd.conversation_id = n.conversation_id"
                    "     AND rd.user_id = n.recipient_user_id), 0) AS read_seq,"
                    # Eligibility rechecked at claim (security S4), mirroring
                    # common.can_send / eligible_teachers / office_holders.
                    " (c.conversation_kind = 'group' AND EXISTS ("
                    "   SELECT 1 FROM chat_participants pp"
                    "   WHERE pp.conversation_id = c.id"
                    "     AND pp.user_id = n.recipient_user_id AND pp.is_active"
                    "     AND pp.participant_kind = n.recipient_kind"
                    "     AND (n.recipient_kind <> 'parent'"
                    "       OR CAST(:portal AS boolean))))"
                    " OR CASE n.recipient_kind"
                    "  WHEN 'parent' THEN CAST(:portal AS boolean)"
                    "    AND n.recipient_user_id = c.parent_user_id"
                    "    AND EXISTS (SELECT 1 FROM student_guardians sg"
                    "      JOIN guardians g ON g.id = sg.guardian_id"
                    "      WHERE sg.student_id = c.student_id"
                    "        AND g.user_id = n.recipient_user_id)"
                    "    AND EXISTS (SELECT 1 FROM user_roles ur"
                    "      JOIN roles r ON r.id = ur.role_id"
                    "      WHERE ur.user_id = n.recipient_user_id AND r.key = 'parent')"
                    "  WHEN 'teacher' THEN c.counterparty_type = 'teacher'"
                    "    AND EXISTS (SELECT 1 FROM staff st"
                    "      JOIN students s ON s.id = c.student_id AND s.status = 'active'"
                    "      JOIN enrollments e ON e.student_id = s.id"
                    "        AND e.status = 'enrolled'"
                    "      JOIN academic_sessions ses ON ses.id = e.session_id"
                    "        AND ses.is_current"
                    "      JOIN sections sec ON sec.id = e.section_id"
                    "      JOIN classes cl ON cl.id = sec.class_id"
                    "        AND cl.branch_id = c.branch_id"
                    "      WHERE st.id = c.staff_id"
                    "        AND st.user_id = n.recipient_user_id"
                    "        AND st.status = 'active'"
                    "        AND (sec.class_teacher_id = st.id OR EXISTS"
                    "          (SELECT 1 FROM teaching_assignments ta"
                    "           WHERE ta.staff_id = st.id AND ta.section_id = sec.id))"
                    "        AND EXISTS (SELECT 1 FROM user_roles ur"
                    "          JOIN roles r ON r.id = ur.role_id"
                    "          LEFT JOIN role_permissions rp ON rp.role_id = r.id"
                    "            AND rp.permission_key = 'chat.view'"
                    "          WHERE ur.user_id = n.recipient_user_id"
                    "            AND (ur.branch_id IS NULL OR ur.branch_id = c.branch_id)"
                    "            AND (rp.permission_key IS NOT NULL"
                    "              OR (r.is_system AND r.key = 'admin'))))"
                    "  ELSE c.counterparty_type = 'office'"
                    "    AND EXISTS (SELECT 1 FROM user_roles ur"
                    "      JOIN roles r ON r.id = ur.role_id"
                    "      LEFT JOIN role_permissions rp ON rp.role_id = r.id"
                    "        AND rp.permission_key = 'chat.manage'"
                    "      WHERE ur.user_id = n.recipient_user_id"
                    "        AND (ur.branch_id IS NULL OR ur.branch_id = c.branch_id)"
                    "        AND (rp.permission_key IS NOT NULL"
                    "          OR (r.is_system AND r.key = 'admin')))"
                    " END AS eligible"
                    " FROM chat_notifications n"
                    " JOIN users u ON u.id = n.recipient_user_id"
                    " JOIN chat_conversations c ON c.id = n.conversation_id"
                    " WHERE n.id = ANY(:ids)"
                ),
                {"ids": [r.id for r in due], "portal": portal_on},
            )
        }
        phones: dict[UUID, list[push.Phone]] = {}
        for p in await conn.execute(
            text(
                "SELECT p.id, p.user_id, p.endpoint, p.p256dh, p.auth"
                " FROM push_subscriptions p"
                " JOIN users u ON u.id = p.user_id AND u.token_version = p.token_version"
                " WHERE p.user_id = ANY(:users)"
            ),
            {"users": list({r.recipient_user_id for r in due})},
        ):
            phones.setdefault(p.user_id, []).append(push.Phone(p.id, p.endpoint, p.p256dh, p.auth))
        token = uuid4()
        messages: list[_Message] = []
        decisions: list[dict[str, Any]] = []
        for row in due:
            d = details[row.id]
            state, claim, due_at = "pending", None, None
            if (
                not on
                or not d.login_ok
                or not d.eligible
                or row.is_blocked
                or d.read_seq >= row.seq
            ):
                state = "skipped"  # off, gone, ineligible, blocked, or already read
            elif quiet and opens is not None:
                due_at = opens  # settings moved: wait for the next opening
            elif row.recipient_user_id not in phones:
                state = "no_phone"
            elif row.attempts >= MAX_ATTEMPTS:
                state = "failed"
            else:
                claim = token
                body = {
                    "v": 1,
                    "title": school.name,
                    "body": push_text.body("chat", school.default_locale),
                    "icon": school.logo_key,
                    "url": _url(row.recipient_kind, row.student_id, row.conversation_id),
                    "tag": f"chat-{row.conversation_id}",
                }
                messages.append(
                    _Message(
                        row.id,
                        json.dumps(body, ensure_ascii=False).encode(),
                        push.topic_for(f"{tenant_id}:{row.id}"),
                        phones[row.recipient_user_id],
                    )
                )
            decisions.append({"id": row.id, "state": state, "claim": claim, "due": due_at})
        await conn.execute(
            text(
                "UPDATE chat_notifications SET state = CAST(:state AS text),"
                " claim = CAST(:claim AS uuid),"
                " claimed_until = CASE WHEN CAST(:claim AS uuid) IS NULL THEN NULL"
                "   ELSE now() + make_interval(mins => :lease) END,"
                " due_at = coalesce(CAST(:due AS timestamptz), due_at),"
                " attempts = attempts + CASE WHEN CAST(:claim AS uuid) IS NULL"
                "   THEN 0 ELSE 1 END"
                " WHERE id = :id"
            ),
            [{**d, "lease": LEASE_MINUTES} for d in decisions],
        )
    return _Batch(token, messages, len(due) == BATCH)


async def _record(engine: AsyncEngine, tenant_id: UUID, batch: _Batch) -> int:
    sent = 0
    async with engine.begin() as conn:
        await _context(conn, tenant_id)
        attempts = {
            r.id: r.attempts
            for r in await conn.execute(
                text(
                    "SELECT id, attempts FROM chat_notifications WHERE id = ANY(:ids)"
                    " ORDER BY id FOR NO KEY UPDATE"
                ),
                {"ids": [m.notification_id for m in batch.messages]},
            )
        }
        gone: list[dict[str, Any]] = []
        for m in batch.messages:
            gone += [
                {"id": p.id, "p": p.p256dh}
                for p, r in zip(m.phones, m.results, strict=True)
                if r == "gone"
            ]
            if "ok" in m.results:
                sent += 1
                await conn.execute(
                    text(
                        "UPDATE chat_notifications SET state = 'sent', sent_at = now(),"
                        " claim = NULL, claimed_until = NULL"
                        " WHERE id = :id AND claim = :claim"
                    ),
                    {"id": m.notification_id, "claim": batch.token},
                )
                continue
            if "retry" in m.results and attempts[m.notification_id] < MAX_ATTEMPTS:
                backoff = BACKOFF_MINUTES[min(attempts[m.notification_id], 4) - 1]
                await conn.execute(
                    text(
                        "UPDATE chat_notifications SET state = 'pending', claim = NULL,"
                        " claimed_until = NULL,"
                        " due_at = now() + make_interval(mins => :mins)"
                        " WHERE id = :id AND claim = :claim"
                    ),
                    {"id": m.notification_id, "claim": batch.token, "mins": backoff},
                )
                continue
            state = "no_phone" if all(r == "gone" for r in m.results) else "failed"
            await conn.execute(
                text(
                    "UPDATE chat_notifications SET state = CAST(:state AS text),"
                    " claim = NULL, claimed_until = NULL"
                    " WHERE id = :id AND claim = :claim"
                ),
                {"id": m.notification_id, "claim": batch.token, "state": state},
            )
        if gone:
            await conn.execute(
                text("DELETE FROM push_subscriptions WHERE id = :id AND p256dh = :p"), gone
            )
    return sent


async def _deliver_school(
    engine: AsyncEngine, client: httpx.AsyncClient, tenant_id: UUID, deadline: float
) -> dict[str, int]:
    key = push.vapid()
    totals = {"tried": 0, "sent": 0}
    more = True
    while more and time.monotonic() < deadline:
        batch = await _claim(engine, tenant_id, key is not None)
        if batch is None:
            return totals
        more = batch.more
        if key is None or not batch.messages:
            continue
        for m in batch.messages:
            m.results = list(
                await asyncio.gather(
                    *(
                        push.send(
                            client,
                            key,
                            phone,
                            m.payload,
                            ttl=int(timedelta(days=EXPIRE_DAYS).total_seconds()),
                            topic=m.topic,
                        )
                        for phone in m.phones
                    )
                )
            )
        totals["tried"] += len(batch.messages)
        totals["sent"] += await _record(engine, tenant_id, batch)
    return totals


async def deliver_all(
    engine: AsyncEngine, transport: httpx.AsyncBaseTransport | None = None
) -> dict[str, int]:
    """Every school, side by side. `transport` is for tests only."""
    async with engine.begin() as conn:
        ids = list((await conn.execute(text("SELECT fee_check_school_ids()"))).scalars())
    random.SystemRandom().shuffle(ids)
    totals = {"tried": 0, "sent": 0, "errors": 0}
    deadline = time.monotonic() + RUN_SECONDS
    async with push.push_client(transport) as client:

        async def school(tenant_id: UUID) -> None:
            try:
                result = await _deliver_school(engine, client, tenant_id, deadline)
                totals["tried"] += result["tried"]
                totals["sent"] += result["sent"]
            except Exception as exc:  # one school never stops the rest
                totals["errors"] += 1
                logger.error(
                    json.dumps(
                        {
                            "event": "chat_notifications_failed",
                            "tenant_id": str(tenant_id),
                            "error": type(exc).__name__,
                        }
                    )
                )

        await asyncio.gather(*(school(t) for t in ids))
    return totals
