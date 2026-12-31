"""Live-class reminders: queueing (in the class write's transaction)
and the worker half of the `live_class_reminders` queue.

Scheduling a live class — one-off or a weekly-series occurrence,
whole section or selected students — queues one reminder per
recipient login: the recipient students' parents, plus the host
teacher. It is due 15 minutes before the class starts, when the
join window opens. `sync_reminders` is the single reconcile point:
every create/edit/cancel (single or this-and-future series) calls it
in the same transaction, and it makes the queue match the class as
it now stands — recipients added get a row, recipients removed and
cancelled classes have their pending rows cancelled, a moved class
moves its pending rows (and re-queues an already-sent reminder at
the new time), an unchanged class changes nothing. Enqueueing is
idempotent: unique per (session, recipient login, kind).

The worker claims due rows per school (SKIP LOCKED + lease,
chat_notifications / attendance_alerts pattern), rechecks
eligibility at send — module + flag on, school not suspended, login
active, a parent still guardian-linked to a student who is still a
recipient (enrolled in the section; selected-students rows still
active) with `parent_portal` on, the teacher still the active host
with the LMS pen — and sends a generic Web Push: school name +
"live class soon", never the meeting link, never a child's name,
never the class title. Nothing is sent more than 5 minutes after
the class starts (expired), and a row whose class moved later
without the queue moving (defence in depth; sync should prevent it)
is rescheduled instead of sent early. Attempted sends are capped
for the life of a (session, recipient) row (MAX_SENDS, counted at
claim and never reset by an edit), so moving a class again and
again after its reminder went out cannot push a family repeatedly.
"""

import asyncio
import json
import logging
import random
import time
from collections.abc import Iterable
from dataclasses import dataclass, field
from datetime import UTC, datetime, timedelta
from typing import Any
from uuid import UUID, uuid4

import httpx
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, AsyncSession

from app.core import push, push_text
from app.core.flags import enabled_flags
from app.core.parents import FLAG as PARENT_FLAG
from app.core.tenancy import set_job_context

FLAG = "lms_live_classes"  # same flag as live.py (kept local: live imports sync_reminders)

logger = logging.getLogger("app.lms.reminders")

KIND = "before_15m"
REMIND_BEFORE = timedelta(minutes=15)  # = the join window opening
# A reminder may still go out this long after the start (worker was
# down, class created at the last minute); after that it expires.
SEND_GRACE = timedelta(minutes=5)
MAX_ATTEMPTS = 5
# Lifetime cap per (session, recipient): attempted sends are counted
# at claim and never reset by an edit, so repeatedly moving a class
# after its reminder went out cannot push the same family again and
# again. Retries of one queueing count too (conservative on purpose).
MAX_SENDS = 3
BACKOFF_MINUTES = (1, 5, 15, 30)
BATCH = 50
LEASE_MINUTES = 5
RUN_SECONDS = 45.0
KEEP_DAYS = 90  # reminder rows due longer ago than this are removed at night
PURGE_BATCH = 1000
# Generic on purpose: no meeting link, no child name, no class title.
BODY_PARENT = push_text.BODIES["live_parent"]["en"]  # sent in the school default language
BODY_TEACHER = push_text.BODIES["live_teacher"]["en"]  # (core.push_text)


# ---- Queueing: part of writing the class. Writes rows only. ----


async def _desired(session: AsyncSession, row: Any, now: datetime) -> dict[UUID, str]:
    """Recipient login -> kind ('parent' | 'teacher') for the class as
    it stands now. Empty for a cancelled class, and once the send
    window (start + grace) has passed. A login that is both a
    recipient parent and the host teacher gets the teacher reminder
    only: one push, opening the teacher screen."""
    if row.status != "scheduled" or now > row.starts_at + SEND_GRACE:
        return {}
    parents = (
        await session.execute(
            text(
                "SELECT DISTINCT g.user_id FROM enrollments e"
                " JOIN academic_sessions ses ON ses.id = e.session_id AND ses.is_current"
                " JOIN students stu ON stu.id = e.student_id AND stu.status = 'active'"
                " JOIN student_guardians sg ON sg.student_id = e.student_id"
                " JOIN guardians g ON g.id = sg.guardian_id"
                " JOIN users u ON u.id = g.user_id AND u.status = 'active'"
                " WHERE e.section_id = :sec AND e.status = 'enrolled'"
                " AND (:aud = 'section' OR EXISTS ("
                "   SELECT 1 FROM live_class_recipients r WHERE r.session_id = :s"
                "   AND r.student_id = e.student_id AND r.removed_at IS NULL))"
            ),
            {"sec": row.section_id, "aud": row.audience, "s": row.id},
        )
    ).scalars()
    desired: dict[UUID, str] = {user_id: "parent" for user_id in parents}
    teacher_user = (
        await session.execute(
            text(
                "SELECT st.user_id FROM staff st"
                " JOIN users u ON u.id = st.user_id AND u.status = 'active'"
                " WHERE st.id = :staff AND st.status = 'active'"
            ),
            {"staff": row.teacher_id},
        )
    ).scalar_one_or_none()
    if teacher_user is not None:
        desired[teacher_user] = "teacher"
    return desired


