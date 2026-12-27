// Sentry event scrubbing, mirroring apps/api/app/core/monitoring.py (runbook §4):
// school data must never leave to a third party. Pure and shared by the server
// capture (lib/monitoring/server.ts) and the browser capture (app/error.tsx),
// so both sides redact exactly the same shapes. No request bodies, headers,
// cookies or user object are ever put in an event in the first place; this is
// the backstop for exception messages, stack text, transaction names and
// pathnames (which can embed record ids).

export const REDACTED = "[redacted]";

const SENSITIVE_KEY =
  /pass(word|wd)?|secret|token|authorization|cookie|api[_-]?key|dsn|database_url|cnic|form[_-]?b|phone|mobile|email|totp|otp|jwt|session|credential|private|hash|salt/i;

// Order matters: structured secrets (argon2/otpauth/enc:v1) first, then the
// generic shapes. Mirrored exactly in apps/api/app/core/monitoring.py.
const VALUE_PATTERNS: RegExp[] = [
  /\$argon2(?:id|i|d)\$[^\s'"]+/g, // argon2 password hash
  /otpauth:\/\/\S+/g, // TOTP enrolment URI (carries the secret)
  /enc:v1:[A-Za-z0-9_-]+/g, // encrypted TOTP secret at rest
  /[\w.+-]+@[\w-]+\.[\w.]+/g, // email
  /\b(?:postgres(?:ql)?|redis|mysql):\/\/\S+/g, // DB/cache URLs with credentials
  /https?:\/\/[\w.-]+@[\w.-]+\/\d+/g, // Sentry-style DSN
  /\beyJ[\w-]+\.[\w-]+\.[\w-]+\b/g, // JWT
  /\bBearer\s+\S+/gi, // Authorization value
  /\b\d{5}-\d{7}-\d\b/g, // CNIC, dashed
  /(?<!\d)\d{13}(?!\d)/g, // CNIC, undashed (13 digits)
  // Pakistani mobile: +92/92/0 trunk, optional space/dash groups
  // (+92 300 1234567, 0300-1234567, +923001234567, 03001234567).
  /(?<!\d)(?:\+92|92|0)[\s-]?3\d{2}[\s-]?\d{7}(?!\d)/g,
  /\b[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}\b/g, // dashed UUID
  /\b(?:[A-Z2-7]{4} ){3,}[A-Z2-7]{4}\b/g, // base32 TOTP, space-grouped
  /\b[A-Z2-7]{16,}={0,6}\b/g, // base32 TOTP secret (ours: 32 chars)
  // Opaque urlsafe tokens (token_urlsafe(32) = 43 chars), long hex (hashes,
  // keys, undashed UUIDs) and any other long urlsafe run. Broad on purpose:
  // a redacted long identifier costs a little debuggability, a leaked
  // refresh/reset token costs an account.
  /\b[A-Za-z0-9_-]{32,}\b/g,
];

export function scrubText(value: string): string {
  let out = value;
  for (const pattern of VALUE_PATTERNS) out = out.replace(pattern, REDACTED);
  return out;
}

export function scrubValue(value: unknown, key = ""): unknown {
  if (key && SENSITIVE_KEY.test(key)) return REDACTED;
  if (Array.isArray(value)) return value.map((v) => scrubValue(v));
  if (value && typeof value === "object") {
    return Object.fromEntries(
      Object.entries(value as Record<string, unknown>).map(([k, v]) => [k, scrubValue(v, k)]),
    );
  }
  if (typeof value === "string") return scrubText(value);
  return value;
}

/** A URL safe to report: origin + path only, query/fragment (tokens live there) dropped, then scrubbed (pathname record ids included). */
export function scrubUrl(value: string): string {
  try {
    const url = new URL(value);
    return scrubText(`${url.origin}${url.pathname}`);
  } catch {
    return scrubText(value.split(/[?#]/)[0]);
  }
}
