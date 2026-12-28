import { describe, expect, it, vi } from "vitest";
import { isSharedWebHost, platformInternalHeaders, schoolHeadersFor, schoolHeadersForSelection, selectionKey, tenantSelectionFor } from "./internal-tenant";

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

  it("forwards the visitor IP only with the secret (M6)", () => {
    expect(schoolHeadersFor("al-noor", deployed, "1.2.3.4")).toEqual({
      "X-Internal-Tenant-Host": "al-noor.schools.example.com",
      "X-Internal-Tenant-Secret": SECRET,
      "X-Internal-Client-Ip": "1.2.3.4",
    });
    // No secret configured: the IP is not sent either (the API would ignore it).
    expect(schoolHeadersFor("al-noor", {}, "1.2.3.4")).toEqual({});
    // Dev header mode: no secret, no IP.
    expect(
      schoolHeadersFor("al-noor", { FSS_DEV_TENANT_HEADER: "1", FSS_ENV: "local" }, "1.2.3.4"),
    ).toEqual({ "X-Tenant": "al-noor" });
  });

  it("platform headers: secret + IP pair, or nothing", () => {
    expect(platformInternalHeaders(deployed, "1.2.3.4")).toEqual({
      "X-Internal-Tenant-Secret": SECRET,
      "X-Internal-Client-Ip": "1.2.3.4",
    });
    expect(platformInternalHeaders(deployed, undefined)).toEqual({});
    expect(platformInternalHeaders({}, "1.2.3.4")).toEqual({});
    expect(platformInternalHeaders({ INTERNAL_TENANT_SECRET: "short" }, "1.2.3.4")).toEqual({});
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

describe("custom-host tenant picking (school domains)", () => {
  const env = { ...deployed, PLATFORM_HOST: "ar-lms-admin.vercel.app" };

  it("exact school host picks the school; shared hosts keep the slug cookie", () => {
    expect(tenantSelectionFor("portal.fatimaschool.com", "al-noor", env)).toEqual({ kind: "host", host: "portal.fatimaschool.com" });
    expect(tenantSelectionFor("FatimaSchool.FSLMS.com:443", "al-noor", env)).toEqual({ kind: "host", host: "fatimaschool.fslms.com" });
    // ?school= links keep working on the shared deployment host.
    expect(tenantSelectionFor("ar-lms-web.vercel.app", "al-noor", env)).toEqual({ kind: "slug", slug: "al-noor" });
    expect(tenantSelectionFor("localhost:3100", "al-noor", env)).toEqual({ kind: "slug", slug: "al-noor" });
    expect(tenantSelectionFor("127.0.0.1:3100", "al-noor", env)).toEqual({ kind: "slug", slug: "al-noor" });
    expect(tenantSelectionFor(null, "al-noor", env)).toEqual({ kind: "slug", slug: "al-noor" });
  });

  it("shared-hosting suffixes mirror the API list, incl. amazonaws/azurewebsites (S6)", () => {
    for (const host of [
      "ar-lms-web.vercel.app",
      "app.netlify.app",
      "school.github.io",
      "app.herokuapp.com",
      "app.railway.app",
      "app.onrender.com",
      "app.fly.dev",
      "app.pages.dev",
      "app.workers.dev",
      "bucket.s3.amazonaws.com",
      "app.azurewebsites.net",
    ]) {
      expect(isSharedWebHost(host, env), host).toBe(true);
      expect(tenantSelectionFor(host, "al-noor", env), host).toEqual({ kind: "slug", slug: "al-noor" });
    }
  });

  it("platform host never picks a school, even when it is not a shared suffix", () => {
    const own = { ...env, PLATFORM_HOST: "admin.fslms.com" };
    expect(tenantSelectionFor("admin.fslms.com", "al-noor", own)).toEqual({ kind: "slug", slug: "al-noor" });
    expect(tenantSelectionFor("fatimaschool.fslms.com", "al-noor", own)).toEqual({ kind: "host", host: "fatimaschool.fslms.com" });
  });

  it("SCHOOL_WEB_HOSTS lists extra shared hosts (apex/app host)", () => {
    const listed = { ...env, SCHOOL_WEB_HOSTS: "fslms.com, app.fslms.com" };
    expect(isSharedWebHost("fslms.com", listed)).toBe(true);
    expect(tenantSelectionFor("app.fslms.com", "al-noor", listed)).toEqual({ kind: "slug", slug: "al-noor" });
    // Unlisted apex is a host selection: the API answers school-not-found.
    expect(tenantSelectionFor("unknown.example.com", "al-noor", env)).toEqual({ kind: "host", host: "unknown.example.com" });
  });

  it("host selection forwards the exact host, secret-guarded", () => {
    expect(schoolHeadersForSelection({ kind: "host", host: "portal.fatimaschool.com" }, env, "1.2.3.4")).toEqual({
      "X-Internal-Tenant-Host": "portal.fatimaschool.com",
      "X-Internal-Tenant-Secret": SECRET,
      "X-Internal-Client-Ip": "1.2.3.4",
    });
    // No secret: host selection fails closed (null), never {} — the API
    // would otherwise resolve its own deployment Host (S5). Slug mode with
    // no secret is unchanged ({} = API Host resolution, tested above).
    expect(schoolHeadersForSelection({ kind: "host", host: "portal.fatimaschool.com" }, {})).toBeNull();
    expect(schoolHeadersForSelection({ kind: "slug", slug: "al-noor" }, {})).toEqual({});
    // Short secret: fail closed too.
    const log = vi.spyOn(console, "error").mockImplementation(() => {});
    expect(schoolHeadersForSelection({ kind: "host", host: "portal.fatimaschool.com" }, { INTERNAL_TENANT_SECRET: "short" })).toBeNull();
    log.mockRestore();
    expect(schoolHeadersForSelection({ kind: "host", host: "not a host" }, env)).toBeNull();
    expect(selectionKey({ kind: "host", host: "portal.fatimaschool.com" })).toBe("host:portal.fatimaschool.com");
    expect(selectionKey({ kind: "slug", slug: "al-noor" })).toBe("al-noor");
  });
});
