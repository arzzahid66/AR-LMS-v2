"""Refresh rotation grace: mark tokens revoked by rotation (core auth).

Revision ID: 0072
Revises: 0071
Create Date: 2027-01-01

The access cookie rotates every ~14 minutes. Parallel requests
from one browser (chat polling, link prefetches, a second tab)
can land on different web server instances, each presenting the
same refresh token; the in-process single-flight cannot see the
others. The first rotates the token, the second replayed a
revoked token and the API treated it as theft, revoking every
session — the owner was signed out mid-use.

`replaced_at` distinguishes "revoked because rotation replaced
it" from logout / password reset / disable (which leave it
NULL). A replaced token presented again inside the short grace
window (Settings.refresh_reuse_grace_seconds) is issued a fresh
pair instead of revoking everything; after the window, replay
is still theft and revokes all sessions. Additive column only.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0072"
down_revision: str | None = "0071"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    op.add_column(
        "refresh_tokens", sa.Column("replaced_at", sa.DateTime(timezone=True), nullable=True)
    )


def downgrade() -> None:
    op.drop_column("refresh_tokens", "replaced_at")
