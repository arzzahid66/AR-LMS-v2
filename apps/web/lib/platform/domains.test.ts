import { describe, expect, it } from "vitest";
import {
  baseDomainChanged,
  domainActions,
  exampleSchoolHost,
  isPlainHostname,
  isValidPattern,
  patchDomain,
  sortDomains,
  verifyFailureKey,
  wildcardHost,
  type SchoolDomainView,
} from "./domains";

const domain = (over: Partial<SchoolDomainView>): SchoolDomainView => ({
  id: "d1",
  host: "portal.fatimaschool.com",
  kind: "custom",
  status: "pending",
  is_primary: false,
  verified_at: null,
  activated_at: null,
  verification_expires_at: null,
  last_checked_at: null,
  verification_error: null,
  url: "https://portal.fatimaschool.com",
  ...over,
});

describe("domain settings rules", () => {
  it("example host follows the pattern (fatimaschool.fslms.com)", () => {
    expect(exampleSchoolHost("{slug}.{base}", "fslms.com")).toBe("fatimaschool.fslms.com");
    expect(exampleSchoolHost("{slug}.schools.{base}", "FSLMS.com.")).toBe("fatimaschool.schools.fslms.com");
    expect(exampleSchoolHost("{slug}.{base}", "")).toBeNull();
    expect(exampleSchoolHost("schools.{base}", "fslms.com")).toBeNull();
    expect(wildcardHost("{slug}.{base}", "fslms.com")).toBe("*.fslms.com");
  });

  it("pattern and hostname validation mirror the API", () => {
    expect(isValidPattern("{slug}.{base}")).toBe(true);
    expect(isValidPattern("{base}.{slug}")).toBe(false);
    expect(isValidPattern("{slug}.{slug}.{base}")).toBe(false);
    expect(isPlainHostname("portal.fatimaschool.com")).toBe(true);
    expect(isPlainHostname("https://portal.fatimaschool.com")).toBe(false);
    expect(isPlainHostname("portal.fatimaschool.com:443")).toBe(false);
    expect(isPlainHostname("192.168.1.1")).toBe(false);
    expect(isPlainHostname("fatimaschool")).toBe(false);
    expect(isPlainHostname("-bad.example.com")).toBe(false);
  });

  it("base-domain change (set, change, clear) needs confirmation; same value does not", () => {
    expect(baseDomainChanged(null, "fslms.com")).toBe(true);
    expect(baseDomainChanged("fslms.com", "fslms.com")).toBe(false);
    expect(baseDomainChanged("fslms.com", " FSLMS.com. ")).toBe(false);
    expect(baseDomainChanged("fslms.com", "")).toBe(true);
    expect(baseDomainChanged(null, "")).toBe(false);
  });
});

describe("school domain actions by status", () => {
  it("pending custom can verify, regenerate, remove — never activate or primary", () => {
    expect(domainActions(domain({}))).toEqual(["verify", "regenerate", "remove"]);
  });

  it("verified custom can activate or deactivate, not primary", () => {
    expect(domainActions(domain({ status: "verified", verified_at: "2026-12-28T00:00:00Z" }))).toEqual([
      "activate",
      "deactivate",
      "remove",
    ]);
  });

  it("active offers primary (when not primary), deactivate, remove; primary hides make-primary", () => {
    expect(domainActions(domain({ status: "active", verified_at: "2026-12-28T00:00:00Z" }))).toEqual([
      "primary",
      "deactivate",
      "remove",
    ]);
    expect(domainActions(domain({ status: "active", is_primary: true }))).toEqual(["deactivate", "remove"]);
  });

  it("platform subdomain is disabled, never removed; disabled platform re-activates", () => {
    const platform = domain({ kind: "platform_subdomain", host: "fatimaschool.fslms.com", status: "active", is_primary: true });
    expect(domainActions(platform)).toEqual(["deactivate"]);
    expect(domainActions({ ...platform, status: "disabled", is_primary: false })).toEqual(["activate"]);
  });

  it("disabled verified custom re-activates; disabled unverified custom only removes", () => {
    expect(domainActions(domain({ status: "disabled", verified_at: "2026-12-28T00:00:00Z" }))).toEqual(["activate", "remove"]);
    expect(domainActions(domain({ status: "disabled" }))).toEqual(["remove"]);
  });

  it("verify failures map to plain messages", () => {
    expect(verifyFailureKey("txt_not_found")).toBe("domains.verifyFail.txt_not_found");
    expect(verifyFailureKey("token_expired")).toBe("domains.verifyFail.token_expired");
    expect(verifyFailureKey("something_else")).toBe("domains.verifyFail.generic");
    expect(verifyFailureKey(null)).toBe("domains.verifyFail.generic");
  });

  it("sorting puts primary, then platform subdomain, then custom; patch replaces/removes", () => {
    const items = [
      domain({ id: "c", host: "b.example.com", status: "active" }),
      domain({ id: "p", host: "fatima.fslms.com", kind: "platform_subdomain", status: "active" }),
      domain({ id: "a", host: "a.example.com", status: "active", is_primary: true }),
    ];
    expect(sortDomains(items).map((d) => d.id)).toEqual(["a", "p", "c"]);
    expect(patchDomain(items, domain({ id: "c", host: "b.example.com", status: "disabled" })).find((d) => d.id === "c")?.status).toBe("disabled");
    expect(patchDomain(items, null, "c").map((d) => d.id)).toEqual(["a", "p"]);
  });
});
