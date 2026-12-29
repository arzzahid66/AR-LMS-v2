"""LMS live-class join attendance (Phase 3): who tapped Join.

Revision ID: 0058
Revises: 0057
Create Date: 2026-12-29

NOTE (coordination): drafted as 0057 revising 0056; the school
background-image slice merged/pushed first and took 0057 (Neon
0057), so this migration was renumbered 0058 revising 0057 on
merge. Both are additive and touch disjoint tables.

No new flag or permission: module `lms` + flag `lms_live_classes`
(still off, pilot-first) and the existing lms.view/write/manage
rights govern it, exactly like the sessions themselves (0054).

`live_class_joins` is one row per student per session: the first and
last time a parent/student tapped Join inside the join window, how
many taps, and whether the tap came from the parent or the student
login. It records the tap in our app, not presence inside the
external meeting (Meet/Zoom give us no attendance feed). Rows are
never deleted (no DELETE grant) and only the tap fields can update;
the meeting link is never stored here.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0058"
down_revision: str | None = "0057"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _fk(table: str, column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=f"{table}_{column}_fkey",
    )


def upgrade() -> None:
    op.create_table(
        "live_class_joins",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("session_id", sa.Uuid, nullable=False),
        sa.Column("student_id", sa.Uuid, nullable=False),
        sa.Column("first_joined_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("last_joined_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("join_count", sa.Integer, server_default="1", nullable=False),
        sa.Column("joined_via", sa.Text, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("live_class_joins", "session_id", "live_class_sessions"),
        _fk("live_class_joins", "student_id", "students"),
        sa.UniqueConstraint(
            "tenant_id", "session_id", "student_id", name="live_class_joins_one_per_student"
        ),
        sa.CheckConstraint("join_count > 0", name="live_class_joins_count"),
        sa.CheckConstraint("last_joined_at >= first_joined_at", name="live_class_joins_window"),
        sa.CheckConstraint("joined_via IN ('parent', 'student')", name="live_class_joins_via"),
    )
    op.create_index("live_class_joins_session", "live_class_joins", ["tenant_id", "session_id"])
    # No DELETE grant; only the tap fields can ever change.
    tenant_table(
        "live_class_joins",
        "SELECT",
        "INSERT",
        "UPDATE (first_joined_at, last_joined_at, join_count, joined_via)",
    )


def downgrade() -> None:
    op.drop_table("live_class_joins")
