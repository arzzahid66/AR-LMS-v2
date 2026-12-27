import { describe, expect, it } from "vitest";
import { deriveClientIp, validIp } from "./client-ip";

const h = (map: Record<string, string>) => ({ get: (n: string) => map[n] ?? null });

describe("deriveClientIp", () => {
  it("trusts nothing by default (X-Forwarded-For is spoofable)", () => {
    expect(deriveClientIp(h({ "x-forwarded-for": "1.2.3.4" }), {})).toBeUndefined();
    expect(deriveClientIp(h({ "x-real-ip": "1.2.3.4" }), {})).toBeUndefined();
  });

  it("on Vercel uses the platform-injected headers only", () => {
    const env = { VERCEL: "1" };
    expect(deriveClientIp(h({ "x-vercel-forwarded-for": "1.2.3.4, 5.6.7.8" }), env)).toBe("1.2.3.4");
    expect(deriveClientIp(h({ "x-real-ip": "1.2.3.4" }), env)).toBe("1.2.3.4");
    expect(deriveClientIp(h({ "x-forwarded-for": "9.9.9.9" }), env)).toBeUndefined();
  });

  it("own proxy only with the owner's opt-in", () => {
    expect(deriveClientIp(h({ "x-forwarded-for": "1.2.3.4" }), { TRUST_PROXY_HEADERS: "1" })).toBe("1.2.3.4");
  });

  it("own proxy never falls back to x-real-ip (spoofable if the proxy only overwrites XFF)", () => {
    const env = { TRUST_PROXY_HEADERS: "1" };
    expect(deriveClientIp(h({ "x-real-ip": "1.2.3.4" }), env)).toBeUndefined();
    expect(
      deriveClientIp(h({ "x-forwarded-for": "5.6.7.8", "x-real-ip": "1.2.3.4" }), env),
    ).toBe("5.6.7.8");
  });

  it("rejects junk, hostnames and header injection shapes", () => {
    const env = { VERCEL: "1" };
    for (const bad of ["evil.example.com", "1.2.3.999", "1.2.3.4\r\nX-Evil: 1", "", "1:2:3", "fe80::1%eth0"]) {
      expect(deriveClientIp(h({ "x-vercel-forwarded-for": bad }), env)).toBeUndefined();
    }
    expect(validIp("2001:db8::1")).toBe("2001:db8::1");
    expect(validIp("[2001:db8::1]")).toBe("2001:db8::1");
  });
});
