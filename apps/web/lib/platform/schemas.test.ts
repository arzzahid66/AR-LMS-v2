import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import { createSchoolSchema, customDomainSchema, domainSettingsSchema, flagSchema, loginSchema, planSchema, reasonSchema, totpSchema } from "./schemas";

const t = getT();
const school = { slug: "al-noor", host: "", name: "Al Noor", short_name: "", primary_color: "#1E40AF", gradient_color: "#3B82F6", background_color: "#EFF6FF", success_color: "#10B981", warning_color: "#F59E0B", primary_foreground_color: "#ffffff", status: "trial", plan_id: "", admin_username: "admin", admin_email: "" };

describe("platform schemas", () => {
  it("code is exactly 6 digits", () => {
    expect(totpSchema(t).safeParse({ code: "123456" }).success).toBe(true);
    expect(totpSchema(t).safeParse({ code: "12345" }).success).toBe(false);
    expect(totpSchema(t).safeParse({ code: "12345a" }).success).toBe(false);
  });
  it("login needs email and password", () => {
    expect(loginSchema(t).safeParse({ email: "", password: "x" }).success).toBe(false);
    expect(loginSchema(t).safeParse({ email: "a@b.pk", password: "" }).success).toBe(false);
  });
  it("reason needs 3 characters", () => {
    expect(reasonSchema(t).safeParse({ reason: " ab " }).success).toBe(false);
    expect(reasonSchema(t).safeParse({ reason: "unpaid" }).success).toBe(true);
  });
  it("school: empty optional fields become undefined; bad slug, host, colour refused", () => {
    const ok = createSchoolSchema(t).safeParse(school);
    expect(ok.success && ok.data.host).toBeUndefined();
    for (const bad of [{ slug: "Al_Noor" }, { slug: "-x" }, { host: "http://x.pk" }, { primary_color: "blue" }, { gradient_color: "#12345" }, { warning_color: "amber" }, { admin_username: "a b" }, { status: "suspended" }]) {
      expect(createSchoolSchema(t).safeParse({ ...school, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
  });
  it("school: an fssNN slug is refused with the school-code message", () => {
    const r = createSchoolSchema(t).safeParse({ ...school, slug: "fss01" });
    expect(r.success).toBe(false);
    if (!r.success) expect(r.error.issues.map((i) => i.message)).toContain(t("platform.err.slugSchoolCode"));
    expect(createSchoolSchema(t).safeParse({ ...school, slug: "fss-school" }).success).toBe(true);
  });
  it("plan key, cap and flag key", () => {
    expect(planSchema(t, true).safeParse({ key: "basic", name: "Basic", students_cap: "500" }).success).toBe(true);
    expect(planSchema(t, true).safeParse({ key: "B", name: "Basic", students_cap: "500" }).success).toBe(false);
    expect(planSchema(t, false).safeParse({ name: "Basic", students_cap: "-1" }).success).toBe(false);
    expect(flagSchema(t).safeParse({ key: "fees_online", description: "" }).success).toBe(true);
    expect(flagSchema(t).safeParse({ key: "Fees.online", description: "" }).success).toBe(false);
  });
  it("domain settings: empty hosts become null, pattern and hosts checked, no secret fields", () => {
    const base = { base_domain: "fslms.com", subdomain_pattern: "{slug}.{base}", hosting_provider: "Vercel", web_host: "ar-lms-web.vercel.app", api_host: "", admin_host: "", deployment_status: "dns_pending", ssl_status: "pending", deployment_notes: "", ssl_notes: "" };
    const ok = domainSettingsSchema(t).safeParse(base);
    expect(ok.success && ok.data.api_host).toBeNull();
    expect(ok.success && ok.data.base_domain).toBe("fslms.com");
    for (const bad of [{ base_domain: "https://fslms.com" }, { subdomain_pattern: "{base}.{slug}" }, { web_host: "host:443" }, { deployment_status: "done" }, { ssl_notes: "x".repeat(1001) }]) {
      expect(domainSettingsSchema(t).safeParse({ ...base, ...bad }).success, JSON.stringify(bad)).toBe(false);
    }
    // Unknown keys (a secret pasted into the form) are stripped, never forwarded.
    const withSecret = domainSettingsSchema(t).safeParse({ ...base, api_key: "should-not-pass" });
    expect(withSecret.success && "api_key" in withSecret.data).toBe(false);
  });
  it("custom domain: full hostname only, normalised", () => {
    const ok = customDomainSchema(t).safeParse({ host: " Portal.FatimaSchool.com. " });
    expect(ok.success && ok.data.host).toBe("portal.fatimaschool.com");
    for (const host of ["fatimaschool", "https://fatimaschool.com", "10.0.0.1", ""]) {
      expect(customDomainSchema(t).safeParse({ host }).success, host).toBe(false);
    }
  });
});
