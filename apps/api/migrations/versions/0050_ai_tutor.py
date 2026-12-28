"""AI tutor chatbot v1 (Phase 3): school-material answers, rule-based.

Revision ID: 0050
Revises: 0049
Create Date: 2026-12-28

Module `aitutor` plus feature flag `ai_tutor`, off for every school
(pilot-first: module on + flag pilot for one school; parents also need
`parent_portal`). No external AI service or API key: answers are
extractive retrieval over the child's own class's published lessons,
active syllabus topics and approved question-bank topics (never an
answer key/model answer). New permissions aitutor.view / aitutor.manage;
existing schools' system roles are backfilled (admin/principal/teacher
both — a teacher can view usage and switch the tutor off for the
school; roles stay editable per school), new schools get them from
seed_system_roles. The accountant gets none; parents/students act
through guardian links / their own record, never a permission.

`ai_tutor_settings` is one row per school (no row = enabled, once the
module + flag are on): the school's own off switch.
`ai_tutor_usage` is the immutable usage/cost ledger behind the daily
limits (insert-only, no UPDATE/DELETE grant): who asked, for which
student/class/subject, outcome, cited source, provider/model/tokens
and cost in paisa — rule-based v1 always records provider
'rule_based', 0 tokens, 0 cost, ready for a future paid provider.
The question text itself is never stored (hash only), so it can never
reach audit_log either; the audit trigger additionally redacts the
hash and blocked category.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0050"
down_revision: str | None = "0049"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"


def _fk(table: str, column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=f"{table}_{column}_fkey",
    )


def _id() -> sa.Column[object]:
    return sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False)


def upgrade() -> None:
    # One row per school; no row = tutor enabled (module + flag still gate).
    op.create_table(
        "ai_tutor_settings",
        tenant_id_column(),
        sa.Column("enabled", sa.Boolean, server_default=sa.true(), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
    )
    tenant_table("ai_tutor_settings", "SELECT", "INSERT", "UPDATE (enabled)")

    op.create_table(
        "ai_tutor_usage",
        tenant_id_column(),
        _id(),
        sa.Column("asker_id", sa.Uuid, nullable=False),  # parent/student login
        sa.Column("asker_kind", sa.Text, nullable=False),  # parent / student
        sa.Column("student_id", sa.Uuid, nullable=False),
        sa.Column("class_id", sa.Uuid, nullable=False),
        sa.Column("subject_id", sa.Uuid, nullable=True),  # cited/asked subject
        sa.Column("lang", sa.Text, nullable=False),  # en / ur
        sa.Column("outcome", sa.Text, nullable=False),  # answered/not_found/blocked
        sa.Column("blocked_category", sa.Text, nullable=True),
        sa.Column("source_kind", sa.Text, nullable=False),
        sa.Column("lesson_id", sa.Uuid, nullable=True),
        sa.Column("syllabus_topic_id", sa.Uuid, nullable=True),
        sa.Column("qb_question_id", sa.Uuid, nullable=True),
        # The question itself is never stored: hash only (privacy).
        sa.Column("question_hash", sa.Text, nullable=False),
        # Future paid-provider metering; rule-based v1 = 0 / 0 / 0.
        sa.Column("provider", sa.Text, server_default="rule_based", nullable=False),
        sa.Column("model", sa.Text, nullable=True),
        sa.Column("prompt_tokens", sa.Integer, server_default="0", nullable=False),
        sa.Column("completion_tokens", sa.Integer, server_default="0", nullable=False),
        sa.Column("cost_minor", sa.BigInteger, server_default="0", nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("ai_tutor_usage", "asker_id", "users"),
        _fk("ai_tutor_usage", "student_id", "students"),
        _fk("ai_tutor_usage", "class_id", "classes"),
        _fk("ai_tutor_usage", "subject_id", "subjects"),
        _fk("ai_tutor_usage", "lesson_id", "lms_lessons"),
        _fk("ai_tutor_usage", "syllabus_topic_id", "syllabus_topics"),
        _fk("ai_tutor_usage", "qb_question_id", "qb_questions"),
        sa.CheckConstraint("asker_kind IN ('parent', 'student')", name="ai_tutor_asker_kind"),
        sa.CheckConstraint("lang IN ('en', 'ur')", name="ai_tutor_lang"),
        sa.CheckConstraint(
            "outcome IN ('answered', 'not_found', 'blocked')", name="ai_tutor_outcome"
        ),
        sa.CheckConstraint(
            "(outcome = 'blocked') = (blocked_category IS NOT NULL)",
            name="ai_tutor_blocked",
        ),
        sa.CheckConstraint(
            "source_kind IN ('lesson', 'syllabus', 'questionbank', 'none')",
            name="ai_tutor_source_kind",
        ),
        sa.CheckConstraint(
            "(source_kind = 'lesson') = (lesson_id IS NOT NULL)"
            " AND (source_kind = 'syllabus') = (syllabus_topic_id IS NOT NULL)"
            " AND (source_kind = 'questionbank') = (qb_question_id IS NOT NULL)",
            name="ai_tutor_source",
        ),
        sa.CheckConstraint("length(question_hash) = 64", name="ai_tutor_hash"),
        sa.CheckConstraint("prompt_tokens >= 0 AND completion_tokens >= 0", name="ai_tutor_tokens"),
        sa.CheckConstraint("cost_minor >= 0", name="ai_tutor_cost"),
    )
    op.create_index(
        "ai_tutor_usage_day", "ai_tutor_usage", ["tenant_id", "student_id", "created_at"]
    )
    op.create_index(
        "ai_tutor_usage_asker_day", "ai_tutor_usage", ["tenant_id", "asker_id", "created_at"]
    )
    # Usage ledger: insert-only, so daily limits/cost cannot be edited away.
    tenant_table("ai_tutor_usage", "SELECT", "INSERT")
    # A child's question hash + blocked category never reach audit_log.
    op.execute("DROP TRIGGER audit_log ON ai_tutor_usage")
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON ai_tutor_usage"
        " FOR EACH ROW EXECUTE FUNCTION audit_log_row("
        "'tenant_id', 'question_hash,blocked_category')"
    )

    # Existing schools, system roles only (0047 precedent).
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
                " CROSS JOIN (VALUES ('aitutor.view'), ('aitutor.manage')) AS k(key)"
                " WHERE r.is_system AND r.key IN ('admin', 'principal', 'teacher')"
                " ON CONFLICT DO NOTHING"
            )
        )

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES"
        " ('ai_tutor', 'off',"
        " 'AI tutor: parent/student answers only from the school''s published"
        " lessons, syllabus and approved question bank; rule-based, no external AI key')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # Flag row and aitutor.* role rows stay (0044/0047 precedent).
    op.drop_table("ai_tutor_usage")
    op.drop_table("ai_tutor_settings")
