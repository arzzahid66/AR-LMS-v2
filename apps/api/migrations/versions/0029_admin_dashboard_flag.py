"""Admin dashboard (M5): the feature flag only, no schema change.

Revision ID: 0029
Revises: 0028
Create Date: 2026-12-27

Feature flag `admin_dashboard`, off for every school. The dashboard aggregates existing
students/attendance/fees tables read-only, so no table or column is needed. Flag off,
the admin home keeps today's redirect (API mode) / mock dashboard, and the summary API
answers 403.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0029"
down_revision: str | None = "0028"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"  # audit columns need an actor


def upgrade() -> None:
    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES ('admin_dashboard', 'off',"
        " 'Admin dashboard: people, attendance today and fees at a glance')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row stays (pilot lists point at it); unused code ignores it.
    pass
