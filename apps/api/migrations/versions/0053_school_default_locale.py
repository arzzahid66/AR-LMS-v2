"""School default language (white-label i18n): en / ur (RTL) / roman (Roman Urdu).

Additive only. Existing schools default to English; a visitor's own switcher
choice (cookie) always wins over the school default. School settings may
update only this column of its own row (column grant + RLS).

Revision ID: 0053
Revises: 0052
Create Date: 2026-12-29
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0053"
down_revision: str | None = "0052"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "tenant_branding",
        sa.Column("default_locale", sa.Text, server_default="en", nullable=False),
    )
    op.create_check_constraint(
        "branding_default_locale",
        "tenant_branding",
        "default_locale IN ('en', 'ur', 'roman')",
    )
    op.execute("GRANT UPDATE (default_locale) ON tenant_branding TO fss_app")


def downgrade() -> None:
    op.execute("REVOKE UPDATE (default_locale) ON tenant_branding FROM fss_app")
    op.drop_constraint("branding_default_locale", "tenant_branding")
    op.drop_column("tenant_branding", "default_locale")
