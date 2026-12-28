import { devTenantHeader } from "./dev-tenant-header";

// Picking the school on a server-side API call (deploy slice, docs/deploy-live-testing.md).
//
// Local dev: `X-Tenant: <slug>`, only with FSS_DEV_TENANT_HEADER=1 + FSS_ENV=local (C3).
// Deployed (Vercel -> API on another host): the API cannot see the school's host, because the
// Next.js server calls it server-to-server and Node's fetch cannot set Host. So the web server
// forwards the school host it derived from the slug cookie, authenticated with a shared secret
// that only the web server and the API know (INTERNAL_TENANT_SECRET, >= 32 chars, server-only
// env on both sides). The API trusts X-Internal-Tenant-Host only when the secret matches
// (constant-time compare, app/core/tenancy.py); a browser that sends these headers itself
// gains nothing without the secret. SCHOOL_BASE_DOMAIN must match the platform API's, so
// `<slug>.<base domain>` is the host the school was created with.
// No secret configured: no headers, the API resolves the school from the request Host as
// before (the future own-VPS setup with real school subdomains needs no secret).

const SLUG = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
const BASE_DOMAIN = /^[a-z0-9](?:[a-z0-9-]*[a-z0-9])?(?:\.[a-z0-9](?:[a-z0-9-]*[a-z0-9])?)+$/;
export const MIN_INTERNAL_SECRET_LENGTH = 32;

/**
 * Headers that pick the school on a server-side API call, or null when there is no school to
 * ask for. `{}` means: let the API use the Host header.
 */
export function schoolHeadersFor(
  slug: string | undefined,
  env: Record<string, string | undefined> = process.env,
  clientIp?: string,
): Record<string, string> | null {
  if (devTenantHeader(env)) return slug ? { "X-Tenant": slug } : null;
  const secret = env.INTERNAL_TENANT_SECRET;
  if (!secret) return {};
  if (secret.length < MIN_INTERNAL_SECRET_LENGTH) {
    console.error("INTERNAL_TENANT_SECRET is too short; refusing to send tenant headers");
    return null;
  }
  const baseDomain = (env.SCHOOL_BASE_DOMAIN ?? "").trim().toLowerCase();
  if (!slug || !SLUG.test(slug) || !BASE_DOMAIN.test(baseDomain)) return null;
  return {
    "X-Internal-Tenant-Host": `${slug}.${baseDomain}`,
    "X-Internal-Tenant-Secret": secret,
    // M6: the real visitor address for per-IP rate limits/audit. The API honours
    // it only with this secret; without a secret (own-VPS Host setup) it is not
    // sent at all, and it never reaches the browser (lib/client-ip.ts).
    ...(clientIp ? { "X-Internal-Client-Ip": clientIp } : {}),
  };
}

/**
 * Internal headers for platform (Super Admin) calls: no school host, but the
 * same secret + visitor IP pair, so platform login/TOTP per-IP limits count
 * the visitor, not this web server. {} when no secret/IP is available.
 */
export function platformInternalHeaders(
  env: Record<string, string | undefined> = process.env,
  clientIp?: string,
): Record<string, string> {
  const secret = env.INTERNAL_TENANT_SECRET;
  if (!secret || secret.length < MIN_INTERNAL_SECRET_LENGTH || !clientIp) return {};
  return { "X-Internal-Tenant-Secret": secret, "X-Internal-Client-Ip": clientIp };
}

// ---- custom-host tenant picking (school domains slice) ---------------------------------------
// A school may be visited on its platform subdomain (fatimaschool.fslms.com)
// or its verified custom domain (portal.fatimaschool.com). On such a host the
// HOST picks the school — the exact hostname is forwarded to the API with the
// same shared secret, and the API routes only an exact active domain row (or
// the platform pattern), so pending/verified/disabled/unknown hosts get
// school-not-found and a ?school= link can never switch schools there.
// Shared hosts keep the old behaviour (?school=<slug> cookie picks): local
// dev, IP literals, shared-hosting suffixes that can never be a custom domain
// (the API refuses them, e.g. *.vercel.app — today's ar-lms-web.vercel.app),
// and any host listed in SCHOOL_WEB_HOSTS (comma-separated, e.g. the apex or
// app host on an own deployment). The platform host is handled before this
// (proxy.ts / lib/platform/host.ts) and never picks a school.

