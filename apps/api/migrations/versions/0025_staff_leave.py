"""Leave requests for staff (M3): a staff member asks, the office decides.

Revision ID: 0025
Revises: 0024
Create Date: 2026-12-26

Feature flag `staff_leave`, off for every school. Mirrors 0023 (student leave): the database
itself stops two waiting or approved requests of one person from overlapping (exclusion
constraint, `btree_gist` from 0023). Rows are never deleted, and the app may change only the
status, the school's note and the version.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0025"
down_revision: str | None = "0024"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"  # audit columns need an actor


def upgrade() -> None:
    # btree_gist (0023) lets the exclusion constraint compare uuids; keep this migration
    # runnable on its own if 0023's extension is ever dropped.
    op.execute("CREATE SCHEMA IF NOT EXISTS extensions")
    op.execute("CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions")

    op.create_table(
        "staff_leave_requests",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("staff_id", sa.Uuid, nullable=False),
        sa.Column("from_date", sa.Date, nullable=False),
        sa.Column("to_date", sa.Date, nullable=False),
        sa.Column("reason", sa.Text, nullable=False),
        sa.Column("status", sa.Text, server_default="pending", nullable=False),
        sa.Column("note", sa.Text, nullable=True),  # the school's, for a rejection
        # goes up with every change: a decision names the version it saw
        sa.Column("version", sa.Integer, server_default=sa.text("1"), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.ForeignKeyConstraint(["tenant_id", "staff_id"], ["staff.tenant_id", "staff.id"]),
        sa.CheckConstraint(
            "to_date >= from_date AND to_date - from_date < 30", name="staff_leave_days"
        ),
        sa.CheckConstraint("char_length(reason) BETWEEN 3 AND 500", name="staff_leave_reason"),
        sa.CheckConstraint(
            "status IN ('pending', 'approved', 'rejected', 'withdrawn')",
            name="staff_leave_status",
        ),
        sa.CheckConstraint(
            "(status = 'rejected') = (note IS NOT NULL) AND char_length(note) BETWEEN 1 AND 500",
            name="staff_leave_note",
        ),
    )
    op.execute(
        "ALTER TABLE staff_leave_requests ADD CONSTRAINT staff_leave_no_overlap"
        " EXCLUDE USING gist (tenant_id WITH =, staff_id WITH =,"
        " daterange(from_date, to_date, '[]') WITH &&)"
        " WHERE (status IN ('pending', 'approved'))"
    )
    # the sheet: a person's live requests that have not ended before the day
    op.create_index(
        "staff_leave_live",
        "staff_leave_requests",
        ["tenant_id", "staff_id", "to_date"],
        postgresql_where=sa.text("status IN ('pending', 'approved')"),
    )
    op.create_index(
        "staff_leave_person", "staff_leave_requests", ["tenant_id", "staff_id", "created_at"]
    )
    # a login's requests of today
    op.create_index(
        "staff_leave_asker", "staff_leave_requests", ["tenant_id", "created_by", "created_at"]
    )
    # the office list: waiting first, whatever the school's size
    op.create_index(
        "staff_leave_office", "staff_leave_requests", ["tenant_id", "status", "created_at"]
    )
    tenant_table("staff_leave_requests", "SELECT", "INSERT", "UPDATE (status, note, version)")
    # Reason and note are private (often medical) and audit_log is append-only and
    # platform-visible, so they never enter it; status/dates/actor still do.
    op.execute("DROP TRIGGER audit_log ON staff_leave_requests")
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON staff_leave_requests"
        " FOR EACH ROW EXECUTE FUNCTION audit_log_row('tenant_id', 'reason,note')"
    )

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES ('staff_leave', 'off',"
        " 'Staff leave requests, decided by the office') ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row and the extension stay; unused code ignores them.
    op.drop_table("staff_leave_requests")
