import { z } from "zod";
import type { components } from "@fss/api-client";
import { isDiaryDate, schoolToday, uuidParam } from "@/lib/diary/rules";
import type { Translate } from "@/lib/i18n";
import type { MessageKey } from "@/messages/en";

// Pure syllabus rules (no Next.js imports): permission/menu gating, picker
// selection, chapter grouping, reorder, form schemas and refusal wording.
// The API re-checks everything (module, flag, branch and assignment scope).

type S = components["schemas"];
export type SyllabusTopic = S["TopicOut"];
export type SyllabusProgress = S["ProgressOut"];
export type ParentSyllabus = S["ParentSyllabusOut"];
export type ParentSubjectSyllabus = S["ParentSubjectSyllabus"];

export { schoolToday, uuidParam };

export const canViewSyllabus = (permissions: readonly string[]) => permissions.includes("syllabus.view");
export const canManageSyllabus = (permissions: readonly string[]) =>
  permissions.includes("syllabus.manage");
/** Writing needs the teacher's pen or the office's manage right; the API re-checks scope. */
export const canWriteSyllabus = (permissions: readonly string[]) =>
  permissions.includes("syllabus.write") || canManageSyllabus(permissions);
/** A write-without-manage login is narrowed by the API to its own assignments. */
export const isTeacherScoped = (permissions: readonly string[]) =>
  permissions.includes("syllabus.write") && !canManageSyllabus(permissions);

/** Menu entry: the shared office/teacher screen with view/manage, else none
 *  (the topic list itself needs `syllabus.view`). */
export function syllabusHref(permissions: readonly string[]): string | null {
  return canViewSyllabus(permissions) || canManageSyllabus(permissions) ? "/admin/syllabus" : null;
}

/** Picker choices (from academics; see lib/syllabus/pickers.ts). */
export type SyllabusClassChoice = {
  id: string;
  name: string;
  subjectIds: string[];
  sections: { id: string; name: string }[];
};
export type SyllabusSubjectChoice = { id: string; name: string };
export type SyllabusPickers = { classes: SyllabusClassChoice[]; subjects: SyllabusSubjectChoice[] };

/** One writable slot of a teacher (section + subject), as on the diary screen. */
export type SyllabusSlot = { sectionId: string; classId: string; subjectId: string };

/**
 * Narrow the pickers to a teacher's own slots: only their classes, only the
 * subjects they teach in each (class-teacher slots already cover every subject
 * of that class), only their sections. The API enforces the same scope; this
 * only keeps the screen from offering a target it would refuse (404).
 */
export function scopePickers(pickers: SyllabusPickers, slots: readonly SyllabusSlot[]): SyllabusPickers {
  const classes = pickers.classes
    .map((cls) => {
      const mine = slots.filter((slot) => slot.classId === cls.id);
      return {
        ...cls,
        subjectIds: cls.subjectIds.filter((id) => mine.some((slot) => slot.subjectId === id)),
        sections: cls.sections.filter((section) => mine.some((slot) => slot.sectionId === section.id)),
      };
    })
    .filter((cls) => cls.subjectIds.length > 0 && cls.sections.length > 0);
  const used = new Set(classes.flatMap((cls) => cls.subjectIds));
  return { classes, subjects: pickers.subjects.filter((subject) => used.has(subject.id)) };
}

export type SyllabusSelection = { classId?: string; subjectId?: string; sectionId?: string };

/**
 * The class/subject/section the screen shows: the asked-for ones when they are
 * still pickable, else the first pickable class, its first taught subject and
 * its first section. `section=none` means plan only (no covered ticks).
 * A subject the class does not teach is never selected.
 */
export function pickSelection(
  pickers: SyllabusPickers,
  asked: { classId?: string; subjectId?: string; sectionId?: string },
): SyllabusSelection {
  const cls = pickers.classes.find((c) => c.id === asked.classId) ?? pickers.classes[0];
  if (!cls) return {};
  const taught = cls.subjectIds.filter((id) => pickers.subjects.some((s) => s.id === id));
  const subjectId = taught.includes(asked.subjectId ?? "") ? asked.subjectId : taught[0];
  const sectionId =
    asked.sectionId === "none"
      ? undefined
      : cls.sections.some((s) => s.id === asked.sectionId)
        ? asked.sectionId
        : cls.sections[0]?.id;
  return { classId: cls.id, subjectId, sectionId };
}

