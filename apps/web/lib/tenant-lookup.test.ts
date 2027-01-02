import { describe, expect, it } from "vitest";
import { shouldRetryTenantStatus, TenantShellCache, TENANT_LOOKUP_TIMEOUTS_MS } from "./tenant-lookup";

describe("tenant lookup retry policy", () => {
  it("retries only transient statuses, never an authoritative answer", () => {
    for (const status of [408, 425, 500, 502, 503, 504]) {
      expect(shouldRetryTenantStatus(status)).toBe(true);
    }
    for (const status of [200, 400, 401, 403, 404, 422, 429]) {
      expect(shouldRetryTenantStatus(status)).toBe(false);
    }
  });

  it("gives later attempts more time for a cold API and waking database", () => {
    expect(TENANT_LOOKUP_TIMEOUTS_MS.length).toBeGreaterThanOrEqual(2);
    expect([...TENANT_LOOKUP_TIMEOUTS_MS]).toEqual([...TENANT_LOOKUP_TIMEOUTS_MS].sort((a, b) => a - b));
    expect(TENANT_LOOKUP_TIMEOUTS_MS[0]).toBeGreaterThan(5_000);
  });
});

describe("TenantShellCache", () => {
  it("serves the last-known-good shell within the TTL and expires it after", () => {
    const cache = new TenantShellCache<string>(1_000);
    cache.set("fss01", "Fatima", 10_000);
    expect(cache.getStale("fss01", 10_500)).toBe("Fatima");
    expect(cache.getStale("fss01", 11_001)).toBeUndefined();
    expect(cache.getStale("fss01", 10_500)).toBeUndefined(); // expired entry is dropped
  });

  it("keeps schools separate and clears on an authoritative answer", () => {
    const cache = new TenantShellCache<string>();
    cache.set("fss01", "Fatima");
    cache.set("fss02", "Other");
    cache.clear("fss01");
    expect(cache.getStale("fss01")).toBeUndefined();
    expect(cache.getStale("fss02")).toBe("Other");
  });
});
