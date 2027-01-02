// Resilience for the pre-login school lookup (lib/tenant.ts).
//
// The web and API are separate serverless deployments and the database can
// autosuspend, so the first lookup after an idle period can fail even though
// the school code is valid (FSS01 showed "We can't reach the school's
// server" on 2027-01-02 while the same lookup succeeded warm seconds
// later). Pure helpers, so the retry/cache policy is unit-tested without
// Next.js or the network.

/** One timeout per attempt; later attempts get longer because a cold API + waking database is slow, not dead. */
export const TENANT_LOOKUP_TIMEOUTS_MS = [15_000, 25_000] as const;

/** Transient answers worth another attempt. A real 404/403 is authoritative and never retried; 429 is not retried either (retrying amplifies the limit it hit). */
export function shouldRetryTenantStatus(status: number): boolean {
  return status === 408 || status === 425 || status >= 500;
}

/**
 * Last-known-good school shell per selection, served only when every lookup
 * attempt fails transiently. This is presentation data (name, branding,
 * module/flag keys for menus); the API still authorises every data call, so
 * a stale shell can never grant access. An authoritative 404/403 clears the
 * entry, and entries expire so a long outage eventually shows the honest
 * unavailable page instead of a frozen shell.
 */
export class TenantShellCache<T> {
  private entries = new Map<string, { at: number; value: T }>();

  constructor(private readonly ttlMs = 15 * 60_000) {}

  set(key: string, value: T, now = Date.now()): void {
    this.entries.set(key, { at: now, value });
  }

  getStale(key: string, now = Date.now()): T | undefined {
    const entry = this.entries.get(key);
    if (!entry) return undefined;
    if (now - entry.at > this.ttlMs) {
      this.entries.delete(key);
      return undefined;
    }
    return entry.value;
  }

  clear(key: string): void {
    this.entries.delete(key);
  }
}
