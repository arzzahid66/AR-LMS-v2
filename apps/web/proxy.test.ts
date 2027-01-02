import { NextRequest } from "next/server";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { proxy } from "@/proxy";

// API mode on a shared host (localhost): ?school= picks the school via cookie.
// The tenant/auth modules are mocked out; the proxy logic itself is real.
vi.mock("@/lib/auth/api", () => ({ refreshPair: vi.fn() }));
vi.mock("@/lib/tenant", () => ({
  SCHOOL_COOKIE: "fss_school",
  findTenant: () => undefined,
  isApiMode: () => true,
  schoolSlug: (value: string | undefined) => value ?? "",
}));

beforeEach(() => {
  vi.stubEnv("API_URL", "http://127.0.0.1:8000");
  vi.stubEnv("PLATFORM_HOST", "");
});
afterEach(() => vi.unstubAllEnvs());

const ask = (url: string, cookie?: string) =>
  proxy(new NextRequest(`http://localhost${url}`, cookie ? { headers: { cookie } } : undefined));

describe("proxy ?school= picker", () => {
  it("lower-cases an uppercase school code before the cookie (FSS01)", async () => {
    const res = await ask("/login?school=FSS01");
    expect(res.headers.get("location")).toBe("http://localhost/login");
    expect(res.cookies.get("fss_school")?.value).toBe("fss01");
  });

  it("lower-cases a capitalised slug and signs the old school out (Test-School)", async () => {
    const res = await ask("/login?school=Test-School", "fss_school=other-school; fss_at=tok; fss_rt=tok");
    expect(res.cookies.get("fss_school")?.value).toBe("test-school");
    expect(res.cookies.get("fss_at")?.value).toBe("");
    expect(res.cookies.get("fss_rt")?.value).toBe("");
  });

  it("same school in another case does not reset the cookie or sign out", async () => {
    const res = await ask("/login?school=FSS01", "fss_school=fss01; fss_at=tok; fss_rt=tok");
    expect(res.cookies.get("fss_school")).toBeUndefined();
    expect(res.cookies.get("fss_at")).toBeUndefined();
    expect(res.cookies.get("fss_rt")).toBeUndefined();
  });

  it("still refuses what cannot be a slug, capitals or not", async () => {
    for (const bad of ["FSS_01", "Bad School!", "-test-school", "test.school"]) {
      const res = await ask(`/login?school=${encodeURIComponent(bad)}`);
      expect(res.cookies.get("fss_school"), bad).toBeUndefined();
    }
  });
});
