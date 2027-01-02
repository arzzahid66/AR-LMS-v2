"""School code (FSS01, FSS02, ...): a short public code per school.

Revision ID: 0075
Revises: 0074
Create Date: 2027-01-02

Owner decision 2027-01-02: every school gets a short code people can type
(Fatima School & College, slug `test-school`, is FSS01; the next schools are
FSS02, FSS03, ...). Typing the code in any case (`FSS01`, `fss01`) or opening
`?school=FSS01` must reach that school's login, and the old `?school=<slug>`
link must keep working. The slug itself does not change.

Design notes:

- `tenants.school_code` is NOT NULL, globally unique and format-checked
  (`^FSS[0-9]{2,}$`: FSS100 follows FSS99). It is a platform-level identifier
  like `slug`, not school data, so the global unique key is deliberate (the
  isolation leak test only forbids global uniques on tenant_id tables).
- A sequence + column default assign the next code to every new tenant row,
  whoever inserts it (Super Admin onboarding as fss_platform, the dev seed
  and test fixtures as fss_owner). fss_platform gets USAGE on the sequence
  (nextval for the default); fss_app gets nothing, it never creates schools.
  Numbers are never reused: a rolled-back creation burns its number, which
  is fine for a public code.
- Backfill: `test-school` (Fatima) is FSS01 even though it was not created
  first; every other existing school takes the next numbers in
  (created_at, id) order. On a fresh database the sequence still starts at
  1, so the first school created is FSS01.
- Routing: `?school=FSS01` reaches the API as host `fss01.<base domain>`
  (the web forwards `<typed code>.<SCHOOL_BASE_DOMAIN>`, exactly as it does
  for a slug), so two things make it resolve, mirroring the slug paths:
  1. an alias `tenant_domains` row `fss01.<suffix>` (active, non-primary,
     platform_subdomain), where <suffix> comes from the school's existing
     active platform host (primary preferred) — but only a host that really
     starts `<slug>.` (a fixed-label pattern host such as
     `portal.<slug>.<base>` must not mint `fss01.<slug>.<base>`; those
     schools route by the pattern fallback below) — this routes on today's
     deployment, where the base domain comes from env, not settings;
  2. the resolve_tenant pattern fallback now matches the label against the
     slug OR lower(school_code), so a settings base-domain change keeps
     code links working too. An exact domain row still decides first
     (a disabled alias really disables it), and a slug match wins over a
     code match so a pre-existing `fssNN` slug keeps its old link; school
     creation refuses new `fssNN` slugs so the two namespaces stay apart.
  Schools with no active platform host (custom domain only, or no domain
  yet) get no alias row; their code still resolves wherever the platform
  pattern does, and onboarding inserts the alias for new schools.
- The backfill writes go through the normal audit triggers, school by
  school with the system actor, like the 0045 downgrade: the code
  assignment and alias rows land in each school's audit_log.
- Downgrade restores the 0045 resolver, deletes the alias rows while the
  column still exists to identify them, then drops column + sequence. An
  alias that was made primary is demoted and another active domain promoted
  first, so a school never loses its primary to the downgrade. Alias
  identification is pattern-aware (code in the slug position: first label,
  second label under a fixed prefix such as `portal.fss01.<base>`, or the
  configured pattern's slug position) and guards the coincidental cases
  that are distinguishable: a school whose slug IS its code keeps its slug
  host (indistinguishable from an alias), and a slug-first host whose base
  happens to start with the code label (`<slug>.fss01.example.com`) is
  kept. Residual, documented: a pre-0075 platform host that already sat
  exactly where an alias would (code in slug position, slug different)
  cannot be told apart from a minted alias and is deleted. Codes are lost
  on downgrade; re-upgrading reassigns from FSS01 by the same rule.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

revision: str = "0075"
down_revision: str | None = "0074"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

PLATFORM_ROLE = "fss_platform"
APP_ROLE = "fss_app"
_SYSTEM_ACTOR = "00000000-0000-0000-0000-000000000000"

# 0045 resolver with the pattern fallback matching slug OR school code.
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
  -- 2. Platform pattern fallback: {slug}.<base domain> routes by slug, and
  --    {code}.<base domain> (fss01.<base>, from ?school=FSS01) routes by
  --    school code, so a base-domain change applies to existing schools
  --    without new rows. A slug match wins over a code match: school
  --    creation refuses fssNN slugs, so only a pre-0075 slug could collide,
  --    and its old link must keep reaching it.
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
  RETURN QUERY
    SELECT t.id, t.status FROM public.tenants t
    WHERE t.slug = slug_label OR lower(t.school_code) = slug_label
    ORDER BY (t.slug = slug_label) DESC
    LIMIT 1;
END
$$
"""

