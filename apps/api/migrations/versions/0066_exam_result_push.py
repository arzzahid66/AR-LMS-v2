"""Exam result push: the push queue (Phase 3).

Revision ID: 0066
Revises: 0065
Create Date: 2026-12-31

Publishing an exam used to land in the parent exams screen
silently: nobody's phone rang when results came out. The
unpublished -> published transition now queues one generic Web
Push per parent login that may read that published result —
guardian-linked to an active student enrolled in the exam's
session whose section sat papers in the exam, exactly the parent
exams screen's own targeting — and the worker sends it (school
name + "exam results have been published"; never the exam name,
marks or a child's name), following the diary_notifications queue
pattern (0065): claim with SKIP LOCKED + lease, eligibility
rechecked at send (including the exam still being published, so
unpublishing before send drops the row), one ring per recipient
per 10 minutes anchored on the queue itself, lifetime send cap
per queue row.

No new flag or permission: module `exams` + flag `exams_results`
govern it, exactly like the results themselves (parents
additionally need `parent_portal`, as their exams screen does).

`exam_result_notifications` is unique per (exam, recipient login),
so an unpublish/republish cycle coalesces onto one row and a
recipient already rung is never re-rung for that exam; a row that
ended without ringing is requeued by the next publish transition
with its lifetime send_count kept. `exam_id` is nullable:
deleting an (unpublished) exam cancels its pending rows and nulls
the link, keeping sent rows as the ring-cap anchor and history (a
cascade would let publish-ring-delete-recreate bypass the flood
cap; 0064 announcement precedent). Audit-stamped like the other
queues but not copied to audit_log (log=False): the worker
rewrites rows as it claims/sends, and no exam name, marks or child
data ever enters the queue. DELETE is granted only for the nightly
purge of old rows (0065 precedent).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0066"
down_revision: str | None = "0065"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _fk(column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=f"exam_result_notifications_{column}_fkey",
    )


def upgrade() -> None:
    op.create_table(
        "exam_result_notifications",  # the push queue: one row per exam + login
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        # NULL after the exam is deleted (pending rows are cancelled
        # first); sent rows stay as ring-cap anchor/history.
        sa.Column("exam_id", sa.Uuid, nullable=True),
        sa.Column("recipient_user_id", sa.Uuid, nullable=False),
        sa.Column("state", sa.Text, server_default="pending", nullable=False),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("attempts", sa.Integer, server_default="0", nullable=False),
        # Lifetime attempted sends for this (exam, recipient),
        # counted at claim and never reset (0064 precedent).
        sa.Column("send_count", sa.Integer, server_default="0", nullable=False),
        sa.Column("claim", sa.Uuid, nullable=True),
        sa.Column("claimed_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("exam_id", "exams"),
        _fk("recipient_user_id", "users"),
        # The coalesce key: publish cycles, one ring per exam.
        sa.UniqueConstraint(
            "tenant_id",
            "exam_id",
            "recipient_user_id",
            name="exam_result_notifications_one_per_exam",
        ),
        sa.CheckConstraint(
            "state IN ('pending', 'sent', 'failed', 'no_phone', 'skipped', 'expired')",
            name="exam_result_notifications_state",
        ),
        sa.CheckConstraint("attempts >= 0", name="exam_result_notifications_attempts"),
        sa.CheckConstraint(
            "send_count >= 0 AND send_count <= 3",
            name="exam_result_notifications_send_count",
        ),
    )
    op.create_index(
        "exam_result_notifications_due",
        "exam_result_notifications",
        ["tenant_id", "state", "due_at"],
        postgresql_where=sa.text("state = 'pending'"),
    )
    op.create_index(
        "exam_result_notifications_recipient",
        "exam_result_notifications",
        ["tenant_id", "recipient_user_id", "sent_at", "claimed_until"],
    )
    op.create_index(
        "exam_result_notifications_exam",
        "exam_result_notifications",
        ["tenant_id", "exam_id"],
    )
    tenant_table(
        "exam_result_notifications",
        "SELECT",
        "INSERT",
        "UPDATE (exam_id, state, due_at, attempts, send_count, claim, claimed_until, sent_at)",
        "DELETE",  # nightly purge of old rows only (0065 precedent)
        log=False,
    )


def downgrade() -> None:
    op.drop_table("exam_result_notifications")
