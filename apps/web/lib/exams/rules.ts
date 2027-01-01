// Exams & result cards: the pure rules (no Next.js imports) — form shapes and
// their translation into API bodies, grade-band and marks validation, display
// shaping, refusal wording, and where the menu entry leads.
import { z } from "zod";
import type { components } from "@fss/api-client";
import type { Translate } from "@/lib/i18n";
import type { MessageKey } from "@/messages/en";

type S = components["schemas"];
export type Exam = S["ExamOut"];
export type GradeBand = S["GradeBand"];
export type Paper = S["PaperOut"];
export type PaperMarks = S["PaperMarks"];
export type MarkEntry = S["MarkEntry"];
export type SectionResults = S["SectionResults"];
export type StudentResult = S["StudentResult"];
export type SubjectResult = S["SubjectResult"];
export type ResultCard = S["ResultCard"];
export type RollSlip = S["RollSlip"];
export type ParentExamSummary = S["ParentExamSummary"];

export const NAME_MAX = 100;
export const BAND_LABEL_MAX = 20;
export const MAX_BANDS = 20;
export const MAX_MARKS = 10000;

/** The API's default bands, offered pre-filled when an exam is created. */
export const DEFAULT_BANDS: readonly GradeBand[] = [
  { min_percent: 90, label: "A+" },
  { min_percent: 80, label: "A" },
  { min_percent: 70, label: "B" },
  { min_percent: 60, label: "C" },
  { min_percent: 50, label: "D" },
  { min_percent: 0, label: "F" },
];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const uuidParam = (value: string | undefined): string | undefined =>
  value && UUID_RE.test(value) ? value : undefined;

/** Marks/percentage for display: `85`, `85.5`, `85.25` — never `85.00`. */
export function formatMarks(value: number): string {
  return String(Math.round(value * 100) / 100);
}

/** 1 -> `1st`, 2 -> `2nd`, 3 -> `3rd`, 11 -> `11th`, 23 -> `23rd`. */
export function ordinal(n: number): string {
  const mod100 = n % 100;
  if (mod100 >= 11 && mod100 <= 13) return `${n}th`;
  const suffix = n % 10 === 1 ? "st" : n % 10 === 2 ? "nd" : n % 10 === 3 ? "rd" : "th";
  return `${n}${suffix}`;
}

/** Papers in date-sheet order: date, start time, class/section, subject. */
export function sortPapers(papers: readonly Paper[]): Paper[] {
  return [...papers].sort(
    (a, b) =>
      a.exam_date.localeCompare(b.exam_date) ||
      a.start_time.localeCompare(b.start_time) ||
      a.class_name.localeCompare(b.class_name) ||
      a.section_name.localeCompare(b.section_name) ||
      a.subject_name.localeCompare(b.subject_name),
  );
}

/** Sections that have papers, in class/section order (results picker). */
export function paperSections(
  papers: readonly Paper[],
): { sectionId: string; className: string; sectionName: string }[] {
  const seen = new Map<string, { sectionId: string; className: string; sectionName: string }>();
  for (const p of papers) {
    if (!seen.has(p.section_id)) {
      seen.set(p.section_id, { sectionId: p.section_id, className: p.class_name, sectionName: p.section_name });
    }
  }
  return [...seen.values()].sort(
    (a, b) => a.className.localeCompare(b.className) || a.sectionName.localeCompare(b.sectionName),
  );
}

/** Grade bands high to low, as every screen shows them. */
export const sortBands = (bands: readonly GradeBand[]): GradeBand[] =>
  [...bands].sort((a, b) => b.min_percent - a.min_percent);

/**
 * Grade-band rows from the editor (strings, as typed) -> API bands, or the
 * plain-words problem. Mirrors the API: 1–20 bands, unique minimums and
 * labels, and the lowest band starts at 0 so every student gets a grade.
 */
export function parseBands(
  rows: readonly { min: string; label: string }[],
): { bands: GradeBand[] } | { error: "bands" | "bandMin" | "bandLabel" } {
  if (rows.length === 0 || rows.length > MAX_BANDS) return { error: "bands" };
  const bands: GradeBand[] = [];
  for (const row of rows) {
    const label = row.label.trim();
    if (label === "" || label.length > BAND_LABEL_MAX || label.includes("\0")) return { error: "bandLabel" };
    const min = Number(row.min);
    if (row.min.trim() === "" || !Number.isFinite(min) || min < 0 || min > 100) return { error: "bandMin" };
    bands.push({ min_percent: min, label });
  }
  if (new Set(bands.map((b) => b.min_percent)).size !== bands.length) return { error: "bands" };
  if (new Set(bands.map((b) => b.label.toLowerCase())).size !== bands.length) return { error: "bands" };
  if (Math.min(...bands.map((b) => b.min_percent)) !== 0) return { error: "bands" };
  return { bands: sortBands(bands) };
}