# The 0045 resolver, restored verbatim on downgrade.
_RESOLVE_OLD = """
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

# Fatima (slug test-school) first, then the rest in creation order. The alias
# host reuses the suffix of the school's active platform host (primary first),
# but only a host that starts '<slug>.' — deriving from a fixed-label pattern
# host (portal.<slug>.<base>) would mint fssNN.<slug>.<base>, a host nobody
# forwards to; those schools get no row and route by the pattern fallback.
# ON CONFLICT keeps a host another school already owns (a pre-0075 fssNN slug
# host) instead of failing the migration; that exact row then decides routing
# for the code host (the fallback does not apply), as at school creation.
_BACKFILL = rf"""
DO $$
DECLARE
  r record;
  code text;
BEGIN
  PERFORM set_config('app.user_id', '{_SYSTEM_ACTOR}', true);
  FOR r IN
    SELECT id, slug FROM public.tenants
    ORDER BY (slug = 'test-school') DESC, created_at, id
  LOOP
    PERFORM set_config('app.tenant_id', r.id::text, true);
    -- Pad a single digit only: plain lpad(x, 2, '0') TRUNCATES '100' to '10',
    -- which would collide FSS100 with FSS10.
    code := 'FSS' || regexp_replace(
      nextval('public.school_code_seq')::text, '^([0-9])$', '0\1');
    UPDATE public.tenants SET school_code = code WHERE id = r.id;
    INSERT INTO public.tenant_domains
      (tenant_id, host, is_primary, kind, status, activated_at)
    SELECT r.id,
           lower(code) || substr(d.host, position('.' in d.host)),
           false, 'platform_subdomain', 'active', now()
    FROM public.tenant_domains d
    WHERE d.tenant_id = r.id AND d.status = 'active'
      AND d.kind = 'platform_subdomain'
      AND starts_with(d.host, r.slug || '.')
    ORDER BY d.is_primary DESC, d.created_at, d.id
    LIMIT 1
    ON CONFLICT (host) DO NOTHING;
  END LOOP;
