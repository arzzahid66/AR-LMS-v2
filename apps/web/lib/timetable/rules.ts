// Weekly timetable: the pure rules (no Next.js imports) — weekday/period grid
// shaping, time display, the period form's shape and its translation into the
// API body, clash/refusal wording, and where the menu entry leads.
import { z } from "zod";
import type { components } from "@fss/api-client";
import type { Translate } from "@/lib/i18n";
import type { MessageKey } from "@/messages/en";

type S = components["schemas"];
export type TimetableEntry = S["TimetableEntry"];
export type SectionWeek = S["SectionWeek"];
export type MyToday = S["MyToday"];
export type ParentTimetable = S["ParentTimetable"];
export type ParentTimetableEntry = S["ParentTimetableEntry"];

/** The fields every reader's grid needs; office/teacher/parent payloads all fit. */
export type GridEntry = {
  weekday: number;
  period_no: number;
  start_time: string;
  end_time: string;
  subject_name: string | null;
  room: string | null;
  is_break: boolean;
  label: string | null;
};

export type Weekday = 1 | 2 | 3 | 4 | 5 | 6 | 7; // ISO: 1 = Monday .. 7 = Sunday
export const WEEKDAYS: readonly Weekday[] = [1, 2, 3, 4, 5, 6, 7];
export const MAX_PERIOD = 20;
export const ROOM_MAX = 50;
export const LABEL_MAX = 100;

export const isWeekday = (value: number): value is Weekday => WEEKDAYS.includes(value as Weekday);

/** A `?day=` value the screens may use: 1–7, else undefined (caller picks today). */
export function dayParam(value: string | undefined): Weekday | undefined {
  const n = Number(value);
  return value !== undefined && isWeekday(n) ? n : undefined;
}