async def sync_reminders(session: AsyncSession, session_ids: Iterable[UUID]) -> None:
    """Make the reminder queue match these classes as they now stand.

    Call in the same transaction as every live-class create, edit and
    cancel (one occurrence or a whole this-and-future series), after
    the session/recipient rows are written. Pending rows for people
    no longer recipients (or a cancelled class) are cancelled; a
    moved start moves pending rows and re-queues sent ones at the
    new due time; a title/link/notes-only edit touches nothing, so
    nobody is reminded twice for the same start."""
    now = datetime.now(UTC)
    for session_id in dict.fromkeys(session_ids):
        row = (
            await session.execute(
                text(
                    "SELECT id, section_id, teacher_id, audience, status, starts_at"
                    " FROM live_class_sessions WHERE id = :id"
                ),
                {"id": session_id},
            )
        ).first()
        if row is None:
            continue
        desired = await _desired(session, row, now)
        # No longer a recipient (or class cancelled/over): never ring.
        # Claimed rows are cancelled too; the worker's record step
        # only marks rows still pending under its claim, so a push
        # already in flight cannot resurrect the row as sent.
        await session.execute(
            text(
                "UPDATE live_class_reminders SET state = 'cancelled', claim = NULL,"
                " claimed_until = NULL WHERE session_id = :s AND kind = :kind"
                " AND state = 'pending'"
                " AND NOT (recipient_user_id = ANY(CAST(:ids AS uuid[])))"
            ),
            {"s": session_id, "kind": KIND, "ids": list(desired)},
        )
        due_at = row.starts_at - REMIND_BEFORE
        if desired:
            # One executemany: a 52-week series for a full section is
            # thousands of rows, still one statement batch per class.
            await session.execute(
                text(
                    "INSERT INTO live_class_reminders"
                    " (session_id, recipient_user_id, recipient_kind, kind, due_at)"
                    " VALUES (:s, :uid, :rk, :kind, :due)"
                    " ON CONFLICT (tenant_id, session_id, recipient_user_id, kind)"
                    " DO UPDATE SET recipient_kind = EXCLUDED.recipient_kind,"
                    "   due_at = EXCLUDED.due_at, state = 'pending',"
                    "   attempts = CASE WHEN live_class_reminders.state = 'pending'"
                    "     AND live_class_reminders.due_at = EXCLUDED.due_at"
                    "     THEN live_class_reminders.attempts ELSE 0 END,"
                    "   claim = CASE WHEN live_class_reminders.state = 'pending'"
                    "     AND live_class_reminders.due_at = EXCLUDED.due_at"
                    "     THEN live_class_reminders.claim ELSE NULL END,"
                    "   claimed_until = CASE WHEN live_class_reminders.state = 'pending'"
                    "     AND live_class_reminders.due_at = EXCLUDED.due_at"
                    "     THEN live_class_reminders.claimed_until ELSE NULL END,"
                    "   sent_at = CASE WHEN live_class_reminders.state = 'pending'"
                    "     AND live_class_reminders.due_at = EXCLUDED.due_at"
                    "     THEN live_class_reminders.sent_at ELSE NULL END"
                    # Revive a dead row for a current recipient, move a
                    # pending/sent row whose start moved, fix the kind
                    # of a pending row. Anything else (same due, still
                    # pending or already sent) is left exactly as is.
                    " WHERE (live_class_reminders.state IN"
                    "     ('cancelled', 'skipped', 'expired', 'no_phone', 'failed')"
                    "   OR (live_class_reminders.due_at <> EXCLUDED.due_at"
                    "     AND live_class_reminders.state IN ('pending', 'sent'))"
                    "   OR (live_class_reminders.recipient_kind <> EXCLUDED.recipient_kind"
                    "     AND live_class_reminders.state = 'pending'))"
                    # A recipient who already used the lifetime send
                    # budget is never re-queued by another edit/move.
                    " AND live_class_reminders.send_count < :max_sends"
                ),
                [
                    {
                        "s": session_id,
                        "uid": user_id,
                        "rk": recipient_kind,
                        "kind": KIND,
                        "due": due_at,
                        "max_sends": MAX_SENDS,
                    }
                    for user_id, recipient_kind in desired.items()
                ],
            )


