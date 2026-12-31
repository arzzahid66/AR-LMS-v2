import { z } from "zod";
import type { components } from "@fss/api-client";
import { uuidParam } from "@/lib/diary/rules";
import type { Translate } from "@/lib/i18n";
import type { MessageKey } from "@/messages/en";

// Pure question-bank rules (no Next.js imports): permission/menu gating,
// question + paper form schemas, composition maths/reorder, filter parsing
// and refusal wording. The API re-checks everything (module, flag, branch
// and assignment scope, duplicate guard, approved-only composition).

type S = components["schemas"];
export type QbQuestion = S["QuestionOut"];
export type QbPaper = S["QbPaperOut"];
export type QbPaperDetail = S["QbPaperDetailOut"];
export type QbAnswerKey = S["AnswerKeyOut"];
export type QType = QbQuestion["qtype"];
export type QDifficulty = QbQuestion["difficulty"];
export type QStatus = QbQuestion["status"];

export { uuidParam };

export const QTYPES: readonly QType[] = ["mcq", "short", "long", "true_false"];
export const QDIFFICULTIES: readonly QDifficulty[] = ["easy", "medium", "hard"];
export const QSTATUSES: readonly QStatus[] = ["draft", "pending", "approved", "rejected"];
export const OPTION_KEYS = ["A", "B", "C", "D", "E", "F", "G", "H"] as const;

export const canViewQb = (permissions: readonly string[]) => permissions.includes("questionbank.view");
/** The teacher's pen: author questions and compose papers. */
export const canManageQb = (permissions: readonly string[]) => permissions.includes("questionbank.manage");
/** Decide pending questions (never own — the API and DB both enforce it). */
export const canApproveQb = (permissions: readonly string[]) => permissions.includes("questionbank.approve");
export const canOpenQb = (permissions: readonly string[]) =>
  canViewQb(permissions) || canManageQb(permissions) || canApproveQb(permissions);
/** Manage without approve is narrowed by the API to taught class+subjects. */
export const isTeacherScopedQb = (permissions: readonly string[]) =>
  canManageQb(permissions) && !canApproveQb(permissions);

/** Who sees the answer-key link, mirroring the API (security S1):
 * a draft's key is the author's or an approver's; a final paper's
 * key is manage or approve. View-only never sees it. Branch scope
 * is the API's recheck, as everywhere here. */
export function canSeeAnswerKey(
  paper: Pick<QbPaperDetail, "status" | "author_id">,
  meId: string,
  permissions: readonly string[],
): boolean {
  if (canApproveQb(permissions)) return true;
  return canManageQb(permissions) && (paper.status === "final" || paper.author_id === meId);
}

/** Menu entry: the shared office/teacher screen, else none. Parents and
 *  accountants hold no questionbank permission and never see it. */
export function questionBankHref(permissions: readonly string[]): string | null {
  return canOpenQb(permissions) ? "/admin/questionbank" : null;
}

/** Who may do what to one question, mirroring the API state machine. */
export function questionActions(
  question: Pick<QbQuestion, "status" | "author_id">,
  meId: string,
  permissions: readonly string[],
): { edit: boolean; submit: boolean; withdraw: boolean; decide: boolean; ownPending: boolean } {
  const mine = question.author_id === meId;
  const manage = canManageQb(permissions);
  return {
    edit: manage && mine && (question.status === "draft" || question.status === "rejected"),
    submit: manage && mine && (question.status === "draft" || question.status === "rejected"),
    withdraw: manage && mine && question.status === "pending",
    decide: canApproveQb(permissions) && !mine && question.status === "pending",
    ownPending: mine && question.status === "pending",
  };
}

const uuid = (t: Translate) => z.string().refine((v) => uuidParam(v) === v, t("qb.err.target"));
const optionalText = (max: number) => z.string().trim().max(max).default("");
const marksField = (t: Translate) =>
  z
    .string()
    .trim()
    .refine((v) => /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 100, t("qb.err.marks"));

export type QbOptionForm = { key: string; text_en: string; text_ur: string };

/** Options travel as one JSON field (the form is dynamic: 2–8 rows). */
export function parseOptions(raw: string): QbOptionForm[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter((o): o is Record<string, unknown> => typeof o === "object" && o !== null)
      .slice(0, OPTION_KEYS.length)
      .map((o, i) => ({
        key: OPTION_KEYS[i] as string,
        text_en: typeof o.text_en === "string" ? o.text_en.trim() : "",
        text_ur: typeof o.text_ur === "string" ? o.text_ur.trim() : "",
      }));
  } catch {
    return [];
  }
}

