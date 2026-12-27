"""Branding colours (white-label): gradient/background/success/warning on tenant_branding.

Additive only. Existing schools keep their primary colour and gain the platform defaults
for the four new colours (server defaults fill existing rows); new schools default to
primary #1E40AF. The school API may update only the five colour columns of its own row
(column grant + the existing tenant_isolation RLS policy); short name, logo and
show_powered_by stay platform-only. No platform-default table: defaults live in
app.core.colors and apply to new schools / schools without a branding row.

Revision ID: 0032
Revises: 0031
Create Date: 2026-12-27
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0032"
down_revision: str | None = "0031"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_NEW = {
    "gradient_color": "#3B82F6",
    "background_color": "#EFF6FF",
    "success_color": "#10B981",
    "warning_color": "#F59E0B",
}
_COLORS = ("primary_color", *_NEW)


def upgrade() -> None:
    for column, default in _NEW.items():
        op.add_column(
            "tenant_branding",
            sa.Column(column, sa.Text, server_default=default, nullable=False),
        )
        op.create_check_constraint(
            f"branding_{column.removesuffix('_color')}_hex",
            "tenant_branding",
            f"{column} ~ '^#[0-9a-fA-F]{{6}}$'",
        )
    # New rows default to the platform primary; existing rows are untouched.
    op.alter_column("tenant_branding", "primary_color", server_default="#1E40AF")
    # School settings (settings.manage) edits its own colours; RLS scopes it to its row.
    op.execute(f"GRANT UPDATE ({', '.join(_COLORS)}) ON tenant_branding TO fss_app")


def downgrade() -> None:
    op.execute(f"REVOKE UPDATE ({', '.join(_COLORS)}) ON tenant_branding FROM fss_app")
    op.alter_column("tenant_branding", "primary_color", server_default=None)
    for column in _NEW:
        op.drop_constraint(f"branding_{column.removesuffix('_color')}_hex", "tenant_branding")
        op.drop_column("tenant_branding", column)
