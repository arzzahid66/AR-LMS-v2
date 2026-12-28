"""Class syllabus (Phase 2): topics per class + subject, coverage per section.

Revision ID: 0041
Revises: 0040
Create Date: 2026-12-28

Module `syllabus` plus feature flag `class_syllabus`, off for every school:
both must be on before any endpoint answers (diary pattern). New permissions
syllabus.view / syllabus.manage / syllabus.write (the teacher's pen, like
diary.write: assignment-checked); existing schools' system roles are
backfilled (admin/principal all three, teacher view+write), new schools get
them from seed_system_roles.

The topic list is the plan for a class + subject (branch comes via the
class); coverage is per section, because sections of one class progress at
different speeds and a parent must only see their child's section. Topics
are deactivated, never deleted (no DELETE grant); unmarking coverage deletes
that row and the audit log keeps the history.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0041"
down_revision: str | None = "0040"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"  # audit columns need an actor


def _fk(table: str, column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=f"{table}_{column}_fkey",
    )


def _id() -> sa.Column[object]:
    return sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False)


def upgrade() -> None:
    op.create_table(
        "syllabus_topics",
        tenant_id_column(),
        _id(),
        sa.Column("class_id", sa.Uuid, nullable=False),
        sa.Column("subject_id", sa.Uuid, nullable=False),
        sa.Column("chapter", sa.Text, nullable=True),  # optional grouping label
        sa.Column("title", sa.Text, nullable=False),
        sa.Column("description", sa.Text, nullable=True),
        sa.Column("term", sa.Text, nullable=True),  # free label, e.g. "First Term"
        sa.Column("target_date", sa.Date, nullable=True),
        sa.Column("sort_order", sa.Integer, server_default="0", nullable=False),
        sa.Column("is_active", sa.Boolean, server_default=sa.true(), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("syllabus_topics", "class_id", "classes"),
        _fk("syllabus_topics", "subject_id", "subjects"),
        sa.CheckConstraint("length(trim(title)) > 0", name="syllabus_topics_title"),
        sa.CheckConstraint(
            "chapter IS NULL OR length(trim(chapter)) > 0", name="syllabus_topics_chapter"
        ),
        sa.CheckConstraint("term IS NULL OR length(trim(term)) > 0", name="syllabus_topics_term"),
        sa.CheckConstraint("sort_order >= 0", name="syllabus_topics_sort_order"),
    )
    op.create_index(
        "syllabus_topics_class_subject",
        "syllabus_topics",
        ["tenant_id", "class_id", "subject_id", "sort_order"],
    )
    tenant_table(
        "syllabus_topics",
        "SELECT",
        "INSERT",
        "UPDATE (chapter, title, description, term, target_date, sort_order, is_active)",
    )

    op.create_table(
        "syllabus_coverage",
        tenant_id_column(),
        _id(),
        sa.Column("topic_id", sa.Uuid, nullable=False),
        sa.Column("section_id", sa.Uuid, nullable=False),
        sa.Column("covered_on", sa.Date, nullable=False),
        # NULL when the office login has no staff record (diary precedent)
        sa.Column("covered_by_staff_id", sa.Uuid, nullable=True),
        sa.Column("note", sa.Text, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("syllabus_coverage", "topic_id", "syllabus_topics"),
        _fk("syllabus_coverage", "section_id", "sections"),
        _fk("syllabus_coverage", "covered_by_staff_id", "staff"),
        # one coverage row per topic + section: marking again edits it (upsert)
        sa.UniqueConstraint(
            "tenant_id", "topic_id", "section_id", name="syllabus_coverage_topic_section_key"
        ),
        sa.CheckConstraint("note IS NULL OR length(trim(note)) > 0", name="syllabus_coverage_note"),
    )
    op.create_index("syllabus_coverage_section", "syllabus_coverage", ["tenant_id", "section_id"])
    tenant_table(
        "syllabus_coverage",
        "SELECT",
        "INSERT",
        "UPDATE (covered_on, covered_by_staff_id, note)",
        "DELETE",  # unmark; the audit log keeps the history
    )

    # Existing schools, system roles only. FORCE RLS binds the owner, so set
    # each school's context (0034 precedent).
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
                " CROSS JOIN (VALUES ('syllabus.view'), ('syllabus.manage'),"
                "   ('syllabus.write')) AS k(key)"
                " WHERE r.is_system AND (r.key IN ('admin', 'principal')"
                "   OR (r.key = 'teacher' AND k.key <> 'syllabus.manage'))"
                " ON CONFLICT DO NOTHING"
            )
        )

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES"
        " ('class_syllabus', 'off',"
        " 'Class syllabus topics per class and subject, coverage marked per section')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row and syllabus.* role rows stay: unused code ignores them
    # (0034 precedent).
    op.drop_table("syllabus_coverage")
    op.drop_table("syllabus_topics")
