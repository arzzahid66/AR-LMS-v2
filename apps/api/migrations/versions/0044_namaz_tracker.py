"""Namaz tracker (Phase 2): a parent's gentle prayer log for their child.

Revision ID: 0044
Revises: 0043
Create Date: 2026-12-28

Module `namaz` plus feature flag `namaz_tracker`, off for every school:
both must be on (syllabus/chat pattern), and parents also need
`parent_portal`. Opt-in per school, respectful by design: no religious
ruling content, no shaming, no ranking. New permissions namaz.view /
namaz.manage; existing schools' system roles are backfilled
(admin/principal both, teacher view only for the optional aggregate
class summary), new schools get them from seed_system_roles. The
accountant gets none; parents act through guardian links, never a
permission.

`namaz_settings` is one row per school (no row = defaults): whether
teachers may see an aggregate-only class summary. It starts off, so a
school that enables the tracker still shares nothing with teachers
until the office turns it on.

`namaz_logs` is one row per student + day + prayer, recorded by a
parent. This is sensitive religious data: the audit log redacts
prayer, status and log_date (chat-body precedent), and clearing an
entry is a soft clear that scrubs status to NULL (tombstone row kept
for the unique key; no DELETE grant), so a cleared detail is gone
from the row and was never in the audit log.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0044"
down_revision: str | None = "0043"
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
    # One row per school; no row = teacher summary off (the default).
    op.create_table(
        "namaz_settings",
        tenant_id_column(),
        sa.Column("teacher_summary_enabled", sa.Boolean, server_default=sa.false(), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
    )
    tenant_table("namaz_settings", "SELECT", "INSERT", "UPDATE (teacher_summary_enabled)")

    op.create_table(
        "namaz_logs",
        tenant_id_column(),
        _id(),
        sa.Column("student_id", sa.Uuid, nullable=False),
        sa.Column("log_date", sa.Date, nullable=False),  # school-local day
        sa.Column("prayer", sa.Text, nullable=False),
        # NULL only on a cleared tombstone (detail scrubbed, see header)
        sa.Column("status", sa.Text, nullable=True),
        sa.Column("recorded_by", sa.Uuid, nullable=False),  # the parent login
        sa.Column("source", sa.Text, server_default="parent", nullable=False),
        sa.Column("cleared_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("namaz_logs", "student_id", "students"),
        _fk("namaz_logs", "recorded_by", "users"),
        sa.UniqueConstraint(
            "tenant_id",
            "student_id",
            "log_date",
            "prayer",
            name="namaz_logs_student_day_prayer_key",
        ),
        sa.CheckConstraint(
            "prayer IN ('fajr', 'zuhr', 'asr', 'maghrib', 'isha')",
            name="namaz_logs_prayer",
        ),
        sa.CheckConstraint(
            "status IS NULL OR status IN ('prayed', 'missed', 'qaza')",
            name="namaz_logs_status",
        ),
        sa.CheckConstraint("source = 'parent'", name="namaz_logs_source"),
        # A live entry has a status and no clear stamp; a tombstone the
        # reverse. Nothing in between can be stored.
        sa.CheckConstraint(
            "(status IS NULL) = (cleared_at IS NOT NULL)",
            name="namaz_logs_cleared",
        ),
    )
    op.create_index(
        "namaz_logs_student_date", "namaz_logs", ["tenant_id", "student_id", "log_date"]
    )
    op.create_index("namaz_logs_date", "namaz_logs", ["tenant_id", "log_date"])
    # No DELETE grant: clearing is the soft-clear UPDATE above. Column
    # UPDATE only, so student/day/prayer can never move.
    tenant_table(
        "namaz_logs",
        "SELECT",
        "INSERT",
        "UPDATE (status, recorded_by, source, cleared_at)",
    )
    # Sensitive religious data: prayer/status/day never reach audit_log.
    op.execute("DROP TRIGGER audit_log ON namaz_logs")
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON namaz_logs"
        " FOR EACH ROW EXECUTE FUNCTION"
        " audit_log_row('tenant_id', 'prayer,status,log_date')"
    )

    # Existing schools, system roles only. FORCE RLS binds the owner, so set
    # each school's context (0043 precedent).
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
                " CROSS JOIN (VALUES ('namaz.view'), ('namaz.manage')) AS k(key)"
                " WHERE r.is_system AND (r.key IN ('admin', 'principal')"
                "   OR (r.key = 'teacher' AND k.key = 'namaz.view'))"
                " ON CONFLICT DO NOTHING"
            )
        )

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES"
        " ('namaz_tracker', 'off',"
        " 'Parent namaz (prayer) log for their child, gentle weekly summary')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row and namaz.* role rows stay: unused code ignores them
    # (0043 precedent).
    op.drop_table("namaz_logs")
    op.drop_table("namaz_settings")
