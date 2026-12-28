# School domains runbook

Owner decision 2026-12-28: all domain/deployment settings are managed
dynamically from the Super Admin console (Domain settings + each school's
Domains section). This runbook covers the parts only the owner can do:
buying a domain, DNS records, hosting attach and SSL. Nothing here is needed
until a domain is bought — the current Vercel hosts
(`ar-lms-web.vercel.app` with `?school=<slug>`, `ar-lms-admin.vercel.app` as
`PLATFORM_HOST`) keep working whatever is set in Domain settings.

## Concepts

- **Platform base domain** (e.g. `fslms.com`): every school automatically
  gets a subdomain from the pattern (default `{slug}.{base}`, so
  `fatimaschool.fslms.com`) when the school is created. Setting the base
  domain in Domain settings also backfills subdomains for existing schools.
  Old hosts are never removed by a settings change, so existing links keep
  working. A school whose domains are all disabled (taken offline) gets the
  new subdomain row **disabled** — changing the base never brings it back
  online; re-enable a domain explicitly when it should serve again.
- **Custom domain** (e.g. `fatimaschool.com` or `portal.fatimaschool.com`):
  optional per school, switched on in Domain settings
  (`custom_domains_enabled`, off by default). A custom domain only serves the
  school after two steps: DNS TXT ownership verification, then explicit
  activation by the Super Admin. Pending/verified/disabled domains never
  route. Entering a custom address on the New school form follows the same
  rule (and needs the switch on): the school is created on its platform
  subdomain and the custom address is recorded **pending** — open the
  school's Domains section, regenerate the token to get the TXT record,
  then verify + activate as below. It is never live on creation.
- **Primary domain**: the host shown/linked for the school. Only an active
  domain can be primary; deactivating/removing the primary promotes another
  active domain automatically.
- **Slug is permanent**: there is no slug rename. A school's subdomain comes
  from its slug, so choose slugs carefully at creation. (If a rename is ever
  built, it must create the new subdomain row and keep the old host active.)

## 1. Buy the platform domain and set it up (owner, once)

1. Buy the domain (e.g. `fslms.com`) at any registrar.
2. In the Super Admin console → Domain settings, set:
   - Base domain: `fslms.com`
   - Subdomain pattern: `{slug}.{base}` (default)
   - Hosting provider / web host / API host / admin host: the current
     deployment hostnames (display + DNS guidance only, no secrets — never
     paste tokens or passwords into Domain settings).
   - Deployment/SSL status as you progress below.
   Saving backfills `slug.fslms.com` rows for existing schools.
3. DNS at the registrar (wildcard, so every school subdomain works without a
   record per school):
   - `*.fslms.com` → CNAME to the web hosting target your provider shows
     (for Vercel, the target shown when you add the wildcard domain).
   - `fslms.com` (apex) → ALIAS/ANAME to the same target if your DNS
     provider supports it, otherwise the A records the hosting provider
     shows. Do not copy IP addresses from old docs — use the values in the
     provider dashboard at the time.
   - `admin.fslms.com` (optional, for the Super Admin console) → CNAME to
     the admin/web hosting target. `admin`, `www`, `api`, `portal` and the
     other reserved labels can never be school slugs/subdomains.
4. Hosting attach + SSL (Vercel example): in the web project → Settings →
   Domains, add `*.fslms.com` and `fslms.com`. Vercel verifies DNS and
   issues the wildcard SSL certificate automatically once DNS resolves.
   Wait until the dashboard shows both as valid before announcing links.
   The API project needs no school domains: the web server forwards the
   school host to the API (`X-Internal-Tenant-Host`, shared secret). The
   secret is required for school-domain/custom-host picking: without
   `INTERNAL_TENANT_SECRET` on the web deployment those hosts fail closed
   (school-not-found) rather than resolving the API's own Host.
5. Env sync (deployment, once): set `SCHOOL_BASE_DOMAIN=fslms.com` on both
   the web and platform-API deployments, and `PLATFORM_HOST` to the console
   host (e.g. `admin.fslms.com`) on the web deployment, then redeploy.
   Domain settings win over env for new schools, but the web's `?school=`
   forwarding derives `<slug>.<SCHOOL_BASE_DOMAIN>`, so the two must match.
   The settings screen shows the env values next to the saved ones.
   Web host picking: on a school domain (platform subdomain or active custom
   domain) the web forwards the exact visited hostname to the API with
   `INTERNAL_TENANT_SECRET`; only an exact active domain (or the platform
   pattern) routes, everything else is school-not-found, and `?school=` there
   cannot switch schools. Shared hosts (the current `*.vercel.app` web host,
   localhost, and the other shared-hosting suffixes the API refuses as
   custom domains, e.g. `*.amazonaws.com` / `*.azurewebsites.net`) keep the
   `?school=<slug>` picker. If another shared host must
   keep the picker (for example the apex `fslms.com` or `app.fslms.com` on an
   own deployment), list it in `SCHOOL_WEB_HOSTS` (comma-separated) on the
   web deployment; unlisted hosts are treated as school domains.
