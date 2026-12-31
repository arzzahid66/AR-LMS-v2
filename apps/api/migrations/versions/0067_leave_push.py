"""Leave request push: the push queue (Phase 3).

Revision ID: 0067
Revises: 0066
Create Date: 2026-12-31

A parent asking for leave, and the school deciding it, used to
land silently: nobody's phone rang. Submitting a request now
queues one generic Web Push per login that may decide it
(`attendance.manage` over the child's current section, as its
class teacher or through `academics.manage` office scope in that
branch, never the child's own guardian — exactly leave.py's
decide rule), and a decision queues one per guardian parent login
of that child. The worker sends school name + a fixed generic
body (never the child's name, the reason, the dates or the
decision), following the diary_notifications queue pattern (0065):
claim with SKIP LOCKED + lease, eligibility rechecked at send
(including the request still being pending for a `requested` row
and still decided for a `decided` row, so a withdrawal or a
decision taken back drops it), one ring per recipient per
10 minutes anchored on the queue itself, lifetime send cap per
queue row.

No new flag or permission: module `attendance` + flags
`leave_requests` and `parent_portal` govern it, exactly like the
leave screens themselves.

`leave_notifications` is unique per (request, recipient login,
kind), so a decision changed before sending coalesces onto one
row, a recipient already rung is never re-rung for that request
and kind, and a row that ended without ringing is requeued by
the next decision with its lifetime send_count kept. Audit-stamped
like the other queues but not copied to audit_log (log=False):
the worker rewrites rows as it claims/sends, and no child, reason
or date data ever enters the queue. DELETE is granted only for
the nightly purge of old rows (0065 precedent).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0067"
down_revision: str | None = "0066"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _fk(column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=f"leave_notifications_{column}_fkey",
    )


def upgrade() -> None:
    op.create_table(
        "leave_notifications",  # the push queue: one row per request + login + kind
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("leave_request_id", sa.Uuid, nullable=False),
        sa.Column("recipient_user_id", sa.Uuid, nullable=False),
        # requested: a decider's ring on submit; decided: a guardian
        # parent's ring on approve/reject. The kind is all the queue
        # knows — no child, reason, dates or decision is stored.
        sa.Column("kind", sa.Text, nullable=False),
        sa.Column("state", sa.Text, server_default="pending", nullable=False),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("attempts", sa.Integer, server_default="0", nullable=False),
        # Lifetime attempted sends for this (request, recipient,
        # kind), counted at claim and never reset (0064 precedent).
        sa.Column("send_count", sa.Integer, server_default="0", nullable=False),
        sa.Column("claim", sa.Uuid, nullable=True),
        sa.Column("claimed_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("leave_request_id", "student_leave_requests"),
        _fk("recipient_user_id", "users"),
        # The coalesce key: decision changes, one ring per kind.
        sa.UniqueConstraint(
            "tenant_id",
            "leave_request_id",
            "recipient_user_id",
            "kind",
            name="leave_notifications_one_per_request_kind",
        ),
        sa.CheckConstraint(
            "kind IN ('requested', 'decided')",
            name="leave_notifications_kind",
        ),
        sa.CheckConstraint(
            "state IN ('pending', 'sent', 'failed', 'no_phone', 'skipped', 'expired')",
            name="leave_notifications_state",
        ),
        sa.CheckConstraint("attempts >= 0", name="leave_notifications_attempts"),
        sa.CheckConstraint(
            "send_count >= 0 AND send_count <= 3",
            name="leave_notifications_send_count",
        ),
    )
    op.create_index(
        "leave_notifications_due",
        "leave_notifications",
        ["tenant_id", "state", "due_at"],
        postgresql_where=sa.text("state = 'pending'"),
    )
    op.create_index(
        "leave_notifications_recipient",
        "leave_notifications",
        ["tenant_id", "recipient_user_id", "sent_at", "claimed_until"],
    )
    op.create_index(
        "leave_notifications_request",
        "leave_notifications",
        ["tenant_id", "leave_request_id"],
    )
    tenant_table(
        "leave_notifications",
        "SELECT",
        "INSERT",
        "UPDATE (state, due_at, attempts, send_count, claim, claimed_until, sent_at)",
        "DELETE",  # nightly purge of old rows only (0065 precedent)
        log=False,
    )


def downgrade() -> None:
    op.drop_table("leave_notifications")
