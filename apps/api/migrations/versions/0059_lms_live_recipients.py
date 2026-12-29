"""LMS live-class recipients (Phase 3): whole section or selected students.

Revision ID: 0059
Revises: 0058
Create Date: 2026-12-29

Owner request: a teacher or the office creating a live class (Google
Meet link) picks who it goes to — the whole class/section (the
existing behaviour, and the default for every session already made)
or specific selected students, whose parents then see it on the
parent app. Nobody else in the section sees a selected-students
class, and its meeting link/join follows the same join window.

No new flag or permission: module `lms` + flag `lms_live_classes`
(still off, pilot-first) and lms.view/write/manage govern it.

`live_class_sessions.audience` is 'section' or 'selected'.
`live_class_recipients` holds the selected students (one row per
student per session); removing a student stamps `removed_at` instead
of deleting, so who a class was sent to stays auditable, and
re-adding clears it. The sessions UPDATE grant gains `audience`.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0059"
down_revision: str | None = "0058"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _fk(table: str, column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=f"{table}_{column}_fkey",
    )


def upgrade() -> None:
    op.add_column(
        "live_class_sessions",
        sa.Column("audience", sa.Text, server_default="section", nullable=False),
    )
    op.create_check_constraint(
        "live_class_sessions_audience",
        "live_class_sessions",
        "audience IN ('section', 'selected')",
    )
    # The audience may change on edit (0054 granted the editable fields).
    op.execute("GRANT UPDATE (audience) ON live_class_sessions TO fss_app")
    op.create_table(
        "live_class_recipients",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("session_id", sa.Uuid, nullable=False),
        sa.Column("student_id", sa.Uuid, nullable=False),
        sa.Column("removed_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("live_class_recipients", "session_id", "live_class_sessions"),
        _fk("live_class_recipients", "student_id", "students"),
        sa.UniqueConstraint(
            "tenant_id", "session_id", "student_id", name="live_class_recipients_one_per_student"
        ),
    )
    op.create_index(
        "live_class_recipients_session",
        "live_class_recipients",
        ["tenant_id", "session_id"],
    )
    # No DELETE grant; removal is the removed_at stamp only.
    tenant_table(
        "live_class_recipients",
        "SELECT",
        "INSERT",
        "UPDATE (removed_at)",
    )


def downgrade() -> None:
    op.drop_table("live_class_recipients")
    op.drop_constraint("live_class_sessions_audience", "live_class_sessions")
    op.drop_column("live_class_sessions", "audience")
