"""Staff late rules: school start, grace, deduction info (owner request).

Revision ID: 0061
Revises: 0060
Create Date: 2026-12-30

One settings row per school (`staff_late_settings`, RLS forced,
audit): the school start time (fallback when a staff member has no
shift start), grace minutes after the start that still count as on
time, and how many late days make one deduction day in the monthly
report. Deduction is information only — payroll/salary is never
changed by this. Behind feature flag `staff_late_rules`, off for
every school (pilot-first); while off, staff attendance behaves
exactly as before (manual Late, late minutes from shift start).
Safe defaults: start 08:00, grace 10 minutes, 3 lates = 1 day.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0061"
down_revision: str | None = "0060"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"


def upgrade() -> None:
    op.create_table(
        "staff_late_settings",
        tenant_id_column(),
        sa.Column("school_start_time", sa.Time, server_default=sa.text("'08:00'"), nullable=False),
        sa.Column("grace_minutes", sa.Integer, server_default="10", nullable=False),
        sa.Column("lates_per_deduction_day", sa.Integer, server_default="3", nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.CheckConstraint("grace_minutes BETWEEN 0 AND 120", name="staff_late_settings_grace"),
        sa.CheckConstraint(
            "lates_per_deduction_day BETWEEN 1 AND 31",
            name="staff_late_settings_threshold",
        ),
    )
    tenant_table(
        "staff_late_settings",
        "SELECT",
        "INSERT",
        "UPDATE (school_start_time, grace_minutes, lates_per_deduction_day)",
    )
    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES"
        " ('staff_late_rules', 'off',"
        " 'Staff late rules: auto-late from check-in, grace minutes, monthly deduction info')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row stays: unused code ignores it (0044 precedent).
    op.drop_table("staff_late_settings")