/** Create a question, or edit one (question_id present; class/subject fixed
 *  by the API on edit). One schema for browser + server action. */
export function questionSchema(t: Translate) {
  return z
    .object({
      question_id: z.string().default(""),
      class_id: uuid(t),
      subject_id: uuid(t),
      topic: z.string().trim().min(1, t("qb.err.topic")).max(200),
      qtype: z.enum(["mcq", "short", "long", "true_false"]),
      difficulty: z.enum(["easy", "medium", "hard"]),
      marks: marksField(t),
      text_en: optionalText(5000),
      text_ur: optionalText(5000),
      options_json: z.string().default("[]"),
      correct_option: z.string().trim().default(""),
      model_answer_en: optionalText(5000),
      model_answer_ur: optionalText(5000),
    })
    .superRefine((form, ctx) => {
      if (!form.text_en && !form.text_ur) {
        ctx.addIssue({ code: "custom", path: ["text_en"], message: t("qb.err.text") });
      }
      if (form.qtype === "mcq") {
        const options = parseOptions(form.options_json).filter((o) => o.text_en || o.text_ur);
        const texts = options.map((o) => `${o.text_en.toLowerCase()}\n${o.text_ur}`);
        if (options.length < 2 || options.length > 8 || new Set(texts).size !== texts.length) {
          ctx.addIssue({ code: "custom", path: ["options_json"], message: t("qb.err.options") });
        } else if (!options.some((o) => o.key === form.correct_option)) {
          ctx.addIssue({ code: "custom", path: ["correct_option"], message: t("qb.err.correct") });
        }
      } else if (form.qtype === "true_false") {
        if (form.correct_option !== "true" && form.correct_option !== "false") {
          ctx.addIssue({ code: "custom", path: ["correct_option"], message: t("qb.err.correct") });
        }
      } else if (!form.model_answer_en && !form.model_answer_ur) {
        ctx.addIssue({ code: "custom", path: ["model_answer_en"], message: t("qb.err.model") });
      }
    });
}
export type QuestionForm = z.infer<ReturnType<typeof questionSchema>>;

const blankToNull = (value: string) => (value === "" ? null : value);

/** Form values -> the editable question fields (answers only in their shape). */
export function questionFields(form: QuestionForm): S["QuestionFields"] {
  const base = {
    topic: form.topic,
    qtype: form.qtype,
    difficulty: form.difficulty,
    marks: Number(form.marks),
    text_en: blankToNull(form.text_en),
    text_ur: blankToNull(form.text_ur),
  };
  if (form.qtype === "mcq") {
    return {
      ...base,
      options: parseOptions(form.options_json)
        .filter((o) => o.text_en || o.text_ur)
        .map((o) => ({ key: o.key, text_en: blankToNull(o.text_en), text_ur: blankToNull(o.text_ur) })),
      correct_option: form.correct_option,
      model_answer_en: null,
      model_answer_ur: null,
    };
  }
  if (form.qtype === "true_false") {
    return { ...base, options: [], correct_option: form.correct_option, model_answer_en: null, model_answer_ur: null };
  }
  return {
    ...base,
    options: [],
    correct_option: null,
    model_answer_en: blankToNull(form.model_answer_en),
    model_answer_ur: blankToNull(form.model_answer_ur),
  };
}

export const questionCreateBody = (form: QuestionForm): S["QuestionIn"] => ({
  class_id: form.class_id,
  subject_id: form.subject_id,
  ...questionFields(form),
});

/** Approve (note optional) / reject (note required: the author must learn why). */
export function reviewSchema(t: Translate) {
  return z.object({
    question_id: uuid(t),
    decision: z.enum(["approve", "reject"]),
    note: optionalText(1000),
  }).superRefine((form, ctx) => {
    if (form.decision === "reject" && !form.note) {
      ctx.addIssue({ code: "custom", path: ["note"], message: t("qb.err.rejectNote") });
    }
  });
}

