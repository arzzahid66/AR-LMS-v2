"""School domains (Phase 2): platform domain settings + verified custom domains.

Revision ID: 0045
Revises: 0044
Create Date: 2026-12-28

Owner decision 2026-12-28: the Super Admin manages ALL domain/deployment
settings dynamically (no redeploy to change them): a platform base domain
(e.g. fslms.com) whose pattern gives every school its subdomain
(fatimaschool.fslms.com, created automatically on school creation), plus an
optional per-school custom domain (fatimaschool.com / portal.fatimaschool.com)
that only routes after DNS TXT ownership verification AND explicit activation.
Actual DNS records / Vercel domain attach / SSL issuance stay owner steps when
a domain is bought (docs/domains-runbook.md); nothing here needs a bought
domain, and the current Vercel hosts + ?school= links keep working unchanged.

Design notes:

- `tenant_domains` already exists (0002) and already routes every school, so
  this migration EXTENDS it instead of replacing it. Existing rows become
  kind='platform_subdomain', status='active': every host that resolves today
  keeps resolving. `host` stays globally unique, so one hostname can never
  belong to two schools (duplicate/hijack claims are impossible at the DB).
- `platform_settings` is a platform-managed singleton (plans/super_admins
  precedent: no tenant_id, no fss_app grant at all). It holds display/routing
  settings only: NO secret columns ever (tokens, API keys and passwords stay
  in deployment env). RLS is enabled+forced with only the owner_resolve
  SELECT policy so the SECURITY DEFINER resolver can read the base domain;
  fss_platform (BYPASSRLS) manages it through its explicit grants.
- Verification tokens are stored as a sha256 hash only and shown once by the
  API. The tenant_domains audit trigger is replaced with a redacting one so
  the hash never lands in audit_log before/after JSON either.
- resolve_tenant(host): an exact tenant_domains row decides first (active
  routes; pending/verified/disabled does NOT, and blocks the fallback below,
  so disabling a subdomain really disables it). With no exact row, the
  platform pattern (e.g. {slug}.{base}) resolves by slug, which is what makes
  a base-domain change take effect for existing schools at once. Anything
  else resolves exactly as before (no row = school not found). Suspended
  schools still return their status; the API refuses them as before.
- Downgrade deletes non-active domain rows before dropping the new columns:
  without `status` a pending/disabled host would suddenly start routing,
  which is the one thing a downgrade must never do silently.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import add_audit_triggers, audit_columns

revision: str = "0045"
down_revision: str | None = "0044"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

PLATFORM_ROLE = "fss_platform"
APP_ROLE = "fss_app"
_SYSTEM_ACTOR = "00000000-0000-0000-0000-000000000000"

_HOST_REGEX = r"^[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?(\.[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)*$"
# {slug} is one whole label, {base} is the final label, other labels are plain
# DNS labels; exactly one {slug} (the length trick counts occurrences).
_PATTERN_REGEX = r"^(\{slug\}|[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?)"
_PATTERN_REGEX += r"(\.(\{slug\}|[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?))*\.\{base\}$"

_RESOLVE_NEW = """
CREATE OR REPLACE FUNCTION resolve_tenant(p_host text)
RETURNS TABLE (tenant_id uuid, status text)
LANGUAGE plpgsql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  h text := lower(rtrim(coalesce(p_host, ''), '.'));
  exact record;
  cfg record;
  labels text[];
  pat text[];
  base_labels text[];
  slug_label text;
  i int;