/**
 * The band list the edit page loaded (one JSON field), or null when it is
 * missing/unreadable — a page cached from before the stale guard existed,
 * which must be refused with the reload message instead of saving blind.
 */
export function parseExpectedBands(raw: string | null): GradeBand[] | null {
  if (raw === null) return null;
  try {
    const rows = JSON.parse(raw) as unknown;
    if (!Array.isArray(rows) || rows.length > MAX_BANDS) return null;
    const bands: GradeBand[] = [];
    for (const row of rows) {
      if (typeof row !== "object" || row === null) return null;
      const { min_percent, label } = row as { min_percent?: unknown; label?: unknown };
      if (typeof min_percent !== "number" || !Number.isFinite(min_percent)) return null;
      if (min_percent < 0 || min_percent > 100) return null;
      if (typeof label !== "string" || label.trim() === "" || label.length > BAND_LABEL_MAX) return null;
      bands.push({ min_percent, label });
    }
    return bands;
  } catch {
    return null;
  }
}

/** The bands editor travels as one JSON field (repeated form names collapse). */
const bandsJson = (t: Translate) =>
  z.string().refine((v) => {
    try {
      const rows = JSON.parse(v) as { min: string; label: string }[];
      return Array.isArray(rows) && "bands" in parseBands(rows);
    } catch {
      return false;
    }
  }, t("ex.err.bands"));

/**
 * The exam form (create + edit). One schema for the browser and the server
 * action; `exam_id` empty = create. Editing sends the bands with the exam update (one transaction,
 * guarded by the loaded list), creating sends them with the exam.
 */
export function examSchema(t: Translate) {
  return z.object({
    exam_id: z.string().refine((v) => v === "" || UUID_RE.test(v), t("ex.err.gone")),
    session_id: z.string().refine((v) => UUID_RE.test(v), t("ex.err.session")),
    name: z
      .string()
      .trim()
      .min(1, t("ex.err.name"))
      .max(NAME_MAX, t("ex.err.name"))
      .refine((v) => !v.includes("\0"), t("ex.err.name")),
    position_enabled: z.string().optional(),
    grade_bands: bandsJson(t),
  });
}

export type ExamForm = z.infer<ReturnType<typeof examSchema>>;

export function examBody(v: ExamForm): S["ExamIn"] {
  const parsed = parseBands(JSON.parse(v.grade_bands) as { min: string; label: string }[]);
  return {
    session_id: v.session_id,
    name: v.name,
    position_enabled: v.position_enabled === "on",
    grade_bands: "bands" in parsed ? parsed.bands : null,
  };
}

/** The exam fields the edit page loaded, in the shape the save names back
 * to the API (stale guard). */
export function loadedExamFields(exam: Exam): S["ExamFields"] {
  return {
    session_id: exam.session_id,
    name: exam.name,
    position_enabled: exam.position_enabled,
  };
}

/**
 * The loaded exam fields the edit form carries (one JSON field), or null
 * when missing/unreadable — a page cached from before the stale guard
 * existed, which must be refused with the reload message instead of
 * saving blind over another admin's correction.
 */
export function parseExpectedExam(raw: string | null): S["ExamFields"] | null {
  if (raw === null) return null;
  try {
    const row = JSON.parse(raw) as unknown;
    if (typeof row !== "object" || row === null || Array.isArray(row)) return null;
    const { session_id, name, position_enabled } = row as Record<string, unknown>;
    if (typeof session_id !== "string" || !UUID_RE.test(session_id)) return null;
    if (typeof name !== "string" || name.trim() === "" || name.trim().length > NAME_MAX) return null;
    if (name.includes("\0")) return null;
    if (typeof position_enabled !== "boolean") return null;
    return { session_id, name: name.trim(), position_enabled };
  } catch {
    return null;
  }
}

const DATE_RE = /^\d{4}-\d{2}-\d{2}$/;
const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/;
const numberField = (message: string) =>
  z.string().refine((v) => v.trim() !== "" && Number.isFinite(Number(v)), message);

