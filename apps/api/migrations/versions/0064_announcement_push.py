"""Announcement push: the push queue (Phase 3).

Revision ID: 0064
Revises: 0063
Create Date: 2026-12-31

A posted announcement used to land in the parent and staff inboxes
silently: nobody's phone rang for a holiday notice. Creating (or
retargeting) an announcement now queues one generic Web Push per
login that may read it — parents by guardian link, staff by linked
staff record, exactly the two inboxes' own targeting — due at
`publish_at`, and the worker sends it (school name + "new
announcement"; never the title, body or a child's name), following
the admission_inquiry_notifications queue pattern (0063): claim with
SKIP LOCKED + lease, eligibility rechecked at send, burst coalesce,
one ring per recipient per 10 minutes anchored on the queue itself,
lifetime send cap per (announcement, recipient).

No new flag or permission: module `announcements` + flag
`announcements` govern it, exactly like the inboxes themselves
(parents additionally need `parent_portal`, as their inbox does).

`announcement_notifications` is unique per (announcement, recipient
login) so enqueueing is idempotent and an edit never re-rings a
recipient already rung. `announcement_id` is nullable: deleting an
announcement cancels its pending rows and nulls the link, keeping
sent rows as the ring-cap anchor and history (a cascade would let
post-ring-delete-post bypass the flood cap). Audit-stamped like the
other queues but not copied to audit_log (log=False): the worker
rewrites rows as it claims/sends, and no announcement text or child
data ever enters the queue. DELETE is granted only for the nightly
purge of old rows (0063 precedent).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0064"
down_revision: str | None = "0063"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _fk(column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=f"announcement_notifications_{column}_fkey",
    )


def upgrade() -> None:
    op.create_table(
        "announcement_notifications",  # the push queue: one row per announcement + login
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        # NULL after the announcement is deleted (pending rows are
        # cancelled first); sent rows stay as ring-cap anchor/history.
        sa.Column("announcement_id", sa.Uuid, nullable=True),
        sa.Column("recipient_user_id", sa.Uuid, nullable=False),
        # Which inbox the deep link opens; recomputed at send time.
        sa.Column("recipient_kind", sa.Text, nullable=False),
        sa.Column("state", sa.Text, server_default="pending", nullable=False),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("attempts", sa.Integer, server_default="0", nullable=False),
        # Lifetime attempted sends for this (announcement, recipient),
        # counted at claim and never reset (0063 precedent).
        sa.Column("send_count", sa.Integer, server_default="0", nullable=False),
        sa.Column("claim", sa.Uuid, nullable=True),
        sa.Column("claimed_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("announcement_id", "announcements"),
        _fk("recipient_user_id", "users"),
        sa.UniqueConstraint(
            "tenant_id",
            "announcement_id",
            "recipient_user_id",
            name="announcement_notifications_one_per_recipient",
        ),
        sa.CheckConstraint(
            "recipient_kind IN ('parent', 'staff')",
            name="announcement_notifications_kind",
        ),
        sa.CheckConstraint(
            "state IN ('pending', 'sent', 'failed', 'no_phone', 'skipped', 'expired')",
            name="announcement_notifications_state",
        ),
        sa.CheckConstraint("attempts >= 0", name="announcement_notifications_attempts"),
        sa.CheckConstraint(
            "send_count >= 0 AND send_count <= 3",
            name="announcement_notifications_send_count",
        ),
    )
    op.create_index(
        "announcement_notifications_due",
        "announcement_notifications",
        ["tenant_id", "state", "due_at"],
        postgresql_where=sa.text("state = 'pending'"),
    )
    op.create_index(
        "announcement_notifications_recipient",
        "announcement_notifications",
        ["tenant_id", "recipient_user_id", "sent_at", "claimed_until"],
    )
    op.create_index(
        "announcement_notifications_announcement",
        "announcement_notifications",
        ["tenant_id", "announcement_id"],
    )
    tenant_table(
        "announcement_notifications",
        "SELECT",
        "INSERT",
        "UPDATE (announcement_id, recipient_kind, state, due_at, attempts, send_count,"
        " claim, claimed_until, sent_at)",
        "DELETE",  # nightly purge of old rows only (0063 precedent)
        log=False,
    )


def downgrade() -> None:
    op.drop_table("announcement_notifications")