6. Test: open `https://<a-school-slug>.fslms.com`, sign in, and confirm the
   old `?school=<slug>` link still works.

Changing the base domain later: save the new base in Domain settings (new
subdomain rows are backfilled — disabled for schools with no active domain —
and the pattern fallback routes immediately for schools that are online),
repeat the DNS/hosting/env steps for the new domain, and only disable old
subdomain rows once schools have moved. A disabled subdomain row blocks
routing even though the pattern would match.

## 2. Give a school its own custom domain (per school)

Prerequisite: custom domains switched on in Domain settings.

1. Super Admin → school → Domains → Add custom domain:
   `portal.fatimaschool.com` (subdomain, recommended) or `fatimaschool.com`
   (apex). Hostnames under the platform base domain (saved settings **or**
   deployment env `SCHOOL_BASE_DOMAIN`), reserved/platform/deployment
   hosts, shared-hosting suffixes and their apexes (`*.vercel.app`,
   `vercel.app`, `github.io`, …) and public suffixes (`edu.pk`, `co.uk`, …)
   are refused — the same checks on the New school form; a hostname already
   used by any school is refused (409).
2. The console shows the DNS records to create **once** (the verification
   token is never shown again; regenerate it if lost — the old one stops
   working immediately, and tokens expire after 7 days):
   - TXT `_fss-verify.portal.fatimaschool.com` = `fss-verify=<token>`
     (ownership proof; the school adds this at its DNS provider).
   - Routing: CNAME `portal.fatimaschool.com` → platform web host, or for
     an apex domain ALIAS/ANAME `@` → web host (or the hosting provider's
     A records if ALIAS is unavailable; a CNAME cannot sit at the apex).
3. After DNS propagates, press **Verify** in the console. The platform
   checks the TXT record against the stored token hash. Wrong/missing TXT
   leaves the domain pending and unrouted. Status becomes `verified`.
4. Attach the domain in the hosting provider (Vercel: web project →
   Settings → Domains → add `portal.fatimaschool.com`) and wait for SSL to
   show valid. The school must not be sent the link before this.
5. Press **Activate** in the console. Only now does the domain serve the
   school. Optionally make it the **primary** domain.
6. Test the custom domain end to end (login, branding, PWA install), then
   tell the school. The platform subdomain and `?school=` link keep working
   as fallbacks.

Deactivate stops routing immediately (data kept; a verified custom domain
can be re-activated without re-verifying, or regenerated to force a fresh
TXT proof). Remove deletes a custom domain entirely. Platform subdomains
are disabled, never removed, so the pattern fallback cannot resurrect them.

## 3. Safety rules baked in

- One hostname → one school, globally unique in the database. Claiming a
  hostname proves nothing: no routing until TXT verification + activation.
- Verification tokens: shown once, stored only as a sha256 hash, 7-day
  expiry, regeneration invalidates the old token, hash redacted from audit
  logs. Verification lookups go only to the system DNS resolver.
- Domain settings hold no secrets (no token/password columns exist).
  Deployment secrets stay in hosting env (`INTERNAL_TENANT_SECRET`,
  `PLATFORM_HOST`, `SCHOOL_BASE_DOMAIN`, database/JWT secrets).
- Every settings/domain change is in the platform audit log; domain rows
  also write the school's audit log.
- Suspended schools stay suspended on every host, custom domains included.

## 4. Troubleshooting

- **Verify says txt_not_found / txt_mismatch**: DNS has not propagated yet,
  or the TXT record is at the wrong name (it must be `_fss-verify.<host>`,
  value exactly `fss-verify=<token>`). Check with
  `dig TXT _fss-verify.portal.fatimaschool.com`, wait, verify again.
- **Domain verified/active but browser shows a hosting error**: the domain
  is not attached in the hosting provider yet, or SSL is still issuing.
  Activation in the console does not attach anything at the provider.
- **Subdomain resolves to "school not found"**: base domain not saved in
  Domain settings, slug typo, or that subdomain row was disabled (a disabled
  row blocks the pattern fallback on purpose).
- **`?school=` link broke after a base-domain change**: `SCHOOL_BASE_DOMAIN`
  env on the web deployment no longer matches Domain settings. Sync them
  and redeploy the web app.
