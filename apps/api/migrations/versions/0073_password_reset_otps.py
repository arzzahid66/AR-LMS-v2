"""Password reset one-time codes by email (core auth, RULES R2.4).

Revision ID: 0073
Revises: 0072
Create Date: 2027-01-02

Forgot-password now emails a 6-digit code instead of a reset link (the link
table/endpoint stay for compatibility; nothing new is minted there). Only an
HMAC-SHA256 of the code is stored, keyed with the JWT secret over
tenant_id:user_id:code, so a database leak alone cannot brute-force the
1,000,000 codes offline. At most 5 wrong tries, at most 10 minutes, single
use. Same tenant-table pattern as password_reset_tokens (0004): composite
PK/FK, forced RLS, audit columns stamped, no audit_log copy of the hash.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0073"
down_revision: str | None = "0072"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.create_table(
        "password_reset_otps",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("user_id", sa.Uuid, nullable=False),
        sa.Column("code_hash", sa.Text, nullable=False),
        sa.Column("attempts", sa.Integer, server_default="0", nullable=False),
        sa.Column("expires_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("used_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id", "user_id"], ["users.tenant_id", "users.id"]),
        sa.CheckConstraint("code_hash ~ '^[0-9a-f]{64}$'", name="password_reset_otps_hash_format"),
        sa.CheckConstraint("attempts BETWEEN 0 AND 5", name="password_reset_otps_attempts_cap"),
        # created_at is set by the BEFORE trigger, which runs before CHECKs.
        sa.CheckConstraint(
            "expires_at <= created_at + interval '10 minutes'",
            name="password_reset_otps_max_10_min",
        ),
    )
    op.create_index("password_reset_otps_user", "password_reset_otps", ["tenant_id", "user_id"])
    tenant_table("password_reset_otps", "SELECT", "INSERT", "UPDATE", log=False)


def downgrade() -> None:
    op.drop_table("password_reset_otps")
