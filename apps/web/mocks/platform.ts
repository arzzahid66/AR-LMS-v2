// Mock data for the Super Admin console (Phase 0A prototype), shaped like the planned control-DB
// tables (RULES R9, docs/DB-ARCHITECTURE.md §5): plans, subscriptions, feature_flags, feature_flag_tenants,
// plus a usage summary per school. Replace with the generated API client in Phase 0B.
// The first two schools are the demo schools from tenants.ts; the others exist only in the console.

import { mockTenants, type ModuleKey, type TenantContext, type TenantModule, type TenantStatus } from "@/mocks/tenants";
import type { DomainListView, DomainSettingsView, SchoolDomainView } from "@/lib/platform/domains";

export type Plan = { id: string; name: string; modules: ModuleKey[]; limits: Record<string, number> };

export type Subscription = { tenant_id: string; plan_id: string; starts_on: string; student_cap: number };

/** Planned: computed by the platform API (counts + last request time). */
export type TenantUsage = {
  tenant_id: string;
  branches_count: number;
  students_count: number;
  staff_count: number;
  last_activity_at: string;
};

export type PlatformSchool = TenantContext & { subscription: Subscription; usage: TenantUsage };

export const FLAG_STAGES = ["off", "pilot", "general", "retired"] as const;
export type FlagStage = (typeof FLAG_STAGES)[number];

export type FeatureFlag = { key: string; stage: FlagStage; description: string };
export type FeatureFlagTenant = { flag_key: string; tenant_id: string };

export const mockPlans: Plan[] = [
  { id: "plan-basic", name: "Basic", modules: ["students", "attendance"], limits: { students_cap: 500 } },
  { id: "plan-standard", name: "Standard", modules: ["students", "attendance", "fees"], limits: { students_cap: 1000 } },
  {
    id: "plan-premium",
    name: "Premium",
    modules: ["students", "attendance", "fees", "announcements", "diary", "timetable", "exams"],
    limits: { students_cap: 3000 },
  },
];

/** Console-only demo school. Logo is a simple initials SVG in public/mock/logos/. */
function extraSchool(
  n: number,
  slug: string,
  name: string,
  shortName: string,
  status: TenantStatus,
  color: string,
  enabled: ModuleKey[],
  cap: number,
): TenantContext {
  const id = `6b1d2c1e-0000-4000-8000-00000000000${n}`;
  const all: ModuleKey[] = ["students", "attendance", "fees", "announcements"];
  return {
    tenant: { id, slug, school_code: `FSS0${n}`, name, status, timezone: "Asia/Karachi", currency: "PKR" },
    branding: {
      tenant_id: id,
      short_name: shortName,
      logo_url: `/mock/logos/${slug}.svg`,
      primary_color: color,
      primary_foreground_color: "#ffffff",
      show_powered_by: true,
    },
    modules: all.map((key): TenantModule => ({
      tenant_id: id,
      module_key: key,
      enabled: enabled.includes(key),
      limits: key === "students" ? { students_cap: cap } : {},
    })),
  };
}

const consoleOnlySchools: TenantContext[] = [
  extraSchool(3, "bright-future", "Bright Future Academy", "Bright Future", "active", "#7e22ce", ["students", "attendance", "fees", "announcements"], 3000),
  extraSchool(4, "green-valley", "Green Valley School", "Green Valley", "suspended", "#0f766e", ["students", "attendance", "fees"], 1000),
  extraSchool(5, "sunrise-girls", "Sunrise Girls High School", "Sunrise", "trial", "#be123c", ["students", "attendance"], 500),
  extraSchool(6, "hilltop-model", "Hilltop Model School", "Hilltop", "active", "#c2410c", ["students", "attendance", "fees"], 1000),
];

const SUBSCRIPTIONS: Record<string, { plan_id: string; starts_on: string }> = {
  "al-noor": { plan_id: "plan-standard", starts_on: "2026-04-01" },
  "city-grammar": { plan_id: "plan-premium", starts_on: "2026-12-01" },
  "bright-future": { plan_id: "plan-premium", starts_on: "2026-01-15" },
  "green-valley": { plan_id: "plan-standard", starts_on: "2025-08-01" },
  "sunrise-girls": { plan_id: "plan-basic", starts_on: "2026-12-10" },
  "hilltop-model": { plan_id: "plan-standard", starts_on: "2026-03-01" },
};

const USAGE: Record<string, Omit<TenantUsage, "tenant_id">> = {
  "al-noor": { branches_count: 2, students_count: 1240, staff_count: 86, last_activity_at: "2026-12-22T09:15:00+05:00" },
  "city-grammar": { branches_count: 1, students_count: 410, staff_count: 31, last_activity_at: "2026-12-21T16:40:00+05:00" },
  "bright-future": { branches_count: 4, students_count: 2650, staff_count: 190, last_activity_at: "2026-12-22T08:02:00+05:00" },
  "green-valley": { branches_count: 1, students_count: 720, staff_count: 44, last_activity_at: "2026-11-03T11:20:00+05:00" },
  "sunrise-girls": { branches_count: 1, students_count: 0, staff_count: 3, last_activity_at: "2026-12-20T13:05:00+05:00" },
  "hilltop-model": { branches_count: 3, students_count: 980, staff_count: 72, last_activity_at: "2026-12-19T10:30:00+05:00" },
};

