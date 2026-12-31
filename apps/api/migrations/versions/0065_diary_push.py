"""Diary push: the push queue (Phase 3).

Revision ID: 0065
Revises: 0064
Create Date: 2026-12-31

A homework diary entry used to land in the parent diary silently:
nobody's phone rang when a teacher wrote the day's homework. Creating
or editing an entry (the PUT upsert) now queues one generic Web Push
per parent login that may read that section's diary — guardian-linked
to an active student enrolled in the section in the current session,
exactly the parent diary's own targeting — and the worker sends it
(school name + "new homework diary"; never the homework text, the
subject or a child's name), following the announcement_notifications
queue pattern (0064): claim with SKIP LOCKED + lease, eligibility
rechecked at send, one ring per recipient per 10 minutes anchored on
the queue itself, lifetime send cap per queue row.

No new flag or permission: module `diary` + flag `daily_diary`
govern it, exactly like the diary itself (parents additionally need
`parent_portal`, as their diary screen does).

`diary_notifications` is unique per (section, entry_date, recipient
login), not per diary entry: a section gets many subjects a day, and
the parents' phones must ring once for the day's diary, not once per
subject or per edit. The first subject written queues the row; later
subjects and edits the same day find it already there (pending or
sent) and queue nothing new. Audit-stamped like the other queues but
not copied to audit_log (log=False): the worker rewrites rows as it
claims/sends, and no homework text or child data ever enters the
queue. DELETE is granted only for the nightly purge of old rows
(0064 precedent).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0065"
down_revision: str | None = "0064"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _fk(column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=f"diary_notifications_{column}_fkey",
    )


def upgrade() -> None:
    op.create_table(
        "diary_notifications",  # the push queue: one row per section + day + login
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("section_id", sa.Uuid, nullable=False),
        sa.Column("entry_date", sa.Date, nullable=False),
        sa.Column("recipient_user_id", sa.Uuid, nullable=False),
        sa.Column("state", sa.Text, server_default="pending", nullable=False),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("attempts", sa.Integer, server_default="0", nullable=False),
        # Lifetime attempted sends for this (section, day, recipient),
        # counted at claim and never reset (0064 precedent).
        sa.Column("send_count", sa.Integer, server_default="0", nullable=False),
        sa.Column("claim", sa.Uuid, nullable=True),
        sa.Column("claimed_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("section_id", "sections"),
        _fk("recipient_user_id", "users"),
        # The coalesce key: many subjects/edits, one ring per day.
        sa.UniqueConstraint(
            "tenant_id",
            "section_id",
            "entry_date",
            "recipient_user_id",
            name="diary_notifications_one_per_day",
        ),
        sa.CheckConstraint(
            "state IN ('pending', 'sent', 'failed', 'no_phone', 'skipped', 'expired')",
            name="diary_notifications_state",
        ),
        sa.CheckConstraint("attempts >= 0", name="diary_notifications_attempts"),
        sa.CheckConstraint(
            "send_count >= 0 AND send_count <= 3",
            name="diary_notifications_send_count",
        ),
    )
    op.create_index(
        "diary_notifications_due",
        "diary_notifications",
        ["tenant_id", "state", "due_at"],
        postgresql_where=sa.text("state = 'pending'"),
    )
    op.create_index(
        "diary_notifications_recipient",
        "diary_notifications",
        ["tenant_id", "recipient_user_id", "sent_at", "claimed_until"],
    )
    tenant_table(
        "diary_notifications",
        "SELECT",
        "INSERT",
        "UPDATE (state, due_at, attempts, send_count, claim, claimed_until, sent_at)",
        "DELETE",  # nightly purge of old rows only (0064 precedent)
        log=False,
    )


def downgrade() -> None:
    op.drop_table("diary_notifications")
