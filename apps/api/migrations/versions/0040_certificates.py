"""Certificates (Phase 2): templates and issued student certificates.

Revision ID: 0040
Revises: 0039
Create Date: 2026-12-28

Module `certificates` plus feature flag `student_certificates`, off for
every school: both must be on before any endpoint answers (idcards
pattern). New permissions certificates.view / certificates.manage;
existing schools' admin/principal system roles are backfilled, new
schools get them from seed_system_roles (principal holds the catalog).

Templates are school-wide wording with {placeholders}; issuing renders a
snapshot (title/body/student/class) into `issued_certificates` with a
per-school serial number, so later template or student edits never change
a printed certificate. Issued rows are never edited or deleted: the app
role may only flip status to revoked with a reason. The printed QR holds
a deterministic HMAC code derived from the certificate id (nothing secret
at rest; rotating JWT_SECRET invalidates printed QRs, idcards precedent).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0040"
down_revision: str | None = "0039"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"  # audit columns need an actor
_KINDS = "'character', 'bonafide', 'achievement', 'leaving', 'custom'"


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
        "certificate_templates",
        tenant_id_column(),
        _id(),
        sa.Column("name", sa.Text, nullable=False),
        sa.Column("kind", sa.Text, nullable=False),
        sa.Column("title", sa.Text, nullable=False),
        sa.Column("body", sa.Text, nullable=False),  # wording with {placeholders}
        sa.Column("orientation", sa.Text, server_default="landscape", nullable=False),
        sa.Column("is_active", sa.Boolean, server_default=sa.true(), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.CheckConstraint(f"kind IN ({_KINDS})", name="certificate_templates_kind"),
        sa.CheckConstraint(
            "orientation IN ('portrait', 'landscape')",
            name="certificate_templates_orientation",
        ),
        sa.CheckConstraint("length(trim(name)) > 0", name="certificate_templates_name"),
        sa.CheckConstraint("length(trim(title)) > 0", name="certificate_templates_title"),
        sa.CheckConstraint("length(trim(body)) > 0", name="certificate_templates_body"),
    )
    op.create_index(
        "certificate_templates_name_key",
        "certificate_templates",
        ["tenant_id", sa.text("lower(name)")],
        unique=True,
    )
    tenant_table(
        "certificate_templates",
        "SELECT",
        "INSERT",
        "UPDATE (name, kind, title, body, orientation, is_active)",
    )

    op.create_table(
        "issued_certificates",
        tenant_id_column(),
        _id(),
        sa.Column("template_id", sa.Uuid, nullable=False),
        sa.Column("student_id", sa.Uuid, nullable=False),
        # the student's branch at issue time: scope anchor (idcards precedent)
        sa.Column("branch_id", sa.Uuid, nullable=False),
        sa.Column("serial_no", sa.Text, nullable=False),  # CERT-YYYY-NNNNNN, per school
        sa.Column("kind", sa.Text, nullable=False),  # snapshots from here down
        sa.Column("title", sa.Text, nullable=False),
        sa.Column("body", sa.Text, nullable=False),  # rendered wording
        sa.Column("student_name", sa.Text, nullable=False),
        sa.Column("admission_no", sa.Text, nullable=False),
        sa.Column("class_label", sa.Text, nullable=True),  # e.g. "Grade 5 - A"
        sa.Column("orientation", sa.Text, nullable=False),
        sa.Column("issued_on", sa.Date, nullable=False),
        sa.Column("status", sa.Text, server_default="issued", nullable=False),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoke_reason", sa.Text, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("issued_certificates", "template_id", "certificate_templates"),
        _fk("issued_certificates", "student_id", "students"),
        _fk("issued_certificates", "branch_id", "branches"),
        sa.UniqueConstraint("tenant_id", "serial_no", name="issued_certificates_serial_key"),
        sa.CheckConstraint(f"kind IN ({_KINDS})", name="issued_certificates_kind"),
        sa.CheckConstraint(
            "orientation IN ('portrait', 'landscape')",
            name="issued_certificates_orientation",
        ),
        sa.CheckConstraint("status IN ('issued', 'revoked')", name="issued_certificates_status"),
        sa.CheckConstraint(
            "(status = 'revoked') = (revoked_at IS NOT NULL)",
            name="issued_certificates_revoked_at",
        ),
        sa.CheckConstraint(
            "status <> 'revoked' OR length(trim(coalesce(revoke_reason, ''))) > 0",
            name="issued_certificates_revoke_reason",
        ),
    )
    op.create_index(
        "issued_certificates_student", "issued_certificates", ["tenant_id", "student_id"]
    )
    op.create_index(
        "issued_certificates_branch",
        "issued_certificates",
        ["tenant_id", "branch_id", "issued_on"],
    )
    # Never edited or deleted after issue; revoke is the only write.
    tenant_table(
        "issued_certificates",
        "SELECT",
        "INSERT",
        "UPDATE (status, revoked_at, revoke_reason)",
    )

    # Existing schools, system roles only. FORCE RLS binds the owner, so set
    # each school's context (0039 precedent).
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
                " CROSS JOIN (VALUES ('certificates.view'), ('certificates.manage'))"
                "   AS k(key)"
                " WHERE r.is_system AND r.key IN ('admin', 'principal')"
                " ON CONFLICT DO NOTHING"
            )
        )

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES"
        " ('student_certificates', 'off',"
        " 'Certificate templates, issuing with serial numbers, QR verification')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row and certificates.* role rows stay: unused code ignores
    # them (0039 precedent).
    op.drop_table("issued_certificates")
    op.drop_table("certificate_templates")