/** Topics grouped under their chapter, teaching order kept (first chapter first). */
export function groupByChapter<T extends { chapter: string | null }>(
  topics: readonly T[],
): { chapter: string | null; topics: T[] }[] {
  const groups: { chapter: string | null; topics: T[] }[] = [];
  for (const topic of topics) {
    const last = groups[groups.length - 1];
    if (last && last.chapter === topic.chapter) last.topics.push(topic);
    else groups.push({ chapter: topic.chapter, topics: [topic] });
  }
  return groups;
}

/**
 * The full id list the reorder endpoint wants after moving one topic one step
 * up/down, or null when it is already at that end (button disabled then).
 */
export function movedTopicIds(
  topics: readonly { id: string }[],
  topicId: string,
  direction: "up" | "down",
): string[] | null {
  const index = topics.findIndex((topic) => topic.id === topicId);
  const swap = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || swap < 0 || swap >= topics.length) return null;
  const ids = topics.map((topic) => topic.id);
  [ids[index], ids[swap]] = [ids[swap], ids[index]];
  return ids;
}

/** A progress percent the bar may draw: the API's 1-decimal value, clamped. */
export const progressPercent = (percent: number): number =>
  Number.isFinite(percent) ? Math.min(100, Math.max(0, percent)) : 0;

const uuid = (t: Translate) => z.string().refine((v) => uuidParam(v) === v, t("syl.err.target"));
const optionalDate = (t: Translate) =>
  z
    .string()
    .refine((v) => v === "" || isDiaryDate(v), t("syl.err.date"))
    .default("");

/** Add a topic, or edit one (topic_id present). One schema for browser + action. */
export function topicSchema(t: Translate) {
  return z.object({
    topic_id: z.string().default(""),
    class_id: uuid(t),
    subject_id: uuid(t),
    sort_order: z.string().default(""),
    title: z.string().trim().min(1, t("syl.err.title")).max(200),
    chapter: z.string().trim().max(120).default(""),
    term: z.string().trim().max(60).default(""),
    target_date: optionalDate(t),
    description: z.string().trim().max(1000).default(""),
  });
}
export type TopicForm = z.infer<ReturnType<typeof topicSchema>>;

const blankToNull = (value: string) => (value === "" ? null : value);

/** Form values -> the create body (order appends server-side when omitted). */
export function topicCreateBody(form: TopicForm): S["TopicIn"] {
  return {
    class_id: form.class_id,
    subject_id: form.subject_id,
    title: form.title,
    chapter: blankToNull(form.chapter),
    term: blankToNull(form.term),
    target_date: blankToNull(form.target_date),
    description: blankToNull(form.description),
  };
}

/** Form values -> the full-replace edit body; the current order is kept. */
export function topicUpdateBody(form: TopicForm): S["TopicUpdate"] {
  const order = Number.parseInt(form.sort_order, 10);
  return {
    title: form.title,
    chapter: blankToNull(form.chapter),
    term: blankToNull(form.term),
    target_date: blankToNull(form.target_date),
    description: blankToNull(form.description),
    sort_order: Number.isFinite(order) ? order : null,
  };
}

/** Mark one topic covered for one section (re-marking updates date/note). */
export function markCoveredSchema(t: Translate) {
  return z.object({
    topic_id: uuid(t),
    section_id: uuid(t),
    covered_on: z.string().refine(isDiaryDate, t("syl.err.coveredDate")),
    note: z.string().trim().max(500).default(""),
  });
}
export type MarkCoveredForm = z.infer<ReturnType<typeof markCoveredSchema>>;

export const markCoveredBody = (form: MarkCoveredForm): S["MarkCoveredIn"] => ({
  section_id: form.section_id,
  covered_on: form.covered_on,
  note: blankToNull(form.note),
});

/** Plain words for an API refusal; the detail text is matched, never shown raw. */
export function syllabusErrorKey(status: number, detail: string): MessageKey {
  if (status === 404) return "syl.err.notFound";
  if (status === 403) return "syl.err.noAccess";
  if (status === 422 && detail.includes("not taught")) return "syl.err.notTaught";
  if (status === 422 && detail.includes("switched off")) return "syl.err.topicOff";
  if (status === 422 && detail.includes("future")) return "syl.err.futureDate";
  if (status === 422 && detail.includes("exactly once")) return "syl.err.reorder";
  return "syl.err.generic";
}
