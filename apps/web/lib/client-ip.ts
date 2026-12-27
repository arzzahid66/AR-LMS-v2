// The real visitor address, for forwarding to the API as x-internal-client-ip
// (M6; backend honours it only with INTERNAL_TENANT_SECRET, app/core/tenancy.py).
//
// Spoofing limits — read before trusting a new header here: X-Forwarded-For is
// set by whoever connects, so by default we trust NOTHING and forward no IP
// (the API then counts the web server's address; per-identifier limits and the
// DB lockouts stay authoritative). An address is forwarded only from a header
// the hosting platform itself injects/overwrites:
//   - Vercel (VERCEL=1 is set by Vercel, not by us): x-vercel-forwarded-for,
//     falling back to x-real-ip. Vercel overwrites both at its edge.
//   - Own proxy: only when the owner sets TRUST_PROXY_HEADERS=1, asserting
//     their reverse proxy overwrites X-Forwarded-For (a proxy that merely
//     appends would let a visitor prepend a fake first entry — do not set it
//     then). First entry is used, matching the overwriting-proxy contract.
//     x-real-ip is NOT a fallback here: a proxy that overwrites XFF may still
//     pass a visitor-supplied x-real-ip through untouched, so trusting it
//     would hand the visitor a spoofable address. (On Vercel both headers
//     are platform-overwritten, so the fallback there is safe.)
// The value is validated as a bare IPv4/IPv6 address before it is forwarded,
// and it only ever travels server-to-server with the shared secret: it is
// never rendered, logged or sent to the browser.

const IPV4 = /^(?:(?:25[0-5]|2[0-4]\d|1?\d?\d)\.){3}(?:25[0-5]|2[0-4]\d|1?\d?\d)$/;
const IPV6 = /^[0-9a-fA-F:]+$/;

export function validIp(value: string | undefined | null): string | undefined {
  const ip = (value ?? "").trim().replace(/^\[|\]$/g, "");
  if (!ip || ip.length > 45) return undefined;
  if (IPV4.test(ip)) return ip;
  // IPv6: hex groups + colons, at least one "::" or seven colons, no zone id.
  if (IPV6.test(ip) && ip.includes(":") && !ip.includes("%")) {
    const groups = ip.split("::");
    if (groups.length > 2) return undefined;
    const parts = ip.split(":").filter((p) => p !== "");
    if (parts.length > 8 || parts.some((p) => p.length > 4)) return undefined;
    if (groups.length === 1 && parts.length !== 8) return undefined;
    return ip.toLowerCase();
  }
  return undefined;
}

type HeaderReader = { get(name: string): string | null };

export function deriveClientIp(
  headers: HeaderReader,
  env: Record<string, string | undefined> = process.env,
): string | undefined {
  const first = (name: string) => headers.get(name)?.split(",")[0];
  if (env.VERCEL === "1") {
    return validIp(first("x-vercel-forwarded-for")) ?? validIp(first("x-real-ip"));
  }
  if (env.TRUST_PROXY_HEADERS === "1") {
    return validIp(first("x-forwarded-for")); // no x-real-ip fallback: see header
  }
  return undefined;
}
