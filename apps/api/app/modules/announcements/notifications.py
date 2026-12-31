"""Announcement push: queueing + worker delivery.

Posting an announcement queues one row per login that may read it, in
the announcement's own transaction (`queue_announcement_push`, called
by office.py on create and on replace; delete cancels). Recipients
are exactly the two inboxes' audiences, mirrored in SQL below so the
queue can never ring someone the inbox would not show:

- parents (parent.py): the `parent` role, plus whole-school and
  `role=parent` notices always, branch notices for a linked active
  child's branch, class/section notices for a linked child's
  current-session enrollment — and `parent_portal` on, as their
  inbox needs it;
- staff (office.py `/mine`): an active linked staff record, plus
  whole-school / own-branch notices, a role held (branch-narrowed
  role notices need the role at that branch or all-branches), or a
  class/section they teach.

Office logins with `announcements.view` but no staff record are not
rung: they manage the list itself (and the author never rings their
own phone; an editor is likewise excluded from rows their edit
queues). One row per login however many children/classes match; a
login eligible both ways gets the staff deep link unless it holds
only the parent role (the admin area redirects parent-only logins),
in which case the parent link. Rows are due at `publish_at`, so a
scheduled notice cannot ring early.

An edit reconciles rows not yet sent: recipients no longer targeted
are cancelled, targeted rows follow the new `publish_at`/kind, and a
recipient targeted again after an earlier retarget cancelled (or a
send dropped) their row is requeued — the pending set after an edit
is exactly the current readers who have not rung. A recipient
already rung is never re-rung by an edit: the unique (announcement,
recipient) row in state `sent` is the record, and the lifetime
send_count is kept across requeues so the cap cannot be reset.
Deleting cancels pending rows and nulls their announcement link, so
sent rows stay as ring-cap anchor/history.

The worker claims due rows per school (SKIP LOCKED + lease, 0063
inquiry pattern), rechecks at send — module `announcements` + flag
`announcements` still on (parents also `parent_portal`), school not
suspended, announcement still exists and `publish_at` passed,
recipient still eligible by the same SQL, login active, phone on the
current token version — and sends a generic Web Push: school name +
"new announcement", never the title, body or a child's name.
Nothing is sent more than 3 days after its due time (due-based, so a
notice scheduled a week out is not expired before it publishes).

Flood bounds: one queue row per (announcement, recipient), a burst
of already-due notices coalesces onto the newest pending row per
recipient, attempted sends are capped for the life of a row
(MAX_SENDS), and spaced notices cannot ring a recipient more than
once per RING_INTERVAL_MINUTES: the cap is checked in the claim
transaction against the queue itself (last `sent_at`, or an
in-flight claim), serialised per school with an advisory lock so
worker instances cannot race past it. A capped row stays pending,
due when the window ends — delayed, never dropped.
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
from app.modules.announcements.common import FLAG

logger = logging.getLogger("app.announcements.notifications")

MAX_ATTEMPTS = 5
# Lifetime cap per (announcement, recipient): attempted sends counted
# at claim, never reset (0063 precedent).
MAX_SENDS = 3
BACKOFF_MINUTES = (1, 5, 15, 30)
BATCH = 100  # a whole-school notice queues every parent; drain in a few runs
LEASE_MINUTES = 5
# Per-recipient ring cap: at most one announcement ring per login per
# this window, however the notices are spaced. Anchored on the last
# sent ring (sent_at) or in-flight claim (claimed_until - lease) in
# the queue, so it holds across worker instances.
RING_INTERVAL_MINUTES = 10
RUN_SECONDS = 45.0
EXPIRE_DAYS = 3
KEEP_DAYS = 90  # queue rows due longer ago than this are removed at night
PURGE_BATCH = 1000
# Generic on purpose: no title, body or child name, ever.
BODY = push_text.BODIES["announcement"]["en"]  # school default language: core.push_text
URLS = {"parent": "/parent/announcements", "staff": "/admin/my-announcements"}

# Who may be rung, as SQL fragments over users alias `u` and
# announcements alias `a`, shared by queueing and the send-time
# recheck so the two can never drift. They mirror parent.py `_WHERE`
# and office.py `_MINE_WHERE` (minus publish_at, checked separately),
# plus an active login whose temporary password has not expired.
_LOGIN_OK = "u.status = 'active' AND NOT coalesce(u.temp_password_expires_at <= now(), false)"
_CHILD_IN_BRANCH = (
    "EXISTS (SELECT 1 FROM guardians g"
    " JOIN student_guardians sg ON sg.guardian_id = g.id"
    " JOIN students s ON s.id = sg.student_id"
    " WHERE g.user_id = u.id AND s.status = 'active' AND s.branch_id = a.branch_id)"
)
_PARENT_HEAD = (
    " AND EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id"
    "   WHERE ur.user_id = u.id AND r.key = 'parent')"
    " AND ((a.audience_type = 'all'"
    "     AND (a.branch_id IS NULL OR "
)
_PARENT_MID = (
    "))"
    "   OR (a.audience_type = 'role' AND a.audience_role = 'parent'"
    "     AND (a.branch_id IS NULL OR "
)
_PARENT_TAIL = (
    "))"
    "   OR (a.audience_type IN ('class', 'section') AND EXISTS ("
    "     SELECT 1 FROM guardians g"
    "     JOIN student_guardians sg ON sg.guardian_id = g.id"
    "     JOIN enrollments e ON e.student_id = sg.student_id AND e.status = 'enrolled'"
    "     JOIN academic_sessions ses ON ses.id = e.session_id AND ses.is_current"
    "     JOIN sections sec ON sec.id = e.section_id"
    "     JOIN students s ON s.id = e.student_id AND s.status = 'active'"
    "     WHERE g.user_id = u.id"
    "       AND ((a.audience_type = 'section' AND a.section_id = e.section_id)"
    "         OR (a.audience_type = 'class' AND a.class_id = sec.class_id)))))"
)
_PARENT_ELIGIBLE = (
    "("
    + _LOGIN_OK
    + _PARENT_HEAD
    + _CHILD_IN_BRANCH
    + _PARENT_MID
    + _CHILD_IN_BRANCH
    + _PARENT_TAIL
    + ")"
)
_STAFF_TARGET = (
    " AND EXISTS (SELECT 1 FROM staff st"
    "   WHERE st.user_id = u.id AND st.status = 'active' AND ("
    "     (a.audience_type = 'all'"
    "       AND (a.branch_id IS NULL OR a.branch_id = st.branch_id))"
    "     OR (a.audience_type = 'role' AND ("
    "       (a.branch_id IS NULL AND EXISTS ("
    "         SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id"
    "         WHERE ur.user_id = u.id AND r.key = a.audience_role))"
    "       OR (a.branch_id = st.branch_id AND EXISTS ("
    "         SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id"
    "         WHERE ur.user_id = u.id AND r.key = a.audience_role"
    "           AND (ur.branch_id IS NULL OR ur.branch_id = st.branch_id)))))"
    "     OR (a.audience_type IN ('class', 'section') AND EXISTS ("
    "       SELECT 1 FROM sections sec WHERE"
    "         (sec.class_teacher_id = st.id OR EXISTS ("
    "           SELECT 1 FROM teaching_assignments ta"
    "           WHERE ta.section_id = sec.id AND ta.staff_id = st.id))"
    "         AND ((a.audience_type = 'section' AND a.section_id = sec.id)"
    "           OR (a.audience_type = 'class' AND a.class_id = sec.class_id))))))"
)
_STAFF_ELIGIBLE = "(" + _LOGIN_OK + _STAFF_TARGET + ")"
# The admin area redirects parent-only logins to /parent, so a
# staff-eligible login holding only the parent role gets the parent
# deep link when it is parent-eligible too.
_HAS_NONPARENT_ROLE = (
    "EXISTS (SELECT 1 FROM user_roles ur JOIN roles r ON r.id = ur.role_id"
    " WHERE ur.user_id = u.id AND r.key <> 'parent')"
)
_KIND = "CASE WHEN is_staff AND (nonparent OR NOT is_parent) THEN 'staff' ELSE 'parent' END"
# Assembled from the fixed fragments above by name only (values stay
# bound parameters); the segments carry the SQL text.
_QUEUE_HEAD = "WITH recips AS (  SELECT u.id AS user_id,    (CAST(:portal AS boolean) AND "
_QUEUE_MID = ") AS is_parent, "
_QUEUE_MID2 = " AS is_staff, "
_QUEUE_MID3 = (
    " AS nonparent"
    "  FROM users u JOIN announcements a ON a.id = :aid"
    "  WHERE u.id <> a.created_by AND u.id <> :actor"
    "    AND ((CAST(:portal AS boolean) AND "
)
_QUEUE_MID4 = ") OR "
_QUEUE_KINDS = ")), kinds AS (  SELECT user_id, "
_QUEUE_TAIL = " AS kind FROM recips"
_QUEUE_REST = (
    "), cancelled AS ("
    # No longer targeted (or the editor): a pending row must
    # not ring. The claim is kept: it is the ring-cap anchor
    # if a worker already claimed the row.
    "  UPDATE announcement_notifications n SET state = 'skipped'"
    "  WHERE n.announcement_id = :aid AND n.state = 'pending'"
    "    AND n.recipient_user_id NOT IN (SELECT user_id FROM kinds)"
    "  RETURNING 1"
    "), refreshed AS ("
    # Targeted and not yet rung: follow the (possibly new)
    # publish time and inbox kind, requeueing a row an
    # earlier retarget cancelled or a send dropped. Sent
    # rows are untouched (never re-ring); send_count is kept
    # (lifetime cap), attempts reset, and any claim is kept
    # as the ring-cap anchor. A flood-capped due time reset
    # here is re-delayed by the claim-time cap, and a stale
    # publish_at re-expires at claim.
    "  UPDATE announcement_notifications n"
    "  SET state = 'pending', due_at = a.publish_at,"
    "    recipient_kind = k.kind, attempts = 0"
    "  FROM kinds k, announcements a"
    "  WHERE a.id = :aid AND n.announcement_id = :aid"
    "    AND n.state <> 'sent' AND n.recipient_user_id = k.user_id"
    "  RETURNING 1"
    "), coalesced AS ("
    # Burst (chat/inquiry precedent): an already-published
    # notice supersedes the recipient's older pending rows
    # for already-published notices — one generic ring, both
    # notices in the inbox. Keyed on publish_at, not due_at:
    # a flood-capped row (due in the future, notice already
    # published) coalesces, a scheduled notice's row never
    # does. A recipient who already has a row for this
    # announcement (rung, or pending above) keeps theirs.
    "  UPDATE announcement_notifications n SET state = 'skipped'"
    "  FROM announcements a, announcements oa"
    "  WHERE a.id = :aid AND a.publish_at <= now()"
    "    AND oa.id = n.announcement_id AND oa.publish_at <= now()"
    "    AND n.state = 'pending'"
    "    AND (n.claimed_until IS NULL OR n.claimed_until < now())"
    "    AND n.announcement_id IS DISTINCT FROM :aid"
    "    AND n.recipient_user_id IN (SELECT user_id FROM kinds)"
    "    AND NOT EXISTS (SELECT 1 FROM announcement_notifications x"
    "      WHERE x.announcement_id = :aid"
    "        AND x.recipient_user_id = n.recipient_user_id)"
    "  RETURNING 1"
    ")"
    " INSERT INTO announcement_notifications"
    "   (announcement_id, recipient_user_id, recipient_kind, due_at)"
    " SELECT :aid, k.user_id, k.kind, a.publish_at"
    " FROM kinds k, announcements a WHERE a.id = :aid"
    " ON CONFLICT DO NOTHING"
)
_STANDING_HEAD = "SELECT n.id, (CAST(:portal AS boolean) AND "
_STANDING_MID = ") AS is_parent, "
_STANDING_MID2 = " AS is_staff, "
_STANDING_TAIL = (
    " AS nonparent"
    " FROM announcement_notifications n"
    " JOIN users u ON u.id = n.recipient_user_id"
    " JOIN announcements a ON a.id = n.announcement_id"
    " WHERE n.id = ANY(:ids)"
)


async def queue_announcement_push(
    session: AsyncSession, announcement_id: UUID, actor_id: UUID
) -> None:
    """Queue/reconcile one generic push per login that may read this
    announcement, due at its publish_at. Runs in the create/replace
    transaction; writes queue rows only — no announcement text or
    child data enters the queue. The author and the acting editor
    never ring their own phone for it."""
    portal = PARENT_FLAG in await enabled_flags(session)
    await session.execute(
        text(
            _QUEUE_HEAD
            + _PARENT_ELIGIBLE
            + _QUEUE_MID
            + _STAFF_ELIGIBLE
            + _QUEUE_MID2
            + _HAS_NONPARENT_ROLE
            + _QUEUE_MID3
            + _PARENT_ELIGIBLE
            + _QUEUE_MID4
            + _STAFF_ELIGIBLE
            + _QUEUE_KINDS
            + _KIND
            + _QUEUE_TAIL
            + _QUEUE_REST
        ),
        {"aid": announcement_id, "actor": actor_id, "portal": portal},
    )


async def cancel_announcement_push(session: AsyncSession, announcement_id: UUID) -> None:
    """The announcement is being deleted: pending rows never ring,
    and every row's link is nulled so sent rows stay as the
    ring-cap anchor/history instead of blocking (or cascading)."""
    await session.execute(
        text(
            "UPDATE announcement_notifications SET state = 'skipped'"
            " WHERE announcement_id = :aid AND state = 'pending'"
        ),
        {"aid": announcement_id},
    )
    await session.execute(
        text(
            "UPDATE announcement_notifications SET announcement_id = NULL"
            " WHERE announcement_id = :aid"
        ),
        {"aid": announcement_id},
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
    "SELECT n.id, n.announcement_id, n.recipient_user_id, n.attempts, n.send_count,"
    " n.created_at"
    " FROM announcement_notifications n"
    " JOIN announcements a ON a.id = n.announcement_id AND a.publish_at <= now()"
    " WHERE n.state = 'pending' AND n.due_at <= now()"
    " AND (n.claimed_until IS NULL OR n.claimed_until < now())"
    " ORDER BY n.due_at, n.id LIMIT :n FOR NO KEY UPDATE OF n SKIP LOCKED"
)


async def _claim(engine: AsyncEngine, tenant_id: UUID, can_send: bool) -> _Batch | None:
    async with engine.begin() as conn:
        await _context(conn, tenant_id)
        if (await conn.execute(text("SELECT current_user"))).scalar_one() != "fss_app":
            raise RuntimeError("announcement pushes must be sent as fss_app")  # RLS scopes queries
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
            {"k": f"announcement-push:{tenant_id}"},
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
        # Expire by due time, not queue time: a notice scheduled a
        # week out must not expire before it publishes.
        await conn.execute(
            text(
                "UPDATE announcement_notifications SET state = 'expired', claim = NULL,"
                " claimed_until = NULL WHERE state = 'pending'"
                " AND due_at < now() - make_interval(days => :days)"
            ),
            {"days": EXPIRE_DAYS},
        )
        module_on = (
            await conn.execute(
                text("SELECT enabled FROM tenant_modules WHERE module_key = 'announcements'")
            )
        ).scalar_one_or_none()
        flags = await enabled_flags(conn)
        on = bool(module_on) and FLAG in flags and school.status != "suspended"
        if on and not can_send:
            return None  # push not set up: rows wait, then expire
        due = (await conn.execute(_DUE, {"n": BATCH})).all()
        if not due:
            return None
        # Eligibility rechecked at claim, mirroring queueing/inboxes:
        # a queued push never rings a login whose guardian link,
        # staff record, role or login standing went away after the
        # notice was posted. Parents also need the portal still on.
        portal = PARENT_FLAG in flags
        standing = {
            r.id: r
            for r in await conn.execute(
                text(
                    _STANDING_HEAD
                    + _PARENT_ELIGIBLE
                    + _STANDING_MID
                    + _STAFF_ELIGIBLE
                    + _STANDING_MID2
                    + _HAS_NONPARENT_ROLE
                    + _STANDING_TAIL
                ),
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
        # rows queueing coalesces/cancels away, so the anchor
        # survives both). _record clears the claim once the outcome
        # is known: sent leaves sent_at as the anchor, retry/failed/
        # no_phone rang nobody and leave none.
        anchors: dict[UUID, Any] = {}
        for r in await conn.execute(
            text(
                "SELECT recipient_user_id, max(sent_at) AS last_sent,"
                " max(claimed_until) FILTER (WHERE claim IS NOT NULL) AS last_claimed_until,"
                " now() AS db_now FROM announcement_notifications"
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
            if not on or not (who.is_parent or who.is_staff):
                # Off, or no longer a reader of this notice: skip.
                # (The newest coalesced row still rings for a newer
                # notice the recipient may read.)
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
            # piled up (queueing coalescing is racy across API
            # instances, and notices scheduled for the same time
            # all fall due together): the newest notice carries the
            # alert, older candidates coalesce away.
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
                # Capped: the newest notice waits as pending, due
                # when the window ends — delayed, never dropped, and
                # later notices coalesce onto it without pushing the
                # due time out (the anchor is the last ring).
                decisions.append(
                    {
                        "id": newest.id,
                        "state": "pending",
                        "claim": None,
                        "due_at": anchor[0] + timedelta(minutes=RING_INTERVAL_MINUTES),
                    }
                )
                continue
            who = standing[newest.id]
            kind = "staff" if who.is_staff and (who.nonparent or not who.is_parent) else "parent"
            body = {
                "v": 1,
                "title": school.name,
                "body": push_text.body("announcement", school.default_locale),
                "icon": school.logo_key,
                "url": URLS[kind],
                "tag": f"announcement-{newest.announcement_id}",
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
                "UPDATE announcement_notifications SET state = CAST(:state AS text),"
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
                    "SELECT id, attempts FROM announcement_notifications"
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
                        "UPDATE announcement_notifications SET state = 'sent',"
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
                        "UPDATE announcement_notifications SET state = 'pending',"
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
                    "UPDATE announcement_notifications SET state = CAST(:state AS text),"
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
                            "event": "announcement_notifications_failed",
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
                                "DELETE FROM announcement_notifications WHERE id IN"
                                " (SELECT id FROM announcement_notifications"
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
                "announcement notification cleanup failed for school %s (%s)",
                tenant_id,
                type(exc).__name__,
            )
    return removed
