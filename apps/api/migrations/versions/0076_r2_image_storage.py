"""R2 image storage: storage_key columns (owner decision 2027-01-02).

Large user images move to the private Cloudflare R2 bucket
`ar-lms-images`: payment proofs, the school background photo, and
student photos (new). The school logo stays in the DB (`tenant_logo`)
by owner decision — small, and PDFs/icons read it directly.

Additive / expand step only:
- `online_payment_proofs.storage_key`, `tenant_background.storage_key`
  (+ `byte_size`): exactly one of `data` (old rows + DB fallback when
  R2 env is absent) or `storage_key` (new uploads) is set. Existing
  bytea rows keep working untouched; a later backfill can move them.
- `students.photo_storage_key` + content type / sha256 / byte size:
  photos live only in R2, never as DB bytes. All four set or all null.
- Audit: storage keys are redacted like the bytes were (proofs,
  students); the background metadata audit reports byte size from
  whichever side holds the image and never the key.
- RLS/grants unchanged: same tables, same policies; the key itself is
  tenant-prefixed (`tenants/{tenant_id}/...`) and the API refuses keys
  outside the caller's tenant prefix before fetching.

Downgrade refuses while any row points at R2: dropping the key would
orphan the object and lose the image. Move bytes back to `data` first.

Revision ID: 0076
Revises: 0075
Create Date: 2027-01-02
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0076"
down_revision: str | None = "0075"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_BG_MAX_BYTES = 1536 * 1024
_PROOF_MAX_BYTES = 2097152
_PHOTO_MAX_BYTES = 512 * 1024
_KEY_RE = r"^tenants/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/.{1,200}$"

# students audit redaction as of 0070, plus the photo key.
_STUDENT_REDACT_BEFORE = (
    "medical_notes,emergency_phone,emergency_name,dob,blood_group,form_b_no,religion"
)
_STUDENT_REDACT_AFTER = _STUDENT_REDACT_BEFORE + ",photo_storage_key"


def _audit_trigger(table: str, columns: str) -> None:
    op.execute(f"DROP TRIGGER audit_log ON {table}")
    op.execute(
        f"CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON {table}"
        f" FOR EACH ROW EXECUTE FUNCTION audit_log_row('tenant_id', '{columns}')"
    )


def _background_audit_function() -> None:
    """Metadata-only audit (0057), byte size from data or byte_size."""
    op.execute(
        """
        CREATE OR REPLACE FUNCTION tenant_background_audit() RETURNS trigger
        LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
        DECLARE
          meta_old jsonb := CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN jsonb_build_object(
            'content_type', OLD.content_type,
            'bytes', coalesce(octet_length(OLD.data), OLD.byte_size),
            'storage', CASE WHEN OLD.storage_key IS NULL THEN 'db' ELSE 'r2' END,
            'sha256', OLD.sha256, 'width', OLD.width, 'height', OLD.height) END;
          meta_new jsonb := CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN jsonb_build_object(
            'content_type', NEW.content_type,
            'bytes', coalesce(octet_length(NEW.data), NEW.byte_size),
            'storage', CASE WHEN NEW.storage_key IS NULL THEN 'db' ELSE 'r2' END,
            'sha256', NEW.sha256, 'width', NEW.width, 'height', NEW.height) END;
          tid uuid := coalesce(NEW.tenant_id, OLD.tenant_id);
        BEGIN
          INSERT INTO public.audit_log
            (tenant_id, actor_user_id, action, table_name, row_id, before, after, ip, reason)
          VALUES (
            tid,
            nullif(current_setting('app.user_id', true), '')::uuid,
            TG_OP, TG_TABLE_NAME, tid::text, meta_old, meta_new,
            nullif(current_setting('app.client_ip', true), '')::inet,
            nullif(current_setting('app.reason', true), '')
          );
          RETURN NULL;
        END
        $$
        """
    )


def upgrade() -> None:
    # --- payment proofs -------------------------------------------------
    op.add_column("online_payment_proofs", sa.Column("storage_key", sa.Text, nullable=True))
    op.alter_column("online_payment_proofs", "data", nullable=True)
    op.execute("ALTER TABLE online_payment_proofs DROP CONSTRAINT online_payment_proofs_size")
    op.create_check_constraint(
        "online_payment_proofs_size",
        "online_payment_proofs",
        f"byte_size > 0 AND byte_size <= {_PROOF_MAX_BYTES}"
        " AND (data IS NULL OR octet_length(data) = byte_size)",
    )
    op.create_check_constraint(
        "online_payment_proofs_storage",
        "online_payment_proofs",
        "(data IS NOT NULL) <> (storage_key IS NOT NULL)"
        f" AND (storage_key IS NULL OR storage_key ~ '{_KEY_RE}')",
    )
    _audit_trigger("online_payment_proofs", "data,storage_key")

    # --- school background ----------------------------------------------
    op.add_column("tenant_background", sa.Column("storage_key", sa.Text, nullable=True))
    op.add_column("tenant_background", sa.Column("byte_size", sa.Integer, nullable=True))
    # Backfill touches every school's row with no tenant context set:
    # owner + FORCE RLS would see/update zero rows (0012 pattern). The
    # ALTER locks the table until commit, so no one else sees this.
    op.execute("ALTER TABLE tenant_background NO FORCE ROW LEVEL SECURITY")
    # Backfill is not a user edit: audit_stamp would refuse (no acting
    # user) and audit_log would record a change nobody made (0012).
    op.execute("ALTER TABLE tenant_background DISABLE TRIGGER audit_stamp")
    op.execute("ALTER TABLE tenant_background DISABLE TRIGGER audit_log")
    op.execute("UPDATE tenant_background SET byte_size = octet_length(data)")
    op.execute("ALTER TABLE tenant_background ENABLE TRIGGER audit_stamp")
    op.execute("ALTER TABLE tenant_background ENABLE TRIGGER audit_log")
    op.execute("ALTER TABLE tenant_background FORCE ROW LEVEL SECURITY")
    op.alter_column("tenant_background", "data", nullable=True)
    op.execute("ALTER TABLE tenant_background DROP CONSTRAINT tenant_background_size")
    op.create_check_constraint(
        "tenant_background_size",
        "tenant_background",
        f"byte_size BETWEEN 1 AND {_BG_MAX_BYTES}"
        " AND (data IS NULL OR octet_length(data) = byte_size)",
    )
    op.alter_column("tenant_background", "byte_size", nullable=False)
    op.create_check_constraint(
        "tenant_background_storage",
        "tenant_background",
        "(data IS NOT NULL) <> (storage_key IS NOT NULL)"
        f" AND (storage_key IS NULL OR storage_key ~ '{_KEY_RE}')",
    )
    _background_audit_function()

    # --- student photos (R2 only, no DB bytes) ---------------------------
    op.add_column("students", sa.Column("photo_storage_key", sa.Text, nullable=True))
    op.add_column("students", sa.Column("photo_content_type", sa.Text, nullable=True))
    op.add_column("students", sa.Column("photo_sha256", sa.Text, nullable=True))
    op.add_column("students", sa.Column("photo_byte_size", sa.Integer, nullable=True))
    op.create_check_constraint(
        "students_photo_storage",
        "students",
        "(photo_storage_key IS NULL AND photo_content_type IS NULL"
        " AND photo_sha256 IS NULL AND photo_byte_size IS NULL)"
        " OR (photo_storage_key IS NOT NULL"
        f" AND photo_storage_key ~ '{_KEY_RE}'"
        " AND photo_content_type = 'image/webp'"
        " AND photo_sha256 ~ '^[0-9a-f]{64}$'"
        f" AND photo_byte_size BETWEEN 1 AND {_PHOTO_MAX_BYTES})",
    )
    _audit_trigger("students", _STUDENT_REDACT_AFTER)


def downgrade() -> None:
    conn = op.get_bind()
    # The refusal counts must see every school's rows; under FORCE RLS
    # with no tenant context they would read zero and drop live keys.
    for table in ("online_payment_proofs", "tenant_background", "students"):
        op.execute(f"ALTER TABLE {table} NO FORCE ROW LEVEL SECURITY")
    for table, column in (
        ("online_payment_proofs", "storage_key"),
        ("tenant_background", "storage_key"),
        ("students", "photo_storage_key"),
    ):
        found = conn.execute(
            sa.text(f"SELECT count(*) FROM {table} WHERE {column} IS NOT NULL")  # noqa: S608
        ).scalar_one()
        if found:
            raise RuntimeError(
                f"0076 downgrade refused: {found} {table} rows point at R2; "
                "move their bytes back into the DB first"
            )

    _audit_trigger("students", _STUDENT_REDACT_BEFORE)
    op.drop_constraint("students_photo_storage", "students")
    for column in ("photo_byte_size", "photo_sha256", "photo_content_type", "photo_storage_key"):
        op.drop_column("students", column)

    op.drop_constraint("tenant_background_storage", "tenant_background")
    op.execute("ALTER TABLE tenant_background DROP CONSTRAINT tenant_background_size")
    op.create_check_constraint(
        "tenant_background_size",
        "tenant_background",
        f"octet_length(data) BETWEEN 1 AND {_BG_MAX_BYTES}",
    )
    op.alter_column("tenant_background", "data", nullable=False)
    op.drop_column("tenant_background", "byte_size")
    op.drop_column("tenant_background", "storage_key")
    # The audit function reads byte_size/storage_key; restore the 0057 form.
    op.execute(
        """
        CREATE OR REPLACE FUNCTION tenant_background_audit() RETURNS trigger
        LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
        DECLARE
          meta_old jsonb := CASE WHEN TG_OP IN ('UPDATE', 'DELETE') THEN jsonb_build_object(
            'content_type', OLD.content_type, 'bytes', octet_length(OLD.data),
            'sha256', OLD.sha256, 'width', OLD.width, 'height', OLD.height) END;
          meta_new jsonb := CASE WHEN TG_OP IN ('INSERT', 'UPDATE') THEN jsonb_build_object(
            'content_type', NEW.content_type, 'bytes', octet_length(NEW.data),
            'sha256', NEW.sha256, 'width', NEW.width, 'height', NEW.height) END;
          tid uuid := coalesce(NEW.tenant_id, OLD.tenant_id);
        BEGIN
          INSERT INTO public.audit_log
            (tenant_id, actor_user_id, action, table_name, row_id, before, after, ip, reason)
          VALUES (
            tid,
            nullif(current_setting('app.user_id', true), '')::uuid,
            TG_OP, TG_TABLE_NAME, tid::text, meta_old, meta_new,
            nullif(current_setting('app.client_ip', true), '')::inet,
            nullif(current_setting('app.reason', true), '')
          );
          RETURN NULL;
        END
        $$
        """
    )

    _audit_trigger("online_payment_proofs", "data")
    op.drop_constraint("online_payment_proofs_storage", "online_payment_proofs")
    op.execute("ALTER TABLE online_payment_proofs DROP CONSTRAINT online_payment_proofs_size")
    op.create_check_constraint(
        "online_payment_proofs_size",
        "online_payment_proofs",
        f"byte_size > 0 AND byte_size <= {_PROOF_MAX_BYTES} AND octet_length(data) = byte_size",
    )
    op.alter_column("online_payment_proofs", "data", nullable=False)
    op.drop_column("online_payment_proofs", "storage_key")
    for table in ("online_payment_proofs", "tenant_background", "students"):
        op.execute(f"ALTER TABLE {table} FORCE ROW LEVEL SECURITY")
