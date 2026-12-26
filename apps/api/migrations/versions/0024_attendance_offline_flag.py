"""Offline attendance save queue (M3): the feature flag only, no schema change.

Revision ID: 0024
Revises: 0023
Create Date: 2026-12-26

Feature flag `attendance_offline`, off for every school. A queued sheet is saved through the
existing attendance endpoint (with `base_records` for the conflict check), so no table or
column is needed.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0024"
down_revision: str | None = "0023"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"  # audit columns need an actor


def upgrade() -> None:
    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES ('attendance_offline', 'off',"
        " 'Offline attendance save queue for teachers') ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row stays (pilot lists point at it); unused code ignores it.
    pass