BEGIN
  IF h = '' OR length(h) > 253 THEN
    RETURN;
  END IF;
  -- 1. An exact domain row decides: only 'active' routes. A pending /
  --    verified / disabled row blocks the pattern fallback on purpose.
  SELECT d.tenant_id AS tid, d.status AS domain_status, t.status AS tenant_status
    INTO exact
    FROM public.tenant_domains d JOIN public.tenants t ON t.id = d.tenant_id
    WHERE d.host = h;
  IF FOUND THEN
    IF exact.domain_status = 'active' THEN
      RETURN QUERY SELECT exact.tid, exact.tenant_status;
    END IF;
    RETURN;
  END IF;
  -- 2. Platform pattern fallback: {slug}.<base domain> routes by slug, so a
  --    base-domain change applies to existing schools without new rows.
  SELECT s.base_domain, s.subdomain_pattern INTO cfg
    FROM public.platform_settings s WHERE s.id = 1;
  IF cfg.base_domain IS NULL THEN
    RETURN;
  END IF;
  labels := string_to_array(h, '.');
  pat := string_to_array(cfg.subdomain_pattern, '.');
  base_labels := string_to_array(cfg.base_domain, '.');
  IF array_length(labels, 1) <> array_length(pat, 1) - 1 + array_length(base_labels, 1) THEN
    RETURN;
  END IF;
  IF labels[array_length(labels, 1) - array_length(base_labels, 1) + 1:] <> base_labels THEN
    RETURN;
  END IF;
  FOR i IN 1 .. array_length(pat, 1) - 1 LOOP
    IF pat[i] = '{slug}' THEN
      slug_label := labels[i];
    ELSIF pat[i] <> labels[i] THEN
      RETURN;
    END IF;
  END LOOP;
  -- Reserved labels never route to a school, even if such a slug existed.
  IF slug_label IS NULL OR slug_label IN (
    'admin', 'api', 'www', 'platform', 'app', 'mail', 'static', 'assets',
    'cdn', 'login', 'auth', 'support', 'help', 'billing', 'status', 'docs',
    'blog', 'dev', 'staging', 'test', 'internal', 'system', 'root',
    'postmaster', 'abuse', 'webmaster', 'ns1', 'ns2', 'smtp', 'pop', 'imap',
    'ftp', 'ssh', 'vpn', 'portal'
  ) THEN
    RETURN;
  END IF;
  RETURN QUERY SELECT t.id, t.status FROM public.tenants t WHERE t.slug = slug_label;
END
$$
"""

_RESOLVE_OLD = """
CREATE OR REPLACE FUNCTION resolve_tenant(p_host text)
RETURNS TABLE (tenant_id uuid, status text)
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog AS $$
  SELECT t.id, t.status
  FROM public.tenant_domains d JOIN public.tenants t ON t.id = d.tenant_id
  WHERE d.host = lower(p_host)
$$
"""

_DOMAIN_AUDIT_FN = """
CREATE FUNCTION tenant_domain_audit() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog AS $$
DECLARE
  old_row jsonb := CASE WHEN TG_OP IN ('UPDATE', 'DELETE')
    THEN to_jsonb(OLD) - 'verification_token_hash' END;
  new_row jsonb := CASE WHEN TG_OP IN ('INSERT', 'UPDATE')
    THEN to_jsonb(NEW) - 'verification_token_hash' END;
  r jsonb := coalesce(new_row, old_row);
BEGIN
  INSERT INTO public.audit_log
    (tenant_id, actor_user_id, action, table_name, row_id, before, after, ip, reason)
  VALUES (
    (r ->> 'tenant_id')::uuid,
    nullif(current_setting('app.user_id', true), '')::uuid,
    TG_OP, TG_TABLE_NAME, r ->> 'id', old_row, new_row,
    nullif(current_setting('app.client_ip', true), '')::inet,
    nullif(current_setting('app.reason', true), '')
  );
  RETURN NULL;
