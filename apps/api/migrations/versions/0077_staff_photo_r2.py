"""Staff photo on R2, mirroring student photos (0076).

`staff.photo_*`: R2 only, never DB bytes; all four set or all null.
Audit redaction gains `photo_storage_key` on top of the current (0074)
list, so email_key/phone_key stay redacted; downgrade restores 0074.
Downgrade refuses while any staff row points at R2.

Revision ID: 0077
Revises: 0076
Create Date: 2027-01-02
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0077"
down_revision: str | None = "0076"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_PHOTO_MAX_BYTES = 512 * 1024
_KEY_RE = r"^tenants/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.{1,200}$"

# staff audit redaction as of 0074 (0070 list + login keys), plus the photo key.
_REDACT_BEFORE = "cnic,phone,email,address,email_key,phone_key"
_REDACT_AFTER = _REDACT_BEFORE + ",photo_storage_key"


def _audit_trigger(columns: str) -> None:
    op.execute("DROP TRIGGER audit_log ON staff")
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON staff"
        f" FOR EACH ROW EXECUTE FUNCTION audit_log_row('tenant_id', '{columns}')"
    )


def upgrade() -> None:
    op.add_column("staff", sa.Column("photo_storage_key", sa.Text, nullable=True))
    op.add_column("staff", sa.Column("photo_content_type", sa.Text, nullable=True))
    op.add_column("staff", sa.Column("photo_sha256", sa.Text, nullable=True))
    op.add_column("staff", sa.Column("photo_byte_size", sa.Integer, nullable=True))
    op.create_check_constraint(
        "staff_photo_storage",
        "staff",
        "(photo_storage_key IS NULL AND photo_content_type IS NULL"
        " AND photo_sha256 IS NULL AND photo_byte_size IS NULL)"
        " OR (photo_storage_key IS NOT NULL"
        f" AND photo_storage_key ~ '{_KEY_RE}'"
        " AND photo_content_type = 'image/webp'"
        " AND photo_sha256 ~ '^[0-9a-f]{64}$'"
        f" AND photo_byte_size BETWEEN 1 AND {_PHOTO_MAX_BYTES})",
    )
    _audit_trigger(_REDACT_AFTER)


def downgrade() -> None:
    conn = op.get_bind()
    # The refusal count must see every school's rows; under FORCE RLS
    # with no tenant context it would read zero and drop live keys.
    op.execute("ALTER TABLE staff NO FORCE ROW LEVEL SECURITY")
    found = conn.execute(
        sa.text("SELECT count(*) FROM staff WHERE photo_storage_key IS NOT NULL")
    ).scalar_one()
    if found:
        raise RuntimeError(
            f"0077 downgrade refused: {found} staff rows point at R2; "
            "move their bytes back into the DB first"
        )
    _audit_trigger(_REDACT_BEFORE)
    op.drop_constraint("staff_photo_storage", "staff")
    for column in ("photo_byte_size", "photo_sha256", "photo_content_type", "photo_storage_key"):
        op.drop_column("staff", column)
    op.execute("ALTER TABLE staff FORCE ROW LEVEL SECURITY")