/** ISO weekday of a `YYYY-MM-DD` day (the school-today string from diary rules). */
export function weekdayOf(date: string): Weekday {
  const day = new Date(`${date}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return (day === 0 ? 7 : day) as Weekday;
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/;
export const isTime = (value: string): boolean => TIME_RE.test(value);

/** `08:05:00` (API wall clock) -> `8:05 AM`; anything odd passes through. */
export function formatTime(value: string): string {
  const match = TIME_RE.exec(value);
  if (!match) return value;
  const hour = Number(match[1]);
  const suffix = hour < 12 ? "AM" : "PM";
  return `${hour % 12 === 0 ? 12 : hour % 12}:${match[2]} ${suffix}`;
}

export const timeRange = (entry: Pick<GridEntry, "start_time" | "end_time">): string =>
  `${formatTime(entry.start_time)} – ${formatTime(entry.end_time)}`;

/** Week order: weekday, then period number, then start time (the API's order). */
export function sortEntries<T extends GridEntry>(entries: readonly T[]): T[] {
  return [...entries].sort(
    (a, b) => a.weekday - b.weekday || a.period_no - b.period_no || a.start_time.localeCompare(b.start_time),
  );
}

/**
 * Columns a week view shows: Monday–Saturday always (the usual school week),
 * Sunday only when a period actually sits there — an empty Sunday column
 * would waste a seventh of the printed page.
 */
export function visibleDays(entries: readonly GridEntry[]): Weekday[] {
  return entries.some((e) => e.weekday === 7) ? [...WEEKDAYS] : WEEKDAYS.slice(0, 6);
}

/**
 * Grid rows: every period number in use, padded to at least `minRows` so an
 * empty section still offers cells to build into. Never past the API cap.
 */
export function periodRows(entries: readonly GridEntry[], minRows = 8): number[] {
  const highest = entries.reduce((max, e) => Math.max(max, e.period_no), 0);
  const count = Math.min(MAX_PERIOD, Math.max(minRows, highest));
  return Array.from({ length: count }, (_, i) => i + 1);
}

export const entryAt = <T extends GridEntry>(entries: readonly T[], weekday: number, period: number): T | undefined =>
  entries.find((e) => e.weekday === weekday && e.period_no === period);

/** Entries grouped under each visible day, week order kept (mobile day lists). */
export function groupByDay<T extends GridEntry>(
  entries: readonly T[],
): { weekday: Weekday; entries: T[] }[] {
  const sorted = sortEntries(entries);
  return visibleDays(sorted).map((weekday) => ({
    weekday,
    entries: sorted.filter((e) => e.weekday === weekday),
  }));
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const uuidParam = (value: string | undefined): string | undefined =>
  value && UUID_RE.test(value) ? value : undefined;

/**
 * The period form (office build/edit). One schema for the browser (instant
 * messages) and the server action (the API checks again, clashes included).
 * `entry_id` empty = create, set = replace that entry whole.
 */
export function timetableSchema(t: Translate) {
  return z
    .object({
      entry_id: z.string().refine((v) => v === "" || UUID_RE.test(v), t("tt.err.gone")),
      section_id: z.string().refine((v) => UUID_RE.test(v), t("tt.err.target")),
      weekday: z.string().refine((v) => isWeekday(Number(v)) && /^[1-7]$/.test(v), t("tt.err.weekday")),
      period_no: z
        .string()
        .refine((v) => /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= MAX_PERIOD, t("tt.err.period")),
      start_time: z.string().refine(isTime, t("tt.err.times")),
      end_time: z.string().refine(isTime, t("tt.err.times")),
      subject_id: z.string(),
      staff_id: z.string(),
      room: z.string().trim().max(ROOM_MAX, t("tt.err.room")),
      is_break: z.string().optional(),
      label: z.string().trim().max(LABEL_MAX, t("tt.err.label")),
    })
    .superRefine((v, ctx) => {
      if (isTime(v.start_time) && isTime(v.end_time) && v.end_time <= v.start_time) {
        ctx.addIssue({ code: "custom", path: ["end_time"], message: t("tt.err.timeOrder") });
      }
      if (v.is_break !== "on") {
        if (!UUID_RE.test(v.subject_id)) {
          ctx.addIssue({ code: "custom", path: ["subject_id"], message: t("tt.err.subject") });
        }
        if (!UUID_RE.test(v.staff_id)) {
          ctx.addIssue({ code: "custom", path: ["staff_id"], message: t("tt.err.teacher") });
        }
      }
      if (v.room.includes("\0")) ctx.addIssue({ code: "custom", path: ["room"], message: t("tt.err.room") });
      if (v.label.includes("\0")) ctx.addIssue({ code: "custom", path: ["label"], message: t("tt.err.label") });
    });
}

export type TimetableForm = z.infer<ReturnType<typeof timetableSchema>>;

/** Form values -> the exact API body (a break names no subject/teacher). */
export function timetableBody(v: TimetableForm): S["TimetableIn"] {
  const isBreak = v.is_break === "on";
  return {
    section_id: v.section_id,
    weekday: Number(v.weekday),
    period_no: Number(v.period_no),
    start_time: v.start_time,
    end_time: v.end_time,
    subject_id: isBreak ? null : v.subject_id,
    staff_id: isBreak ? null : v.staff_id,
    room: v.room === "" ? null : v.room,
    is_break: isBreak,
    label: v.label === "" ? null : v.label,
  };
}

/**
 * The API's refusal in plain words. A 409 is a clash the database refused:
 * the detail names which one (section overlap, teacher overlap, period
 * number taken) so the office knows what to move.
 */
export function timetableErrorKey(status: number, detail: string): MessageKey {
  if (status === 409) {
    if (detail.includes("teacher already")) return "tt.err.clashTeacher";
    if (detail.includes("period number")) return "tt.err.clashPeriod";
    if (detail.includes("section already")) return "tt.err.clashSection";
    return "tt.err.clash";
  }
  if (status === 422) {
    if (detail.includes("not taught")) return "tt.err.subjectNotTaught";
    if (detail.includes("belong to the section")) return "tt.err.teacherBranch";
    if (detail.includes("must be active")) return "tt.err.teacherInactive";
    if (detail.includes("end_time")) return "tt.err.timeOrder";
    return "tt.err.invalid";
  }
  if (status === 404) return "tt.err.gone";
  if (status === 403) return "tt.err.off";
  return "sch.err.generic";
}

/** Where the timetable menu entry leads in the office area: the section grid
 *  with `timetable.manage`, else one's own teacher week. Null = no entry. */
export function timetableHref(permissions: readonly string[]): string | null {
  if (permissions.includes("timetable.manage")) return "/admin/timetable";
  return permissions.includes("timetable.view") ? "/admin/my-timetable" : null;
}

/** Office grid link keeping the chosen section (and mobile day). */
export function officeTimetableHref(section?: string, day?: Weekday): string {
  const q = new URLSearchParams();
  if (section) q.set("section", section);
  if (day) q.set("day", String(day));
  return q.size ? `/admin/timetable?${q}` : "/admin/timetable";
}

/** Suggested times for a new period: straight after the previous period that
 *  day (40 minutes), else the school-morning default 8:00–8:40. */
export function suggestedTimes(
  entries: readonly GridEntry[],
  weekday: number,
  period: number,
): { start: string; end: string } {
  const previous = entries
    .filter((e) => e.weekday === weekday && e.period_no < period)
    .sort((a, b) => b.period_no - a.period_no)[0];
  const start = previous ? previous.end_time.slice(0, 5) : "08:00";
  const [h, m] = start.split(":").map(Number);
  const endMinutes = Math.min(23 * 60 + 59, (h ?? 8) * 60 + (m ?? 0) + 40);
  const end = `${String(Math.floor(endMinutes / 60)).padStart(2, "0")}:${String(endMinutes % 60).padStart(2, "0")}`;
  return { start, end };
}

/** A `?add=2-3` value (weekday-period) the office grid links carry. */
export function addParam(value: string | undefined): { weekday: Weekday; period: number } | undefined {
  const match = /^([1-7])-(\d{1,2})$/.exec(value ?? "");
  if (!match) return undefined;
  const period = Number(match[2]);
  return period >= 1 && period <= MAX_PERIOD ? { weekday: Number(match[1]) as Weekday, period } : undefined;
}
