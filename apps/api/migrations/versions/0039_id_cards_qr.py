"""ID cards + QR attendance (Phase 2): revocable cards and the gate scan log.

Revision ID: 0039
Revises: 0038
Create Date: 2026-12-27

Module `idcards` plus feature flag `id_cards_qr`, off for every school: both
must be on before any endpoint answers (payroll pattern). New permissions
idcards.view / idcards.manage / idcards.scan (the format CHECK widens for
`scan`); existing schools' system roles are backfilled (admin/principal all
three, teacher scan only for gate duty — view would expose the card list
and scan log), new schools get them from
seed_system_roles. A custom gate role can hold only `idcards.scan`.

Cards carry an HMAC-signed opaque token (no personal data in the QR); only
sha256(token) and an HMAC of the short manual code (own derived key, so the
~50-bit code cannot be cracked offline from a leak) are stored, so the
token/code are shown once at issue/regenerate and a reprint is a regenerate.
The audit trigger redacts both hash columns (password_hash precedent).
One active card per person (partial unique indexes); revoke/regenerate kills
the old token. `qr_scan_log` is append-only. Staff attendance learns the
'qr' source (student attendance already allows it since 0009).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0039"
down_revision: str | None = "0038"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"  # audit columns need an actor
_HASH = "~ '^[0-9a-f]{64}$'"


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
        "id_cards",
        tenant_id_column(),
        _id(),
        sa.Column("person_type", sa.Text, nullable=False),  # student | staff
        sa.Column("student_id", sa.Uuid, nullable=True),
        sa.Column("staff_id", sa.Uuid, nullable=True),
        # the person's branch when the card was issued/regenerated: scope anchor
        sa.Column("branch_id", sa.Uuid, nullable=False),
        sa.Column("token_hash", sa.Text, nullable=False),  # sha256 hex, never the token
        sa.Column("manual_code_hash", sa.Text, nullable=False),  # HMAC hex of the code
        sa.Column("status", sa.Text, server_default="active", nullable=False),
        sa.Column("generation", sa.Integer, server_default="1", nullable=False),
        sa.Column(
            "issued_at", sa.DateTime(timezone=True), server_default=sa.text("now()"), nullable=False
        ),
        sa.Column("regenerated_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("revoked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("expires_on", sa.Date, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("id_cards", "student_id", "students"),
        _fk("id_cards", "staff_id", "staff"),
        _fk("id_cards", "branch_id", "branches"),
        sa.UniqueConstraint("tenant_id", "token_hash", name="id_cards_token_hash_key"),
        sa.UniqueConstraint("tenant_id", "manual_code_hash", name="id_cards_code_hash_key"),
        sa.CheckConstraint("person_type IN ('student', 'staff')", name="id_cards_person_type"),
        sa.CheckConstraint(
            "(person_type = 'student') = (student_id IS NOT NULL)"
            " AND (person_type = 'staff') = (staff_id IS NOT NULL)",
            name="id_cards_person",
        ),
        sa.CheckConstraint("status IN ('active', 'revoked')", name="id_cards_status"),
        sa.CheckConstraint("generation >= 1", name="id_cards_generation"),
        sa.CheckConstraint(f"token_hash {_HASH}", name="id_cards_token_hash"),
        sa.CheckConstraint(f"manual_code_hash {_HASH}", name="id_cards_code_hash"),
        sa.CheckConstraint(
            "(status = 'revoked') = (revoked_at IS NOT NULL)", name="id_cards_revoked_at"
        ),
    )
    # one active card per person; revoked history may pile up
    op.create_index(
        "id_cards_active_student",
        "id_cards",
        ["tenant_id", "student_id"],
        unique=True,
        postgresql_where=sa.text("status = 'active' AND student_id IS NOT NULL"),
    )
    op.create_index(
        "id_cards_active_staff",
        "id_cards",
        ["tenant_id", "staff_id"],
        unique=True,
        postgresql_where=sa.text("status = 'active' AND staff_id IS NOT NULL"),
    )
    op.create_index("id_cards_branch", "id_cards", ["tenant_id", "branch_id", "status"])
    tenant_table(
        "id_cards",
        "SELECT",
        "INSERT",
        "UPDATE (branch_id, token_hash, manual_code_hash, status, generation,"
        " regenerated_at, revoked_at, expires_on)",
    )
    # The generic audit trigger would copy both credential hashes into the
    # append-only audit_log; redact them (users.password_hash precedent).
    op.execute("DROP TRIGGER audit_log ON id_cards")
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON id_cards"
        " FOR EACH ROW EXECUTE FUNCTION"
        " audit_log_row('tenant_id', 'token_hash,manual_code_hash')"
    )

    op.create_table(
        "qr_scan_log",
        tenant_id_column(),
        _id(),
        sa.Column("card_id", sa.Uuid, nullable=False),
        sa.Column("branch_id", sa.Uuid, nullable=False),  # where the scan happened
        sa.Column("scanned_by", sa.Uuid, nullable=False),
        sa.Column("direction", sa.Text, nullable=False),  # entry | exit
        sa.Column("method", sa.Text, nullable=False),  # qr | manual
        sa.Column("result", sa.Text, nullable=False),
        sa.Column(
            "scanned_at",
            sa.DateTime(timezone=True),
            server_default=sa.text("now()"),
            nullable=False,
        ),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("qr_scan_log", "card_id", "id_cards"),
        _fk("qr_scan_log", "branch_id", "branches"),
        _fk("qr_scan_log", "scanned_by", "users"),
        sa.CheckConstraint("direction IN ('entry', 'exit')", name="qr_scan_log_direction"),
        sa.CheckConstraint("method IN ('qr', 'manual')", name="qr_scan_log_method"),
        sa.CheckConstraint(
            "result IN ('marked_present', 'already_present', 'exit_recorded', 'duplicate',"
            " 'revoked', 'expired', 'branch_mismatch', 'inactive_person', 'no_enrollment')",
            name="qr_scan_log_result",
        ),
    )
    op.create_index("qr_scan_log_card", "qr_scan_log", ["tenant_id", "card_id", "scanned_at"])
    op.create_index("qr_scan_log_branch", "qr_scan_log", ["tenant_id", "branch_id", "scanned_at"])
    tenant_table("qr_scan_log", "SELECT", "INSERT")  # append-only

    # Staff attendance learns the QR source; a scan may also rewrite `source`
    # when it corrects an absent/leave mark to present.
    op.drop_constraint("staff_attendance_source", "staff_attendance")
    op.create_check_constraint(
        "staff_attendance_source", "staff_attendance", "source IN ('manual', 'qr')"
    )
    op.execute("GRANT UPDATE (source) ON staff_attendance TO fss_app")

    op.drop_constraint("role_permissions_format", "role_permissions")
    op.create_check_constraint(
        "role_permissions_format",
        "role_permissions",
        "permission_key ~ '^[a-z]+\\.(view|manage|reverse|waive|approve|write|marks|scan)$'",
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
                " CROSS JOIN (VALUES ('idcards.view'), ('idcards.manage'), ('idcards.scan'))"
                "   AS k(key)"
                " WHERE r.is_system AND (r.key IN ('admin', 'principal')"
                "   OR (r.key = 'teacher' AND k.key = 'idcards.scan'))"
                " ON CONFLICT DO NOTHING"
            )
        )

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES ('id_cards_qr', 'off',"
        " 'ID cards with signed QR tokens; gate scans mark student/staff attendance')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row, idcards.* role rows, the wider format CHECK and the staff
    # 'qr' source stay: unused code ignores them (diary precedent).
    op.drop_table("qr_scan_log")
    op.drop_table("id_cards")