function withPlatformData(ctx: TenantContext): PlatformSchool {
  const slug = ctx.tenant.slug;
  const cap = ctx.modules.find((m) => m.module_key === "students")?.limits.students_cap ?? 0;
  return {
    ...ctx,
    subscription: { tenant_id: ctx.tenant.id, ...SUBSCRIPTIONS[slug], student_cap: cap },
    usage: { tenant_id: ctx.tenant.id, ...USAGE[slug] },
  };
}

export const mockPlatformSchools: PlatformSchool[] = [...mockTenants, ...consoleOnlySchools].map(withPlatformData);

export function findPlatformSchool(slug: string): PlatformSchool | undefined {
  return mockPlatformSchools.find((s) => s.tenant.slug === slug);
}

export function planName(planId: string): string {
  return mockPlans.find((p) => p.id === planId)?.name ?? planId;
}

const id = (slug: string) => findPlatformSchool(slug)!.tenant.id;

export const mockFeatureFlags: FeatureFlag[] = [
  { key: "attendance.qr_checkin", stage: "pilot", description: "Mark attendance by scanning a QR code on the student card." },
  { key: "fees.online_payment", stage: "off", description: "Parents pay fee challans online from the parent app." },
  { key: "parent.push_notifications", stage: "general", description: "Push notifications to the installed parent app." },
  { key: "announcements.whatsapp", stage: "pilot", description: "Send announcements to parents on WhatsApp." },
  { key: "reports.old_result_card", stage: "retired", description: "Old result card layout (replaced by the new one)." },
];

export const mockFeatureFlagTenants: FeatureFlagTenant[] = [
  { flag_key: "attendance.qr_checkin", tenant_id: id("al-noor") },
  { flag_key: "announcements.whatsapp", tenant_id: id("city-grammar") },
  { flag_key: "announcements.whatsapp", tenant_id: id("bright-future") },
];

// ---- domain settings + school domains (prototype) ---------------------------------------------
// Shapes match lib/platform/domains.ts views so mock and API screens share components.

export const mockDomainSettings: DomainSettingsView = {
  base_domain: "fslms.com",
  subdomain_pattern: "{slug}.{base}",
  custom_domains_enabled: true,
  hosting_provider: "Vercel",
  web_host: "ar-lms-web.vercel.app",
  api_host: "ar-lms-api.vercel.app",
  admin_host: "ar-lms-admin.vercel.app",
  deployment_status: "dns_pending",
  ssl_status: "pending",
  deployment_notes: "Wildcard domain to attach when fslms.com is bought.",
  ssl_notes: "",
  env_school_base_domain: "schools.example.com",
  env_platform_host: "ar-lms-admin.vercel.app",
  effective_base_domain: "fslms.com",
  base_domain_source: "settings",
  example_school_host: "fatimaschool.fslms.com",
  wildcard_host: "*.fslms.com",
  guidance: [],
  backfilled_domains: 0,
  updated_at: null,
};

function mockDomain(slug: string, over: Partial<SchoolDomainView>): SchoolDomainView {
  const host = over.host ?? `${slug}.fslms.com`;
  return {
    id: `mock-${host}`,
    host,
    kind: "platform_subdomain",
    status: "active",
    is_primary: true,
    verified_at: null,
    activated_at: "2026-12-20T09:00:00+05:00",
    verification_expires_at: null,
    last_checked_at: null,
    verification_error: null,
    url: `https://${host}`,
    ...over,
  };
}

/** Prototype domains for one mock school: automatic subdomain + one custom domain in flight. */
export function mockSchoolDomains(slug: string): DomainListView {
  const items: SchoolDomainView[] = [mockDomain(slug, {})];
  if (slug === "al-noor") {
    items.push(
      mockDomain(slug, {
        host: "portal.alnoor.edu.pk",
        kind: "custom",
        status: "pending",
        is_primary: false,
        activated_at: null,
        verification_expires_at: "2027-01-04T09:00:00+05:00",
      }),
    );
  }
  if (slug === "city-grammar") {
    items.push(
      mockDomain(slug, {
        host: "portal.citygrammar.edu.pk",
        kind: "custom",
        status: "verified",
        is_primary: false,
        activated_at: null,
        verified_at: "2026-12-27T09:00:00+05:00",
      }),
    );
  }
  return {
    items,
    base_domain: "fslms.com",
    base_domain_configured: true,
    platform_subdomain_host: `${slug}.fslms.com`,
    custom_domains_enabled: true,
  };
}
