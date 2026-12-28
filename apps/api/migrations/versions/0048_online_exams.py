"""Online exams/quiz (Phase 3): MCQ quiz from the question bank, on a parent's phone.

Revision ID: 0048
Revises: 0047
Create Date: 2026-12-28

Module `onlineexams` plus feature flag `online_exams`, off for every
school (pilot-first, RULES R9.4). A teacher/office builds a quiz for a
class + subject from APPROVED mcq/true_false question-bank questions;
the questions (text, options, correct option, marks) are snapshotted
into `online_quiz_questions` at build time, so later bank edits never
change a live quiz and the answer key never travels to a parent route.
A parent starts ONE attempt for a linked child (unique per quiz +
student), answers on the phone within a server-side time limit
(`expires_at` stamped at start), and submit/expiry auto-marks the
saved answers. Correct options are audit-redacted. Attempts and
answers are never deleted (no DELETE grant); draft composition rows
may be replaced while the quiz is a draft (paper-items precedent).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op
from sqlalchemy.dialects import postgresql

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0048"
down_revision: str | None = "0047"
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
        "online_quizzes",
        tenant_id_column(),
        _id(),
        sa.Column("class_id", sa.Uuid, nullable=False),
        sa.Column("subject_id", sa.Uuid, nullable=False),
        sa.Column("title_en", sa.Text, nullable=True),
        sa.Column("title_ur", sa.Text, nullable=True),
        sa.Column("instructions_en", sa.Text, nullable=True),
        sa.Column("instructions_ur", sa.Text, nullable=True),
        sa.Column("duration_minutes", sa.Integer, nullable=False),
        sa.Column("opens_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("closes_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("status", sa.Text, server_default="draft", nullable=False),
        sa.Column("author_id", sa.Uuid, nullable=False),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("closed_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("online_quizzes", "class_id", "classes"),
        _fk("online_quizzes", "subject_id", "subjects"),
        _fk("online_quizzes", "author_id", "users"),
        sa.CheckConstraint(
            "(title_en IS NOT NULL AND length(trim(title_en)) > 0)"
            " OR (title_ur IS NOT NULL AND length(trim(title_ur)) > 0)",
            name="online_quizzes_title",
        ),
        sa.CheckConstraint("duration_minutes BETWEEN 1 AND 180", name="online_quizzes_duration"),
        sa.CheckConstraint(
            "opens_at IS NULL OR closes_at IS NULL OR closes_at > opens_at",
            name="online_quizzes_window",
        ),
        sa.CheckConstraint(
            "status IN ('draft', 'published', 'closed')", name="online_quizzes_status"
        ),
        sa.CheckConstraint(
            "(status = 'draft') = (published_at IS NULL)", name="online_quizzes_published"
        ),
        sa.CheckConstraint(
            "(status = 'closed') = (closed_at IS NOT NULL)", name="online_quizzes_closed"
        ),
    )
    op.create_index(
        "online_quizzes_class_subject",
        "online_quizzes",
        ["tenant_id", "class_id", "subject_id", "status"],
    )
    tenant_table(
        "online_quizzes",
        "SELECT",
        "INSERT",
        "UPDATE (title_en, title_ur, instructions_en, instructions_ur,"
        " duration_minutes, opens_at, closes_at, status, published_at, closed_at)",
    )

    op.create_table(
        "online_quiz_questions",
        tenant_id_column(),
        _id(),
        sa.Column("quiz_id", sa.Uuid, nullable=False),
        sa.Column("question_id", sa.Uuid, nullable=False),  # source qb_questions row
        sa.Column("sort_order", sa.Integer, nullable=False),
        sa.Column("qtype", sa.Text, nullable=False),  # mcq / true_false only
        sa.Column("text_en", sa.Text, nullable=True),
        sa.Column("text_ur", sa.Text, nullable=True),
        sa.Column(
            "options", postgresql.JSONB, server_default=sa.text("'[]'::jsonb"), nullable=False
        ),
        sa.Column("correct_option", sa.Text, nullable=False),
        sa.Column("marks", sa.Integer, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("online_quiz_questions", "quiz_id", "online_quizzes"),
        _fk("online_quiz_questions", "question_id", "qb_questions"),
        sa.UniqueConstraint("tenant_id", "quiz_id", "question_id", name="online_quiz_q_once"),
        sa.UniqueConstraint("tenant_id", "quiz_id", "sort_order", name="online_quiz_q_order"),
        sa.CheckConstraint("qtype IN ('mcq', 'true_false')", name="online_quiz_q_type"),
        sa.CheckConstraint("marks BETWEEN 1 AND 100", name="online_quiz_q_marks"),
        sa.CheckConstraint("sort_order >= 0", name="online_quiz_q_sort"),
        sa.CheckConstraint(
            "correct_option IN ('A','B','C','D','E','F','G','H','true','false')",
            name="online_quiz_q_correct",
        ),
        sa.CheckConstraint("jsonb_typeof(options) = 'array'", name="online_quiz_q_options"),
    )
    tenant_table("online_quiz_questions", "SELECT", "INSERT", "DELETE")
    # The snapshotted answer key never reaches audit_log (qb precedent).
    op.execute("DROP TRIGGER audit_log ON online_quiz_questions")
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON online_quiz_questions"
        " FOR EACH ROW EXECUTE FUNCTION audit_log_row('tenant_id', 'correct_option')"
    )

    op.create_table(
        "online_quiz_attempts",
        tenant_id_column(),
        _id(),
        sa.Column("quiz_id", sa.Uuid, nullable=False),
        sa.Column("student_id", sa.Uuid, nullable=False),
        sa.Column("started_by", sa.Uuid, nullable=False),  # the parent login
        sa.Column("started_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("submitted_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("status", sa.Text, server_default="in_progress", nullable=False),
        sa.Column("score", sa.Integer, nullable=True),
        sa.Column("total_marks", sa.Integer, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("online_quiz_attempts", "quiz_id", "online_quizzes"),
        _fk("online_quiz_attempts", "student_id", "students"),
        _fk("online_quiz_attempts", "started_by", "users"),
        # One attempt per child per quiz, enforced by the database.
        sa.UniqueConstraint("tenant_id", "quiz_id", "student_id", name="online_attempt_once"),
        sa.CheckConstraint(
            "status IN ('in_progress', 'submitted', 'expired')", name="online_attempt_status"
        ),
        sa.CheckConstraint("expires_at > started_at", name="online_attempt_expiry"),
        sa.CheckConstraint(
            "(status = 'in_progress') = (submitted_at IS NULL AND score IS NULL)",
            name="online_attempt_done",
        ),
        sa.CheckConstraint(
            "score IS NULL OR (score >= 0 AND score <= total_marks)", name="online_attempt_score"
        ),
        sa.CheckConstraint("total_marks > 0", name="online_attempt_total"),
    )
    op.create_index(
        "online_attempts_quiz", "online_quiz_attempts", ["tenant_id", "quiz_id", "status"]
    )
    tenant_table(
        "online_quiz_attempts",
        "SELECT",
        "INSERT",
        "UPDATE (status, submitted_at, score)",
    )

    op.create_table(
        "online_quiz_answers",
        tenant_id_column(),
        _id(),
        sa.Column("attempt_id", sa.Uuid, nullable=False),
        sa.Column("quiz_question_id", sa.Uuid, nullable=False),
        sa.Column("selected_option", sa.Text, nullable=False),
        sa.Column("is_correct", sa.Boolean, nullable=True),
        sa.Column("marks_awarded", sa.Integer, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("online_quiz_answers", "attempt_id", "online_quiz_attempts"),
        _fk("online_quiz_answers", "quiz_question_id", "online_quiz_questions"),
        sa.UniqueConstraint(
            "tenant_id", "attempt_id", "quiz_question_id", name="online_answer_once"
        ),
        sa.CheckConstraint(
            "selected_option IN ('A','B','C','D','E','F','G','H','true','false')",
            name="online_answer_selected",
        ),
        sa.CheckConstraint(
            "marks_awarded IS NULL OR marks_awarded >= 0", name="online_answer_marks"
        ),
    )
    tenant_table(
        "online_quiz_answers",
        "SELECT",
        "INSERT",
        "UPDATE (selected_option, is_correct, marks_awarded)",
    )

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
                " CROSS JOIN (VALUES ('onlineexams.view'), ('onlineexams.write'),"
                " ('onlineexams.manage')) AS k(key)"
                " WHERE r.is_system AND (r.key IN ('admin', 'principal')"
                "   OR (r.key = 'teacher' AND k.key <> 'onlineexams.manage'))"
                " ON CONFLICT DO NOTHING"
            )
        )
    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES"
        " ('online_exams', 'off',"
        " 'Online exams/quiz: MCQ quiz from the question bank on a parent phone,"
        " time limit, one attempt, auto-marked')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # Flag + permission rows stay (0044/0047 precedent).
    op.drop_table("online_quiz_answers")
    op.drop_table("online_quiz_attempts")
    op.drop_table("online_quiz_questions")
    op.drop_table("online_quizzes")
