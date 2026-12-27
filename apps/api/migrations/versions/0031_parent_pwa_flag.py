"""Parent PWA (M5): the feature flag only, no schema change.

Revision ID: 0031
Revises: 0030
Create Date: 2026-12-27

Feature flag `parent_pwa`, off for every school, pilot-first (RULES R9.4). It sits on
top of `parent_portal`: the web gate needs both before the parent app gets the bottom
navigation, the offline shell and the branded install card. The manifest and icons are
already web routes fed by tenant branding and the flag reaches the web through the
existing `feature_flags` list on the tenant payload, so no table, column, permission,
module or endpoint is needed.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0031"
down_revision: str | None = "0030"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"  # audit columns need an actor


def upgrade() -> None:
    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES ('parent_pwa', 'off',"
        " 'Parent PWA: bottom navigation, offline shell and branded install"
        " (needs parent_portal)')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row stays (pilot lists point at it); unused code ignores it.
    pass
