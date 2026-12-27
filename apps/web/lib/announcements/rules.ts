// Announcements: the pure rules (no Next.js imports) — audience labels, the form's
// shape and its translation into the API body, publish-time conversion, day grouping.
import { z } from "zod";
import type { components } from "@fss/api-client";
import type { Translate } from "@/lib/i18n";
import type { MessageKey } from "@/messages/en";

type S = components["schemas"];
export type Announcement = S["AnnouncementOut"];
export type AnnouncementPage = S["AnnouncementPage"];
export type AudienceType = Announcement["audience_type"];

export const TITLE_MAX = 200;
export const BODY_MAX = 5000;
// The API counts characters (code points), not UTF-16 units.
export const charCount = (v: string) => Array.from(v).length;

/** System roles every school has; the role picker falls back to these when the caller
 *  may not list roles (no `roles.view`). Custom roles need the real list. */
export const SYSTEM_ROLE_KEYS = ["admin", "principal", "teacher", "accountant", "parent", "student"] as const;

const ROLE_LABEL: Record<string, MessageKey> = {
  admin: "ann.role.admin",
  principal: "ann.role.principal",
  teacher: "ann.role.teacher",
  accountant: "ann.role.accountant",
  parent: "ann.role.parent",
  student: "ann.role.student",
};

/** "Parents", "Teachers", or a custom role's name when the caller could list roles. */
export function roleLabel(t: Translate, key: string, names?: ReadonlyMap<string, string>): string {
  const known = ROLE_LABEL[key];
  return names?.get(key) ?? (known ? t(known) : key);
}

/** The audience chip: "Whole school", "Main Campus only", "Class 5 - A", "Parents · Main". */
export function audienceLabel(t: Translate, a: Announcement, roleNames?: ReadonlyMap<string, string>): string {
  switch (a.audience_type) {
    case "all":
      return a.branch_name ? t("ann.aud.branch", { branch: a.branch_name }) : t("ann.aud.school");
    case "class":
      return t("ann.aud.class", { class: a.class_name ?? "" });
    case "section":
      return t("ann.aud.section", { class: a.class_name ?? "", section: a.section_name ?? "" });
    case "role": {
      const role = roleLabel(t, a.audience_role ?? "", roleNames);
      return a.branch_name ? t("ann.aud.roleBranch", { role, branch: a.branch_name }) : t("ann.aud.role", { role });
    }
  }
}

/** The form's audience choices. "school" and "branch" are both API `all` (branch narrows it). */
export const FORM_AUDIENCES = ["school", "branch", "class", "section", "role"] as const;
export type FormAudience = (typeof FORM_AUDIENCES)[number];

export function formAudienceOf(a: Announcement): FormAudience {
  if (a.audience_type === "all") return a.branch_id ? "branch" : "school";
  return a.audience_type;
}

const LOCAL_DT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/;

/** A `datetime-local` value read as school time (Asia/Karachi, UTC+5, no DST) -> ISO for the API. */
export function publishAtIso(local: string): string | null {
  if (!LOCAL_DT.test(local)) return null;
  const withSeconds = local.length === 16 ? `${local}:00` : local;
  const ms = Date.parse(`${withSeconds}+05:00`);
  return Number.isNaN(ms) ? null : new Date(ms).toISOString();
}

/** An API instant -> the `datetime-local` value in school time (for pre-filling the edit form). */
export function publishAtLocal(iso: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

/** The calendar day (school time) an instant falls on: "2026-12-27". */
export function karachiDay(iso: string): string {
  return new Intl.DateTimeFormat("en-CA", { timeZone: "Asia/Karachi", year: "numeric", month: "2-digit", day: "2-digit" }).format(
    new Date(iso),
  );
}

/** Newest-first items grouped under their publish day, order kept. */
export function groupByDay<T extends { publish_at: string }>(items: readonly T[]): { day: string; items: T[] }[] {
  const groups: { day: string; items: T[] }[] = [];
  for (const item of items) {
    const day = karachiDay(item.publish_at);
    const last = groups[groups.length - 1];
    if (last && last.day === day) last.items.push(item);
    else groups.push({ day, items: [item] });
  }
  return groups;
}

/**
 * The create/edit form. One schema for the browser (instant messages) and the server
 * action (the API checks again). `publish_mode`: now (create: omit, edit: send now),
 * keep (edit only: omit, the API keeps the old time), later (send `publish_at`).
 */
export function announcementSchema(t: Translate) {
  const text = (max: number, key: MessageKey) =>
    z
      .string()
      .trim()
      .refine((v) => charCount(v) >= 1 && charCount(v) <= max && !v.includes("\0"), t(key));
  return z
    .object({
      title: text(TITLE_MAX, "ann.err.title"),
      body: text(BODY_MAX, "ann.err.body"),
      audience: z.enum(FORM_AUDIENCES),
      branch_id: z.string(),
      class_id: z.string(),
      section_id: z.string(),
      audience_role: z.string(),
      publish_mode: z.enum(["now", "keep", "later"]),
      publish_at: z.string(),
    })
    .superRefine((v, ctx) => {
      const bad = (path: string, message: string) => ctx.addIssue({ code: "custom", path: [path], message });
      if (v.audience === "branch" && !v.branch_id) bad("branch_id", t("ann.err.target"));
      if (v.audience === "class" && !v.class_id) bad("class_id", t("ann.err.target"));
      if (v.audience === "section" && !v.section_id) bad("section_id", t("ann.err.target"));
      if (v.audience === "role" && !v.audience_role) bad("audience_role", t("ann.err.target"));
      if (v.publish_mode === "later" && !publishAtIso(v.publish_at)) bad("publish_at", t("ann.err.publishAt"));
    });
}

export type AnnouncementForm = z.infer<ReturnType<typeof announcementSchema>>;

/** Form values -> the exact API body: only the chosen audience's target fields are set. */
export function announcementBody(v: AnnouncementForm, now: Date = new Date()): S["AnnouncementIn"] {
  const publish_at = v.publish_mode === "later" ? publishAtIso(v.publish_at) : v.publish_mode === "now" ? now.toISOString() : null;
  const base = { title: v.title, body: v.body, publish_at };
  switch (v.audience) {
    case "school":
      return { ...base, audience_type: "all", branch_id: null, class_id: null, section_id: null, audience_role: null };
    case "branch":
      return { ...base, audience_type: "all", branch_id: v.branch_id, class_id: null, section_id: null, audience_role: null };
    case "class":
      return { ...base, audience_type: "class", branch_id: null, class_id: v.class_id, section_id: null, audience_role: null };
    case "section":
      return { ...base, audience_type: "section", branch_id: null, class_id: null, section_id: v.section_id, audience_role: null };
    case "role":
      return {
        ...base,
        audience_type: "role",
        branch_id: v.branch_id || null,
        class_id: null,
        section_id: null,
        audience_role: v.audience_role,
      };
  }
}

/** The API's refusal in plain words. */
export function announcementErrorKey(status: number, detail: string): MessageKey {
  if (status === 403 && detail.includes("school-wide")) return "ann.err.schoolWide";
  if (status === 403) return "ann.err.off";
  if (status === 404) return "ann.err.targetGone";
  if (status === 422 && detail.includes("audience_role")) return "ann.err.roleGone";
  return "sch.err.generic";
}
