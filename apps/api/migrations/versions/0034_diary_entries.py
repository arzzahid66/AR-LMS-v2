"""Daily diary (Phase 2): one homework entry per section + subject + day.

Revision ID: 0034
Revises: 0033
Create Date: 2026-12-27

Module `diary` plus feature flag `daily_diary`, off for every school: both must
be on before any endpoint answers (announcements pattern). New permissions
diary.view / diary.manage / diary.write (the format CHECK widens for `write`);
existing schools' system roles are backfilled (admin/principal all three,
teacher view+write), new schools get them from seed_system_roles. No DELETE
grant: entries lock after the next day and are never deleted in v1.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0034"
down_revision: str | None = "0033"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"  # audit columns need an actor


def _fk(column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=f"diary_entries_{column}_fkey",
    )


def upgrade() -> None:
    op.create_table(
        "diary_entries",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("section_id", sa.Uuid, nullable=False),
        sa.Column("subject_id", sa.Uuid, nullable=False),
        sa.Column("entry_date", sa.Date, nullable=False),
        sa.Column("homework", sa.Text, nullable=False),
        sa.Column("note", sa.Text, nullable=True),
        sa.Column("due_date", sa.Date, nullable=True),
        # who first wrote it (NULL when the office login has no staff record);
        # later edits keep the author, updated_by carries the editor
        sa.Column("author_staff_id", sa.Uuid, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("section_id", "sections"),
        _fk("subject_id", "subjects"),
        _fk("author_staff_id", "staff"),
        # one entry per section + subject + day: saving again edits it (upsert)
        sa.UniqueConstraint(
            "tenant_id",
            "section_id",
            "subject_id",
            "entry_date",
            name="diary_entries_section_subject_date_key",
        ),
        sa.CheckConstraint(
            "char_length(homework) BETWEEN 1 AND 2000", name="diary_entries_homework"
        ),
        sa.CheckConstraint(
            "note IS NULL OR char_length(note) BETWEEN 1 AND 1000", name="diary_entries_note"
        ),
        sa.CheckConstraint(
            "due_date IS NULL OR due_date >= entry_date", name="diary_entries_due_date"
        ),
    )
    # section/parent lists (newest day first) and office date-range lists
    op.create_index(
        "diary_entries_section_date", "diary_entries", ["tenant_id", "section_id", "entry_date"]
    )
    op.create_index("diary_entries_date", "diary_entries", ["tenant_id", "entry_date"])
    tenant_table(
        "diary_entries",
        "SELECT",
        "INSERT",
        "UPDATE (homework, note, due_date)",
    )

    op.drop_constraint("role_permissions_format", "role_permissions")
    op.create_check_constraint(
        "role_permissions_format",
        "role_permissions",
        "permission_key ~ '^[a-z]+\\.(view|manage|reverse|waive|approve|write)$'",
    )
    # Existing schools, system roles only. FORCE RLS binds the owner, so set
    # each school's context (fees.reverse precedent).
    bind = op.get_bind()
    tenant_ids = [r[0] for r in bind.execute(sa.text("SELECT id FROM tenants"))]
    for tid in tenant_ids:
        bind.execute(
            sa.text(
                "SELECT set_config('app.tenant_id', :t, true), set_config('app.user_id', :u, true)"
            ),
            {"t": str(tid), "u": _ACTOR},
        )
        bind.execute(
            sa.text(
                "INSERT INTO role_permissions (role_id, permission_key)"
                " SELECT r.id, k.key FROM roles r"
                " CROSS JOIN (VALUES ('diary.view'), ('diary.manage'), ('diary.write')) AS k(key)"
                " WHERE r.is_system AND (r.key IN ('admin', 'principal')"
                "   OR (r.key = 'teacher' AND k.key <> 'diary.manage'))"
                " ON CONFLICT DO NOTHING"
            )
        )

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES ('daily_diary', 'off',"
        " 'Daily homework diary: one entry per section, subject and day, read by parents')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row, diary.* role rows and the wider format CHECK stay: unused
    # code ignores them (announcements/fees precedent).
    op.drop_table("diary_entries")
