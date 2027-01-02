import { describe, expect, it } from "vitest";
import type { PublicTenant } from "@fss/api-client";
import { mockTenants } from "@/mocks/tenants";
import { DEFAULT_PRIMARY, DEFAULT_PRIMARY_FOREGROUND, fromMock, fromPublicTenant } from "./tenant-map";

// Same shape as the backend handoff example for GET /api/v1/tenant.
const alNoor: PublicTenant = {
  school_code: "FSS01",
  name: "Al-Noor Public School",
  short_name: "Al-Noor",
  logo_url: "/mock/logos/al-noor.svg",
  logo_content_type: null,
  primary_color: "#15803d",
  gradient_color: "#3B82F6",
  background_color: "#EFF6FF",
  success_color: "#10B981",
  warning_color: "#F59E0B",
  primary_foreground_color: "#ffffff",
  show_powered_by: true,
  default_locale: "en",
  background_url: null,
  background_on_login: false,
  background_on_app: false,
  modules: ["attendance", "fees", "students"],
  feature_flags: ["dashboard_v2"],
};

describe("fromPublicTenant", () => {
  it("maps name, branding, modules and flags; slug comes from the request", () => {
    const shell = fromPublicTenant("al-noor", alNoor);
    expect(shell.tenant).toEqual({ slug: "al-noor", school_code: "FSS01", name: "Al-Noor Public School" });
    expect(shell.branding).toEqual({
      short_name: "Al-Noor",
      logo_url: "/mock/logos/al-noor.svg",
      logo_content_type: null,
      primary_color: "#15803d",
      gradient_color: "#3B82F6",
      background_color: "#EFF6FF",
      success_color: "#10B981",
      warning_color: "#F59E0B",
      primary_foreground_color: "#ffffff",
      show_powered_by: true,
      default_locale: "en",
      background_url: null,
      background_on_login: false,
      background_on_app: false,
    });
    expect(shell.modules).toEqual([
      { module_key: "students", enabled: true },
      { module_key: "attendance", enabled: true },
      { module_key: "fees", enabled: true },
      { module_key: "announcements", enabled: false },
      { module_key: "diary", enabled: false },
      { module_key: "timetable", enabled: false },
      { module_key: "exams", enabled: false },
      { module_key: "payroll", enabled: false },
      { module_key: "idcards", enabled: false },
      { module_key: "certificates", enabled: false },
      { module_key: "syllabus", enabled: false },
      { module_key: "chat", enabled: false },
      { module_key: "namaz", enabled: false },
      { module_key: "questionbank", enabled: false },
      { module_key: "lms", enabled: false },
      { module_key: "onlineexams", enabled: false },
      { module_key: "aitutor", enabled: false },
      { module_key: "website", enabled: false },
      { module_key: "shop", enabled: false },
    ]);
    expect(shell.feature_flags).toEqual(["dashboard_v2"]);
  });

  it("null branding fields fall back to the platform default theme and no logo", () => {
    const shell = fromPublicTenant("x", { ...alNoor, logo_url: null, primary_color: "" as never, primary_foreground_color: null });
    expect(shell.branding.logo_url).toBeNull();
    expect(shell.branding.primary_color).toBe(DEFAULT_PRIMARY);
    expect(shell.branding.primary_foreground_color).toBe(DEFAULT_PRIMARY_FOREGROUND);
  });

  it("ignores unknown module keys and unsafe colour / logo values", () => {
    const shell = fromPublicTenant("x", {
      ...alNoor,
      modules: ["transport", "fees"],
      primary_color: "red; background: url(x)",
      logo_url: "javascript:alert(1)",
    });
    expect(shell.modules.filter((m) => m.enabled).map((m) => m.module_key)).toEqual(["fees"]);
    expect(shell.branding.primary_color).toBe(DEFAULT_PRIMARY);
    expect(shell.branding.logo_url).toBeNull();
  });

  it("logo: only same-origin paths (security C1)", () => {
    const logo = (logo_url: string) => fromPublicTenant("x", { ...alNoor, logo_url }).branding.logo_url;
    for (const bad of [
      "/\\evil.example/x.png",
      "//evil.example/x.png",
      "https://evil.example/x.png",
      "javascript:alert(1)",
      "data:image/svg+xml;base64,PHN2Zy8+",
      "/\t/evil.example/x.png",
      "mock/logos/al-noor.svg",
    ]) {
      expect(logo(bad), bad).toBeNull();
    }
    expect(logo("/mock/logos/al-noor.svg")).toBe("/mock/logos/al-noor.svg");
  });
});

describe("fromMock", () => {
  it("gives the same shell shape for the mock schools", () => {
    const shell = fromMock(mockTenants[1]);
    expect(shell.tenant).toEqual({ slug: "city-grammar", school_code: "FSS02", name: "City Grammar School" });
    expect(shell.modules.find((m) => m.module_key === "fees")?.enabled).toBe(false);
    expect(shell.feature_flags).toEqual([]);
  });
});

describe("dynamic colours from the API (defensive read)", () => {
  it("uses gradient/background/success/warning when present, defaults when unsafe", () => {
    const shell = fromPublicTenant("x", {
      ...alNoor,
      gradient_color: "#111111",
      background_color: "#222222",
      success_color: "green",
      warning_color: "#444444",
    } as PublicTenant);
    expect(shell.branding.gradient_color).toBe("#111111");
    expect(shell.branding.background_color).toBe("#222222");
    expect(shell.branding.success_color).toBe("#10B981");
    expect(shell.branding.warning_color).toBe("#444444");
  });
});
