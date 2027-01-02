// Validation for the Super Admin forms (zod). Same rules as the platform API (apps/api/app/platform/*.py);
// the API stays the real check. Used by the browser forms and again by the server actions.
import { z } from "zod";
import type { Translate } from "@/lib/i18n";
import { DEPLOYMENT_STATUSES, SSL_STATUSES, isPlainHostname, isValidPattern, normalizeHostInput } from "@/lib/platform/domains";

export const SLUG_RE = /^[a-z0-9]+(-[a-z0-9]+)*$/;
export const HOST_RE = /^(?=.{1,253}$)([a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?\.)*[a-z0-9]([a-z0-9-]{0,61}[a-z0-9])?$/;
export const COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export const USERNAME_RE = /^[A-Za-z0-9._@-]{1,64}$/;
export const PLAN_KEY_RE = /^[a-z][a-z0-9_-]{1,39}$/;
export const FLAG_KEY_RE = /^[a-z][a-z0-9_]*$/;
export const MODULE_KEYS = ["students", "attendance", "fees", "announcements", "diary", "timetable", "exams", "payroll", "idcards", "certificates", "syllabus", "namaz", "questionbank", "lms", "onlineexams", "aitutor", "website", "shop"] as const;
export const REASON_MIN = 3;
export const REASON_MAX = 500;
export const TOTP_RE = /^\d{6}$/;

export const loginSchema = (t: Translate) =>
  z.object({
    email: z.string().trim().min(3, t("platform.err.emailRequired")).max(254, t("platform.err.emailRequired")),
    password: z.string().min(1, t("auth.err.passwordRequired")).max(128, t("auth.err.invalidLogin")),
  });

export const totpSchema = (t: Translate) =>
  z.object({ code: z.string().trim().regex(TOTP_RE, t("platform.err.code")) });

export const reasonSchema = (t: Translate) =>
  z.object({
    reason: z
      .string()
      .trim()
      .min(REASON_MIN, t("platform.err.reason", { min: String(REASON_MIN) }))
      .max(REASON_MAX, t("platform.err.reasonLong", { max: String(REASON_MAX) })),
  });

const optionalText = (max: number, message: string) =>
  z.string().trim().max(max, message).transform((v) => (v === "" ? undefined : v)).optional();

export const createSchoolSchema = (t: Translate) =>
  z.object({
    slug: z.string().trim().min(1, t("platform.err.slug")).max(63, t("platform.err.slug")).regex(SLUG_RE, t("platform.err.slug"))
      // fssNN is a school code (made automatically); as a slug it would shadow that school's code link.
      .refine((v) => !/^fss[0-9]{2,}$/.test(v), t("platform.err.slugSchoolCode")),
    host: z
      .string()
      .trim()
      .toLowerCase()
      .refine((v) => v === "" || HOST_RE.test(v), t("platform.err.host"))
      .transform((v) => (v === "" ? undefined : v))
      .optional(),
    name: z.string().trim().min(1, t("platform.err.name")).max(200, t("platform.err.name")),
    short_name: optionalText(60, t("platform.err.shortName")),
    primary_color: z.string().trim().regex(COLOR_RE, t("platform.err.color")),
    gradient_color: z.string().trim().regex(COLOR_RE, t("platform.err.color")),
    background_color: z.string().trim().regex(COLOR_RE, t("platform.err.color")),
    success_color: z.string().trim().regex(COLOR_RE, t("platform.err.color")),
    warning_color: z.string().trim().regex(COLOR_RE, t("platform.err.color")),
    primary_foreground_color: z.string().trim().regex(COLOR_RE, t("platform.err.color")),
    status: z.enum(["trial", "active"]),
    plan_id: z.string().trim().transform((v) => (v === "" ? undefined : v)).optional(),
    admin_username: z.string().trim().regex(USERNAME_RE, t("platform.err.username")),
    admin_email: optionalText(254, t("platform.err.email")),
  });

export const brandingSchema = (t: Translate) =>
  z.object({
    name: z.string().trim().min(1, t("platform.err.name")).max(200, t("platform.err.name")),
    short_name: z.string().trim().min(1, t("platform.err.shortName")).max(60, t("platform.err.shortName")),
    primary_color: z.string().trim().regex(COLOR_RE, t("platform.err.color")),
    gradient_color: z.string().trim().regex(COLOR_RE, t("platform.err.color")),
    background_color: z.string().trim().regex(COLOR_RE, t("platform.err.color")),
    success_color: z.string().trim().regex(COLOR_RE, t("platform.err.color")),
    warning_color: z.string().trim().regex(COLOR_RE, t("platform.err.color")),
    primary_foreground_color: z.string().trim().regex(COLOR_RE, t("platform.err.color")),
    show_powered_by: z.string().optional(), // checkbox: "on" or missing
  });

export const planSchema = (t: Translate, creating: boolean) =>
  z.object({
    key: creating ? z.string().trim().regex(PLAN_KEY_RE, t("platform.err.planKey")) : z.string().optional(),
    name: z.string().trim().min(1, t("platform.err.name")).max(100, t("platform.err.planName")),
    students_cap: z
      .string()
      .trim()
      .regex(/^\d{1,7}$/, t("platform.err.cap")),
  });

export const flagSchema = (t: Translate) =>
  z.object({
    key: z.string().trim().min(1, t("platform.err.flagKey")).max(60, t("platform.err.flagKey")).regex(FLAG_KEY_RE, t("platform.err.flagKey")),
    description: z.string().trim().max(300, t("platform.err.description")),
  });

// ---- domain settings + custom domains (Settings → Domains, school Domains card) ----------------
// Mirrors apps/api/app/platform/domains.py; the API stays the real check (reserved labels,
// platform namespace, duplicates and conflicts are only known server-side).

const optionalHost = (message: string) =>
  z
    .string()
    .trim()
    .max(320, message)
    .refine((v) => v === "" || isPlainHostname(v), message)
    .transform((v) => (v === "" ? null : normalizeHostInput(v)));

export const domainSettingsSchema = (t: Translate) =>
  z.object({
    base_domain: optionalHost(t("domains.err.base")),
    subdomain_pattern: z
      .string()
      .trim()
      .toLowerCase()
      .max(120, t("domains.err.pattern"))
      .refine(isValidPattern, t("domains.err.pattern")),
    custom_domains_enabled: z.string().optional(), // checkbox: "on" or missing
    hosting_provider: z
      .string()
      .trim()
      .max(80, t("domains.err.provider"))
      .transform((v) => (v === "" ? null : v)),
    web_host: optionalHost(t("domains.err.host")),
    api_host: optionalHost(t("domains.err.host")),
    admin_host: optionalHost(t("domains.err.host")),
    deployment_status: z.enum(DEPLOYMENT_STATUSES),
    ssl_status: z.enum(SSL_STATUSES),
    deployment_notes: z
      .string()
      .trim()
      .max(1000, t("domains.err.notes"))
      .transform((v) => (v === "" ? null : v)),
    ssl_notes: z
      .string()
      .trim()
      .max(1000, t("domains.err.notes"))
      .transform((v) => (v === "" ? null : v)),
  });

export const customDomainSchema = (t: Translate) =>
  z.object({
    host: z
      .string()
      .trim()
      .max(320, t("domains.err.customHost"))
      .refine(isPlainHostname, t("domains.err.customHost"))
      .transform(normalizeHostInput),
  });
