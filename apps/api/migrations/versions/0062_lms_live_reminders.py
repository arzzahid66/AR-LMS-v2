"""LMS live-class reminders: the push queue (Phase 3).

Revision ID: 0062
Revises: 0061
Create Date: 2026-12-30

When a live class is scheduled (one-off or a weekly-series
occurrence, whole section or selected students), one reminder row is
queued per recipient login — the recipient students' parents plus the
host teacher — due 15 minutes before the class starts, when the join
window opens. The worker sends a generic Web Push (school name +
"live class soon"; never the meeting link, never a child's name),
following the chat_notifications / attendance_alerts queue pattern:
claim with SKIP LOCKED + lease, eligibility rechecked at send.

No new flag or permission: module `lms` + flag `lms_live_classes`
(still off, pilot-first) govern it, exactly like the classes
themselves; parents additionally need `parent_portal` at send time.

`live_class_reminders` is unique per (session, recipient login,
kind) so enqueueing is idempotent; editing/cancelling a class
reconciles its rows in the same transaction (pending rows move or
are cancelled, never left stale). Audit-stamped like the other
queues but not copied to audit_log (log=False): the worker rewrites
rows as it claims/sends, and no secret ever enters the queue.
DELETE is granted only for the nightly purge of old rows
(attendance_alerts precedent).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0062"
down_revision: str | None = "0061"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _fk(column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=f"live_class_reminders_{column}_fkey",
    )


def upgrade() -> None:
    op.create_table(
        "live_class_reminders",  # the push queue: one row per class + recipient + kind
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("session_id", sa.Uuid, nullable=False),
        sa.Column("recipient_user_id", sa.Uuid, nullable=False),
        # which app the push opens: parent | teacher
        sa.Column("recipient_kind", sa.Text, nullable=False),
        # which reminder this is (only one today; the unique key keeps
        # a future second reminder from colliding with this one)
        sa.Column("kind", sa.Text, server_default="before_15m", nullable=False),
        sa.Column("state", sa.Text, server_default="pending", nullable=False),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("attempts", sa.Integer, server_default="0", nullable=False),
        # Lifetime attempted sends for this (session, recipient),
        # counted at claim and never reset by an edit: the hard cap
        # that stops repeated class moves re-pushing the same family.
        sa.Column("send_count", sa.Integer, server_default="0", nullable=False),
        sa.Column("claim", sa.Uuid, nullable=True),
        sa.Column("claimed_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("session_id", "live_class_sessions"),
        _fk("recipient_user_id", "users"),
        sa.UniqueConstraint(
            "tenant_id",
            "session_id",
            "recipient_user_id",
            "kind",
            name="live_class_reminders_one_per_recipient",
        ),
        sa.CheckConstraint(
            "recipient_kind IN ('parent', 'teacher')",
            name="live_class_reminders_recipient_kind",
        ),
        sa.CheckConstraint(
            "kind IN ('before_15m')",
            name="live_class_reminders_kind",
        ),
        sa.CheckConstraint(
            "state IN ('pending', 'sent', 'failed', 'no_phone', 'skipped', 'expired', 'cancelled')",
            name="live_class_reminders_state",
        ),
        sa.CheckConstraint("attempts >= 0", name="live_class_reminders_attempts"),
        sa.CheckConstraint(
            "send_count >= 0 AND send_count <= 3", name="live_class_reminders_send_count"
        ),
    )
    op.create_index(
        "live_class_reminders_due",
        "live_class_reminders",
        ["tenant_id", "state", "due_at"],
        postgresql_where=sa.text("state = 'pending'"),
    )
    op.create_index(
        "live_class_reminders_session",
        "live_class_reminders",
        ["tenant_id", "session_id"],
    )
    tenant_table(
        "live_class_reminders",
        "SELECT",
        "INSERT",
        "UPDATE (recipient_kind, state, due_at, attempts, send_count,"
        " claim, claimed_until, sent_at)",
        "DELETE",  # nightly purge of old rows only (attendance_alerts precedent)
        log=False,
    )


def downgrade() -> None:
    op.drop_table("live_class_reminders")
