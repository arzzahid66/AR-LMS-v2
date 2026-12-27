"""TOTP secret encryption at rest (M6 security hardening).

Additive and backward compatible: `totp_secret` keeps holding the secret, either
legacy plaintext base32 (existing rows, untouched) or `enc:v1:...` AES-256-GCM
(app/platform/totp_crypto.py) once TOTP_ENCRYPTION_KEY is set. The new boolean
mirrors the prefix so migration progress is queryable; a CHECK keeps them in sync
(plaintext base32 can never contain ':', so the prefix test is exact).

fss_platform gains UPDATE on the two secret columns so a successful login can
opportunistically re-encrypt a legacy/old-key secret. It could already SELECT the
column; encryption protects database dumps/backups, not a compromised platform role.

Revision ID: 0033
Revises: 0032
Create Date: 2026-12-27
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0033"
down_revision: str | None = "0032"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "super_admins",
        sa.Column("totp_secret_encrypted", sa.Boolean, server_default="false", nullable=False),
    )
    op.execute(
        "UPDATE super_admins SET totp_secret_encrypted = true WHERE totp_secret LIKE 'enc:v1:%'"
    )
    op.create_check_constraint(
        "super_admins_totp_encrypted_matches",
        "super_admins",
        "(totp_secret LIKE 'enc:v1:%') = totp_secret_encrypted",
    )
    op.execute("GRANT UPDATE (totp_secret, totp_secret_encrypted) ON super_admins TO fss_platform")


def downgrade() -> None:
    # Encrypted rows would be unreadable to older code; refuse rather than lose 2FA.
    op.execute(
        "DO $$ BEGIN"
        " IF EXISTS (SELECT 1 FROM super_admins WHERE totp_secret_encrypted) THEN"
        " RAISE EXCEPTION 'encrypted TOTP secrets exist; reset them before downgrading 0033';"
        " END IF; END $$"
    )
    op.execute(
        "REVOKE UPDATE (totp_secret, totp_secret_encrypted) ON super_admins FROM fss_platform"
    )
    op.drop_constraint("super_admins_totp_encrypted_matches", "super_admins", type_="check")
    op.drop_column("super_admins", "totp_secret_encrypted")
