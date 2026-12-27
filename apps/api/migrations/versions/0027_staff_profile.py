"""Staff profile (M2): email + address on staff, and the feature flag.

Revision ID: 0027
Revises: 0026
Create Date: 2026-12-26

Additive only: two nullable columns on the existing `staff` table (RLS, audit columns
and the `audit_log` trigger already cover them) plus feature flag `staff_profile`, off
for every school. Flag off, the staff list/add screens stay as they are; the profile
page and self profile are UI-gated. Masking of CNIC/phone/email for view-only callers
is a data-safety fix in code and is not flag-gated.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0027"
down_revision: str | None = "0026"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"  # audit columns need an actor


def upgrade() -> None:
    op.add_column("staff", sa.Column("email", sa.Text, nullable=True))
    op.add_column("staff", sa.Column("address", sa.Text, nullable=True))
    op.create_check_constraint(
        "staff_email_length", "staff", "email IS NULL OR char_length(email) <= 254"
    )
    op.create_check_constraint(
        "staff_address_length", "staff", "address IS NULL OR char_length(address) <= 500"
    )
    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES ('staff_profile', 'off',"
        " 'Full staff profile page and own-profile view') ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row stays (pilot lists point at it); unused code ignores it.
    op.drop_constraint("staff_address_length", "staff")
    op.drop_constraint("staff_email_length", "staff")
    op.drop_column("staff", "address")
    op.drop_column("staff", "email")
