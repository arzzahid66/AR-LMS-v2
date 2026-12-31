"""Leave request push: queueing + worker delivery.

A parent submitting a leave request queues one row per login that
may decide it, and the school deciding it (approve or reject, or
changing that decision) queues one row per guardian parent login
of the child, both in the write's own transaction
(`queue_leave_request_push` / `queue_leave_decision_push`, called
by leave.py). Recipients mirror leave.py exactly:

- `requested`: whoever may decide the request now — the child's
  current-session section is in their `attendance.manage` scope
  (records.section_ids: its class teacher, or `academics.manage`
  office scope in the section's branch), the child is active and
  enrolled, and the login is not the child's own guardian (by
  login, or by staff-record CNIC/phone match — leave.py's
  `_own_children` rule, computed with the same identity helpers
  here so the two can never drift). The asking parent is a
  guardian, so they never ring their own phone for it.
- `decided`: the child's guardian logins holding the `parent`
  role, who may read the decision on the parent leave screen.
  The decider is never a guardian of the child (own-child rule
  above), so they are not rung either.

The queue row is keyed (request, recipient, kind). A pending row
keeps its due time across a decision change (a flood-capped delay
is not reset or pushed out); a sent row never re-rings for that
request and kind, so changing a decision after the ring cannot
ring twice. A row that ended without ringing
(skipped/no_phone/failed/expired — eligibility or the portal came
back, a phone was registered since) is requeued by the next
decision, with its lifetime send_count kept so the cap cannot be
reset. Nobody is cancelled at queue time, because the send-time
recheck below is the authority on who may still decide/read: a
request withdrawn or decided before sending drops its `requested`
rows, and an approved request withdrawn before sending drops its
`decided` rows.

The worker claims due rows per school (SKIP LOCKED + lease, 0065
diary pattern), rechecks at send — module `attendance` + flags
`leave_requests` and `parent_portal` still on, school not
suspended, recipient still eligible by the same SQL (plus the
own-child rule for `requested`), login active, phone on the
current token version — and sends a generic Web Push: school
name + "new leave request" / "leave request decided", never the
child's name, the reason, the dates or the decision itself.
Deep links carry no child or request id: deciders land on the
leave inbox (`/admin/attendance/leave` for office logins holding
`academics.manage`, else the teacher inbox, mirroring the web
shell's attendance home rule), parents on `/parent/attendance/leave`
(the screen picks the child). Nothing is sent more than 3 days
after its due time.

Flood bounds: the (request, recipient, kind) unique key coalesces
decision changes into one row, a burst of one kind coalesces onto
the newest pending row per recipient at claim (the other kind is
delayed, never coalesced away — its body and screen differ),
attempted sends are capped for the life of a row (MAX_SENDS), and
spaced writes cannot ring a recipient more than once per
RING_INTERVAL_MINUTES across both kinds: the cap is checked in
the claim transaction against the queue itself (last `sent_at`,
or an in-flight claim), serialised per school with an advisory
lock so worker instances cannot race past it. A capped row stays
pending, due when the window ends — delayed, never dropped.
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
from app.core.identity import cnic_key, phone_key
from app.core.parents import FLAG as PARENT_FLAG
from app.core.tenancy import set_job_context
from app.modules.attendance.records import LEAVE_FLAG, MANAGE, OFFICE

logger = logging.getLogger("app.attendance.notifications")

MAX_ATTEMPTS = 5
# Lifetime cap per (request, recipient, kind): attempted sends
# counted at claim, never reset (0064 precedent).
MAX_SENDS = 3
BACKOFF_MINUTES = (1, 5, 15, 30)
BATCH = 100  # deciders + guardians per request are few; drain bursts
LEASE_MINUTES = 5
# Per-recipient ring cap: at most one leave ring per login per this
# window, across both kinds, however the writes are spaced.
# Anchored on the last sent ring (sent_at) or in-flight claim
# (claimed_until - lease) in the queue, so it holds across worker
# instances.
RING_INTERVAL_MINUTES = 10
RUN_SECONDS = 45.0
EXPIRE_DAYS = 3
KEEP_DAYS = 90  # queue rows due longer ago than this are removed at night
PURGE_BATCH = 1000
# Generic on purpose: no child name, reason, dates or decision, ever.
BODIES = {  # English aliases; sent in the school default language (core.push_text)
    "requested": push_text.BODIES["leave_requested"]["en"],
    "decided": push_text.BODIES["leave_decided"]["en"],
}
PARENT_URL = "/parent/attendance/leave"
OFFICE_URL = "/admin/attendance/leave"
TEACHER_URL = "/teacher/attendance/leave"

# Who may be rung, as SQL fragments over users alias `u` and the
# leave request alias `r`, shared by queueing and the send-time
# recheck so the two can never drift. They mirror leave.py (plus
# an active login whose temporary password has not expired, 0065
# precedent, stricter than the read in the safe direction).
# `parent_portal` rides as :portal, as both leave screens need it.
# The own-child exclusion is NOT in the SQL: leave.py matches staff
# records to guardians by normalised CNIC/phone in Python, and
# `_own_child_users` below reuses the same helpers; queueing passes
# the excluded logins as :own, the claim rechecks them per row.
_LOGIN_OK = "u.status = 'active' AND NOT coalesce(u.temp_password_expires_at <= now(), false)"


# The login holds a bound permission at the section's branch (an
# all-branches grant covers every branch; the system admin holds
# every permission, rbac.load_access). Written out per permission
# so no value is ever formatted into the SQL.
_MANAGE_PERM = (
    "EXISTS (SELECT 1 FROM user_roles ur"
    " JOIN roles ro ON ro.id = ur.role_id"
    " LEFT JOIN role_permissions rp ON rp.role_id = ro.id"
    "   AND rp.permission_key = :manage"
    " WHERE ur.user_id = u.id AND (ur.branch_id IS NULL OR ur.branch_id = c.branch_id)"
    "   AND (rp.permission_key IS NOT NULL"
    "     OR (ro.is_system AND ro.key = 'admin')))"
)
_OFFICE_PERM = (
    "EXISTS (SELECT 1 FROM user_roles ur"
    " JOIN roles ro ON ro.id = ur.role_id"
    " LEFT JOIN role_permissions rp ON rp.role_id = ro.id"
    "   AND rp.permission_key = :office"
    " WHERE ur.user_id = u.id AND (ur.branch_id IS NULL OR ur.branch_id = c.branch_id)"
    "   AND (rp.permission_key IS NOT NULL"
    "     OR (ro.is_system AND ro.key = 'admin')))"
)
# Office anywhere (the deep-link rule): same, without the branch test.
_OFFICE_ANY_PERM = (
    "EXISTS (SELECT 1 FROM user_roles ur"
    " JOIN roles ro ON ro.id = ur.role_id"
    " LEFT JOIN role_permissions rp ON rp.role_id = ro.id"
    "   AND rp.permission_key = :office_any"
    " WHERE ur.user_id = u.id"
    "   AND (rp.permission_key IS NOT NULL"
    "     OR (ro.is_system AND ro.key = 'admin')))"
)


# May decide this request now (leave.py `_scope`/`_staff_row`):
# still pending, child active + enrolled in the current session,
# and that section in the login's attendance.manage scope — class
# teacher of the section, or academics.manage office in its branch.
_REQUESTED_HEAD = (
    " AND CAST(:portal AS boolean)"
    " AND r.status = 'pending'"
    " AND NOT (u.id = ANY(CAST(:own AS uuid[])))"
    " AND EXISTS (SELECT 1 FROM students st"
    "   JOIN enrollments e ON e.student_id = st.id AND e.status = 'enrolled'"
    "   JOIN academic_sessions ses ON ses.id = e.session_id AND ses.is_current"
    "   JOIN sections sec ON sec.id = e.section_id"
    "   JOIN classes c ON c.id = sec.class_id"
    "   WHERE st.id = r.student_id AND st.status = 'active'"
    "     AND "
)
_REQUESTED_MID = (
    "     AND (EXISTS (SELECT 1 FROM staff sf"
    "            WHERE sf.id = sec.class_teacher_id AND sf.user_id = u.id"
    "              AND sf.status = 'active' AND sf.branch_id = c.branch_id)"
    "          OR "
)
_REQUESTED_ELIGIBLE = (
    "(" + _LOGIN_OK + _REQUESTED_HEAD + _MANAGE_PERM + _REQUESTED_MID + _OFFICE_PERM + ")))"
)
# May read this decision (leave.py parent list): still decided,
# parent role, guardian link to the child. No enrollment test:
# the parent screen lists the child's requests either way.
_DECIDED_TAIL = (
    " AND CAST(:portal AS boolean)"
    " AND r.status IN ('approved', 'rejected')"
    " AND EXISTS (SELECT 1 FROM user_roles ur JOIN roles ro ON ro.id = ur.role_id"
    "   WHERE ur.user_id = u.id AND ro.key = 'parent')"
    " AND EXISTS (SELECT 1 FROM guardians g"
    "   JOIN student_guardians sg ON sg.guardian_id = g.id"
    "   WHERE g.user_id = u.id AND sg.student_id = r.student_id))"
)
_DECIDED_ELIGIBLE = "(" + _LOGIN_OK + _DECIDED_TAIL
_ELIGIBLE = {"requested": _REQUESTED_ELIGIBLE, "decided": _DECIDED_ELIGIBLE}
# Assembled from the fixed fragments above by name only (values stay
# bound parameters); the segments carry the SQL text.
_QUEUE_HEAD = (
    "INSERT INTO leave_notifications (leave_request_id, recipient_user_id, kind, due_at)"
    " SELECT r.id, u.id, :kind, now()"
    " FROM users u JOIN student_leave_requests r ON r.id = :req WHERE "
)
_QUEUE_TAIL = (
    " ON CONFLICT (tenant_id, leave_request_id, recipient_user_id, kind) DO UPDATE"
    # Only a row that ended without ringing is requeued (the next
    # decision, eligibility or a phone since restored); pending
    # keeps its due time, sent never re-rings, and the lifetime
    # send_count is kept. The claim is kept too: it is the
    # ring-cap anchor if a worker already claimed the row.
    " SET state = 'pending', due_at = now(), attempts = 0"
    " WHERE leave_notifications.state NOT IN ('pending', 'sent')"
    "   AND leave_notifications.send_count < :max_sends"
)
_STANDING_HEAD = "SELECT n.id, r.student_id, "
_STANDING_TAIL = (
    " AS eligible, "
    # The decider's inbox: office logins (academics.manage anywhere,
    # the web shell's attendance-home rule) land in the admin area,
    # class teachers in the teacher area. Decided rows ignore it.
    + _OFFICE_ANY_PERM
    + " AS office"
    " FROM leave_notifications n"
    " JOIN users u ON u.id = n.recipient_user_id"
    " JOIN student_leave_requests r ON r.id = n.leave_request_id"
    " WHERE n.id = ANY(:ids)"
)


def _real_phone(value: str | None) -> str:
    """leave.py's rule: phone_key, but "" for placeholders many share."""
    key = phone_key(value)
    return key if len(key) >= 10 and len(set(key[1:])) > 1 else ""