END
$$
"""


def upgrade() -> None:
    # ---- platform_settings: singleton, display/routing only, no secrets. ----
    op.create_table(
        "platform_settings",
        sa.Column("id", sa.Integer, server_default="1", nullable=False),
        sa.Column("base_domain", sa.Text, nullable=True),
        sa.Column(
            "subdomain_pattern",
            sa.Text,
            server_default="{slug}.{base}",
            nullable=False,
        ),
        sa.Column(
            "custom_domains_enabled",
            sa.Boolean,
            server_default=sa.false(),
            nullable=False,
        ),
        # Deployment display fields: labels/hostnames the Super Admin records
        # so the console can show guidance + generate DNS instructions. They
        # are never credentials and changing them changes no routing by
        # itself (routing is tenant_domains + base_domain above).
        sa.Column("hosting_provider", sa.Text, nullable=True),
        sa.Column("web_host", sa.Text, nullable=True),
        sa.Column("api_host", sa.Text, nullable=True),
        sa.Column("admin_host", sa.Text, nullable=True),
        sa.Column(
            "deployment_status",
            sa.Text,
            server_default="not_configured",
            nullable=False,
        ),
        sa.Column("ssl_status", sa.Text, server_default="not_configured", nullable=False),
        sa.Column("deployment_notes", sa.Text, nullable=True),
        sa.Column("ssl_notes", sa.Text, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("id"),
        sa.CheckConstraint("id = 1", name="platform_settings_singleton"),
        sa.CheckConstraint(
            f"base_domain IS NULL OR (base_domain = lower(base_domain)"
            f" AND length(base_domain) <= 253 AND base_domain ~ '{_HOST_REGEX}')",
            name="platform_settings_base_domain_format",
        ),
        sa.CheckConstraint(
            f"subdomain_pattern ~ '{_PATTERN_REGEX}'"
            " AND (length(subdomain_pattern)"
            "      - length(replace(subdomain_pattern, '{slug}', ''))) = 6",
            name="platform_settings_pattern_format",
        ),
        sa.CheckConstraint(
            "deployment_status IN ('not_configured', 'dns_pending',"
            " 'hosting_pending', 'ssl_pending', 'live', 'attention')",
            name="platform_settings_deployment_status",
        ),
        sa.CheckConstraint(
            "ssl_status IN ('not_configured', 'pending', 'active', 'attention')",
            name="platform_settings_ssl_status",
        ),
    )
    # Seed the singleton before the audit trigger exists (no acting user in a
    # migration); the API only ever UPDATEs this row.
    op.execute(
        "INSERT INTO platform_settings (id, created_at, created_by, updated_at, updated_by)"  # noqa: S608
        f" VALUES (1, now(), '{_SYSTEM_ACTOR}', now(), '{_SYSTEM_ACTOR}')"
    )
    op.execute("ALTER TABLE platform_settings ENABLE ROW LEVEL SECURITY")
    op.execute("ALTER TABLE platform_settings FORCE ROW LEVEL SECURITY")
    op.execute(
        "CREATE POLICY owner_resolve ON platform_settings FOR SELECT TO fss_owner USING (true)"
    )
    add_audit_triggers("platform_settings", log=False)
    op.execute(f"GRANT SELECT, INSERT, UPDATE ON platform_settings TO {PLATFORM_ROLE}")
    # fss_app: deliberately nothing. It resolves hosts via resolve_tenant().

    # ---- tenant_domains: kind/status/verification, existing rows stay live. ----
    op.add_column(
        "tenant_domains",
        sa.Column("kind", sa.Text, server_default="platform_subdomain", nullable=False),
    )
    op.add_column(
        "tenant_domains",
        sa.Column("status", sa.Text, server_default="active", nullable=False),
    )
    op.add_column("tenant_domains", sa.Column("verification_token_hash", sa.Text, nullable=True))
    op.add_column(
        "tenant_domains",
        sa.Column("verification_expires_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column(
        "tenant_domains", sa.Column("verified_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column(
        "tenant_domains", sa.Column("activated_at", sa.DateTime(timezone=True), nullable=True)
    )
    op.add_column(
        "tenant_domains",
        sa.Column("last_checked_at", sa.DateTime(timezone=True), nullable=True),
    )
    op.add_column("tenant_domains", sa.Column("verification_error", sa.Text, nullable=True))
    # Existing hosts have been routing since creation: stamp when they went live.
    op.execute("UPDATE tenant_domains SET activated_at = created_at")
    op.create_check_constraint(
        "tenant_domains_kind", "tenant_domains", "kind IN ('platform_subdomain', 'custom')"
    )
    op.create_check_constraint(
        "tenant_domains_status",
        "tenant_domains",
        "status IN ('pending', 'verified', 'active', 'disabled')",
    )
    op.create_check_constraint(
        "tenant_domains_host_format",
        "tenant_domains",
        f"length(host) <= 253 AND host ~ '{_HOST_REGEX}'",
    )
    op.create_check_constraint(
        "tenant_domains_token_hash",
        "tenant_domains",
        "verification_token_hash IS NULL OR verification_token_hash ~ '^[0-9a-f]{64}$'",
    )
    # A custom domain may only be verified/active with proof on record; a
    # pending one must hold a live verification token; platform subdomains
    # never carry a token (we control the base domain's DNS).
    op.create_check_constraint(
        "tenant_domains_custom_proof",
        "tenant_domains",
        "(kind = 'platform_subdomain' AND verification_token_hash IS NULL"
        " AND status IN ('active', 'disabled'))"
        " OR (kind = 'custom' AND status = 'pending'"
        "     AND verification_token_hash IS NOT NULL)"
        " OR (kind = 'custom' AND status IN ('verified', 'active')"
        "     AND verified_at IS NOT NULL)"
        " OR (kind = 'custom' AND status = 'disabled')",
    )
    op.create_check_constraint(
        "tenant_domains_primary_active",
        "tenant_domains",
        "NOT is_primary OR status = 'active'",
    )
    # One primary host per school. Dedupe first (keep the oldest primary) so
    # the index can never fail on historical data.
    op.execute(f"SELECT set_config('app.user_id', '{_SYSTEM_ACTOR}', true)")
    op.execute(
        """
        UPDATE tenant_domains d SET is_primary = false
        WHERE d.is_primary AND EXISTS (
          SELECT 1 FROM tenant_domains o
          WHERE o.tenant_id = d.tenant_id AND o.is_primary
            AND (o.created_at, o.id) < (d.created_at, d.id)
        )
        """
    )
    op.create_index(
        "tenant_domains_one_primary",
        "tenant_domains",
        ["tenant_id"],
        unique=True,
        postgresql_where="is_primary",
    )
    op.create_index("tenant_domains_tenant_status", "tenant_domains", ["tenant_id", "status"])

    # Redacting audit trigger (token hash never reaches audit_log).
    op.execute("DROP TRIGGER audit_log ON tenant_domains")
    op.execute(_DOMAIN_AUDIT_FN)
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON tenant_domains"
        " FOR EACH ROW EXECUTE FUNCTION tenant_domain_audit()"
    )

    # The platform service now manages domains end to end (add/verify/activate/
    # disable/remove). fss_app still gets nothing on the table itself.
    op.execute(f"GRANT UPDATE, DELETE ON tenant_domains TO {PLATFORM_ROLE}")

    op.execute(_RESOLVE_NEW)
    op.execute(f"GRANT EXECUTE ON FUNCTION resolve_tenant(text) TO {APP_ROLE}")


def downgrade() -> None:
    op.execute(_RESOLVE_OLD)
    op.execute(f"GRANT EXECUTE ON FUNCTION resolve_tenant(text) TO {APP_ROLE}")
    op.execute(f"REVOKE UPDATE, DELETE ON tenant_domains FROM {PLATFORM_ROLE}")
    op.execute("DROP TRIGGER audit_log ON tenant_domains")
    op.execute("DROP FUNCTION tenant_domain_audit()")
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON tenant_domains"
        " FOR EACH ROW EXECUTE FUNCTION audit_log_row('tenant_id')"
    )
    # Non-active hosts must not start routing once `status` is gone. The audit
    # trigger needs an acting user + the school's tenant context per row, so
    # delete school by school.
    op.execute(
        f"""
        DO $$
        DECLARE t uuid;
        BEGIN
          PERFORM set_config('app.user_id', '{_SYSTEM_ACTOR}', true);
          FOR t IN SELECT DISTINCT tenant_id FROM tenant_domains WHERE status <> 'active' LOOP
            PERFORM set_config('app.tenant_id', t::text, true);
            DELETE FROM tenant_domains WHERE tenant_id = t AND status <> 'active';
          END LOOP;
        END $$
        """  # noqa: S608 (constant actor uuid)
    )
    op.drop_index("tenant_domains_tenant_status", table_name="tenant_domains")
    op.drop_index("tenant_domains_one_primary", table_name="tenant_domains")
    for name in (
        "tenant_domains_primary_active",
        "tenant_domains_custom_proof",
        "tenant_domains_token_hash",
        "tenant_domains_host_format",
        "tenant_domains_status",
        "tenant_domains_kind",
    ):
        op.drop_constraint(name, "tenant_domains", type_="check")
    for column in (
        "verification_error",
        "last_checked_at",
        "activated_at",
        "verified_at",
        "verification_expires_at",
        "verification_token_hash",
        "status",
        "kind",
    ):
        op.drop_column("tenant_domains", column)
    op.execute(f"REVOKE SELECT, INSERT, UPDATE ON platform_settings FROM {PLATFORM_ROLE}")
    op.drop_table("platform_settings")
