"""Announcements (M5): office notices targeted at all / a class / a section / a role.

Revision ID: 0030
Revises: 0029
Create Date: 2026-12-27

One target per announcement (docs/DB-ARCHITECTURE.md section 6.6). `branch_id` is the
announcement's branch scope: derived from the class/section for those audiences, optional
for `all`/`role` (NULL = whole school). The shape CHECK keeps exactly the columns of the
chosen audience. Feature flag `announcements`, off for every school, on top of the existing
`announcements` module: both must be on before any endpoint answers.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0030"
down_revision: str | None = "0029"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"  # audit columns need an actor


def _fk(column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=f"announcements_{column}_fkey",
    )


def upgrade() -> None:
    op.create_table(
        "announcements",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("title", sa.Text, nullable=False),
        sa.Column("body", sa.Text, nullable=False),
        sa.Column("audience_type", sa.Text, nullable=False),
        sa.Column("branch_id", sa.Uuid, nullable=True),
        sa.Column("class_id", sa.Uuid, nullable=True),
        sa.Column("section_id", sa.Uuid, nullable=True),
        sa.Column("audience_role", sa.Text, nullable=True),
        sa.Column(
            "publish_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("branch_id", "branches"),
        _fk("class_id", "classes"),
        _fk("section_id", "sections"),
        sa.CheckConstraint("char_length(title) BETWEEN 1 AND 200", name="announcements_title"),
        sa.CheckConstraint("char_length(body) BETWEEN 1 AND 5000", name="announcements_body"),
        sa.CheckConstraint(
            "audience_type IN ('all', 'class', 'section', 'role')",
            name="announcements_audience_type",
        ),
        # Exactly the target columns of the chosen audience; class/section always carry
        # their derived branch, `all`/`role` may narrow to one branch or stay school-wide.
        sa.CheckConstraint(
            "(audience_type = 'all' AND class_id IS NULL AND section_id IS NULL"
            " AND audience_role IS NULL)"
            " OR (audience_type = 'class' AND class_id IS NOT NULL AND branch_id IS NOT NULL"
            " AND section_id IS NULL AND audience_role IS NULL)"
            " OR (audience_type = 'section' AND section_id IS NOT NULL AND class_id IS NOT NULL"
            " AND branch_id IS NOT NULL AND audience_role IS NULL)"
            " OR (audience_type = 'role' AND audience_role IS NOT NULL AND class_id IS NULL"
            " AND section_id IS NULL)",
            name="announcements_audience_shape",
        ),
        sa.CheckConstraint(
            "audience_role IS NULL OR char_length(audience_role) BETWEEN 1 AND 100",
            name="announcements_audience_role",
        ),
    )
    # the office/parent/mine lists: newest published first, per school
    op.create_index("announcements_list", "announcements", ["tenant_id", "publish_at", "id"])
    # audience lookups (a class's, a section's, a branch's notices)
    op.create_index("announcements_class", "announcements", ["tenant_id", "class_id"])
    op.create_index("announcements_section", "announcements", ["tenant_id", "section_id"])
    op.create_index("announcements_branch", "announcements", ["tenant_id", "branch_id"])
    tenant_table(
        "announcements",
        "SELECT",
        "INSERT",
        "UPDATE (title, body, audience_type, branch_id, class_id, section_id,"
        " audience_role, publish_at)",
        "DELETE",
    )

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES ('announcements', 'off',"
        " 'Announcements to parents and staff, targeted by branch, class, section or role')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row stays (pilot lists point at it); unused code ignores it.
    op.drop_table("announcements")
