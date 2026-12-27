import { describe, expect, it, vi } from "vitest";
import { schoolHeadersFor } from "./internal-tenant";

const SECRET = "s".repeat(32);
const deployed = { INTERNAL_TENANT_SECRET: SECRET, SCHOOL_BASE_DOMAIN: "Schools.Example.com" };

describe("schoolHeadersFor (deploy slice)", () => {
  it("dev: X-Tenant only with both dev flags", () => {
    expect(schoolHeadersFor("al-noor", { FSS_DEV_TENANT_HEADER: "1", FSS_ENV: "local" })).toEqual({
      "X-Tenant": "al-noor",
    });
    expect(schoolHeadersFor(undefined, { FSS_DEV_TENANT_HEADER: "1", FSS_ENV: "local" })).toBeNull();
  });

  it("deployed: forwards the school host with the shared secret", () => {
    expect(schoolHeadersFor("al-noor", deployed)).toEqual({
      "X-Internal-Tenant-Host": "al-noor.schools.example.com",
      "X-Internal-Tenant-Secret": SECRET,
    });
  });

  it("no secret configured: no headers, the API uses the Host header", () => {
    expect(schoolHeadersFor("al-noor", {})).toEqual({});
    expect(schoolHeadersFor("al-noor", { FSS_DEV_TENANT_HEADER: "1", FSS_ENV: "production" })).toEqual({});
  });

  it("fails closed on a short secret, a bad slug or a missing base domain", () => {
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(schoolHeadersFor("al-noor", { ...deployed, INTERNAL_TENANT_SECRET: "short" })).toBeNull();
    expect(schoolHeadersFor("Al Noor!", deployed)).toBeNull();
    expect(schoolHeadersFor(undefined, deployed)).toBeNull();
    expect(schoolHeadersFor("al-noor", { INTERNAL_TENANT_SECRET: SECRET })).toBeNull();
    log.mockRestore();
  });
});