/** The paper form (add + edit one date-sheet paper). */
export function paperSchema(t: Translate) {
  return z
    .object({
      exam_id: z.string().refine((v) => UUID_RE.test(v), t("ex.err.gone")),
      paper_id: z.string().refine((v) => v === "" || UUID_RE.test(v), t("ex.err.gone")),
      section_id: z.string().refine((v) => UUID_RE.test(v), t("ex.err.target")),
      subject_id: z.string().refine((v) => UUID_RE.test(v), t("ex.err.target")),
      exam_date: z.string().refine((v) => DATE_RE.test(v), t("ex.err.date")),
      start_time: z.string().refine((v) => TIME_RE.test(v), t("ex.err.times")),
      end_time: z.string().refine((v) => TIME_RE.test(v), t("ex.err.times")),
      total_marks: numberField(t("ex.err.total")).refine(
        (v) => Number(v) > 0 && Number(v) <= MAX_MARKS,
        t("ex.err.total"),
      ),
      pass_marks: numberField(t("ex.err.pass")).refine(
        (v) => Number(v) >= 0 && Number(v) <= MAX_MARKS,
        t("ex.err.pass"),
      ),
    })
    .superRefine((v, ctx) => {
      if (TIME_RE.test(v.start_time) && TIME_RE.test(v.end_time) && v.end_time <= v.start_time) {
        ctx.addIssue({ code: "custom", path: ["end_time"], message: t("ex.err.timeOrder") });
      }
      if (Number(v.pass_marks) > Number(v.total_marks)) {
        ctx.addIssue({ code: "custom", path: ["pass_marks"], message: t("ex.err.pass") });
      }
    });
}

export type PaperForm = z.infer<ReturnType<typeof paperSchema>>;

export function paperBody(v: PaperForm): S["PaperIn"] {
  return {
    section_id: v.section_id,
    subject_id: v.subject_id,
    exam_date: v.exam_date,
    start_time: v.start_time,
    end_time: v.end_time,
    total_marks: Number(v.total_marks),
    pass_marks: Number(v.pass_marks),
  };
}

/** The paper fields the edit page loaded, in the shape the save names back
 * to the API (stale guard). Times trimmed to the minute, as the form shows. */
export function loadedPaperFields(paper: Paper): S["PaperIn"] {
  return {
    section_id: paper.section_id,
    subject_id: paper.subject_id,
    exam_date: paper.exam_date,
    start_time: paper.start_time.slice(0, 5),
    end_time: paper.end_time.slice(0, 5),
    total_marks: paper.total_marks,
    pass_marks: paper.pass_marks,
  };
}

/**
 * The loaded paper fields the edit form carries (one JSON field), or null
 * when missing/unreadable — a page cached from before the stale guard
 * existed, which must be refused with the reload message instead of
 * saving blind over another admin's correction.
 */
export function parseExpectedPaper(raw: string | null): S["PaperIn"] | null {
  if (raw === null) return null;
  try {
    const row = JSON.parse(raw) as unknown;
    if (typeof row !== "object" || row === null || Array.isArray(row)) return null;
    const { section_id, subject_id, exam_date, start_time, end_time, total_marks, pass_marks } =
      row as Record<string, unknown>;
    if (typeof section_id !== "string" || !UUID_RE.test(section_id)) return null;
    if (typeof subject_id !== "string" || !UUID_RE.test(subject_id)) return null;
    if (typeof exam_date !== "string" || !DATE_RE.test(exam_date)) return null;
    if (typeof start_time !== "string" || !TIME_RE.test(start_time)) return null;
    if (typeof end_time !== "string" || !TIME_RE.test(end_time) || end_time <= start_time) return null;
    if (typeof total_marks !== "number" || !Number.isFinite(total_marks)) return null;
    if (total_marks <= 0 || total_marks > MAX_MARKS) return null;
    if (typeof pass_marks !== "number" || !Number.isFinite(pass_marks)) return null;
    if (pass_marks < 0 || pass_marks > total_marks) return null;
    return { section_id, subject_id, exam_date, start_time, end_time, total_marks, pass_marks };
  } catch {
    return null;
  }
}

/** One marks-sheet row as typed: empty obtained = not entered yet. */
export type MarkRow = { enrollment_id: string; obtained: string; absent: boolean };

/** One loaded mark as the save names it back to the API (stale guard). */
export type ExpectedMark = S["MarkIn"];

/** The marks the sheet loaded, in the shape the save sends as expected. */
export function loadedMarkEntries(entries: readonly MarkEntry[]): ExpectedMark[] {
  return entries.map((e) => ({
    enrollment_id: e.enrollment_id,
    obtained_marks: e.is_absent ? null : e.obtained_marks,
    is_absent: e.is_absent,
  }));
}

/**
 * The loaded marks the sheet carries (one JSON field), or null when missing/
 * unreadable — a page cached from before the stale guard existed, which must
 * be refused with the reload message instead of saving blind.
 */
