"""Office push on a new admission inquiry: the push queue (Phase 3).

Revision ID: 0063
Revises: 0062
Create Date: 2026-12-31

A public admission inquiry used to land in the office inbox silently:
the office only saw it on opening /admin/website. Accepting a real
inquiry (never a honeypot fake-success) now queues one generic Web
Push per eligible office login — school-wide `website.view`, exactly
the inbox's own authZ — and the worker sends it (school name + "new
admission inquiry"; never the parent's name, phone, class or message),
following the chat_notifications / live_class_reminders queue pattern:
claim with SKIP LOCKED + lease, eligibility rechecked at send.

No new flag or permission: module `website` + flag `school_website`
(still off, pilot-first) govern it, exactly like the inbox itself.

`admission_inquiry_notifications` is unique per (inquiry, recipient
login) so enqueueing is idempotent, and a burst coalesces onto the
newest row per recipient. Spaced inquiries are capped at claim time
to one ring per recipient per 10 minutes, anchored on the queue's
own last `sent_at`/claim per recipient (the recipient index below
serves that lookup); a capped row stays pending until the window
ends. Audit-stamped like the other queues but
not copied to audit_log (log=False): the worker rewrites rows as it
claims/sends, and no parent data ever enters the queue. DELETE is
granted only for the nightly purge of old rows (0062 precedent).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0063"
down_revision: str | None = "0062"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _fk(column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=f"admission_inquiry_notifications_{column}_fkey",
    )


def upgrade() -> None:
    op.create_table(
        "admission_inquiry_notifications",  # the push queue: one row per inquiry + office login
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("inquiry_id", sa.Uuid, nullable=False),
        sa.Column("recipient_user_id", sa.Uuid, nullable=False),
        sa.Column("state", sa.Text, server_default="pending", nullable=False),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("attempts", sa.Integer, server_default="0", nullable=False),
        # Lifetime attempted sends for this (inquiry, recipient),
        # counted at claim and never reset (0062 precedent).
        sa.Column("send_count", sa.Integer, server_default="0", nullable=False),
        sa.Column("claim", sa.Uuid, nullable=True),
        sa.Column("claimed_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("inquiry_id", "admission_inquiries"),
        _fk("recipient_user_id", "users"),
        sa.UniqueConstraint(
            "tenant_id",
            "inquiry_id",
            "recipient_user_id",
            name="admission_inquiry_notifications_one_per_recipient",
        ),
        sa.CheckConstraint(
            "state IN ('pending', 'sent', 'failed', 'no_phone', 'skipped', 'expired')",
            name="admission_inquiry_notifications_state",
        ),
        sa.CheckConstraint("attempts >= 0", name="admission_inquiry_notifications_attempts"),
        sa.CheckConstraint(
            "send_count >= 0 AND send_count <= 3",
            name="admission_inquiry_notifications_send_count",
        ),
    )
    op.create_index(
        "admission_inquiry_notifications_due",
        "admission_inquiry_notifications",
        ["tenant_id", "state", "due_at"],
        postgresql_where=sa.text("state = 'pending'"),
    )
    op.create_index(
        "admission_inquiry_notifications_recipient",
        "admission_inquiry_notifications",
        ["tenant_id", "recipient_user_id", "sent_at", "claimed_until"],
    )
    op.create_index(
        "admission_inquiry_notifications_inquiry",
        "admission_inquiry_notifications",
        ["tenant_id", "inquiry_id"],
    )
    tenant_table(
        "admission_inquiry_notifications",
        "SELECT",
        "INSERT",
        "UPDATE (state, due_at, attempts, send_count, claim, claimed_until, sent_at)",
        "DELETE",  # nightly purge of old rows only (0062 precedent)
        log=False,
    )


def downgrade() -> None:
    op.drop_table("admission_inquiry_notifications")
