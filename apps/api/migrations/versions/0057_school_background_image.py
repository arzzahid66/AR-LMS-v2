"""School background photo + login/app toggles (owner decision 2026-12-29).

Additive only. One optimised photo per school in tenant_background (RLS,
metadata-only audit like tenant_logo 0038); tenant_branding gains
background_on_login / background_on_app (both default false = neutral page).
School settings may update only these toggle columns of its own row.

Revision ID: 0057
Revises: 0056
Create Date: 2026-12-29
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, enable_rls, grant_app

revision: str = "0057"
down_revision: str | None = "0056"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_MAX_BYTES = 1536 * 1024


def upgrade() -> None:
    op.add_column(
        "tenant_branding",
        sa.Column("background_on_login", sa.Boolean, server_default=sa.false(), nullable=False),
    )
    op.add_column(
        "tenant_branding",
        sa.Column("background_on_app", sa.Boolean, server_default=sa.false(), nullable=False),
    )
    op.execute(
        "GRANT UPDATE (background_on_login, background_on_app) ON tenant_branding TO fss_app"
    )
    op.create_table(
        "tenant_background",
        sa.Column("tenant_id", sa.Uuid, nullable=False),
        sa.Column("content_type", sa.Text, nullable=False),
        sa.Column("data", sa.LargeBinary, nullable=False),
        sa.Column("width", sa.Integer, nullable=False),
        sa.Column("height", sa.Integer, nullable=False),
        sa.Column("sha256", sa.Text, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.CheckConstraint(
            "content_type IN ('image/webp', 'image/jpeg', 'image/png')",
            name="tenant_background_content_type",
        ),
        sa.CheckConstraint(
            f"octet_length(data) BETWEEN 1 AND {_MAX_BYTES}", name="tenant_background_size"
        ),
        sa.CheckConstraint("sha256 ~ '^[0-9a-f]{64}$'", name="tenant_background_sha256"),
        sa.CheckConstraint(
            "width BETWEEN 1 AND 1920 AND height BETWEEN 1 AND 6000",
            name="tenant_background_dimensions",
        ),
    )
    enable_rls("tenant_background")
    op.execute(
        "CREATE TRIGGER audit_stamp BEFORE INSERT OR UPDATE OR DELETE ON tenant_background"
        " FOR EACH ROW EXECUTE FUNCTION audit_stamp()"
    )
    op.execute(
        """
        CREATE FUNCTION tenant_background_audit() RETURNS trigger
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
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON tenant_background"
        " FOR EACH ROW EXECUTE FUNCTION tenant_background_audit()"
    )
    grant_app("tenant_background", "SELECT", "INSERT", "UPDATE", "DELETE")


def downgrade() -> None:
    op.drop_table("tenant_background")
    op.execute("DROP FUNCTION tenant_background_audit()")
    op.execute(
        "REVOKE UPDATE (background_on_login, background_on_app) ON tenant_branding FROM fss_app"
    )
    op.drop_column("tenant_branding", "background_on_app")
    op.drop_column("tenant_branding", "background_on_login")
