// Daily diary: the pure rules (no Next.js imports) — dates and the edit window,
// the entry form's shape and its translation into the API body, the teacher's
// section+subject slots, day grouping for parents, and office filter links.
import { z } from "zod";
import type { components } from "@fss/api-client";
import { charCount, karachiDay } from "@/lib/announcements/rules";
import type { Translate } from "@/lib/i18n";
import type { MessageKey } from "@/messages/en";

type S = components["schemas"];
export type DiaryEntry = S["ParentDiaryEntry"]; // shared fields; author_staff_id is office-only
export type DiaryPage = S["DiaryPage"];

export const HOMEWORK_MAX = 2000;
export const NOTE_MAX = 1000;

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;

/** A real calendar day in `YYYY-MM-DD` form (rejects 2026-02-31). */
export function isDiaryDate(value: string): boolean {
  if (!DATE_RE.test(value)) return false;
  const d = new Date(`${value}T00:00:00Z`);
  return !Number.isNaN(d.getTime()) && d.toISOString().slice(0, 10) === value;
}

/** Today in school time (Asia/Karachi), matching the API's edit-window clock. */
export const schoolToday = (now: Date = new Date()): string => karachiDay(now.toISOString());

/** `2026-12-27` shifted by whole days, still `YYYY-MM-DD`. */
export function shiftDate(date: string, days: number): string {
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(d.getUTCDate() + days);
  return d.toISOString().slice(0, 10);
}

/** Where a diary day stands: writable on the day and the next day, locked after,
 *  and never writable in the future (the API answers 409 / 422 the same way). */
export function dateState(date: string, today: string): "future" | "editable" | "locked" {
  if (date > today) return "future";
  return date >= shiftDate(today, -1) ? "editable" : "locked";
}

/** A `?date=` value the screens may use: a real day, else today. */
export function diaryDateParam(value: string | undefined, today: string): string {
  return value && isDiaryDate(value) ? value : today;
}

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const uuidParam = (value: string | undefined): string | undefined =>
  value && UUID_RE.test(value) ? value : undefined;

/**
 * The entry form (teacher slot, office write/edit). One schema for the browser
 * (instant messages) and the server action (the API checks again).
 */
export function diarySchema(t: Translate) {
  return z
    .object({
      section_id: z.string().refine((v) => UUID_RE.test(v), t("diary.err.target")),
      subject_id: z.string().refine((v) => UUID_RE.test(v), t("diary.err.target")),
      entry_date: z.string().refine(isDiaryDate, t("diary.err.date")),
      homework: z
        .string()
        .trim()
        .refine((v) => charCount(v) >= 1 && charCount(v) <= HOMEWORK_MAX && !v.includes("\0"), t("diary.err.homework")),
      note: z
        .string()
        .trim()
        .refine((v) => charCount(v) <= NOTE_MAX && !v.includes("\0"), t("diary.err.note")),
      due_date: z.string(),
    })
    .superRefine((v, ctx) => {
      if (v.due_date !== "" && (!isDiaryDate(v.due_date) || v.due_date < v.entry_date)) {
        ctx.addIssue({ code: "custom", path: ["due_date"], message: t("diary.err.dueDate") });
      }
    });
}

export type DiaryForm = z.infer<ReturnType<typeof diarySchema>>;

/** Form values -> the exact API upsert body (empty optional fields become null). */
export function diaryBody(v: DiaryForm): S["DiaryIn"] {
  return {
    section_id: v.section_id,
    subject_id: v.subject_id,
    entry_date: v.entry_date,
    homework: v.homework,
    note: v.note === "" ? null : v.note,
    due_date: v.due_date === "" ? null : v.due_date,
  };
}

/** The API's refusal in plain words. */
export function diaryErrorKey(status: number, detail: string): MessageKey {
  if (status === 409) return "diary.err.locked";
  if (status === 422 && detail.includes("future")) return "diary.err.future";
  if (status === 404) return "diary.err.gone";
  if (status === 403) return "diary.err.off";
  return "sch.err.generic";
}

