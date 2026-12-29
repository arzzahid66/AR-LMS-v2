"""LMS live classes (Phase 3): scheduled Meet/Zoom/Teams sessions per section.

Revision ID: 0054
Revises: 0053
Create Date: 2026-12-29

Feature flag `lms_live_classes`, off for every school (pilot-first,
RULES R9.4), on top of the existing `lms` module: both must be on
before any endpoint answers. No new permission: the existing
lms.view / lms.write / lms.manage rights govern it (teacher's pen =
own assigned section + subject, office = anywhere in branch scope).

`live_class_sessions` is one scheduled online class for a section +
subject with one teacher (staff row): title, an external https
meeting link (Meet/Zoom/Teams or similar; never fetched server-side),
start/end, optional notes, and a scheduled -> cancelled life
("completed" is derived from ends_at in the API, never stored).
Section/subject/teacher can never move (cancel and re-create);
sessions are cancelled, never deleted (no DELETE grant). One teacher
cannot hold two overlapping scheduled sessions: an exclusion
constraint refuses it in the DB, the API answers 409. The meeting
link and notes are redacted from audit_log: the link is handed to
families only inside the join window, so it must not sit in a second
readable copy.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0054"
down_revision: str | None = "0053"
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
    # btree_gist (0023) lets the exclusion constraint compare uuids.
    op.execute("CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions")
    op.create_table(
        "live_class_sessions",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("section_id", sa.Uuid, nullable=False),
        sa.Column("subject_id", sa.Uuid, nullable=False),
        sa.Column("teacher_id", sa.Uuid, nullable=False),  # staff row hosting it
        sa.Column("title", sa.Text, nullable=False),
        # External meeting link only (Meet/Zoom/Teams...): https, no upload.
        sa.Column("meeting_url", sa.Text, nullable=False),
        sa.Column("starts_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("ends_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("status", sa.Text, server_default="scheduled", nullable=False),
        sa.Column("notes", sa.Text, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("live_class_sessions", "section_id", "sections"),
        _fk("live_class_sessions", "subject_id", "subjects"),
        _fk("live_class_sessions", "teacher_id", "staff"),
        sa.CheckConstraint(
            "length(btrim(title)) BETWEEN 1 AND 200", name="live_class_sessions_title"
        ),
        sa.CheckConstraint(
            "meeting_url LIKE 'https://%' AND length(meeting_url) <= 2000",
            name="live_class_sessions_meeting_url",
        ),
        sa.CheckConstraint("ends_at > starts_at", name="live_class_sessions_window"),
        sa.CheckConstraint(
            "ends_at - starts_at <= interval '12 hours'", name="live_class_sessions_duration"
        ),
        sa.CheckConstraint(
            "status IN ('scheduled', 'cancelled')", name="live_class_sessions_status"
        ),
        sa.CheckConstraint(
            "notes IS NULL OR length(btrim(notes)) BETWEEN 1 AND 2000",
            name="live_class_sessions_notes",
        ),
    )
    # One teacher, one live class at a time (cancelled rows free the slot).
    op.execute(
        "ALTER TABLE live_class_sessions ADD CONSTRAINT live_class_sessions_no_overlap"
        " EXCLUDE USING gist (tenant_id WITH =, teacher_id WITH =,"
        " tstzrange(starts_at, ends_at) WITH &&) WHERE (status = 'scheduled')"
    )
    op.create_index(
        "live_class_sessions_section_start",
        "live_class_sessions",
        ["tenant_id", "section_id", "starts_at"],
    )
    op.create_index(
        "live_class_sessions_teacher_start",
        "live_class_sessions",
        ["tenant_id", "teacher_id", "starts_at"],
    )
    # No DELETE grant; section/subject/teacher can never move.
    tenant_table(
        "live_class_sessions",
        "SELECT",
        "INSERT",
        "UPDATE (title, meeting_url, starts_at, ends_at, status, notes)",
    )
    # The meeting link (join-window secret) and notes never reach audit_log.
    op.execute("DROP TRIGGER audit_log ON live_class_sessions")
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON live_class_sessions"
        " FOR EACH ROW EXECUTE FUNCTION audit_log_row('tenant_id', 'meeting_url,notes')"
    )

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES"
        " ('lms_live_classes', 'off',"
        " 'LMS live classes: scheduled online classes with a meeting link per section')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row stays: unused code ignores it (0044 precedent).
    op.drop_table("live_class_sessions")
