"""LMS live-class weekly series (Phase 3): recurring occurrences.

Revision ID: 0060
Revises: 0059
Create Date: 2026-12-30

A weekly series is a set of ordinary live_class_sessions rows (one
per occurrence, same weekday/time) sharing a series_id, numbered by
series_index. Each occurrence keeps its own recipients, join window
and join attendance, so nothing about who sees/joins a class
changes. Editing or cancelling "this and future" touches only
scheduled occurrences from the chosen one onward; a single
occurrence can still be edited/cancelled on its own. No new table,
flag or permission: module `lms` + flag `lms_live_classes` (still
off, pilot-first) govern it. series_id/series_index are written at
insert only (no UPDATE grant), so an occurrence can never move to
another series.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0060"
down_revision: str | None = "0059"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column("live_class_sessions", sa.Column("series_id", sa.Uuid, nullable=True))
    op.add_column("live_class_sessions", sa.Column("series_index", sa.Integer, nullable=True))
    op.create_check_constraint(
        "live_class_sessions_series_pair",
        "live_class_sessions",
        "(series_id IS NULL) = (series_index IS NULL)"
        " AND (series_index IS NULL OR series_index >= 1)",
    )
    op.create_index(
        "live_class_sessions_series",
        "live_class_sessions",
        ["tenant_id", "series_id", "starts_at"],
    )


def downgrade() -> None:
    op.drop_index("live_class_sessions_series", table_name="live_class_sessions")
    op.drop_constraint("live_class_sessions_series_pair", "live_class_sessions")
    op.drop_column("live_class_sessions", "series_index")
    op.drop_column("live_class_sessions", "series_id")
