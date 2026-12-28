"""LMS basics (Phase 3): lessons with video/PDF links per class + subject.

Revision ID: 0047
Revises: 0046
Create Date: 2026-12-28

Module `lms` plus feature flag `lms_basics`, off for every school
(pilot-first, RULES R9.4): both must be on before any endpoint
answers. New permissions lms.view / lms.write / lms.manage;
existing schools' system roles are backfilled (admin/principal all
three, teacher view+write), new schools get them from
seed_system_roles. The accountant gets none; parents read published
lessons through guardian links and students through their own
student record, never through a permission.

`lms_lessons` is one lesson for a class + subject (branch comes via
the class): English and/or Urdu title/description, an external
video link and/or PDF link (https only, enforced in the API and by
check constraint; files are never uploaded or fetched server-side
in v1), a sort order, and a draft -> published -> archived life
(unpublish returns to draft). Lessons are archived, never deleted
(no DELETE grant); class/subject/author can never move. Only
published lessons reach the parent/student views.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0047"
down_revision: str | None = "0046"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"  # audit columns need an actor


def _fk(table: str, column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=f"{table}_{column}_fkey",
    )


def upgrade() -> None:
    op.create_table(
        "lms_lessons",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("class_id", sa.Uuid, nullable=False),
        sa.Column("subject_id", sa.Uuid, nullable=False),
        sa.Column("title_en", sa.Text, nullable=True),
        sa.Column("title_ur", sa.Text, nullable=True),
        sa.Column("description_en", sa.Text, nullable=True),
        sa.Column("description_ur", sa.Text, nullable=True),
        # External links only (YouTube, Drive, school site): https, no upload.
        sa.Column("video_url", sa.Text, nullable=True),
        sa.Column("pdf_url", sa.Text, nullable=True),
        sa.Column("sort_order", sa.Integer, server_default="0", nullable=False),
        sa.Column("status", sa.Text, server_default="draft", nullable=False),
        sa.Column("author_id", sa.Uuid, nullable=False),  # the staff login who wrote it
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("lms_lessons", "class_id", "classes"),
        _fk("lms_lessons", "subject_id", "subjects"),
        _fk("lms_lessons", "author_id", "users"),
        sa.CheckConstraint(
            "(title_en IS NOT NULL AND length(trim(title_en)) > 0)"
            " OR (title_ur IS NOT NULL AND length(trim(title_ur)) > 0)",
            name="lms_lessons_title",
        ),
        sa.CheckConstraint("video_url IS NOT NULL OR pdf_url IS NOT NULL", name="lms_lessons_link"),
        sa.CheckConstraint(
            "video_url IS NULL OR video_url LIKE 'https://%'", name="lms_lessons_video_url"
        ),
        sa.CheckConstraint(
            "pdf_url IS NULL OR pdf_url LIKE 'https://%'", name="lms_lessons_pdf_url"
        ),
        sa.CheckConstraint("sort_order >= 0", name="lms_lessons_sort_order"),
        sa.CheckConstraint(
            "status IN ('draft', 'published', 'archived')", name="lms_lessons_status"
        ),
        sa.CheckConstraint(
            "(status = 'published') = (published_at IS NOT NULL)",
            name="lms_lessons_published",
        ),
    )
    op.create_index(
        "lms_lessons_class_subject",
        "lms_lessons",
        ["tenant_id", "class_id", "subject_id", "status", "sort_order"],
    )
    op.create_index("lms_lessons_author", "lms_lessons", ["tenant_id", "author_id", "status"])
    # No DELETE grant; class/subject/author can never move.
    tenant_table(
        "lms_lessons",
        "SELECT",
        "INSERT",
        "UPDATE (title_en, title_ur, description_en, description_ur, video_url,"
        " pdf_url, sort_order, status, published_at)",
    )

    # Existing schools, system roles only. FORCE RLS binds the owner, so set
    # each school's context (0044 precedent).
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
                " CROSS JOIN (VALUES ('lms.view'), ('lms.write'), ('lms.manage')) AS k(key)"
                " WHERE r.is_system AND (r.key IN ('admin', 'principal')"
                "   OR (r.key = 'teacher' AND k.key <> 'lms.manage'))"
                " ON CONFLICT DO NOTHING"
            )
        )

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES"
        " ('lms_basics', 'off',"
        " 'LMS basics: lessons with video/PDF links per class and subject')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row and lms.* role rows stay: unused code ignores them
    # (0044 precedent).
    op.drop_table("lms_lessons")