export function parseExpectedMarks(raw: string | null): ExpectedMark[] | null {
  if (raw === null) return null;
  try {
    const rows = JSON.parse(raw) as unknown;
    if (!Array.isArray(rows) || rows.length === 0 || rows.length > 500) return null;
    const expected: ExpectedMark[] = [];
    for (const row of rows) {
      if (typeof row !== "object" || row === null) return null;
      const { enrollment_id, obtained_marks, is_absent } = row as {
        enrollment_id?: unknown;
        obtained_marks?: unknown;
        is_absent?: unknown;
      };
      if (typeof enrollment_id !== "string" || !UUID_RE.test(enrollment_id)) return null;
      if (typeof is_absent !== "boolean") return null;
      if (
        obtained_marks !== null &&
        (typeof obtained_marks !== "number" ||
          !Number.isFinite(obtained_marks) ||
          obtained_marks < 0 ||
          obtained_marks > MAX_MARKS)
      )
        return null;
      expected.push({
        enrollment_id,
        obtained_marks: is_absent ? null : obtained_marks,
        is_absent,
      });
    }
    if (new Set(expected.map((e) => e.enrollment_id)).size !== expected.length) return null;
    return expected;
  } catch {
    return null;
  }
}

/**
 * Marks rows -> the bulk API body, or null when a typed mark is not a number
 * between 0 and the paper's total (the sheet refuses the whole save, like
 * the API). Absent clears the mark; empty clears it back to not-entered.
 * `expected` is the loaded sheet: the API refuses (409) when any of those
 * marks changed since the page loaded, so a stale sheet saves nothing.
 */
export function marksBody(
  rows: readonly MarkRow[],
  totalMarks: number,
  expected: readonly ExpectedMark[],
): S["MarksIn"] | null {
  const entries: S["MarkIn"][] = [];
  for (const row of rows) {
    if (!UUID_RE.test(row.enrollment_id)) return null;
    if (row.absent) {
      entries.push({ enrollment_id: row.enrollment_id, obtained_marks: null, is_absent: true });
      continue;
    }
    const value = row.obtained.trim();
    if (value === "") {
      entries.push({ enrollment_id: row.enrollment_id, obtained_marks: null, is_absent: false });
      continue;
    }
    const obtained = Number(value);
    if (!Number.isFinite(obtained) || obtained < 0 || obtained > totalMarks) return null;
    entries.push({ enrollment_id: row.enrollment_id, obtained_marks: obtained, is_absent: false });
  }
  return entries.length > 0 ? { entries, expected_entries: [...expected] } : null;
}

/** How many roster rows have marks or an absent mark (sheet progress). */
export const enteredCount = (rows: readonly MarkRow[]): number =>
  rows.filter((r) => r.absent || r.obtained.trim() !== "").length;

/** The API's refusal in plain words (409 locked/duplicate, 422 shape). */
export function examsErrorKey(status: number, detail: string): MessageKey {
  if (status === 409) {
    if (detail.includes("grade bands; reload")) return "ex.err.gradeBandsChanged";
    if (detail.includes("changed this exam; reload")) return "ex.err.examChanged";
    if (detail.includes("changed this paper; reload")) return "ex.err.paperChanged";
    if (detail.includes("marks; reload")) return "ex.err.marksChanged";
    if (detail.includes("published")) return "ex.err.locked";
    if (detail.includes("exam with that name")) return "ex.err.duplicateExam";
    if (detail.includes("already has a paper")) return "ex.err.duplicatePaper";
    if (detail.includes("session cannot change")) return "ex.err.sessionLocked";
    if (detail.includes("cannot change once marks")) return "ex.err.paperLocked";
    return "ex.err.invalid";
  }
  if (status === 422) {
    if (detail.includes("not taught")) return "ex.err.subjectNotTaught";
    if (detail.includes("inside the exam")) return "ex.err.dateOutside";
    if (detail.includes("below marks already entered")) return "ex.err.totalBelow";
    if (detail.includes("at least one paper")) return "ex.err.noPapersPublish";
    if (detail.includes("more than total_marks")) return "ex.err.marks";
    if (detail.includes("grade band") || detail.includes("lowest grade")) return "ex.err.bands";
    if (detail.includes("end_time")) return "ex.err.timeOrder";
    if (detail.includes("pass_marks")) return "ex.err.pass";
    return "ex.err.invalid";
  }
  if (status === 404) return "ex.err.gone";
  if (status === 403) return "ex.err.off";
  return "sch.err.generic";
}

/** Where the exams menu entry leads in the office area: the office screens
 *  with view/manage, else one's own teacher marks screen. Null = no entry. */
export function examsHref(permissions: readonly string[]): string | null {
  if (permissions.includes("exams.view") || permissions.includes("exams.manage")) return "/admin/exams";
  return permissions.includes("exams.marks") ? "/admin/my-exams" : null;
}

/** Exam setup (create/edit/publish/delete) is school-wide manage only. */
export const canSetupExams = (permissions: readonly string[], allowedBranchIds: readonly string[] | null): boolean =>
  permissions.includes("exams.manage") && allowedBranchIds === null;