/** Create a paper, or edit its details (paper_id present). */
export function paperSchema(t: Translate) {
  return z.object({
    paper_id: z.string().default(""),
    class_id: uuid(t),
    subject_id: uuid(t),
    title: z.string().trim().min(1, t("qb.err.title")).max(200),
    exam_label: optionalText(100),
    duration_minutes: z
      .string()
      .trim()
      .refine((v) => v === "" || (/^\d+$/.test(v) && Number(v) >= 5 && Number(v) <= 600), t("qb.err.duration"))
      .default(""),
    instructions_en: optionalText(2000),
    instructions_ur: optionalText(2000),
  });
}
export type PaperForm = z.infer<ReturnType<typeof paperSchema>>;

export function paperFields(form: PaperForm): S["QbPaperFields"] {
  return {
    title: form.title,
    exam_label: blankToNull(form.exam_label),
    duration_minutes: form.duration_minutes === "" ? null : Number(form.duration_minutes),
    instructions_en: blankToNull(form.instructions_en),
    instructions_ur: blankToNull(form.instructions_ur),
  };
}

export const paperCreateBody = (form: PaperForm): S["QbPaperIn"] => ({
  class_id: form.class_id,
  subject_id: form.subject_id,
  ...paperFields(form),
});

export type PaperExpectedFields = S["QbPaperFields"];

/** Edit body: new fields + the loaded fields the API stale-checks. */
export function paperUpdateBody(
  form: PaperForm,
  expectedFields: PaperExpectedFields,
): S["QbPaperUpdateIn"] {
  return { ...paperFields(form), expected_fields: expectedFields };
}

/** Hidden loaded-fields object; null when missing/unreadable. */
export function parseExpectedPaperFields(value: string): PaperExpectedFields | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const o = parsed as Record<string, unknown>;
    const text = (v: unknown) => (v === null || typeof v === "string" ? v : undefined);
    const exam_label = text(o.exam_label);
    const instructions_en = text(o.instructions_en);
    const instructions_ur = text(o.instructions_ur);
    if (typeof o.title !== "string" || !o.title) return null;
    if ([exam_label, instructions_en, instructions_ur].includes(undefined)) return null;
    if (
      o.duration_minutes !== null &&
      (typeof o.duration_minutes !== "number" || o.duration_minutes < 5 || o.duration_minutes > 600)
    )
      return null;
    return {
      title: o.title,
      exam_label: exam_label ?? null,
      duration_minutes: o.duration_minutes as number | null,
      instructions_en: instructions_en ?? null,
      instructions_ur: instructions_ur ?? null,
    };
  } catch {
    return null;
  }
}

/** One section of the composition editor (client state + saved shape). */
export type ComposeItem = { question_id: string; marks_override: string };
export type ComposeSection = {
  title_en: string;
  title_ur: string;
  instructions_en: string;
  instructions_ur: string;
  items: ComposeItem[];
};

/** Saved paper detail -> editor state (marks override only when it differs
 *  from the question's own marks — the detail carries effective marks). */
export function composeState(paper: QbPaperDetail, ownMarks: ReadonlyMap<string, number>): ComposeSection[] {
  return paper.sections.map((section) => ({
    title_en: section.title_en ?? "",
    title_ur: section.title_ur ?? "",
    instructions_en: section.instructions_en ?? "",
    instructions_ur: section.instructions_ur ?? "",
    items: section.questions.map((q) => ({
      question_id: q.question_id,
      marks_override: ownMarks.get(q.question_id) === q.marks ? "" : String(q.marks),
    })),
  }));
}

export const effectiveMarks = (item: ComposeItem, ownMarks: ReadonlyMap<string, number>): number => {
  const override = Number.parseInt(item.marks_override, 10);
  return Number.isFinite(override) && override >= 1 && override <= 100 ? override : (ownMarks.get(item.question_id) ?? 0);
};

export const sectionMarks = (section: ComposeSection, ownMarks: ReadonlyMap<string, number>): number =>
  section.items.reduce((sum, item) => sum + effectiveMarks(item, ownMarks), 0);

export const compositionMarks = (sections: readonly ComposeSection[], ownMarks: ReadonlyMap<string, number>): number =>
  sections.reduce((sum, section) => sum + sectionMarks(section, ownMarks), 0);

/** Move one entry one step; returns a new array (same array at the ends). */
export function moved<T>(list: readonly T[], index: number, direction: "up" | "down"): T[] {
  const swap = direction === "up" ? index - 1 : index + 1;
  if (index < 0 || index >= list.length || swap < 0 || swap >= list.length) return [...list];
  const next = [...list];
  [next[index], next[swap]] = [next[swap], next[index]];
  return next;
}

