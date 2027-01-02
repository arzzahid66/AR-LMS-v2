// What the web shell needs about the current school, and how it is built from the API
// (`GET /api/v1/tenant`, schema PublicTenant) or from the Phase 0A mocks. Pure: no Next.js imports.
import type { PublicTenant } from "@fss/api-client";
import { DEFAULT_COLORS, DEFAULT_PRIMARY_FOREGROUND as FG, pickColors, safeColor, type BrandColors } from "@/lib/branding/colors";
import type { ModuleKey, TenantContext } from "@/mocks/tenants";

/** Module keys the web knows about. API keys outside this list are ignored (no menu for them yet). */
export const MODULE_KEYS: readonly ModuleKey[] = ["students", "attendance", "fees", "announcements", "diary", "timetable", "exams", "payroll", "idcards", "certificates", "syllabus", "chat", "namaz", "questionbank", "lms", "onlineexams", "aitutor", "website", "shop"];

/** Platform default theme (owner palette, same values as app/globals.css), used when a school has no branding. */
export const DEFAULT_PRIMARY = DEFAULT_COLORS.primary_color;
export const DEFAULT_PRIMARY_FOREGROUND = FG;

export type ShellTenant = {
  /** `slug` is not in the API response: it is the school the web asked for (cookie / host). */
  tenant: { slug: string; school_code: string; name: string };
  branding: BrandColors & {
    short_name: string;
    logo_url: string | null;
    logo_content_type: string | null;
    primary_foreground_color: string;
    show_powered_by: boolean;
    default_locale: string;
    background_url: string | null;
    background_on_login: boolean;
    background_on_app: boolean;
  };
  modules: { module_key: ModuleKey; enabled: boolean }[];
  feature_flags: string[];
};

// Colours go into CSS variables and the logo into <img src>: accept only plain values (lib/branding/colors).
// Logo: same-origin paths only. Parsed (not a prefix regex), so "//host", "/\\host", any scheme
// (https:, javascript:, data:) and backslashes are rejected. Our storage host gets allow-listed
// here when object storage arrives.
const LOGO_BASE = "https://base.invalid";
function safeLogo(value: string | null): string | null {
  if (!value || !value.startsWith("/") || value.includes("\\")) return null;
  try {
    const url = new URL(value, LOGO_BASE);
    return url.origin === LOGO_BASE ? `${url.pathname}${url.search}` : null;
  } catch {
    return null;
  }
}

export function fromPublicTenant(slug: string, api: PublicTenant): ShellTenant {
  const on = new Set(api.modules);
  return {
    tenant: { slug, school_code: api.school_code, name: api.name },
    branding: {
      short_name: api.short_name,
      logo_url: safeLogo(api.logo_url),
      logo_content_type: api.logo_content_type ?? null,
      // Defensive: gradient/background/success/warning_color may not be in the
      // generated client yet; pickColors reads them if present, else defaults.
      ...pickColors(api as unknown as Record<string, unknown>),
      primary_foreground_color: safeColor(api.primary_foreground_color, DEFAULT_PRIMARY_FOREGROUND),
      show_powered_by: api.show_powered_by,
      default_locale: (api as {default_locale?: string}).default_locale ?? "en",
      background_url: safeLogo((api as {background_url?: string | null}).background_url ?? null),
      background_on_login: Boolean((api as {background_on_login?: boolean}).background_on_login),
      background_on_app: Boolean((api as {background_on_app?: boolean}).background_on_app),
    },
    modules: MODULE_KEYS.map((key) => ({ module_key: key, enabled: on.has(key) })),
    feature_flags: [...api.feature_flags],
  };
}

export function fromMock(ctx: TenantContext): ShellTenant {
  return {
    tenant: { slug: ctx.tenant.slug, school_code: ctx.tenant.school_code, name: ctx.tenant.name },
    branding: {
      short_name: ctx.branding.short_name,
      logo_url: ctx.branding.logo_url,
      logo_content_type: null,
      ...pickColors(ctx.branding as unknown as Record<string, unknown>),
      primary_foreground_color: safeColor(ctx.branding.primary_foreground_color, DEFAULT_PRIMARY_FOREGROUND),
      show_powered_by: ctx.branding.show_powered_by,
      default_locale: "en",
      background_url: null,
      background_on_login: false,
      background_on_app: false,
    },
    modules: ctx.modules.map((m) => ({ module_key: m.module_key, enabled: m.enabled })),
    feature_flags: [],
  };
}