export type TenantSelection = { kind: "slug"; slug: string } | { kind: "host"; host: string };

/** "Portal.FatimaSchool.com:443" -> "portal.fatimaschool.com" ("" when unusable). */
export function normalizeRequestHost(hostHeader: string | null | undefined): string {
  const host = (hostHeader ?? "").trim().toLowerCase().replace(/:\d+$/, "").replace(/\.$/, "");
  if (!host || host.length > 253 || /[\s/:@_\\*?#[\]]/.test(host) || host.includes("..")) return "";
  return host;
}

// Mirrors the API's blocked custom-domain suffixes (domains.py): a host under
// one of these can never be a school domain, so it is a shared web host and
// ?school= keeps picking the school there (security S6).
const SHARED_SUFFIXES = [
  ".localhost", ".local", ".internal", ".home", ".lan", ".invalid", ".test", ".example", ".onion",
  ".vercel.app", ".netlify.app", ".github.io", ".herokuapp.com", ".railway.app", ".onrender.com",
  ".fly.dev", ".pages.dev", ".workers.dev", ".amazonaws.com", ".azurewebsites.net",
];

/** True when this host is a shared web host where ?school= picks the school. */
export function isSharedWebHost(
  hostHeader: string | null | undefined,
  env: Record<string, string | undefined> = process.env,
): boolean {
  const host = normalizeRequestHost(hostHeader);
  if (!host) return true; // no usable host: keep the cookie behaviour, never guess a school
  if (host === "localhost" || host.endsWith(".localhost")) return true;
  if (/^\d+\.\d+\.\d+\.\d+$/.test(host) || !host.includes(".")) return true; // IP literal / single label
  if (SHARED_SUFFIXES.some((suffix) => host.endsWith(suffix))) return true;
  const listed = (env.SCHOOL_WEB_HOSTS ?? "")
    .split(",")
    .map((entry) => normalizeRequestHost(entry))
    .filter(Boolean);
  return listed.includes(host);
}

/**
 * Which school this request is for: the exact host on a school domain, else
 * the slug cookie on a shared host. `platformHost` is never a school host.
 */
export function tenantSelectionFor(
  hostHeader: string | null | undefined,
  slug: string,
  env: Record<string, string | undefined> = process.env,
): TenantSelection {
  const host = normalizeRequestHost(hostHeader);
  const platform = normalizeRequestHost(env.PLATFORM_HOST);
  if (host && host !== platform && !isSharedWebHost(host, env)) return { kind: "host", host };
  return { kind: "slug", slug };
}

/** Stable identity key for kept data / refresh single-flight: slug, or host:<host>. */
export const selectionKey = (selection: TenantSelection): string =>
  selection.kind === "host" ? `host:${selection.host}` : selection.slug;

/**
 * Headers that pick the school for a selection. Host selection forwards the
 * exact visited hostname, secret-guarded like slug forwarding. With no
 * secret it fails closed (null): returning {} would make the API resolve
 * its own deployment Host, which is never the visited school domain and
 * could be the wrong school (security S5). Slug mode is unchanged: no
 * secret there still means the API resolves from the real Host. A short
 * secret fails closed (null) in both modes.
 */
export function schoolHeadersForSelection(
  selection: TenantSelection,
  env: Record<string, string | undefined> = process.env,
  clientIp?: string,
): Record<string, string> | null {
  if (selection.kind === "slug") return schoolHeadersFor(selection.slug, env, clientIp);
  // Host selection needs the secret forwarding below in every mode (the dev
  // header can only name a slug): no secret = fail closed, never {} (S5).
  const secret = env.INTERNAL_TENANT_SECRET;
  if (!secret) return null;
  if (secret.length < MIN_INTERNAL_SECRET_LENGTH) {
    console.error("INTERNAL_TENANT_SECRET is too short; refusing to send tenant headers");
    return null;
  }
  const host = normalizeRequestHost(selection.host);
  if (!host || !BASE_DOMAIN.test(host)) return null;
  return {
    "X-Internal-Tenant-Host": host,
    "X-Internal-Tenant-Secret": secret,
    ...(clientIp ? { "X-Internal-Client-Ip": clientIp } : {}),
  };
}