END $$
"""  # noqa: S608 (constant actor uuid)


def upgrade() -> None:
    # Schema-qualified everywhere: the migration must not depend on the
    # search_path it happens to run under, and the column default must bind
    # public.school_code_seq explicitly (regclass), never a same-named
    # sequence another schema/search_path could substitute.
    op.execute("CREATE SEQUENCE public.school_code_seq START WITH 1")
    op.add_column("tenants", sa.Column("school_code", sa.Text, nullable=True))
    op.execute(_BACKFILL)
    op.alter_column("tenants", "school_code", nullable=False)
    op.create_check_constraint(
        "tenants_school_code_format", "tenants", "school_code ~ '^FSS[0-9]{2,}$'"
    )
    op.create_unique_constraint("tenants_school_code_key", "tenants", ["school_code"])
    # New schools get the next code from the default, whoever inserts them.
    # Single-digit padding only (see _BACKFILL): FSS99 is followed by FSS100.
    op.execute(
        "ALTER TABLE public.tenants ALTER COLUMN school_code SET DEFAULT"
        r" ('FSS' || regexp_replace("
        r"nextval('public.school_code_seq'::regclass)::text, '^([0-9])$', '0\1'))"
    )
    # Onboarding inserts tenants as fss_platform and evaluating the default
    # checks USAGE on the sequence for the writing role. fss_app: nothing.
    op.execute(f"GRANT USAGE ON SEQUENCE public.school_code_seq TO {PLATFORM_ROLE}")

    op.execute(_RESOLVE_NEW)
    op.execute(f"GRANT EXECUTE ON FUNCTION resolve_tenant(text) TO {APP_ROLE}")


def downgrade() -> None:
    op.execute(_RESOLVE_OLD)
    op.execute(f"GRANT EXECUTE ON FUNCTION resolve_tenant(text) TO {APP_ROLE}")
    # Remove the code alias hosts while school_code still identifies them;
    # the audit trigger needs the school's tenant context per row. An alias
    # may have been made primary: demote it and promote another active
    # domain BEFORE deleting, so the school keeps exactly one primary.
    # Identification (see module docstring): code in the slug position —
    # first label, second label under a fixed prefix (portal.fss01.<base>),
    # or the configured pattern's slug position with its fixed prefix.
    # Guards: slug = code keeps its slug host (indistinguishable), and a
    # slug-first host is never taken for an alias just because its base
    # starts with the code label (<slug>.fss01.example.com).
    op.execute(
        f"""
        DO $$
        DECLARE
          r record;
          pat text;
          labels text[];
          slug_pos int;
          alias_ids uuid[];
        BEGIN
          PERFORM set_config('app.user_id', '{_SYSTEM_ACTOR}', true);
          SELECT subdomain_pattern INTO pat
            FROM public.platform_settings WHERE id = 1;
          labels := string_to_array(coalesce(pat, '{{slug}}.{{base}}'), '.');
          slug_pos := array_position(labels, '{{slug}}');
          FOR r IN SELECT id, slug, school_code FROM public.tenants LOOP
            IF r.slug = lower(r.school_code) THEN
              CONTINUE;  -- slug host and alias are the same row; keep it
            END IF;
            PERFORM set_config('app.tenant_id', r.id::text, true);
            alias_ids := ARRAY(
              SELECT d.id FROM public.tenant_domains d
              WHERE d.tenant_id = r.id AND d.kind = 'platform_subdomain'
                AND (
                  split_part(d.host, '.', 1) = lower(r.school_code)
                  OR (split_part(d.host, '.', 2) = lower(r.school_code)
                      AND split_part(d.host, '.', 1) <> r.slug)
                  OR (slug_pos > 2
                      AND (string_to_array(d.host, '.'))[slug_pos]
                            = lower(r.school_code)
                      AND (string_to_array(d.host, '.'))[1:slug_pos - 1]
                            = labels[1:slug_pos - 1])
                )
            );
            IF alias_ids IS NULL OR cardinality(alias_ids) = 0 THEN
              CONTINUE;
            END IF;
            UPDATE public.tenant_domains SET is_primary = false
            WHERE id = ANY (alias_ids) AND is_primary;
            UPDATE public.tenant_domains SET is_primary = true
            WHERE id = (
              SELECT id FROM public.tenant_domains
              WHERE tenant_id = r.id AND status = 'active'
                AND NOT (id = ANY (alias_ids))
              ORDER BY (kind = 'platform_subdomain') DESC, created_at, id
              LIMIT 1
            )
            AND NOT EXISTS (
              SELECT 1 FROM public.tenant_domains
              WHERE tenant_id = r.id AND is_primary
            );
            DELETE FROM public.tenant_domains WHERE id = ANY (alias_ids);
          END LOOP;
        END $$
        """  # noqa: S608 (constant actor uuid)
    )
    op.execute("ALTER TABLE public.tenants ALTER COLUMN school_code DROP DEFAULT")
    op.drop_constraint("tenants_school_code_key", "tenants", type_="unique")
    op.drop_constraint("tenants_school_code_format", "tenants", type_="check")
    op.drop_column("tenants", "school_code")
    op.execute("DROP SEQUENCE public.school_code_seq")
