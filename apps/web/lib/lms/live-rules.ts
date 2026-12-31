import { z } from "zod";
import type { components } from "@fss/api-client";
import { uuidParam } from "@/lib/diary/rules";
import type { Translate } from "@/lib/i18n";
import { canManageLessons, isHttpsLink } from "@/lib/lms/rules";
import type { MessageKey } from "@/messages/en";

// Pure live-class rules (no Next.js imports): edit rights, status
// filter, countdown wording, form schema and refusal wording. The
// API re-checks everything (module, flag, branch/assignment scope,
// overlap, join window — the meeting link only arrives when this
// caller may have it).

type S = components["schemas"];
export type LiveClass = S["LiveClassOut"];
export type LiveStatus = LiveClass["status"];
export type ChildLiveClasses = S["ChildLiveClassesOut"];

export { uuidParam };

/** Menu entry: the shared office screen, else none (accountants hold no lms right). */
export function liveClassesHref(permissions: readonly string[]): string | null {
  return permissions.includes("lms.view") ||
    permissions.includes("lms.write") ||
    canManageLessons(permissions)
    ? "/admin/live-classes"
    : null;
}

/**
 * May this login change this session (edit/cancel)? Cancelled and
 * completed are locked; the office (manage) may touch anyone's, a
 * write-only teacher only their own (the API says whose by giving
 * them the meeting link and listing only their sessions). The API
 * re-checks branch + assignment scope either way.
 */
export function canEditLiveClass(
  permissions: readonly string[],
  session: Pick<LiveClass, "status" | "meeting_url">,
): boolean {
  if (session.status === "cancelled" || session.status === "completed") return false;
  if (canManageLessons(permissions)) return true;
  return permissions.includes("lms.write") && session.meeting_url !== null;
}

/**
 * May this login see who tapped Join (names)? The office (manage)
 * and the host teacher — the API gives the host the meeting link and
 * lists only their sessions, so write + link means "mine". Unlike
 * editing, this stays open after the class ends: that is when the
 * teacher checks who came. The API re-checks and 404s anyone else.
 */
export function canSeeLiveAttendance(
  permissions: readonly string[],
  session: Pick<LiveClass, "meeting_url">,
): boolean {
  if (canManageLessons(permissions)) return true;
  return permissions.includes("lms.write") && session.meeting_url !== null;
}

export type LiveAttendance = S["LiveAttendanceOut"];

/**
 * Show the reminder chip/hint only while it is still ahead: a
 * scheduled class whose reminder time has not arrived yet. Inside
 * the join window (reminder_at reached) the reminder is already due
 * or sent, so "will get / set for" copy would be stale; live,
 * completed and cancelled classes get no chip either (cancelled
 * also has reminder_at null).
 */
export function showLiveReminder(
  session: Pick<LiveClass, "status" | "reminder_at">,
  nowMs: number = Date.now(),
): boolean {
  return (
    session.status === "scheduled" &&
    Boolean(session.reminder_at) &&
    new Date(session.reminder_at as string).getTime() > nowMs
  );
}

/** The status filter the screen asked for; anything else means all. */
export function liveStatusParam(value: string | undefined): LiveStatus | undefined {
  return value === "scheduled" || value === "live" || value === "completed" || value === "cancelled"
    ? value
    : undefined;
}

/** "2d 3h" / "2h 5m" / "5m" / "under a minute" pieces for starts-in. */
export function countdownText(startsAt: string, nowMs: number): string {
  const minutes = Math.floor((new Date(startsAt).getTime() - nowMs) / 60000);
  if (minutes < 1) return "1m";
  const days = Math.floor(minutes / 1440);
  const hours = Math.floor((minutes % 1440) / 60);
  const mins = minutes % 60;
  if (days > 0) return hours > 0 ? `${days}d ${hours}h` : `${days}d`;
  if (hours > 0) return mins > 0 ? `${hours}h ${mins}m` : `${hours}h`;
  return `${mins}m`;
}

/**
 * A datetime-local value ("2026-12-30T10:00") read as Pakistan wall
 * time (the display zone everywhere in the app) -> ISO for the API.
 * Anything else is null.
 */
export function pktIso(value: string): string | null {
  if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?$/.test(value)) return null;
  const iso = `${value.length === 16 ? `${value}:00` : value}+05:00`;
  return Number.isNaN(new Date(iso).getTime()) ? null : new Date(iso).toISOString();
}

/** An ISO instant -> the datetime-local value in Pakistan wall time. */
export function pktLocalValue(iso: string): string {
  const parts = new Intl.DateTimeFormat("en-CA", {
    timeZone: "Asia/Karachi",
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23",
  }).formatToParts(new Date(iso));
  const get = (type: string) => parts.find((p) => p.type === type)?.value ?? "00";
  return `${get("year")}-${get("month")}-${get("day")}T${get("hour")}:${get("minute")}`;
}

