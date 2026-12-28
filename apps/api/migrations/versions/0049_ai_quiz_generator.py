"""AI quiz generator drafts (Phase 3): rule-based, teacher-reviewed.

Revision ID: 0049
Revises: 0048
Create Date: 2026-12-28

Flag `ai_quiz_generator` (off for every school, pilot-first) on top of
the questionbank module + `question_bank` flag. No external AI service
or API key: drafts are templated from the teacher's lesson/topic text
on this server, stored in `ai_quiz_drafts` for teacher review, and
only an accepted draft enters `qb_questions` (as a normal draft, so
the bank's submit/approve workflow and no-self-approve rule still
apply). `ai_quiz_generations` is the immutable usage ledger behind
the daily limits (insert-only, no UPDATE/DELETE grant). The pasted
source text itself is never stored: only its hash, plus the one
source sentence each draft came from (teacher evidence). Drafts are
never deleted (reject instead); correct options are audit-redacted.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0049"
down_revision: str | None = "0048"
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
    op.create_table(
        "ai_quiz_generations",
        tenant_id_column(),
        _id(),
        sa.Column("class_id", sa.Uuid, nullable=False),
        sa.Column("subject_id", sa.Uuid, nullable=False),
        sa.Column("topic", sa.Text, nullable=False),
        sa.Column("source_kind", sa.Text, nullable=False),  # lesson / text
        sa.Column("lesson_id", sa.Uuid, nullable=True),
        sa.Column("source_hash", sa.Text, nullable=False),
        sa.Column("requested_count", sa.Integer, nullable=False),
        sa.Column("generated_count", sa.Integer, nullable=False),
        sa.Column("author_id", sa.Uuid, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("ai_quiz_generations", "class_id", "classes"),
        _fk("ai_quiz_generations", "subject_id", "subjects"),
        _fk("ai_quiz_generations", "lesson_id", "lms_lessons"),
        _fk("ai_quiz_generations", "author_id", "users"),
        sa.CheckConstraint("source_kind IN ('lesson', 'text')", name="ai_quiz_gen_source_kind"),
        sa.CheckConstraint(
            "(source_kind = 'lesson') = (lesson_id IS NOT NULL)",
            name="ai_quiz_gen_lesson",
        ),
        sa.CheckConstraint("length(source_hash) = 64", name="ai_quiz_gen_hash"),
        sa.CheckConstraint("requested_count BETWEEN 1 AND 20", name="ai_quiz_gen_requested"),
        sa.CheckConstraint(
            "generated_count BETWEEN 0 AND requested_count",
            name="ai_quiz_gen_generated",
        ),
        sa.CheckConstraint("length(trim(topic)) > 0", name="ai_quiz_gen_topic"),
    )
    op.create_index(
        "ai_quiz_generations_day",
        "ai_quiz_generations",
        ["tenant_id", "author_id", "created_at"],
    )
    # Usage ledger: insert-only, so daily limits cannot be edited away.
    tenant_table("ai_quiz_generations", "SELECT", "INSERT")

    op.create_table(
        "ai_quiz_drafts",
        tenant_id_column(),
        _id(),
        sa.Column("generation_id", sa.Uuid, nullable=False),
        sa.Column("class_id", sa.Uuid, nullable=False),
        sa.Column("subject_id", sa.Uuid, nullable=False),
        sa.Column("topic", sa.Text, nullable=False),
        sa.Column("qtype", sa.Text, nullable=False),  # mcq / true_false / short
        sa.Column("difficulty", sa.Text, nullable=False),
        sa.Column("marks", sa.Integer, nullable=False),
        sa.Column("text_en", sa.Text, nullable=True),
        sa.Column("text_ur", sa.Text, nullable=True),
        sa.Column(
            "options", postgresql.JSONB, server_default=sa.text("'[]'::jsonb"), nullable=False
        ),
        sa.Column("correct_option", sa.Text, nullable=True),
        sa.Column("model_answer_en", sa.Text, nullable=True),
        sa.Column("model_answer_ur", sa.Text, nullable=True),
        sa.Column("source_sentence", sa.Text, nullable=False),
        sa.Column("status", sa.Text, server_default="draft", nullable=False),
        sa.Column("author_id", sa.Uuid, nullable=False),
        sa.Column("accepted_question_id", sa.Uuid, nullable=True),
        sa.Column("reviewed_by", sa.Uuid, nullable=True),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("ai_quiz_drafts", "generation_id", "ai_quiz_generations"),
        _fk("ai_quiz_drafts", "class_id", "classes"),
        _fk("ai_quiz_drafts", "subject_id", "subjects"),
        _fk("ai_quiz_drafts", "author_id", "users"),
        _fk("ai_quiz_drafts", "accepted_question_id", "qb_questions"),
        _fk("ai_quiz_drafts", "reviewed_by", "users"),
        sa.CheckConstraint("qtype IN ('mcq', 'true_false', 'short')", name="ai_quiz_draft_qtype"),
        sa.CheckConstraint(
            "difficulty IN ('easy', 'medium', 'hard')", name="ai_quiz_draft_difficulty"
        ),
        sa.CheckConstraint("marks BETWEEN 1 AND 100", name="ai_quiz_draft_marks"),
        sa.CheckConstraint(
            "status IN ('draft', 'accepted', 'rejected')", name="ai_quiz_draft_status"
        ),
        sa.CheckConstraint(
            "(text_en IS NOT NULL AND length(trim(text_en)) > 0)"
            " OR (text_ur IS NOT NULL AND length(trim(text_ur)) > 0)",
            name="ai_quiz_draft_text",
        ),
        sa.CheckConstraint("jsonb_typeof(options) = 'array'", name="ai_quiz_draft_options"),
        sa.CheckConstraint(
            "correct_option IS NULL OR correct_option IN"
            " ('A','B','C','D','E','F','G','H','true','false')",
            name="ai_quiz_draft_correct",
        ),
        sa.CheckConstraint(
            "(status = 'accepted') = (accepted_question_id IS NOT NULL)",
            name="ai_quiz_draft_accepted",
        ),
        sa.CheckConstraint(
            "(status = 'draft') = (reviewed_at IS NULL)", name="ai_quiz_draft_reviewed"
        ),
    )
    op.create_index("ai_quiz_drafts_author", "ai_quiz_drafts", ["tenant_id", "author_id", "status"])
    tenant_table(
        "ai_quiz_drafts",
        "SELECT",
        "INSERT",
        "UPDATE (topic, qtype, difficulty, marks, text_en, text_ur, options,"
        " correct_option, model_answer_en, model_answer_ur, status,"
        " accepted_question_id, reviewed_by, reviewed_at)",
    )
    # The drafted answer key, model answers and the source sentence (a
    # fragment of the teacher's pasted text) never reach audit_log
    # (qb precedent, extended in security review).
    op.execute("DROP TRIGGER audit_log ON ai_quiz_drafts")
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON ai_quiz_drafts"
        " FOR EACH ROW EXECUTE FUNCTION audit_log_row("
        "'tenant_id', 'correct_option,model_answer_en,model_answer_ur,source_sentence')"
    )

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES"
        " ('ai_quiz_generator', 'off',"
        " 'AI quiz generator: rule-based draft questions from lesson/topic text,"
        " teacher review before the question bank; no external AI key')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # Flag row stays (0048 precedent).
    op.drop_table("ai_quiz_drafts")
    op.drop_table("ai_quiz_generations")
