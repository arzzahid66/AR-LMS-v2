"""Fee challan push: the push queue (Phase 3).

Revision ID: 0071
Revises: 0070
Create Date: 2026-12-31

Generating monthly challans used to land in the parent fees
screen silently: nobody's phone rang when a challan was issued,
and a fees-only school's parents could not even subscribe (no
fees pair in the shared push gate). Challan generation now
queues one generic Web Push per parent login that may read each
newly issued challan — guardian-linked to the challan's student,
exactly the parent fees screen's own targeting — and the worker
sends it (school name + "a new fee challan has been issued";
never the amount, month, challan number or a child's name),
following the exam_result_notifications queue pattern (0066):
claim with SKIP LOCKED + lease, eligibility rechecked at send
(including the challan still being issued, so voiding before
send drops the row), one ring per recipient per 10 minutes
anchored on the queue itself, lifetime send cap per queue row.

No new flag or permission: module `fees` + flag `parent_portal`
govern it, exactly like the parent fees screen itself (there is
no fees-specific parent flag; `online_fees` is the separate
opt-in online-payment-claims feature). The pair ("fees",
"parent_portal") joins `core.push.PUSH_FEATURES` so fees-only
parents can subscribe.

`fee_challan_notifications` is unique per (challan, recipient
login), so a recipient already rung is never re-rung for that
challan; siblings in one bulk generate get a row per challan and
coalesce to one ring at claim. `challan_id` is NOT NULL: challans
are never deleted (RULES R4.2), so unlike the exam queue there is
no delete-cancel/nulling path, and a voided challan's sent row
stays as the ring-cap anchor. Audit-stamped like the other
queues but not copied to audit_log (log=False): the worker
rewrites rows as it claims/sends, and no amount, month, challan
number or child data ever enters the queue. DELETE is granted
only for the nightly purge of old rows (0066 precedent).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0071"
down_revision: str | None = "0070"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _fk(column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=f"fee_challan_notifications_{column}_fkey",
    )


def upgrade() -> None:
    op.create_table(
        "fee_challan_notifications",  # the push queue: one row per challan + login
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        # Challans are never deleted (R4.2); a voided challan's rows
        # stay, pending ones drop at send, sent ones anchor the cap.
        sa.Column("challan_id", sa.Uuid, nullable=False),
        sa.Column("recipient_user_id", sa.Uuid, nullable=False),
        sa.Column("state", sa.Text, server_default="pending", nullable=False),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("attempts", sa.Integer, server_default="0", nullable=False),
        # Lifetime attempted sends for this (challan, recipient),
        # counted at claim and never reset (0064 precedent).
        sa.Column("send_count", sa.Integer, server_default="0", nullable=False),
        sa.Column("claim", sa.Uuid, nullable=True),
        sa.Column("claimed_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("challan_id", "fee_challans"),
        _fk("recipient_user_id", "users"),
        # The coalesce key: one ring per challan + recipient.
        sa.UniqueConstraint(
            "tenant_id",
            "challan_id",
            "recipient_user_id",
            name="fee_challan_notifications_one_per_challan",
        ),
        sa.CheckConstraint(
            "state IN ('pending', 'sent', 'failed', 'no_phone', 'skipped', 'expired')",
            name="fee_challan_notifications_state",
        ),
        sa.CheckConstraint("attempts >= 0", name="fee_challan_notifications_attempts"),
        sa.CheckConstraint(
            "send_count >= 0 AND send_count <= 3",
            name="fee_challan_notifications_send_count",
        ),
    )
    op.create_index(
        "fee_challan_notifications_due",
        "fee_challan_notifications",
        ["tenant_id", "state", "due_at"],
        postgresql_where=sa.text("state = 'pending'"),
    )
    op.create_index(
        "fee_challan_notifications_recipient",
        "fee_challan_notifications",
        ["tenant_id", "recipient_user_id", "sent_at", "claimed_until"],
    )
    op.create_index(
        "fee_challan_notifications_challan",
        "fee_challan_notifications",
        ["tenant_id", "challan_id"],
    )
    tenant_table(
        "fee_challan_notifications",
        "SELECT",
        "INSERT",
        "UPDATE (state, due_at, attempts, send_count, claim, claimed_until, sent_at)",
        "DELETE",  # nightly purge of old rows only (0066 precedent)
        log=False,
    )


def downgrade() -> None:
    op.drop_table("fee_challan_notifications")
