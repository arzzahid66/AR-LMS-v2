"""Timetable (Phase 2): weekly periods per section, clash-free by construction.

Revision ID: 0035
Revises: 0034
Create Date: 2026-12-27

Module `timetable` plus feature flag `timetable`, off for every school: both
must be on before any endpoint answers (diary pattern). New permissions
timetable.view / timetable.manage; existing schools' system roles are
backfilled (admin/principal both, teacher view for their own timetable), new
schools get them from seed_system_roles.

One row is one weekly period of one section: weekday (1 = Monday .. 7 =
Sunday), period number, wall-clock start/end, subject + teacher staff, or a
break (is_break, no subject/teacher, optional label). The database itself
refuses clashes: exclusion constraints stop two entries of one section, and
two entries of one teacher, overlapping on the same weekday (btree_gist from
0023 compares the uuids/weekday; the overlap is an int4range of minutes).
Back-to-back periods (end = next start) do not clash. Entries are current-
state config like teaching assignments, so DELETE is granted and audit_log
keeps the before image.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0035"
down_revision: str | None = "0034"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"  # audit columns need an actor

# Minutes since midnight as a half-open range: [start, end) overlaps only on a
# real clash, so a period ending 08:40 and the next starting 08:40 are fine.
_MINUTES = (
    "int4range((extract(epoch from start_time) / 60)::int,"
    " (extract(epoch from end_time) / 60)::int)"
)


def _fk(column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=f"timetable_entries_{column}_fkey",
    )


def upgrade() -> None:
    # btree_gist (0023) lets the exclusion constraints compare uuids; keep this
    # migration runnable on a database that somehow skipped 0023's extension.
    op.execute("CREATE SCHEMA IF NOT EXISTS extensions")
    op.execute("CREATE EXTENSION IF NOT EXISTS btree_gist WITH SCHEMA extensions")

    op.create_table(
        "timetable_entries",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("section_id", sa.Uuid, nullable=False),
        sa.Column("weekday", sa.SmallInteger, nullable=False),  # 1 = Monday .. 7 = Sunday
        sa.Column("period_no", sa.SmallInteger, nullable=False),
        sa.Column("start_time", sa.Time, nullable=False),  # school wall-clock time
        sa.Column("end_time", sa.Time, nullable=False),
        # NULL only on a break row (check below): a lesson always names both
        sa.Column("subject_id", sa.Uuid, nullable=True),
        sa.Column("staff_id", sa.Uuid, nullable=True),
        sa.Column("room", sa.Text, nullable=True),
        sa.Column("is_break", sa.Boolean, server_default=sa.text("false"), nullable=False),
        sa.Column("label", sa.Text, nullable=True),  # e.g. "Lunch" on a break
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("section_id", "sections"),
        _fk("subject_id", "subjects"),
        _fk("staff_id", "staff"),
        # one entry per period slot of a section's week
        sa.UniqueConstraint(
            "tenant_id",
            "section_id",
            "weekday",
            "period_no",
            name="timetable_entries_section_period_key",
        ),
        sa.CheckConstraint("weekday BETWEEN 1 AND 7", name="timetable_entries_weekday"),
        sa.CheckConstraint("period_no BETWEEN 1 AND 20", name="timetable_entries_period_no"),
        sa.CheckConstraint("end_time > start_time", name="timetable_entries_times"),
        sa.CheckConstraint(
            "(is_break AND subject_id IS NULL AND staff_id IS NULL)"
            " OR (NOT is_break AND subject_id IS NOT NULL AND staff_id IS NOT NULL)",
            name="timetable_entries_break_shape",
        ),
        sa.CheckConstraint(
            "room IS NULL OR char_length(room) BETWEEN 1 AND 50",
            name="timetable_entries_room",
        ),
        sa.CheckConstraint(
            "label IS NULL OR char_length(label) BETWEEN 1 AND 100",
            name="timetable_entries_label",
        ),
    )
    # Clash detection in the database, not only the service: no section and no
    # teacher can be in two places at once on the same weekday.
    op.execute(
        "ALTER TABLE timetable_entries ADD CONSTRAINT timetable_entries_section_no_overlap"
        " EXCLUDE USING gist (tenant_id WITH =, section_id WITH =, weekday WITH =,"
        f" {_MINUTES} WITH &&)"
    )
    op.execute(
        "ALTER TABLE timetable_entries ADD CONSTRAINT timetable_entries_teacher_no_overlap"
        " EXCLUDE USING gist (tenant_id WITH =, staff_id WITH =, weekday WITH =,"
        f" {_MINUTES} WITH &&) WHERE (staff_id IS NOT NULL)"
    )
    # a teacher's own week/today
    op.create_index(
        "timetable_entries_staff_weekday",
        "timetable_entries",
        ["tenant_id", "staff_id", "weekday"],
    )
    tenant_table(
        "timetable_entries",
        "SELECT",
        "INSERT",
        "UPDATE (section_id, weekday, period_no, start_time, end_time,"
        " subject_id, staff_id, room, is_break, label)",
        "DELETE",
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
                " CROSS JOIN (VALUES ('timetable.view'), ('timetable.manage')) AS k(key)"
                " WHERE r.is_system AND (r.key IN ('admin', 'principal')"
                "   OR (r.key = 'teacher' AND k.key = 'timetable.view'))"
                " ON CONFLICT DO NOTHING"
            )
        )

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES ('timetable', 'off',"
        " 'Weekly timetable: periods per section, teacher and parent views')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row and timetable.* role rows stay: unused code ignores them
    # (announcements/diary precedent).
    op.drop_table("timetable_entries")