async def _own_child_users(
    conn: AsyncSession | AsyncConnection,
    student_id: UUID,
    only: set[UUID] | None = None,
) -> set[UUID]:
    """Logins leave.py would call this child's own guardian: the
    guardian logins themselves, plus logins whose staff record
    matches a guardian by CNIC or real phone (this school only,
    never by name). `only` narrows the staff scan to candidate
    recipients (the claim); queueing scans the school's staff."""
    guardians = (
        await conn.execute(
            text(
                "SELECT g.user_id, g.cnic, g.phone FROM student_guardians sg"
                " JOIN guardians g ON g.id = sg.guardian_id WHERE sg.student_id = :s"
            ),
            {"s": student_id},
        )
    ).all()
    own = {g.user_id for g in guardians if g.user_id is not None}
    cnics = {cnic_key(g.cnic) for g in guardians} - {""}
    phones = {_real_phone(g.phone) for g in guardians} - {""}
    if cnics or phones:
        staff = (
            await conn.execute(
                text(
                    "SELECT user_id, cnic, phone FROM staff WHERE user_id IS NOT NULL"
                    " AND (CAST(:only AS uuid[]) IS NULL OR user_id = ANY(:only))"
                ),
                {"only": None if only is None else sorted(only)},
            )
        ).all()
        own |= {
            s.user_id for s in staff if cnic_key(s.cnic) in cnics or _real_phone(s.phone) in phones
        }
    return own if only is None else own & only


