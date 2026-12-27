"""Teaching assignments (M2): one subject teacher per section + subject.

Revision ID: 0028
Revises: 0027
Create Date: 2026-12-27

Current-state config like `sections.class_teacher_id` (no session column: classes and
sections are not session-scoped). Changing the teacher updates `staff_id` in place, so
the app may update only that column; removing an assignment is a hard delete and the
audit_log keeps the before/after. Feature flag `teaching_assignments`, off for every
school; the flag gates the UI, the API answers regardless (staff-profile precedent).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0028"
down_revision: str | None = "0027"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"  # audit columns need an actor


def _fk(column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=f"teaching_assignments_{column}_fkey",
    )


def upgrade() -> None:
    op.create_table(
        "teaching_assignments",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("staff_id", sa.Uuid, nullable=False),
        sa.Column("section_id", sa.Uuid, nullable=False),
        sa.Column("subject_id", sa.Uuid, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("staff_id", "staff"),
        _fk("section_id", "sections"),
        _fk("subject_id", "subjects"),
        # one subject teacher per section + subject (no co-teaching)
        sa.UniqueConstraint(
            "tenant_id",
            "section_id",
            "subject_id",
            name="teaching_assignments_section_subject_key",
        ),
    )
    # a teacher's own list and the staff-profile summary
    op.create_index("teaching_assignments_staff", "teaching_assignments", ["tenant_id", "staff_id"])
    tenant_table("teaching_assignments", "SELECT", "INSERT", "UPDATE (staff_id)", "DELETE")

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES"
        " ('teaching_assignments', 'off',"
        " 'Subject teacher per section and subject, plus teacher My classes')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row stays (pilot lists point at it); unused code ignores it.
    op.drop_table("teaching_assignments")
