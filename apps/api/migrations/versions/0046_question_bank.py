"""Question bank + paper maker v1 (Phase 3): approved questions, composed papers.

Revision ID: 0046
Revises: 0045
Create Date: 2026-12-28

Module `questionbank` plus feature flag `question_bank`, off for every
school (pilot-first, RULES R9.4): both must be on before any endpoint
answers. New permissions questionbank.view / .manage / .approve;
existing schools' system roles are backfilled (admin/principal all
three, teacher view+manage), new schools get them from
seed_system_roles. The accountant, parent and student get none:
correct answers are staff-only and never reach a parent/student route
(there is no parent router for this module at all).

`qb_questions` is one question for a class + subject (branch comes via
the class), in English and/or Urdu, type mcq / short / long /
true_false. MCQ options are a JSONB list of {key, text_en, text_ur};
the correct option key (or 'true'/'false') and the model answer for
short/long questions are redacted from the audit log, so the answer
key never sits in audit history. Approval workflow:
draft -> pending -> approved / rejected; the author can never approve
their own question (enforced in the API; reviewed_by is stamped).
A duplicate guard (`dup_hash`, normalised question text) is unique
per tenant + class + subject among non-rejected questions, so the
same question cannot enter the bank twice.

`qb_papers` is a composed exam paper for a class + subject, built
only from approved questions of that class + subject, in named
sections (`qb_paper_sections`, `qb_paper_questions` with an optional
per-paper marks override). Total marks are computed from the items,
never stored. A final paper's composition is locked. Sections/items
may be deleted while composing (composition replace); questions and
papers are never deleted (no DELETE grant), the audit log keeps the
history.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0046"
down_revision: str | None = "0045"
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
        "qb_questions",
        tenant_id_column(),
        _id(),
        sa.Column("class_id", sa.Uuid, nullable=False),
        sa.Column("subject_id", sa.Uuid, nullable=False),
        sa.Column("topic", sa.Text, nullable=False),  # free label, e.g. "Fractions"
        sa.Column("qtype", sa.Text, nullable=False),  # mcq/short/long/true_false
        sa.Column("difficulty", sa.Text, nullable=False),  # easy/medium/hard
        sa.Column("marks", sa.Integer, nullable=False),
        sa.Column("text_en", sa.Text, nullable=True),
        sa.Column("text_ur", sa.Text, nullable=True),
        # MCQ options: [{"key": "A", "text_en": ..., "text_ur": ...}, ...]
        sa.Column(
            "options",
            postgresql.JSONB,
            server_default=sa.text("'[]'::jsonb"),
            nullable=False,
        ),
        # 'A'..'H' for mcq, 'true'/'false' for true_false, NULL otherwise.
        sa.Column("correct_option", sa.Text, nullable=True),
        sa.Column("model_answer_en", sa.Text, nullable=True),  # short/long marking guide
        sa.Column("model_answer_ur", sa.Text, nullable=True),
        sa.Column("status", sa.Text, server_default="draft", nullable=False),
        sa.Column("author_id", sa.Uuid, nullable=False),  # the staff login who wrote it
        sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("reviewed_by", sa.Uuid, nullable=True),
        sa.Column("reviewed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("review_note", sa.Text, nullable=True),  # required on reject
        # sha256 of the normalised question text (duplicate guard, see header)
        sa.Column("dup_hash", sa.Text, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("qb_questions", "class_id", "classes"),
        _fk("qb_questions", "subject_id", "subjects"),
        _fk("qb_questions", "author_id", "users"),
        _fk("qb_questions", "reviewed_by", "users"),
        sa.CheckConstraint(
            "qtype IN ('mcq', 'short', 'long', 'true_false')", name="qb_questions_qtype"
        ),
        sa.CheckConstraint(
            "difficulty IN ('easy', 'medium', 'hard')", name="qb_questions_difficulty"
        ),
        sa.CheckConstraint("marks BETWEEN 1 AND 100", name="qb_questions_marks"),
        sa.CheckConstraint(
            "status IN ('draft', 'pending', 'approved', 'rejected')",
            name="qb_questions_status",
        ),
        sa.CheckConstraint("length(trim(topic)) > 0", name="qb_questions_topic"),
        sa.CheckConstraint(
            "(text_en IS NOT NULL AND length(trim(text_en)) > 0)"
            " OR (text_ur IS NOT NULL AND length(trim(text_ur)) > 0)",
            name="qb_questions_text",
        ),
        sa.CheckConstraint("jsonb_typeof(options) = 'array'", name="qb_questions_options"),
        sa.CheckConstraint(
            "correct_option IS NULL OR correct_option IN"
            " ('A', 'B', 'C', 'D', 'E', 'F', 'G', 'H', 'true', 'false')",
            name="qb_questions_correct_option",
        ),
        sa.CheckConstraint("length(dup_hash) = 64", name="qb_questions_dup_hash"),
        # A decided question always names its reviewer; a rejection its reason.
        sa.CheckConstraint(
            "status NOT IN ('approved', 'rejected')"
            " OR (reviewed_by IS NOT NULL AND reviewed_at IS NOT NULL)",
            name="qb_questions_reviewed",
        ),
        sa.CheckConstraint(
            "status <> 'rejected' OR (review_note IS NOT NULL AND length(trim(review_note)) > 0)",
            name="qb_questions_reject_note",
        ),
        sa.CheckConstraint(
            "status <> 'pending' OR submitted_at IS NOT NULL",
            name="qb_questions_submitted",
        ),
        # The author can never be the reviewer (API enforces it too).
        sa.CheckConstraint(
            "reviewed_by IS NULL OR reviewed_by <> author_id",
            name="qb_questions_no_self_review",
        ),
    )
    # Duplicate guard: same normalised text once per class + subject,
    # unless the earlier copy was rejected (then it may be rewritten).
    op.create_index(
        "qb_questions_dup_key",
        "qb_questions",
        ["tenant_id", "class_id", "subject_id", "dup_hash"],
        unique=True,
        postgresql_where=sa.text("status <> 'rejected'"),
    )
    op.create_index(
        "qb_questions_class_subject_status",
        "qb_questions",
        ["tenant_id", "class_id", "subject_id", "status"],
    )
    op.create_index("qb_questions_author", "qb_questions", ["tenant_id", "author_id", "status"])
    op.create_index("qb_questions_pending", "qb_questions", ["tenant_id", "status", "submitted_at"])
    # No DELETE grant; class/subject/author can never move.
    tenant_table(
        "qb_questions",
        "SELECT",
        "INSERT",
        "UPDATE (topic, qtype, difficulty, marks, text_en, text_ur, options,"
        " correct_option, model_answer_en, model_answer_ur, status,"
        " submitted_at, reviewed_by, reviewed_at, review_note, dup_hash)",
    )
    # The answer key never reaches audit_log (chat-body precedent).
    op.execute("DROP TRIGGER audit_log ON qb_questions")
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON qb_questions"
        " FOR EACH ROW EXECUTE FUNCTION"
        " audit_log_row('tenant_id', 'correct_option,model_answer_en,model_answer_ur')"
    )

    op.create_table(
        "qb_papers",
        tenant_id_column(),
        _id(),
        sa.Column("class_id", sa.Uuid, nullable=False),
        sa.Column("subject_id", sa.Uuid, nullable=False),
        sa.Column("title", sa.Text, nullable=False),
        sa.Column("exam_label", sa.Text, nullable=True),  # e.g. "First Term"
        sa.Column("duration_minutes", sa.Integer, nullable=True),
        sa.Column("instructions_en", sa.Text, nullable=True),
        sa.Column("instructions_ur", sa.Text, nullable=True),
        sa.Column("status", sa.Text, server_default="draft", nullable=False),  # draft/final
        sa.Column("author_id", sa.Uuid, nullable=False),
        sa.Column("finalized_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("qb_papers", "class_id", "classes"),
        _fk("qb_papers", "subject_id", "subjects"),
        _fk("qb_papers", "author_id", "users"),
        sa.CheckConstraint("length(trim(title)) > 0", name="qb_papers_title"),
        sa.CheckConstraint("status IN ('draft', 'final')", name="qb_papers_status"),
        sa.CheckConstraint(
            "duration_minutes IS NULL OR duration_minutes BETWEEN 5 AND 600",
            name="qb_papers_duration",
        ),
        sa.CheckConstraint(
            "(status = 'final') = (finalized_at IS NOT NULL)", name="qb_papers_finalized"
        ),
    )
    op.create_index(
        "qb_papers_class_subject", "qb_papers", ["tenant_id", "class_id", "subject_id", "status"]
    )
    tenant_table(
        "qb_papers",
        "SELECT",
        "INSERT",
        "UPDATE (title, exam_label, duration_minutes, instructions_en,"
        " instructions_ur, status, finalized_at)",
    )

    op.create_table(
        "qb_paper_sections",
        tenant_id_column(),
        _id(),
        sa.Column("paper_id", sa.Uuid, nullable=False),
        sa.Column("title_en", sa.Text, nullable=True),
        sa.Column("title_ur", sa.Text, nullable=True),
        sa.Column("instructions_en", sa.Text, nullable=True),
        sa.Column("instructions_ur", sa.Text, nullable=True),
        sa.Column("sort_order", sa.Integer, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("qb_paper_sections", "paper_id", "qb_papers"),
        sa.UniqueConstraint(
            "tenant_id", "paper_id", "sort_order", name="qb_paper_sections_sort_key"
        ),
        # Lets qb_paper_questions FK (tenant, paper, section) so an item's
        # section always belongs to the item's paper, in the DB too.
        sa.UniqueConstraint("tenant_id", "paper_id", "id", name="qb_paper_sections_paper_id_key"),
        sa.CheckConstraint(
            "(title_en IS NOT NULL AND length(trim(title_en)) > 0)"
            " OR (title_ur IS NOT NULL AND length(trim(title_ur)) > 0)",
            name="qb_paper_sections_title",
        ),
        sa.CheckConstraint("sort_order >= 0", name="qb_paper_sections_sort_order"),
    )
    tenant_table(
        "qb_paper_sections",
        "SELECT",
        "INSERT",
        "UPDATE (title_en, title_ur, instructions_en, instructions_ur, sort_order)",
        "DELETE",  # composition replace while drafting; audit keeps history
    )

    op.create_table(
        "qb_paper_questions",
        tenant_id_column(),
        _id(),
        sa.Column("paper_id", sa.Uuid, nullable=False),
        sa.Column("section_id", sa.Uuid, nullable=False),
        sa.Column("question_id", sa.Uuid, nullable=False),
        sa.Column("sort_order", sa.Integer, nullable=False),
        # Per-paper marks; NULL = the question's own marks.
        sa.Column("marks_override", sa.Integer, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("qb_paper_questions", "paper_id", "qb_papers"),
        sa.ForeignKeyConstraint(
            ["tenant_id", "paper_id", "section_id"],
            [
                "qb_paper_sections.tenant_id",
                "qb_paper_sections.paper_id",
                "qb_paper_sections.id",
            ],
            name="qb_paper_questions_section_fkey",
        ),
        _fk("qb_paper_questions", "question_id", "qb_questions"),
        sa.UniqueConstraint(
            "tenant_id", "paper_id", "question_id", name="qb_paper_questions_question_key"
        ),
        sa.UniqueConstraint(
            "tenant_id", "section_id", "sort_order", name="qb_paper_questions_sort_key"
        ),
        sa.CheckConstraint("sort_order >= 0", name="qb_paper_questions_sort_order"),
        sa.CheckConstraint(
            "marks_override IS NULL OR marks_override BETWEEN 1 AND 100",
            name="qb_paper_questions_marks_override",
        ),
    )
    op.create_index(
        "qb_paper_questions_paper", "qb_paper_questions", ["tenant_id", "paper_id", "section_id"]
    )
    tenant_table(
        "qb_paper_questions",
        "SELECT",
        "INSERT",
        "UPDATE (section_id, sort_order, marks_override)",
        "DELETE",  # composition replace while drafting; audit keeps history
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
                " CROSS JOIN (VALUES ('questionbank.view'), ('questionbank.manage'),"
                "              ('questionbank.approve')) AS k(key)"
                " WHERE r.is_system AND (r.key IN ('admin', 'principal')"
                "   OR (r.key = 'teacher' AND k.key <> 'questionbank.approve'))"
                " ON CONFLICT DO NOTHING"
            )
        )

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES"
        " ('question_bank', 'off',"
        " 'Question bank (English/Urdu, approval workflow) and paper maker')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row and questionbank.* role rows stay: unused code ignores
    # them (0044 precedent).
    op.drop_table("qb_paper_questions")
    op.drop_table("qb_paper_sections")
    op.drop_table("qb_papers")
    op.drop_table("qb_questions")