/** Newest-first entries grouped under their diary day, order kept (parent list). */
export function groupEntriesByDay<T extends { entry_date: string }>(items: readonly T[]): { day: string; items: T[] }[] {
  const groups: { day: string; items: T[] }[] = [];
  for (const item of items) {
    const last = groups[groups.length - 1];
    if (last && last.day === item.entry_date) last.items.push(item);
    else groups.push({ day: item.entry_date, items: [item] });
  }
  return groups;
}

/** One writable slot on the teacher screen: a section + subject the teacher may write. */
export type DiarySlot = {
  sectionId: string;
  sectionName: string;
  classId: string;
  className: string;
  subjectId: string;
  subjectName: string;
  /** True when the section is the teacher's own class (any subject may be written). */
  classTeacher: boolean;
};

type ClassTeacherLike = { section_id: string; section_name: string; class_id: string; class_name: string };
type TeachingLike = ClassTeacherLike & { subject_id: string; subject_name: string };
type ClassLike = { id: string; subject_ids: readonly string[] };
type SubjectLike = { id: string; name: string };

/**
 * The teacher's slots: every teaching assignment, plus — for each section where
 * they are class teacher — every subject that class teaches (the API allows any
 * subject there). A class-teacher section whose subjects cannot be listed adds
 * only its assigned subjects. De-duplicated, sorted class → section → subject.
 */
export function teacherSlots(
  classTeacherOf: readonly ClassTeacherLike[],
  teaching: readonly TeachingLike[],
  classes: readonly ClassLike[],
  subjects: readonly SubjectLike[],
): DiarySlot[] {
  const subjectName = new Map(subjects.map((s) => [s.id, s.name]));
  const classSubjects = new Map(classes.map((c) => [c.id, c.subject_ids]));
  const slots = new Map<string, DiarySlot>();
  const add = (slot: DiarySlot) => {
    const key = `${slot.sectionId}:${slot.subjectId}`;
    const existing = slots.get(key);
    if (existing) existing.classTeacher = existing.classTeacher || slot.classTeacher;
    else slots.set(key, slot);
  };
  for (const row of teaching) {
    add({
      sectionId: row.section_id,
      sectionName: row.section_name,
      classId: row.class_id,
      className: row.class_name,
      subjectId: row.subject_id,
      subjectName: row.subject_name,
      classTeacher: false,
    });
  }
  for (const row of classTeacherOf) {
    for (const subjectId of classSubjects.get(row.class_id) ?? []) {
      const name = subjectName.get(subjectId);
      if (!name) continue;
      add({
        sectionId: row.section_id,
        sectionName: row.section_name,
        classId: row.class_id,
        className: row.class_name,
        subjectId,
        subjectName: name,
        classTeacher: true,
      });
    }
  }
  const byText = (a: string, b: string) => a.localeCompare(b, undefined, { numeric: true });
  return [...slots.values()].sort(
    (a, b) => byText(a.className, b.className) || byText(a.sectionName, b.sectionName) || byText(a.subjectName, b.subjectName),
  );
}

/** The entry already written for one slot on the shown day, if any. */
export function entryFor(entries: readonly DiaryEntry[], sectionId: string, subjectId: string): DiaryEntry | undefined {
  return entries.find((e) => e.section_id === sectionId && e.subject_id === subjectId);
}

/** Writing needs the teacher's pen or the office's manage right; the API re-checks scope. */
export const canWriteDiary = (permissions: readonly string[]): boolean =>
  permissions.includes("diary.write") || permissions.includes("diary.manage");

/** Where the diary menu entry leads in the office area: the office list with
 *  `diary.view`, else one's own teacher screen. Null = no menu entry. */
export function diaryHref(permissions: readonly string[]): string | null {
  if (permissions.includes("diary.view")) return "/admin/diary";
  return canWriteDiary(permissions) ? "/admin/my-diary" : null;
}

export type OfficeDiaryFilters = { section?: string; subject?: string; date?: string; page?: number };

/** Office list link keeping the chosen filters (page 1 stays clean). */
export function officeDiaryHref(filters: OfficeDiaryFilters): string {
  const q = new URLSearchParams();
  if (filters.section) q.set("section", filters.section);
  if (filters.subject) q.set("subject", filters.subject);
  if (filters.date) q.set("date", filters.date);
  if (filters.page && filters.page > 1) q.set("page", String(filters.page));
  return q.size ? `/admin/diary?${q}` : "/admin/diary";
}