# ---- The worker ----


@dataclass
class _Message:
    reminder_id: UUID
    payload: bytes
    topic: str
    ttl: int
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
    "SELECT n.id, n.session_id, n.recipient_user_id, n.recipient_kind, n.attempts, n.send_count,"
    " s.starts_at, s.ends_at, s.status AS session_status, s.audience, s.section_id,"
    " s.teacher_id, c.branch_id"
    " FROM live_class_reminders n"
    " JOIN live_class_sessions s ON s.id = n.session_id"
    " JOIN sections sec ON sec.id = s.section_id"
    " JOIN classes c ON c.id = sec.class_id"
    " WHERE n.state = 'pending' AND n.due_at <= now()"
    " AND (n.claimed_until IS NULL OR n.claimed_until < now())"
    " ORDER BY n.due_at, n.id LIMIT :n FOR NO KEY UPDATE OF n SKIP LOCKED"
)


async def _claim(engine: AsyncEngine, tenant_id: UUID, can_send: bool) -> _Batch | None:
    async with engine.begin() as conn:
        await _context(conn, tenant_id)
        if (await conn.execute(text("SELECT current_user"))).scalar_one() != "fss_app":
            raise RuntimeError("live-class reminders must be sent as fss_app")  # RLS scopes
        school = (
            await conn.execute(
                text(
                    "SELECT t.name, t.status, b.logo_key,"
                    " coalesce(b.default_locale, 'en') AS default_locale FROM tenants t"
                    " LEFT JOIN tenant_branding b ON b.tenant_id = t.id"
                )
            )
        ).one()
        # Sweep first: a cancelled class never rings, and nothing is
        # sent after start + grace, however long the worker was down.
        await conn.execute(
            text(
                "UPDATE live_class_reminders n SET state = 'cancelled', claim = NULL,"
                " claimed_until = NULL FROM live_class_sessions s"
                " WHERE s.id = n.session_id AND n.state = 'pending'"
                " AND s.status = 'cancelled'"
            )
        )
        await conn.execute(
            text(
                "UPDATE live_class_reminders n SET state = 'expired', claim = NULL,"
                " claimed_until = NULL FROM live_class_sessions s"
                " WHERE s.id = n.session_id AND n.state = 'pending'"
                " AND now() > s.starts_at + make_interval(mins => :grace)"
            ),
            {"grace": int(SEND_GRACE.total_seconds() // 60)},
        )
        module_on = (
            await conn.execute(text("SELECT enabled FROM tenant_modules WHERE module_key = 'lms'"))
        ).scalar_one_or_none()
        flags = await enabled_flags(conn)
        on = bool(module_on) and FLAG in flags and school.status != "suspended"
        portal_on = PARENT_FLAG in flags
        if on and not can_send:
            return None  # push not set up: rows wait, then expire
        due = (await conn.execute(_DUE, {"n": BATCH})).all()
        if not due:
            return None
        now = datetime.now(UTC)
        # Eligibility rechecked at claim, mirroring who may see/join
        # the class in live.py: a queued reminder never rings a
        # parent whose link, enrollment, recipient row, role or
        # parent_portal went away, nor a teacher who is no longer
        # the active host with the LMS pen in the class's branch.
        details = {
            r.id: r
            for r in await conn.execute(
                text(
                    "SELECT n.id,"
                    " u.status = 'active'"
                    "   AND NOT coalesce(u.temp_password_expires_at <= now(), false)"
                    "   AS login_ok,"
                    " CASE n.recipient_kind"
                    "  WHEN 'parent' THEN CAST(:portal AS boolean)"
                    "    AND EXISTS (SELECT 1 FROM user_roles ur"
                    "      JOIN roles r ON r.id = ur.role_id"
                    "      WHERE ur.user_id = n.recipient_user_id AND r.key = 'parent')"
                    "    AND EXISTS (SELECT 1 FROM enrollments e"
                    "      JOIN academic_sessions ses ON ses.id = e.session_id"
                    "        AND ses.is_current"
                    "      JOIN students stu ON stu.id = e.student_id"
                    "        AND stu.status = 'active'"
                    "      JOIN student_guardians sg ON sg.student_id = e.student_id"
                    "      JOIN guardians g ON g.id = sg.guardian_id"
                    "        AND g.user_id = n.recipient_user_id"
                    "      WHERE e.section_id = s.section_id AND e.status = 'enrolled'"
                    "        AND (s.audience = 'section' OR EXISTS ("
                    "          SELECT 1 FROM live_class_recipients rc"
                    "          WHERE rc.session_id = s.id"
                    "            AND rc.student_id = e.student_id"
                    "            AND rc.removed_at IS NULL)))"
                    "  ELSE EXISTS (SELECT 1 FROM staff st"
                    "      WHERE st.id = s.teacher_id"
                    "        AND st.user_id = n.recipient_user_id"
                    "        AND st.status = 'active')"
                    "    AND EXISTS (SELECT 1 FROM user_roles ur"
                    "      JOIN roles r ON r.id = ur.role_id"
                    "      LEFT JOIN role_permissions rp ON rp.role_id = r.id"
                    "        AND rp.permission_key IN ('lms.write', 'lms.manage')"
                    "      JOIN sections sec2 ON sec2.id = s.section_id"
                    "      JOIN classes c2 ON c2.id = sec2.class_id"
                    "      WHERE ur.user_id = n.recipient_user_id"
                    "        AND (ur.branch_id IS NULL OR ur.branch_id = c2.branch_id)"
                    "        AND (rp.permission_key IS NOT NULL"
                    "          OR (r.is_system AND r.key = 'admin')))"
                    " END AS eligible"
                    " FROM live_class_reminders n"
                    " JOIN users u ON u.id = n.recipient_user_id"
                    " JOIN live_class_sessions s ON s.id = n.session_id"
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
            if not on or not d.login_ok or not d.eligible or row.session_status != "scheduled":
                state = "skipped"  # off, gone, or no longer a recipient/host
            elif row.starts_at - REMIND_BEFORE > now + timedelta(minutes=1):
                # The class moved later but this row did not (sync
                # should prevent it): wait for the real due time.
                due_at = row.starts_at - REMIND_BEFORE
            elif now > row.starts_at + SEND_GRACE:
                state = "expired"
            elif row.send_count >= MAX_SENDS:
                state = "failed"  # lifetime send budget used up (see MAX_SENDS)
            elif row.recipient_user_id not in phones:
                state = "no_phone"
            elif row.attempts >= MAX_ATTEMPTS:
                state = "failed"
            else:
                claim = token
                body = {
                    "v": 1,
                    "title": school.name,
                    "body": push_text.body(
                        "live_teacher" if row.recipient_kind == "teacher" else "live_parent",
                        school.default_locale,
                    ),
                    "icon": school.logo_key,
                    "url": (
                        "/teacher/live-classes"
                        if row.recipient_kind == "teacher"
                        else "/parent/live-classes"
                    ),
                    "tag": f"live-class-{row.session_id}",
                }
                ttl = max(
                    60,
                    int((row.starts_at + SEND_GRACE - now).total_seconds()),
                )
                messages.append(
                    _Message(
                        row.id,
                        json.dumps(body, ensure_ascii=False).encode(),
                        push.topic_for(f"{tenant_id}:{row.id}"),
                        ttl,
                        phones[row.recipient_user_id],
                    )
                )
            decisions.append({"id": row.id, "state": state, "claim": claim, "due": due_at})
        await conn.execute(
            text(
                "UPDATE live_class_reminders SET state = CAST(:state AS text),"
                " claim = CAST(:claim AS uuid),"
                " claimed_until = CASE WHEN CAST(:claim AS uuid) IS NULL THEN NULL"
                "   ELSE now() + make_interval(mins => :lease) END,"
                " due_at = coalesce(CAST(:due AS timestamptz), due_at),"
                " attempts = attempts + CASE WHEN CAST(:claim AS uuid) IS NULL"
                "   THEN 0 ELSE 1 END,"
                " send_count = send_count + CASE WHEN CAST(:claim AS uuid) IS NULL"
                "   THEN 0 ELSE 1 END"
                " WHERE id = :id AND state = 'pending'"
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
                    "SELECT id, attempts FROM live_class_reminders WHERE id = ANY(:ids)"
                    " ORDER BY id FOR NO KEY UPDATE"
                ),
                {"ids": [m.reminder_id for m in batch.messages]},
            )
        }
        gone: list[dict[str, Any]] = []
        for m in batch.messages:
            gone += [
                {"id": p.id, "p": p.p256dh}
                for p, r in zip(m.phones, m.results, strict=True)
                if r == "gone"
            ]
            if m.reminder_id not in attempts:
                continue
            if "ok" in m.results:
                # Only a row still pending under this claim counts: a
                # class cancelled/moved mid-send already reconciled
                # the row, and it must not flip back to sent.
                updated = await conn.execute(
                    text(
                        "UPDATE live_class_reminders SET state = 'sent', sent_at = now(),"
                        " claim = NULL, claimed_until = NULL"
                        " WHERE id = :id AND claim = :claim AND state = 'pending'"
                    ),
                    {"id": m.reminder_id, "claim": batch.token},
                )
                sent += updated.rowcount
                continue
            if "retry" in m.results and attempts[m.reminder_id] < MAX_ATTEMPTS:
                backoff = BACKOFF_MINUTES[min(attempts[m.reminder_id], 4) - 1]
                await conn.execute(
                    text(
                        "UPDATE live_class_reminders SET state = 'pending', claim = NULL,"
                        " claimed_until = NULL,"
                        " due_at = now() + make_interval(mins => :mins)"
                        " WHERE id = :id AND claim = :claim AND state = 'pending'"
                    ),
                    {"id": m.reminder_id, "claim": batch.token, "mins": backoff},
                )
                continue
            state = "no_phone" if all(r == "gone" for r in m.results) else "failed"
            await conn.execute(
                text(
                    "UPDATE live_class_reminders SET state = CAST(:state AS text),"
                    " claim = NULL, claimed_until = NULL"
                    " WHERE id = :id AND claim = :claim AND state = 'pending'"
                ),
                {"id": m.reminder_id, "claim": batch.token, "state": state},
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
                            ttl=m.ttl,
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
                            "event": "live_class_reminders_failed",
                            "tenant_id": str(tenant_id),
                            "error": type(exc).__name__,
                        }
                    )
                )

        await asyncio.gather(*(school(t) for t in ids))
    return totals


# ---- Retention (the nightly cleanup) ----


async def purge_old(engine: AsyncEngine) -> int:
    """Delete reminder rows due more than KEEP_DAYS ago, in every
    school. Keyed on due_at, not created_at: a weekly series queues
    occurrences months ahead, and those future reminders must survive
    however long ago the series was created."""
    async with engine.begin() as conn:
        ids = list((await conn.execute(text("SELECT fee_check_school_ids()"))).scalars())
    removed = 0
    for tenant_id in ids:
        try:
            while True:
                async with engine.begin() as conn:
                    await _context(conn, tenant_id)
                    n = (
                        await conn.execute(
                            text(
                                "DELETE FROM live_class_reminders WHERE id IN"
                                " (SELECT id FROM live_class_reminders"
                                "  WHERE due_at < now() - make_interval(days => :days)"
                                "  LIMIT :n)"
                            ),
                            {"days": KEEP_DAYS, "n": PURGE_BATCH},
                        )
                    ).rowcount
                removed += n
                if n < PURGE_BATCH:
                    break
        except Exception as exc:  # one school's failure must not keep the others' rows
            logger.error(
                "live-class reminder cleanup failed for school %s (%s)",
                tenant_id,
                type(exc).__name__,
            )
    return removed