/** Approved questions still addable to this paper (not already in a section). */
export function addableQuestions<T extends { id: string }>(
  approved: readonly T[],
  sections: readonly ComposeSection[],
): T[] {
  const used = new Set(sections.flatMap((s) => s.items.map((i) => i.question_id)));
  return approved.filter((q) => !used.has(q.id));
}

/** Editor state -> the atomic composition body. Null when a section has no
 *  title in either language (the API would 422). ``expectedSections`` is the
 *  composition the page loaded: the API refuses (409) when the stored paper
 *  no longer matches it, so a stale page cannot put back removed questions. */
export function compositionBody(
  sections: readonly ComposeSection[],
  expectedSections: readonly ComposeSection[],
): S["CompositionIn"] | null {
  const shaped = (list: readonly ComposeSection[]) =>
    list.some((s) => !s.title_en.trim() && !s.title_ur.trim())
      ? null
      : list.map((section) => ({
      title_en: blankToNull(section.title_en.trim()),
      title_ur: blankToNull(section.title_ur.trim()),
      instructions_en: blankToNull(section.instructions_en.trim()),
      instructions_ur: blankToNull(section.instructions_ur.trim()),
      questions: section.items.map((item) => {
        const override = Number.parseInt(item.marks_override, 10);
        return {
          question_id: item.question_id,
          marks_override: Number.isFinite(override) && override >= 1 && override <= 100 ? override : null,
        };
      }),
    }));
  const next = shaped(sections);
  const expected = shaped(expectedSections);
  if (!next || !expected) return null;
  return { sections: next, expected_sections: expected };
}

export type QbFilters = {
  classId?: string;
  subjectId?: string;
  status?: QStatus;
  difficulty?: QDifficulty;
  qtype?: QType;
  topic?: string;
  search?: string;
  mine: boolean;
};

/** Query params -> list filters; unknown enum values are dropped, not sent. */
export function parseFilters(q: Record<string, string | undefined>): QbFilters {
  const oneOf = <T extends string>(value: string | undefined, allowed: readonly T[]): T | undefined =>
    allowed.includes(value as T) ? (value as T) : undefined;
  const text = (value: string | undefined) => {
    const trimmed = value?.trim().slice(0, 200);
    return trimmed ? trimmed : undefined;
  };
  return {
    classId: uuidParam(q.class),
    subjectId: uuidParam(q.subject),
    status: oneOf(q.status, QSTATUSES),
    difficulty: oneOf(q.difficulty, QDIFFICULTIES),
    qtype: oneOf(q.type, QTYPES),
    topic: text(q.topic),
    search: text(q.q),
    mine: q.mine === "1",
  };
}

/** Plain words for an API refusal; the detail text is matched, never shown raw. */
export function qbErrorKey(status: number, detail: string): MessageKey {
  const d = detail.toLowerCase();
  if (status === 404) return "qb.err.notFound";
  if (status === 403 && d.includes("only the paper")) return "qb.err.authorOnly";
  if (status === 403 && (d.includes("own question") || d.includes("your own"))) return "qb.err.selfApprove";
  if (status === 403) return "qb.err.noAccess";
  if (status === 429) return "qb.err.tooMany";
  if (status === 409 && (d.includes("duplicate") || d.includes("already exists") || d.includes("same question")))
    return "qb.err.duplicate";
  if (status === 409 && (d.includes("composition") || d.includes("changed this paper")))
    return "qb.err.compositionChanged";
  if (status === 409 && d.includes("final paper cannot")) return "qb.err.paperFinal";
  if (status === 409 && d.includes("already final")) return "qb.err.paperFinal";
  if (status === 409 && d.includes("draft cannot be edited")) return "qb.err.draftOnly";
  if (status === 409 && (d.includes("empty") || d.includes("section needs"))) return "qb.err.emptyPaper";
  if (status === 409) return "qb.err.state";
  if (status === 422 && d.includes("not taught")) return "qb.err.notTaught";
  if (status === 422 && (d.includes("approved") || d.includes("only once"))) return "qb.err.unapproved";
  if (status === 422 && d.includes("section")) return "qb.err.sectionTitle";
  return "qb.err.generic";
}