/** Schedule a class, or edit one (session_id present). One schema for browser + action. */
export function liveClassSchema(t: Translate) {
  return z
    .object({
      session_id: z.string().default(""),
      section_id: z.string().default(""),
      subject_id: z.string().default(""),
      teacher_id: z.string().default(""),
      title: z.string().trim().min(1, t("live.err.title")).max(200),
      meeting_url: z
        .string()
        .trim()
        .max(2000)
        .refine((v) => isHttpsLink(v), t("live.err.link")),
      starts_at: z.string().refine((v) => pktIso(v) !== null, t("live.err.window")),
      ends_at: z.string().refine((v) => pktIso(v) !== null, t("live.err.window")),
      notes: z.string().trim().max(2000).default(""),
      audience: z.enum(["section", "selected"]).default("section"),
      // Creating: one class or a weekly series. Editing a series
      // occurrence: this one only, or this and future ones.
      repeat: z.enum(["once", "weekly"]).default("once"),
      occurrences: z.string().default("8"),
      apply_scope: z.enum(["single", "future"]).default("single"),
      // Comma-joined student ids from the picker checkboxes.
      student_ids: z.string().default(""),
    })
    .superRefine((form, ctx) => {
      if (!form.session_id) {
        // Creating needs a target; editing never moves section/subject/teacher.
        if (uuidParam(form.section_id) !== form.section_id) {
          ctx.addIssue({ code: "custom", path: ["section_id"], message: t("live.err.target") });
        }
        if (uuidParam(form.subject_id) !== form.subject_id) {
          ctx.addIssue({ code: "custom", path: ["subject_id"], message: t("live.err.target") });
        }
      }
      if (!form.session_id && form.repeat === "weekly") {
        const n = Number(form.occurrences);
        if (!Number.isInteger(n) || n < 2 || n > 52) {
          ctx.addIssue({ code: "custom", path: ["occurrences"], message: t("live.err.occurrences") });
        }
      }
      if (form.audience === "selected" && parseStudentIds(form.student_ids).length === 0) {
        ctx.addIssue({ code: "custom", path: ["student_ids"], message: t("live.err.students") });
      }
      const starts = pktIso(form.starts_at);
      const ends = pktIso(form.ends_at);
      if (starts && ends) {
        const span = new Date(ends).getTime() - new Date(starts).getTime();
        if (span <= 0 || span > 12 * 60 * 60 * 1000) {
          ctx.addIssue({ code: "custom", path: ["ends_at"], message: t("live.err.window") });
        }
      }
    });
}
export type LiveClassForm = z.infer<ReturnType<typeof liveClassSchema>>;

/** Picker checkbox values -> clean uuid list (junk dropped, deduped). */
export function parseStudentIds(value: string): string[] {
  return [...new Set(value.split(",").map((v) => v.trim()))].filter(
    (v) => uuidParam(v) === v,
  );
}

export function liveClassCreateBody(form: LiveClassForm): S["LiveClassIn"] {
  return {
    section_id: form.section_id,
    subject_id: form.subject_id,
    teacher_id: form.teacher_id || null,
    title: form.title,
    meeting_url: form.meeting_url,
    starts_at: pktIso(form.starts_at) as string,
    ends_at: pktIso(form.ends_at) as string,
    notes: form.notes || null,
    audience: form.audience,
    student_ids: form.audience === "selected" ? parseStudentIds(form.student_ids) : [],
  };
}

export function liveClassSeriesBody(form: LiveClassForm): S["LiveClassSeriesIn"] {
  return { ...liveClassCreateBody(form), occurrences: Number(form.occurrences) };
}

export function liveClassUpdateBody(form: LiveClassForm): S["LiveClassFields"] {
  return {
    title: form.title,
    meeting_url: form.meeting_url,
    starts_at: pktIso(form.starts_at) as string,
    ends_at: pktIso(form.ends_at) as string,
    notes: form.notes || null,
    audience: form.audience,
    student_ids: form.audience === "selected" ? parseStudentIds(form.student_ids) : [],
  };
}


/** Plain words for an API refusal; the detail text is matched, never shown raw. */
export function liveClassErrorKey(status: number, detail: string): MessageKey {
  if (status === 404) return "live.err.notFound";
  if (status === 403) return "live.err.noAccess";
  if (status === 409 && detail.includes("already has")) return "live.err.overlap";
  if (status === 409 && detail.includes("not part of a series")) return "live.err.notSeries";
  if (status === 409 && detail.includes("join window")) return "live.err.joinWindow";
  if (status === 409) return "live.err.state";
  if (status === 422 && detail.includes("past")) return "live.err.past";
  if (status === 422 && detail.includes("not taught")) return "live.err.notTaught";
  if (status === 422 && detail.includes("student")) return "live.err.students";
  if (status === 422 && detail.includes("teacher")) return "live.err.teacher";
  if (status === 422 && detail.includes("https")) return "live.err.link";
  if (status === 422 && detail.includes("end")) return "live.err.window";
  return "live.err.generic";
}
