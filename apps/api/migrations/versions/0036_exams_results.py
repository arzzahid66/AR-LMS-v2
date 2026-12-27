"""Exams & result cards (Phase 2): date sheets, marks, publish-locked results.

Revision ID: 0036
Revises: 0035
Create Date: 2026-12-27

Module `exams` plus feature flag `exams_results`, off for every school: both
must be on before any endpoint answers (timetable pattern). New permissions
exams.view / exams.manage / exams.marks (the format CHECK widens for `marks`);
existing schools' system roles are backfilled (admin/principal all three,
teacher view+marks for assignment-scoped entry), new schools get them from
seed_system_roles.

One exam is a term/type in one academic session, school-wide, with a publish
state: marks, papers and grade bands lock while published (unpublish to edit,
enforced by the service). A paper is one section + subject sitting on the date
sheet (date, wall-clock start/end, total and pass marks). A mark row is one
enrollment's result in one paper: obtained marks (NULL = not entered yet) or
absent (which clears obtained). Grade bands are per exam (min percent ->
label, lowest band at 0 so every percentage grades); position ranking can be
switched off per exam. Marks are numeric so half marks work; obtained <= the
paper's total is a service rule (it spans two tables).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0036"
down_revision: str | None = "0035"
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
        "exams",
        tenant_id_column(),
        _id(),
        sa.Column("session_id", sa.Uuid, nullable=False),
        sa.Column("name", sa.Text, nullable=False),  # e.g. "First Term", "Final"
        sa.Column("is_published", sa.Boolean, server_default=sa.false(), nullable=False),
        sa.Column("published_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("position_enabled", sa.Boolean, server_default=sa.true(), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("exams", "session_id", "academic_sessions"),
        sa.UniqueConstraint("tenant_id", "session_id", "name", name="exams_session_name_key"),
        sa.CheckConstraint("char_length(name) BETWEEN 1 AND 100", name="exams_name"),
        sa.CheckConstraint("is_published = (published_at IS NOT NULL)", name="exams_publish_shape"),
    )
    tenant_table(
        "exams",
        "SELECT",
        "INSERT",
        "UPDATE (session_id, name, is_published, published_at, position_enabled)",
        "DELETE",
    )

    op.create_table(
        "exam_grade_bands",
        tenant_id_column(),
        _id(),
        sa.Column("exam_id", sa.Uuid, nullable=False),
        sa.Column("min_percent", sa.Numeric(5, 2), nullable=False),
        sa.Column("label", sa.Text, nullable=False),  # e.g. "A+", "B"
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("exam_grade_bands", "exam_id", "exams"),
        sa.UniqueConstraint("tenant_id", "exam_id", "min_percent", name="exam_grade_bands_min_key"),
        sa.UniqueConstraint("tenant_id", "exam_id", "label", name="exam_grade_bands_label_key"),
        sa.CheckConstraint(
            "min_percent >= 0 AND min_percent <= 100", name="exam_grade_bands_min_percent"
        ),
        sa.CheckConstraint("char_length(label) BETWEEN 1 AND 20", name="exam_grade_bands_label"),
    )
    tenant_table("exam_grade_bands", "SELECT", "INSERT", "DELETE")

    op.create_table(
        "exam_papers",
        tenant_id_column(),
        _id(),
        sa.Column("exam_id", sa.Uuid, nullable=False),
        sa.Column("section_id", sa.Uuid, nullable=False),
        sa.Column("subject_id", sa.Uuid, nullable=False),
        sa.Column("exam_date", sa.Date, nullable=False),
        sa.Column("start_time", sa.Time, nullable=False),  # school wall-clock time
        sa.Column("end_time", sa.Time, nullable=False),
        sa.Column("total_marks", sa.Numeric(7, 2), nullable=False),
        sa.Column("pass_marks", sa.Numeric(7, 2), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("exam_papers", "exam_id", "exams"),
        _fk("exam_papers", "section_id", "sections"),
        _fk("exam_papers", "subject_id", "subjects"),
        # one sitting per section + subject in an exam (the date sheet row)
        sa.UniqueConstraint(
            "tenant_id",
            "exam_id",
            "section_id",
            "subject_id",
            name="exam_papers_section_subject_key",
        ),
        sa.CheckConstraint("end_time > start_time", name="exam_papers_times"),
        sa.CheckConstraint(
            "total_marks > 0 AND total_marks <= 10000", name="exam_papers_total_marks"
        ),
        sa.CheckConstraint(
            "pass_marks >= 0 AND pass_marks <= total_marks", name="exam_papers_pass_marks"
        ),
    )
    # date-sheet order per exam; a section's papers for roll slips/results
    op.create_index("exam_papers_exam_date", "exam_papers", ["tenant_id", "exam_id", "exam_date"])
    op.create_index("exam_papers_section", "exam_papers", ["tenant_id", "exam_id", "section_id"])
    tenant_table(
        "exam_papers",
        "SELECT",
        "INSERT",
        "UPDATE (section_id, subject_id, exam_date, start_time, end_time, total_marks, pass_marks)",
        "DELETE",
    )

    op.create_table(
        "exam_marks",
        tenant_id_column(),
        _id(),
        sa.Column("paper_id", sa.Uuid, nullable=False),
        sa.Column("enrollment_id", sa.Uuid, nullable=False),
        # kept beside the enrollment so parent/result reads need no extra join;
        # the service writes both from the same enrollment row
        sa.Column("student_id", sa.Uuid, nullable=False),
        sa.Column("obtained_marks", sa.Numeric(7, 2), nullable=True),  # NULL = not entered
        sa.Column("is_absent", sa.Boolean, server_default=sa.false(), nullable=False),
        # who last entered it (NULL when the office login has no staff record)
        sa.Column("entered_by_staff_id", sa.Uuid, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("exam_marks", "paper_id", "exam_papers"),
        _fk("exam_marks", "enrollment_id", "enrollments"),
        _fk("exam_marks", "student_id", "students"),
        _fk("exam_marks", "entered_by_staff_id", "staff"),
        sa.UniqueConstraint(
            "tenant_id", "paper_id", "enrollment_id", name="exam_marks_paper_enrollment_key"
        ),
        sa.CheckConstraint(
            "obtained_marks IS NULL OR obtained_marks >= 0", name="exam_marks_obtained"
        ),
        # absent clears marks, in the database as well as the service
        sa.CheckConstraint(
            "NOT is_absent OR obtained_marks IS NULL", name="exam_marks_absent_clears"
        ),
    )
    op.create_index("exam_marks_student", "exam_marks", ["tenant_id", "student_id"])
    tenant_table(
        "exam_marks",
        "SELECT",
        "INSERT",
        "UPDATE (obtained_marks, is_absent, entered_by_staff_id)",
        "DELETE",
    )

    op.drop_constraint("role_permissions_format", "role_permissions")
    op.create_check_constraint(
        "role_permissions_format",
        "role_permissions",
        "permission_key ~ '^[a-z]+\\.(view|manage|reverse|waive|approve|write|marks)$'",
    )
    # Existing schools, system roles only. FORCE RLS binds the owner, so set
    # each school's context (diary precedent).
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
                " CROSS JOIN (VALUES ('exams.view'), ('exams.manage'), ('exams.marks'))"
                "   AS k(key)"
                " WHERE r.is_system AND (r.key IN ('admin', 'principal')"
                "   OR (r.key = 'teacher' AND k.key <> 'exams.manage'))"
                " ON CONFLICT DO NOTHING"
            )
        )

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES ('exams_results', 'off',"
        " 'Exams: date sheets, marks entry, published result cards and roll slips')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row, exams.* role rows and the wider format CHECK stay: unused
    # code ignores them (diary precedent).
    for table in ("exam_marks", "exam_papers", "exam_grade_bands", "exams"):
        op.drop_table(table)