async def _queue(session: AsyncSession, request_id: UUID, kind: str) -> None:
    portal = PARENT_FLAG in await enabled_flags(session)
    params: dict[str, Any] = {
        "req": request_id,
        "kind": kind,
        "portal": portal,
        "max_sends": MAX_SENDS,
    }
    if kind == "requested":
        student_id = (
            await session.execute(
                text("SELECT student_id FROM student_leave_requests WHERE id = :id"),
                {"id": request_id},
            )
        ).scalar_one()
        params["own"] = sorted(await _own_child_users(session, student_id))
        params["manage"] = MANAGE
        params["office"] = OFFICE
    await session.execute(text(_QUEUE_HEAD + _ELIGIBLE[kind] + _QUEUE_TAIL), params)


async def queue_leave_request_push(session: AsyncSession, request_id: UUID) -> None:
    """Queue one generic push per login that may decide this
    request. Runs in the submit transaction; writes queue rows
    only — no child, reason or date data enters the queue. Module
    `attendance` + flags `leave_requests`/`parent_portal` are
    already enforced by the submit route itself."""
    await _queue(session, request_id, "requested")


async def queue_leave_decision_push(session: AsyncSession, request_id: UUID) -> None:
    """Queue/requeue one generic push per guardian parent login of
    the child. Runs in the decision transaction (including a
    changed decision); the decision itself never enters the
    queue. Module/flags are enforced by the decision route."""
    await _queue(session, request_id, "decided")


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
    "SELECT n.id, n.leave_request_id, n.recipient_user_id, n.kind, n.attempts,"
    " n.send_count, n.created_at"
    " FROM leave_notifications n"
    " WHERE n.state = 'pending' AND n.due_at <= now()"
    " AND (n.claimed_until IS NULL OR n.claimed_until < now())"
    " ORDER BY n.due_at, n.id LIMIT :n FOR NO KEY UPDATE OF n SKIP LOCKED"
)


