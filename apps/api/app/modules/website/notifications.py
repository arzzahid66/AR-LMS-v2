"""Office push on a new admission inquiry: queueing + worker delivery.

Accepting a real public inquiry queues one row per eligible office
login in the inquiry's own transaction (`enqueue_inquiry_push`, called
by public.py; a honeypot fake-success never reaches it). Eligible is
exactly who may open the inbox (office.py): school-wide (all-branches)
`website.view` — the system admin holds every permission — on an
active login whose staff record, when one is linked, is active (an
admin/principal login often has no staff record; that must not mute
the office). Teachers, accountants and branch-scoped grants get
nothing: the inbox holds parent phone numbers.

The worker claims due rows per school (SKIP LOCKED + lease,
chat_notifications pattern), rechecks eligibility at send — module
`website` + flag `school_website` still on, school not suspended,
login active, permission still held school-wide, staff record still
active when linked, phone still on the login's current token version
— and sends a generic Web Push: school name + "new admission
inquiry", never the parent's name, phone, class or message. An
inquiry the office already moved past `new` skips (already seen,
chat read-receipt precedent); nothing is sent after 3 days.

Flood bounds, on top of the form's rate limits (60/hour/school): one
queue row per (inquiry, recipient) by unique key, a burst coalesces
onto the newest pending row per recipient (chat precedent), at most
20 recipients, attempted sends are capped for the life of a row
(MAX_SENDS, 0062 precedent), and spaced inquiries cannot ring a
recipient more than once per RING_INTERVAL_MINUTES: the cap is
checked in the claim transaction against the queue itself (last
`sent_at`, or an in-flight claim), serialised per school with an
advisory lock so worker/API instances cannot race past it. A capped
row stays pending, due when the window ends — delayed, never dropped
(the inquiry row itself is never touched either way).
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
from app.core.tenancy import set_job_context
from app.modules.website.common import FLAG, VIEW

logger = logging.getLogger("app.website.notifications")

MAX_ATTEMPTS = 5
# Lifetime cap per (inquiry, recipient): attempted sends counted at
# claim, never reset (live reminders precedent).
MAX_SENDS = 3
MAX_RECIPIENTS = 20  # office_holders precedent: an office, not a crowd
BACKOFF_MINUTES = (1, 5, 15, 30)
BATCH = 20
LEASE_MINUTES = 5
# Per-recipient ring cap: at most one inquiry ring per office login
# per this window, however the inquiries are spaced. Anchored on the
# last sent ring (sent_at) or in-flight claim (claimed_until - lease)
# in the queue, so it holds across API/worker instances — unlike the
# form's in-process rate limiters, which multiply per instance.
RING_INTERVAL_MINUTES = 10
RUN_SECONDS = 45.0
EXPIRE_DAYS = 3
KEEP_DAYS = 90  # queue rows due longer ago than this are removed at night
PURGE_BATCH = 1000
# Generic on purpose: no parent name, phone, class or message, ever.
BODY = push_text.BODIES["website_inquiry"]["en"]  # school default language: core.push_text
URL = "/admin/website"

# Who may be rung, as one SQL fragment over users alias `u`, shared by
# enqueue and the send-time recheck so the two can never drift: active
# login, school-wide website.view (branch_id IS NULL; system admin =
# all permissions, rbac.load_access), and no inactive staff record.
_ELIGIBLE = (
    "u.status = 'active'"
    " AND NOT coalesce(u.temp_password_expires_at <= now(), false)"
    " AND EXISTS (SELECT 1 FROM user_roles ur"
    "   JOIN roles r ON r.id = ur.role_id"
    "   LEFT JOIN role_permissions rp ON rp.role_id = r.id"
    "     AND rp.permission_key = :perm"
    "   WHERE ur.user_id = u.id AND ur.branch_id IS NULL"
    "     AND (rp.permission_key IS NOT NULL"
    "       OR (r.is_system AND r.key = 'admin')))"
    " AND NOT EXISTS (SELECT 1 FROM staff st"
    "   WHERE st.user_id = u.id AND st.status <> 'active')"
)
# Assembled from the fixed fragment above by name only (values stay
# bound parameters); the segments carry the SQL text.
_RECIPIENTS_HEAD = "SELECT u.id FROM users u WHERE "
_RECIPIENTS_TAIL = " ORDER BY u.id LIMIT :n"
_RECIPIENTS_SQL = _RECIPIENTS_HEAD + _ELIGIBLE + _RECIPIENTS_TAIL
_STANDING_HEAD = "SELECT n.id, ("
_STANDING_TAIL = (
    ") AS eligible"
    " FROM admission_inquiry_notifications n"
    " JOIN users u ON u.id = n.recipient_user_id"
    " WHERE n.id = ANY(:ids)"
)
_STANDING_SQL = _STANDING_HEAD + _ELIGIBLE + _STANDING_TAIL


async def enqueue_inquiry_push(session: AsyncSession, inquiry_id: UUID) -> None:
    """Queue one generic push per eligible office login. Runs in the
    inquiry insert's transaction (anonymous actor already stamped);
    writes queue rows only — no parent data enters the queue."""
    recipients = (
        await session.execute(
            text(_RECIPIENTS_SQL),
            {"perm": VIEW, "n": MAX_RECIPIENTS},
        )
    ).scalars()
    for user_id in recipients:
        # Coalesce (chat precedent): a burst rings each office login
        # once — supersede their older unclaimed pending rows; the
        # newest inquiry's row carries the alert.
        await session.execute(
            text(
                "UPDATE admission_inquiry_notifications SET state = 'skipped'"
                " WHERE recipient_user_id = :uid AND state = 'pending'"
                " AND (claimed_until IS NULL OR claimed_until < now())"
            ),
            {"uid": user_id},
        )
        await session.execute(
            text(
                "INSERT INTO admission_inquiry_notifications"
                " (inquiry_id, recipient_user_id, due_at)"
                " VALUES (:iid, :uid, now()) ON CONFLICT DO NOTHING"
            ),
            {"iid": inquiry_id, "uid": user_id},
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
    "SELECT n.id, n.inquiry_id, n.recipient_user_id, n.attempts, n.send_count, n.created_at,"
    " i.status AS inquiry_status"
    " FROM admission_inquiry_notifications n"
    " JOIN admission_inquiries i ON i.id = n.inquiry_id"
    " WHERE n.state = 'pending' AND n.due_at <= now()"
    " AND (n.claimed_until IS NULL OR n.claimed_until < now())"
    " ORDER BY n.due_at, n.id LIMIT :n FOR NO KEY UPDATE OF n SKIP LOCKED"
)


async def _claim(engine: AsyncEngine, tenant_id: UUID, can_send: bool) -> _Batch | None:
    async with engine.begin() as conn:
        await _context(conn, tenant_id)
        if (await conn.execute(text("SELECT current_user"))).scalar_one() != "fss_app":
            raise RuntimeError("inquiry pushes must be sent as fss_app")  # RLS scopes queries
        # Serialise claim decisions for this school across worker
        # instances: the ring cap below reads the queue (last sent /
        # in-flight claim per recipient) and then claims, and two
        # workers must not both read "no recent ring" for different
        # rows of one recipient and ring twice. The lock is
        # transaction-scoped and sending happens after commit, so it
        # is held only for this short claim. Enqueues need no lock:
        # a row inserted mid-claim is cap-checked by the next claim,
        # against the ring this claim is about to make.
        await conn.execute(
            text("SELECT pg_advisory_xact_lock(hashtextextended(:k, 0))"),
            {"k": f"website-inquiry-push:{tenant_id}"},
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
                "UPDATE admission_inquiry_notifications SET state = 'expired', claim = NULL,"
                " claimed_until = NULL WHERE state = 'pending'"
                " AND created_at < now() - make_interval(days => :days)"
            ),
            {"days": EXPIRE_DAYS},
        )
        module_on = (
            await conn.execute(
                text("SELECT enabled FROM tenant_modules WHERE module_key = 'website'")
            )
        ).scalar_one_or_none()
        flags = await enabled_flags(conn)
        on = bool(module_on) and FLAG in flags and school.status != "suspended"
        if on and not can_send:
            return None  # push not set up: rows wait, then expire
        due = (await conn.execute(_DUE, {"n": BATCH})).all()
        if not due:
            return None
        # Eligibility rechecked at claim, mirroring enqueue/office.py:
        # a queued push never rings a login that lost school-wide
        # website.view, was deactivated, or whose staff record went
        # inactive after the inquiry arrived.
        eligible = {
            r.id: r.eligible
            for r in await conn.execute(
                text(_STANDING_SQL),
                {"ids": [r.id for r in due], "perm": VIEW},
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
        # rows enqueue coalesces away, so the anchor survives both).
        # _record clears the claim once the outcome is known: sent
        # leaves sent_at as the anchor, retry/failed/no_phone rang
        # nobody and leave none.
        anchors: dict[UUID, Any] = {}
        for r in await conn.execute(
            text(
                "SELECT recipient_user_id, max(sent_at) AS last_sent,"
                " max(claimed_until) FILTER (WHERE claim IS NOT NULL) AS last_claimed_until,"
                " now() AS db_now FROM admission_inquiry_notifications"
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
            if not on or not eligible[row.id] or row.inquiry_status != "new":
                # Off, no longer office, or already worked: skip. (The
                # newest coalesced row still rings for a newer inquiry.)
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
            # piled up (enqueue coalescing is racy across API
            # instances; this is the backstop): the newest inquiry
            # carries the alert, older candidates coalesce away.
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
                # Capped: the newest inquiry waits as pending, due
                # when the window ends — delayed, never dropped, and
                # later inquiries coalesce onto it without pushing
                # the due time out (the anchor is the last ring).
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
                "body": push_text.body("website_inquiry", school.default_locale),
                "icon": school.logo_key,
                "url": URL,
                "tag": f"website-inquiry-{newest.inquiry_id}",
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
                "UPDATE admission_inquiry_notifications SET state = CAST(:state AS text),"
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
                    "SELECT id, attempts FROM admission_inquiry_notifications"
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
                        "UPDATE admission_inquiry_notifications SET state = 'sent',"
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
                        "UPDATE admission_inquiry_notifications SET state = 'pending',"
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
                    "UPDATE admission_inquiry_notifications SET state = CAST(:state AS text),"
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
                            "event": "admission_inquiry_notifications_failed",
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
                                "DELETE FROM admission_inquiry_notifications WHERE id IN"
                                " (SELECT id FROM admission_inquiry_notifications"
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
                "admission inquiry notification cleanup failed for school %s (%s)",
                tenant_id,
                type(exc).__name__,
            )
    return removed
