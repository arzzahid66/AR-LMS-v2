"""School logo upload: tenant_logo (optimised bytes until object storage, R5.5).

Additive only. One row per school: the processed logo (PNG/JPG/WebP/SVG,
<=512 KB, raster <=512px) with its content type, dimensions and sha256 (the
cache-busting version in the logo URL). No object storage exists yet, so the
bytes live here (owner decision 2026-12-27) behind the same RLS + grants as
every school table; moving to S3 later changes only where bytes are read.

Audit: the standard stamp trigger, plus a metadata-only audit_log trigger —
the generic audit_log_row() would copy the whole bytea into audit_log on
every change. fss_platform gets the same four privileges for the Super Admin
per-school branding card (it bypasses RLS, so its queries filter tenant_id).

Revision ID: 0038
Revises: 0037
Create Date: 2026-12-27
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, enable_rls, grant_app

revision: str = "0038"
down_revision: str | None = "0037"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_MAX_BYTES = 512 * 1024


def upgrade() -> None:
    op.create_table(
        "tenant_logo",
        sa.Column("tenant_id", sa.Uuid, nullable=False),
        sa.Column("content_type", sa.Text, nullable=False),
        sa.Column("data", sa.LargeBinary, nullable=False),
        sa.Column("width", sa.Integer, nullable=True),
        sa.Column("height", sa.Integer, nullable=True),
        sa.Column("sha256", sa.Text, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.CheckConstraint(
            "content_type IN ('image/png', 'image/jpeg', 'image/webp', 'image/svg+xml')",
            name="tenant_logo_content_type",
        ),
        sa.CheckConstraint(
            f"octet_length(data) BETWEEN 1 AND {_MAX_BYTES}", name="tenant_logo_size"
        ),
        sa.CheckConstraint("sha256 ~ '^[0-9a-f]{64}$'", name="tenant_logo_sha256"),
        sa.CheckConstraint(
            "(width IS NULL OR width BETWEEN 1 AND 4096)"
            " AND (height IS NULL OR height BETWEEN 1 AND 4096)",
            name="tenant_logo_dimensions",
        ),
    )
    enable_rls("tenant_logo")
    op.execute(
        "CREATE TRIGGER audit_stamp BEFORE INSERT OR UPDATE OR DELETE ON tenant_logo"
        " FOR EACH ROW EXECUTE FUNCTION audit_stamp()"
    )
    # Metadata-only history (R3.2): type/size/hash/dimensions, never the bytes.
    op.execute(
        """
        CREATE FUNCTION tenant_logo_audit() RETURNS trigger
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
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON tenant_logo"
        " FOR EACH ROW EXECUTE FUNCTION tenant_logo_audit()"
    )
    grant_app("tenant_logo", "SELECT", "INSERT", "UPDATE", "DELETE")
    op.execute("GRANT SELECT, INSERT, UPDATE, DELETE ON tenant_logo TO fss_platform")


def downgrade() -> None:
    op.execute("REVOKE SELECT, INSERT, UPDATE, DELETE ON tenant_logo FROM fss_platform")
    op.drop_table("tenant_logo")
    op.execute("DROP FUNCTION tenant_logo_audit()")