async def _claim(engine: AsyncEngine, tenant_id: UUID, can_send: bool) -> _Batch | None:
    async with engine.begin() as conn:
        await _context(conn, tenant_id)
        if (await conn.execute(text("SELECT current_user"))).scalar_one() != "fss_app":
            raise RuntimeError("leave pushes must be sent as fss_app")  # RLS scopes queries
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
            {"k": f"leave-push:{tenant_id}"},
        )
        school = (
            await conn.execute(
                text(
                    "SELECT t.name, t.status, b.logo_key, now() AS db_now,"
                    " coalesce(b.default_locale, 'en') AS default_locale FROM tenants t"
                    " LEFT JOIN tenant_branding b ON b.tenant_id = t.id"
                )
            )
        ).one()
        await conn.execute(
            text(
                "UPDATE leave_notifications SET state = 'expired', claim = NULL,"
                " claimed_until = NULL WHERE state = 'pending'"
                " AND due_at < now() - make_interval(days => :days)"
            ),
            {"days": EXPIRE_DAYS},
        )
        module_on = (
            await conn.execute(
                text("SELECT enabled FROM tenant_modules WHERE module_key = 'attendance'")
            )
        ).scalar_one_or_none()
        flags = await enabled_flags(conn)
        portal = PARENT_FLAG in flags
        on = bool(module_on) and LEAVE_FLAG in flags and portal and school.status != "suspended"
        if on and not can_send:
            return None  # push not set up: rows wait, then expire
        due = (await conn.execute(_DUE, {"n": BATCH})).all()
        if not due:
            return None
        # Eligibility rechecked at claim, mirroring queueing/the
        # leave screens: a queued push never rings a login that may
        # no longer decide (permission/scope/class-teacher link or
        # the child's enrollment went away, the request was decided
        # or withdrawn, they became the child's own guardian) or
        # may no longer read the decision (guardian link or parent
        # role went away, the approval was withdrawn).
        standing: dict[UUID, Any] = {}
        for kind in ("requested", "decided"):
            ids = [r.id for r in due if r.kind == kind]
            if not ids:
                continue
            params: dict[str, Any] = {"ids": ids, "portal": portal, "office_any": OFFICE}
            if kind == "requested":
                # Own-child is rechecked in Python below, per row.
                params.update({"own": [], "manage": MANAGE, "office": OFFICE})
            for r in await conn.execute(
                text(_STANDING_HEAD + _ELIGIBLE[kind] + _STANDING_TAIL), params
            ):
                standing[r.id] = r
        own_by_student: dict[UUID, set[UUID]] = {}
        for row in due:
            if row.kind != "requested":
                continue
            student_id = standing[row.id].student_id
            if student_id not in own_by_student:
                recipients = {
                    r.recipient_user_id
                    for r in due
                    if r.kind == "requested" and standing[r.id].student_id == student_id
                }
                own_by_student[student_id] = await _own_child_users(
                    conn, student_id, only=recipients
                )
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
                " now() AS db_now FROM leave_notifications"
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
        candidates: dict[tuple[UUID, str], list[Any]] = {}
        for row in due:
            state = None
            who = standing[row.id]
            eligible = who.eligible and (
                row.kind != "requested"
                or row.recipient_user_id not in own_by_student[who.student_id]
            )
            if not on or not eligible:
                # Off, or no longer a decider/reader of this
                # request: skip. (A later decision requeues a
                # decided row if standing comes back.)
                state = "skipped"
            elif row.send_count >= MAX_SENDS:
                state = "failed"  # lifetime send budget used up (see MAX_SENDS)
            elif row.recipient_user_id not in phones:
                state = "no_phone"
            elif row.attempts >= MAX_ATTEMPTS:
                state = "failed"
            if state is None:
                candidates.setdefault((row.recipient_user_id, row.kind), []).append(row)
            else:
                decisions.append({"id": row.id, "state": state, "claim": None, "due_at": None})
        # One ring per recipient in this batch, across kinds: each
        # kind coalesces onto its newest row (older same-kind rows
        # skip — the generic ring already says "open the app"), and
        # when both kinds are due the newest rings while the other
        # kind waits out the ring window instead of being lost.
        by_recipient: dict[UUID, list[Any]] = {}
        for (recipient, _kind), rows in candidates.items():
            newest = max(rows, key=lambda r: (r.created_at, r.id))
            for row in rows:
                if row is not newest:
                    decisions.append(
                        {"id": row.id, "state": "skipped", "claim": None, "due_at": None}
                    )
            by_recipient.setdefault(recipient, []).append(newest)
        for recipient, rows in by_recipient.items():
            rows.sort(key=lambda r: (r.created_at, r.id), reverse=True)
            anchor = anchors.get(recipient)
            capped_until = None
            if anchor is not None and anchor[0] > anchor[1] - timedelta(
                minutes=RING_INTERVAL_MINUTES
            ):
                # Capped: every kind waits as pending, due when the
                # window ends — delayed, never dropped, and later
                # writes do not push the due time out (the anchor is
                # the last ring).
                capped_until = anchor[0] + timedelta(minutes=RING_INTERVAL_MINUTES)
            for i, row in enumerate(rows):
                if capped_until is not None or i > 0:
                    decisions.append(
                        {
                            "id": row.id,
                            "state": "pending",
                            "claim": None,
                            "due_at": capped_until
                            or school.db_now + timedelta(minutes=RING_INTERVAL_MINUTES),
                        }
                    )
                    continue
                if row.kind == "decided":
                    url = PARENT_URL
                elif standing[row.id].office:
                    url = OFFICE_URL
                else:
                    url = TEACHER_URL
                body = {
                    "v": 1,
                    "title": school.name,
                    "body": push_text.body(f"leave_{row.kind}", school.default_locale),
                    "icon": school.logo_key,
                    "url": url,
                    "tag": f"leave-{row.kind}-{row.leave_request_id}",
                }
                messages.append(
                    _Message(
                        row.id,
                        json.dumps(body, ensure_ascii=False).encode(),
                        push.topic_for(f"{tenant_id}:{row.id}"),
                        phones[recipient],
                    )
                )
                decisions.append({"id": row.id, "state": "pending", "claim": token, "due_at": None})
        await conn.execute(
            text(
                # A decision that does not claim keeps any prior
                # claim/claimed_until: it is the ring-cap anchor
                # until the window passes, and clearing it would let
                # a coalesced newer row ring inside the window.
                "UPDATE leave_notifications SET state = CAST(:state AS text),"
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
                    "SELECT id, attempts FROM leave_notifications"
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
                        "UPDATE leave_notifications SET state = 'sent',"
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
                        "UPDATE leave_notifications SET state = 'pending',"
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
                    "UPDATE leave_notifications SET state = CAST(:state AS text),"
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
                            "event": "leave_notifications_failed",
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
                                "DELETE FROM leave_notifications WHERE id IN"
                                " (SELECT id FROM leave_notifications"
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
                "leave notification cleanup failed for school %s (%s)",
                tenant_id,
                type(exc).__name__,
            )
    return removed
