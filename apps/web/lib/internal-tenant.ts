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
