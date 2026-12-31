"""Exam result push: queueing + worker delivery.

Publishing an exam (the unpublished -> published transition in
office.py; re-publishing an already published exam is a no-op and
queues nothing) queues one row per parent login that may read that
published result, in the publish transaction
(`queue_exam_result_push`). Recipients mirror the parent exams
screen exactly (parent.py + core.parents): the `parent` role,
`parent_portal` on, and a guardian link to an active student
enrolled (status `enrolled`) in the exam's session whose section
sat papers in this exam (`exam_papers`). One row per login however
many children sat the exam. The publisher is not special: parents
only are rung, and an office login who is also such a parent rings
like any other parent.

The queue row is keyed (exam, recipient). A pending row keeps its
due time across an unpublish/republish cycle (a flood-capped delay
is not reset or pushed out); a sent row never re-rings for that
exam, so unpublishing to fix marks and republishing cannot ring
parents twice for one result. A row that ended without ringing
(skipped/no_phone/failed/expired — unpublished before send,
eligibility or the portal came back, a phone was registered since)
is requeued by the next publish transition, with its lifetime
send_count kept so the cap cannot be reset. A parent who becomes
eligible later (new link/enrollment, portal switched on) is queued
by the next publish transition; nobody is cancelled at queue time,
because the send-time recheck below is the authority on who may
still read. Deleting an (unpublished) exam cancels its pending
rows and nulls their exam link (`cancel_exam_result_push`, 0064
announcement pattern), so sent rows stay as the ring-cap anchor
instead of blocking the delete or cascading away.

The worker claims due rows per school (SKIP LOCKED + lease, 0064
announcement pattern), rechecks at send — module `exams` + flag
`exams_results` + `parent_portal` still on, school not suspended,
the exam still published, recipient still eligible by the same
SQL, login active, phone on the current token version — and sends
a generic Web Push: school name + "exam results have been
published", never the exam name, marks or a child's name,
deep-linking to `/parent/exams` (no child/exam id in the link; the
screen picks the child). Nothing is sent more than 3 days after
its due time.

Flood bounds: the (exam, recipient) unique key coalesces
publish/unpublish/republish cycles into one row, a burst across
exams coalesces onto the newest pending row per recipient at
claim, attempted sends are capped for the life of a row
(MAX_SENDS, kept across requeues), and spaced publishes cannot
ring a recipient more than once per RING_INTERVAL_MINUTES: the cap
is checked in the claim transaction against the queue itself
(last `sent_at`, or an in-flight claim), serialised per school
with an advisory lock so worker instances cannot race past it. A
capped row stays pending, due when the window ends — delayed,
never dropped.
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
from sqlalchemy.ext.asyncio import AsyncConnection, AsyncEngine, AsyncSession

from app.core import push, push_text
from app.core.flags import enabled_flags
from app.core.parents import FLAG as PARENT_FLAG
from app.core.tenancy import set_job_context
from app.modules.exams.common import FLAG

logger = logging.getLogger("app.exams.notifications")

MAX_ATTEMPTS = 5
# Lifetime cap per (exam, recipient): attempted sends counted
# at claim, never reset (0064 precedent).
MAX_SENDS = 3
BACKOFF_MINUTES = (1, 5, 15, 30)
BATCH = 100  # publishing queues a whole school's parents; drain in a few runs
LEASE_MINUTES = 5
# Per-recipient ring cap: at most one exam-result ring per login per this
# window, however the publishes are spaced. Anchored on the last sent
# ring (sent_at) or in-flight claim (claimed_until - lease) in the
# queue, so it holds across worker instances.
RING_INTERVAL_MINUTES = 10
RUN_SECONDS = 45.0
EXPIRE_DAYS = 3
KEEP_DAYS = 90  # queue rows due longer ago than this are removed at night
PURGE_BATCH = 1000
# Generic on purpose: no exam name, marks or child name, ever.
BODY = push_text.BODIES["exams"]["en"]  # sent in the school default language (core.push_text)
URL = "/parent/exams"

# Who may be rung, as a SQL fragment over users alias `u` and a
# one-row alias `s` carrying the exam (`s.exam_id`), shared by
# queueing and the send-time recheck so the two can never drift. It
# mirrors parent.py exactly: the exam still published, a guardian
# link (core.parents) to an active student enrolled in the exam's
# session whose section sat papers in this exam, plus the `parent`
# role and an active login whose temporary password has not
# expired (0065 diary precedent, stricter than the read in the safe
# direction). `parent_portal` rides as :portal, as the parent exams
# screen needs it. At queue time the publish UPDATE has just run in
# the same transaction, so `is_published` holds; at send time it is
# what drops a row whose exam was unpublished before sending.
_LOGIN_OK = "u.status = 'active' AND NOT coalesce(u.temp_password_expires_at <= now(), false)"
_ELIGIBLE_TAIL = (
    " AND CAST(:portal AS boolean)"
    " AND EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id"
    "   WHERE ur.user_id = u.id AND r.key = 'parent')"
    " AND EXISTS (SELECT 1 FROM guardians g"
    "   JOIN student_guardians sg ON sg.guardian_id = g.id"
    "   JOIN enrollments e ON e.student_id = sg.student_id AND e.status = 'enrolled'"
    "   JOIN exams ex ON ex.id = s.exam_id AND ex.is_published"
    "     AND e.session_id = ex.session_id"
    "   JOIN students st ON st.id = e.student_id AND st.status = 'active'"
    "   WHERE g.user_id = u.id AND EXISTS (SELECT 1 FROM exam_papers p"
    "     WHERE p.exam_id = ex.id AND p.section_id = e.section_id)))"
)
_ELIGIBLE = "(" + _LOGIN_OK + _ELIGIBLE_TAIL
# Assembled from the fixed fragment above by name only (values stay
# bound parameters); the segments carry the SQL text.
_QUEUE_HEAD = (
    "INSERT INTO exam_result_notifications (exam_id, recipient_user_id, due_at)"
    " SELECT :exam, u.id, now()"
    " FROM users u CROSS JOIN (SELECT CAST(:exam AS uuid) AS exam_id) s WHERE "
)
_QUEUE_TAIL = (
    " ON CONFLICT (tenant_id, exam_id, recipient_user_id) DO UPDATE"
    # Only a row that ended without ringing is requeued (the next
    # publish transition, eligibility or a phone since restored);
    # pending keeps its due time, sent never re-rings, and the
    # lifetime send_count is kept. The claim is kept too: it is the
    # ring-cap anchor if a worker already claimed the row.
    " SET state = 'pending', due_at = now(), attempts = 0"
    " WHERE exam_result_notifications.state NOT IN ('pending', 'sent')"
    "   AND exam_result_notifications.send_count < :max_sends"
)
_STANDING_HEAD = "SELECT n.id, "
_STANDING_TAIL = (
    " AS eligible"
    " FROM exam_result_notifications n"
    " JOIN users u ON u.id = n.recipient_user_id"
    " CROSS JOIN LATERAL (SELECT n.exam_id AS exam_id) s"
    " WHERE n.id = ANY(:ids)"
)


async def queue_exam_result_push(session: AsyncSession, exam_id: UUID) -> None:
    """Queue/requeue one generic push per parent login that may read
    this exam's published result. Called only on the unpublished ->
    published transition, after the publish UPDATE, in the publish
    transaction; writes queue rows only — no exam name, marks or
    child data enters the queue. Module `exams` + flag
    `exams_results` are already enforced by the publish route
    itself."""
    portal = PARENT_FLAG in await enabled_flags(session)
    await session.execute(
        text(_QUEUE_HEAD + _ELIGIBLE + _QUEUE_TAIL),
        {
            "exam": exam_id,
            "portal": portal,
            "max_sends": MAX_SENDS,
        },
    )


async def cancel_exam_result_push(session: AsyncSession, exam_id: UUID) -> None:
    """The exam is being deleted: pending rows never ring, and every
    row's link is nulled so sent rows stay as the ring-cap
    anchor/history instead of blocking (or cascading)."""
    await session.execute(
        text(
            "UPDATE exam_result_notifications SET state = 'skipped'"
            " WHERE exam_id = :exam AND state = 'pending'"
        ),
        {"exam": exam_id},
    )
    await session.execute(
        text("UPDATE exam_result_notifications SET exam_id = NULL WHERE exam_id = :exam"),
        {"exam": exam_id},
    )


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
    "SELECT n.id, n.exam_id, n.recipient_user_id, n.attempts,"
    " n.send_count, n.created_at"
    " FROM exam_result_notifications n"
    " WHERE n.state = 'pending' AND n.due_at <= now()"
    " AND (n.claimed_until IS NULL OR n.claimed_until < now())"
    " ORDER BY n.due_at, n.id LIMIT :n FOR NO KEY UPDATE OF n SKIP LOCKED"
)


async def _claim(engine: AsyncEngine, tenant_id: UUID, can_send: bool) -> _Batch | None:
    async with engine.begin() as conn:
        await _context(conn, tenant_id)
        if (await conn.execute(text("SELECT current_user"))).scalar_one() != "fss_app":
            raise RuntimeError("exam result pushes must be sent as fss_app")  # RLS scopes queries
        # Serialise claim decisions for this school across worker
        # instances: the ring cap below reads the queue (last sent /
        # in-flight claim per recipient) and then claims, and two
        # workers must not both read "no recent ring" for different
        # rows of one recipient and ring twice. The lock is
        # transaction-scoped and sending happens after commit, so it
        # is held only for this short claim. Queueing needs no lock:
        # a row inserted mid-claim is cap-checked by the next claim,
        # against the ring this claim is about to make.
        await conn.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"),
            {"k": f"exam-result-push:{tenant_id}"},
        )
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
                "UPDATE exam_result_notifications SET state = 'expired', claim = NULL,"
                " claimed_until = NULL WHERE state = 'pending'"
                " AND due_at < now() - make_interval(days => :days)"
            ),
            {"days": EXPIRE_DAYS},
        )
        module_on = (
            await conn.execute(
                text("SELECT enabled FROM tenant_modules WHERE module_key = 'exams'")
            )
        ).scalar_one_or_none()
        flags = await enabled_flags(conn)
        on = bool(module_on) and FLAG in flags and school.status != "suspended"
        if on and not can_send:
            return None  # push not set up: rows wait, then expire
        due = (await conn.execute(_DUE, {"n": BATCH})).all()
        if not due:
            return None
        # Eligibility rechecked at claim, mirroring queueing/the
        # parent exams screen: a queued push never rings a login
        # whose guardian link, enrollment, role or login standing
        # went away after publishing, nor when the portal has since
        # closed or the exam was unpublished before sending.
        portal = PARENT_FLAG in flags
        standing = {
            r.id: r
            for r in await conn.execute(
                text(_STANDING_HEAD + _ELIGIBLE + _STANDING_TAIL),
                {"ids": [r.id for r in due], "portal": portal},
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
        # Ring-cap anchor per recipient, from the queue itself: the
        # last ring actually sent (sent_at) or claimed and possibly
        # still in flight (claimed_until - lease = claim time; the
        # claim is kept on rows a decision does not claim, and on
        # rows queueing requeues, so the anchor survives both).
        # _record clears the claim once the outcome is known: sent
        # leaves sent_at as the anchor, retry/failed/no_phone rang
        # nobody and leave none.
        anchors: dict[UUID, Any] = {}
        for r in await conn.execute(
            text(
                "SELECT recipient_user_id, max(sent_at) AS last_sent,"
                " max(claimed_until) FILTER (WHERE claim IS NOT NULL) AS last_claimed_until,"
                " now() AS db_now FROM exam_result_notifications"
                " WHERE recipient_user_id = ANY(:users)"
                " AND (sent_at > now() - make_interval(mins => :cap)"
                "   OR (claim IS NOT NULL"
                "     AND claimed_until > now() - make_interval(mins => :cap - :lease)))"
                " GROUP BY recipient_user_id"
            ),
            {
                "users": list({r.recipient_user_id for r in due}),
                "cap": RING_INTERVAL_MINUTES,
                "lease": LEASE_MINUTES,
            },
        ):
            rings = [t for t in (r.last_sent,) if t is not None]
            if r.last_claimed_until is not None:
                rings.append(r.last_claimed_until - timedelta(minutes=LEASE_MINUTES))
            if rings:
                anchors[r.recipient_user_id] = (max(rings), r.db_now)
        token = uuid4()
        messages: list[_Message] = []
        decisions: list[dict[str, Any]] = []
        candidates: dict[UUID, list[Any]] = {}
        for row in due:
            state = None
            who = standing[row.id]
            if not on or not who.eligible:
                # Off, unpublished, or no longer a reader of this
                # result: skip. (A later publish transition requeues
                # the row if standing comes back.)
                state = "skipped"
            elif row.send_count >= MAX_SENDS:
                state = "failed"  # lifetime send budget used up (see MAX_SENDS)
            elif row.recipient_user_id not in phones:
                state = "no_phone"
            elif row.attempts >= MAX_ATTEMPTS:
                state = "failed"
            if state is None:
                candidates.setdefault(row.recipient_user_id, []).append(row)
            else:
                decisions.append({"id": row.id, "state": state, "claim": None, "due_at": None})
        for recipient, rows in candidates.items():
            # One ring per recipient in this batch however the rows
            # piled up (two exams published together, siblings in
            # different exams): the newest row carries the alert —
            # the generic payload and /parent/exams list cover both
            # — older candidates coalesce away. A later publish
            # transition of a coalesced exam requeues its row, still
            # bounded by the ring cap below.
            newest = max(rows, key=lambda r: (r.created_at, r.id))
            for row in rows:
                if row is not newest:
                    decisions.append(
                        {"id": row.id, "state": "skipped", "claim": None, "due_at": None}
                    )
            anchor = anchors.get(recipient)
            if anchor is not None and anchor[0] > anchor[1] - timedelta(
                minutes=RING_INTERVAL_MINUTES
            ):
                # Capped: the newest row waits as pending, due when
                # the window ends — delayed, never dropped, and an
                # unpublish/republish cycle does not push the due
                # time out (the anchor is the last ring).
                decisions.append(
                    {
                        "id": newest.id,
                        "state": "pending",
                        "claim": None,
                        "due_at": anchor[0] + timedelta(minutes=RING_INTERVAL_MINUTES),
                    }
                )
                continue
            body = {
                "v": 1,
                "title": school.name,
                "body": push_text.body("exams", school.default_locale),
                "icon": school.logo_key,
                "url": URL,
                "tag": f"exam-{newest.exam_id}",
            }
            messages.append(
                _Message(
                    newest.id,
                    json.dumps(body, ensure_ascii=False).encode(),
                    push.topic_for(f"{tenant_id}:{newest.id}"),
                    phones[recipient],
                )
            )
            decisions.append({"id": newest.id, "state": "pending", "claim": token, "due_at": None})
        await conn.execute(
            text(
                # A decision that does not claim keeps any prior
                # claim/claimed_until: it is the ring-cap anchor
                # until the window passes, and clearing it would let
                # a coalesced newer row ring inside the window.
                "UPDATE exam_result_notifications SET state = CAST(:state AS text),"
                " claim = CASE WHEN CAST(:claim AS uuid) IS NULL THEN claim"
                "   ELSE CAST(:claim AS uuid) END,"
                " claimed_until = CASE WHEN CAST(:claim AS uuid) IS NULL THEN claimed_until"
                "   ELSE now() + make_interval(mins => :lease) END,"
                " due_at = CASE WHEN CAST(:due_at AS timestamptz) IS NULL THEN due_at"
                "   ELSE CAST(:due_at AS timestamptz) END,"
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
                    "SELECT id, attempts FROM exam_result_notifications"
                    " WHERE id = ANY(:ids) ORDER BY id FOR NO KEY UPDATE"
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
            if m.notification_id not in attempts:
                continue
            if "ok" in m.results:
                updated = await conn.execute(
                    text(
                        "UPDATE exam_result_notifications SET state = 'sent',"
                        " sent_at = now(), claim = NULL, claimed_until = NULL"
                        " WHERE id = :id AND claim = :claim AND state = 'pending'"
                    ),
                    {"id": m.notification_id, "claim": batch.token},
                )
                sent += updated.rowcount
                continue
            if "retry" in m.results and attempts[m.notification_id] < MAX_ATTEMPTS:
                backoff = BACKOFF_MINUTES[min(attempts[m.notification_id], 4) - 1]
                await conn.execute(
                    text(
                        "UPDATE exam_result_notifications SET state = 'pending',"
                        " claim = NULL, claimed_until = NULL,"
                        " due_at = now() + make_interval(mins => :mins)"
                        " WHERE id = :id AND claim = :claim AND state = 'pending'"
                    ),
                    {"id": m.notification_id, "claim": batch.token, "mins": backoff},
                )
                continue
            state = "no_phone" if all(r == "gone" for r in m.results) else "failed"
            await conn.execute(
                text(
                    "UPDATE exam_result_notifications SET state = CAST(:state AS text),"
                    " claim = NULL, claimed_until = NULL"
                    " WHERE id = :id AND claim = :claim AND state = 'pending'"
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
                            "event": "exam_result_notifications_failed",
                            "tenant_id": str(tenant_id),
                            "error": type(exc).__name__,
                        }
                    )
                )

        await asyncio.gather(*(school(t) for t in ids))
    return totals


# ---- Retention (the nightly cleanup) ----


async def purge_old(engine: AsyncEngine) -> int:
    """Delete queue rows due more than KEEP_DAYS ago, in every school."""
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
                                "DELETE FROM exam_result_notifications WHERE id IN"
                                " (SELECT id FROM exam_result_notifications"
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
                "exam result notification cleanup failed for school %s (%s)",
                tenant_id,
                type(exc).__name__,
            )
    return removed
