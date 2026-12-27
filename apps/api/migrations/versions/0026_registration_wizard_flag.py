"""Student registration wizard (M2): the feature flag only, no schema change.

Revision ID: 0026
Revises: 0025
Create Date: 2026-12-26

Feature flag `registration_wizard`, off for every school. The wizard saves through the
existing create-student endpoint in one call, so no table or column is needed. Flag off,
the new-student page keeps today's single long form.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0026"
down_revision: str | None = "0025"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"  # audit columns need an actor


def upgrade() -> None:
    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES ('registration_wizard', 'off',"
        " 'Four-step student registration wizard') ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row stays (pilot lists point at it); unused code ignores it.
    pass
