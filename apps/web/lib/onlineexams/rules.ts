import { z } from "zod";
import type { components } from "@fss/api-client";
import { publishAtIso, publishAtLocal } from "@/lib/announcements/rules";
import { uuidParam } from "@/lib/diary/rules";
import type { Translate } from "@/lib/i18n";
import type { MessageKey } from "@/messages/en";

// Pure online-quiz rules (no Next.js imports): permission/menu gating, the
// builder form schema, answer shaping and refusal wording. The API re-checks
// everything (module, flag, branch/assignment scope, approved questions,
// one attempt, server expiry) and never returns a correct option.

type S = components["schemas"];
export type Quiz = S["QuizOut"];
export type QuizStatus = Quiz["status"];
export type QuizQuestion = S["QuizQuestionOut"];
export type ChildQuiz = S["ChildQuizOut"];
export type Attempt = S["AttemptOut"];
export type AttemptResult = S["AttemptResultOut"];

export { uuidParam, publishAtLocal };

/** One approved bank question as the builder may see it. The bank list API
 *  carries the correct/model answer for staff screens; the quiz builder must
 *  never receive it, so the server strips it down to this shape first. */
export type ApprovedQuestion = {
  id: string;
  qtype: "mcq" | "true_false";
  text_en: string | null;
  text_ur: string | null;
  options: { key: string; text_en: string | null; text_ur: string | null }[];
  marks: number;
  topic: string;
};

type BankQuestion = S["QuestionOut"];

/** Approved MCQ/true-false only, answer key removed (never sent to the browser). */
export function approvedForQuiz(questions: readonly BankQuestion[]): ApprovedQuestion[] {
  return questions
    .filter((q) => q.status === "approved" && (q.qtype === "mcq" || q.qtype === "true_false"))
    .map((q) => ({
      id: q.id,
      qtype: q.qtype as "mcq" | "true_false",
      text_en: q.text_en,
      text_ur: q.text_ur,
      options: q.options.map((o) => ({ key: o.key, text_en: o.text_en ?? null, text_ur: o.text_ur ?? null })),
      marks: q.marks,
      topic: q.topic,
    }));
}

export const canViewQuizzes = (permissions: readonly string[]) => permissions.includes("onlineexams.view");
export const canManageQuizzes = (permissions: readonly string[]) =>
  permissions.includes("onlineexams.manage");
/** Writing needs the teacher's pen or the office's manage right; the API re-checks scope. */
export const canWriteQuizzes = (permissions: readonly string[]) =>
  permissions.includes("onlineexams.write") || canManageQuizzes(permissions);
/** The staff list itself answers any of view/write/manage (visibility is per row). */
export const canOpenQuizzes = (permissions: readonly string[]) =>
  canViewQuizzes(permissions) || canWriteQuizzes(permissions);
/** A write-without-manage login is narrowed by the API to its own assignments. */
export const isTeacherScoped = (permissions: readonly string[]) =>
  permissions.includes("onlineexams.write") && !canManageQuizzes(permissions);

/** Menu entry: the shared office screen, else none (accountants hold no right). */
export function quizzesHref(permissions: readonly string[]): string | null {
  return canOpenQuizzes(permissions) ? "/admin/quizzes" : null;
}

/**
 * May this login change this quiz (edit a draft, publish/unpublish/close)?
 * Published is frozen and closed is final; the office (manage) may touch
 * anyone's quiz in scope, a write-only teacher only their own. The API
 * re-checks branch + assignment scope, so a stale assignment answers 404.
 */
export function canChangeQuiz(
  permissions: readonly string[],
  quiz: Pick<Quiz, "status" | "author_id">,
  meId: string,
): boolean {
  if (quiz.status === "closed") return false;
  if (canManageQuizzes(permissions)) return true;
  return permissions.includes("onlineexams.write") && quiz.author_id === meId;
}

/** Results are the author's and the office's only (never view-only). */
export function canSeeResults(
  permissions: readonly string[],
  quiz: Pick<Quiz, "author_id">,
  meId: string,
): boolean {
  if (canManageQuizzes(permissions)) return true;
  return permissions.includes("onlineexams.write") && quiz.author_id === meId;
}

/** The status filter the screen asked for; anything else means all. */
export function statusParam(value: string | undefined): QuizStatus | undefined {
  return value === "draft" || value === "published" || value === "closed" ? value : undefined;
}

const uuid = (t: Translate) => z.string().refine((v) => uuidParam(v) === v, t("oe.err.target"));
const optionalText = (max: number) => z.string().trim().max(max).default("");
const localDateTime = (t: Translate) =>
  z
    .string()
    .trim()
    .default("")
    .refine((v) => v === "" || publishAtIso(v) !== null, t("oe.err.window"));

/** Build a quiz, or edit a draft one (quiz_id present). One schema for browser + action. */
export function quizSchema(t: Translate) {
  return z
    .object({
      quiz_id: z.string().default(""),
      class_id: uuid(t),
      subject_id: uuid(t),
      title_en: optionalText(200),
      title_ur: optionalText(200),
      instructions_en: optionalText(2000),
      instructions_ur: optionalText(2000),
      duration_minutes: z
        .string()
        .trim()
        .refine((v) => /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 180, t("oe.err.duration")),
      opens_at: localDateTime(t),
      closes_at: localDateTime(t),
      // Browser form check sees one string (Object.fromEntries), the server
      // action passes every ticked id; both land as a list here.
      question_ids: z
        .union([z.string(), z.array(z.string())])
        .default([])
        .transform((v) => (Array.isArray(v) ? v : [v])),
    })
    .superRefine((form, ctx) => {
      if (!form.title_en && !form.title_ur) {
        ctx.addIssue({ code: "custom", path: ["title_en"], message: t("oe.err.title") });
      }
      const ids = form.question_ids.filter((id) => uuidParam(id) === id);
      if (ids.length !== form.question_ids.length || ids.length < 1 || ids.length > 100) {
        ctx.addIssue({ code: "custom", path: ["question_ids"], message: t("oe.err.questions") });
      }
      if (new Set(ids).size !== ids.length) {
        ctx.addIssue({ code: "custom", path: ["question_ids"], message: t("oe.err.questions") });
      }
      const opens = form.opens_at ? publishAtIso(form.opens_at) : null;
      const closes = form.closes_at ? publishAtIso(form.closes_at) : null;
      if (opens && closes && closes <= opens) {
        ctx.addIssue({ code: "custom", path: ["closes_at"], message: t("oe.err.window") });
      }
    });
}
export type QuizForm = z.infer<ReturnType<typeof quizSchema>>;

const blankToNull = (value: string) => (value === "" ? null : value);

function quizFields(form: QuizForm) {
  return {
    title_en: blankToNull(form.title_en),
    title_ur: blankToNull(form.title_ur),
    instructions_en: blankToNull(form.instructions_en),
    instructions_ur: blankToNull(form.instructions_ur),
    duration_minutes: Number(form.duration_minutes),
    opens_at: form.opens_at ? publishAtIso(form.opens_at) : null,
    closes_at: form.closes_at ? publishAtIso(form.closes_at) : null,
    question_ids: form.question_ids,
  };
}

/** Form values -> the create body. */
export function quizCreateBody(form: QuizForm): S["QuizIn"] {
  return { class_id: form.class_id, subject_id: form.subject_id, ...quizFields(form) };
}

export type QuizExpectedFields = S["QuizMetaFields"];

/** Form values -> the full-replace draft edit body. The expected lists are
 *  what the page loaded (questions + title/window fields): the API
 *  compares them under the quiz lock and refuses (409) a stale save. */
export function quizUpdateBody(
  form: QuizForm,
  expectedQuestionIds: string[],
  expectedFields: QuizExpectedFields,
): S["QuizUpdateIn"] {
  return {
    ...quizFields(form),
    expected_question_ids: expectedQuestionIds,
    expected_fields: expectedFields,
  };
}

/** The hidden loaded-fields object from the edit form; null when missing
 *  or unreadable (a page cached from before the guard must not save blind). */
export function parseExpectedQuizFields(value: string): QuizExpectedFields | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const o = parsed as Record<string, unknown>;
    const text = (v: unknown) => (v === null || typeof v === "string" ? v : undefined);
    const title_en = text(o.title_en);
    const title_ur = text(o.title_ur);
    const instructions_en = text(o.instructions_en);
    const instructions_ur = text(o.instructions_ur);
    const opens_at = text(o.opens_at);
    const closes_at = text(o.closes_at);
    if ([title_en, title_ur, instructions_en, instructions_ur, opens_at, closes_at].includes(undefined))
      return null;
    if (!title_en && !title_ur) return null;
    if (typeof o.duration_minutes !== "number" || o.duration_minutes < 1 || o.duration_minutes > 180)
      return null;
    return {
      title_en: title_en ?? null,
      title_ur: title_ur ?? null,
      instructions_en: instructions_en ?? null,
      instructions_ur: instructions_ur ?? null,
      duration_minutes: o.duration_minutes,
      opens_at: opens_at ?? null,
      closes_at: closes_at ?? null,
    };
  } catch {
    return null;
  }
}

/** The hidden loaded-question list from the edit form; null when missing or
 *  unreadable (a page cached from before the guard must not save blind). */
export function parseExpectedQuestionIds(value: string): string[] | null {
  try {
    const parsed: unknown = JSON.parse(value);
    if (!Array.isArray(parsed) || parsed.length < 1 || parsed.length > 100) return null;
    const ids = parsed.map((v) => String(v));
    if (ids.some((id) => uuidParam(id) !== id) || new Set(ids).size !== ids.length) return null;
    return ids;
  } catch {
    return null;
  }
}

const OPTION = /^([A-H]|true|false)$/;

/**
 * Answers from the parent phone, shaped for the API: known question ids only
 * (uuids), plain option keys, no repeats, at most 100. Anything else is
 * dropped here; the API still validates each option against the snapshot.
 */
export function answersBody(
  answers: Record<string, string>,
): { quiz_question_id: string; selected_option: string }[] {
  const out: { quiz_question_id: string; selected_option: string }[] = [];
  for (const [quiz_question_id, selected_option] of Object.entries(answers)) {
    if (uuidParam(quiz_question_id) !== quiz_question_id) continue;
    if (!OPTION.test(selected_option)) continue;
    out.push({ quiz_question_id, selected_option });
    if (out.length >= 100) break;
  }
  return out;
}

/** Milliseconds left until the server expiry (display only; server decides). */
export function remainingMs(expiresAt: string, nowMs: number): number {
  const end = Date.parse(expiresAt);
  return Number.isNaN(end) ? 0 : Math.max(0, end - nowMs);
}

/** "09:41" / "1:09:41" for the countdown. */
export function countdownLabel(ms: number): string {
  const total = Math.ceil(ms / 1000);
  const h = Math.floor(total / 3600);
  const m = Math.floor((total % 3600) / 60);
  const s = total % 60;
  const mm = h > 0 ? String(m).padStart(2, "0") : String(m);
  return `${h > 0 ? `${h}:` : ""}${mm}:${String(s).padStart(2, "0")}`;
}

/** Plain words for an API refusal; the detail text is matched, never shown raw. */
export function quizErrorKey(status: number, detail: string): MessageKey {
  if (status === 404) return "oe.err.notFound";
  if (status === 403) return "oe.err.noAccess";
  if (status === 409 && detail.includes("already has an attempt")) return "oe.err.alreadyStarted";
  if (status === 409 && detail.includes("not open")) return "oe.err.notOpen";
  if (status === 409 && detail.includes("already finished")) return "oe.err.finished";
  if (status === 409 && detail.includes("already has attempts")) return "oe.err.hasAttempts";
  if (status === 409 && detail.includes("changed this quiz")) return "oe.err.quizChanged";
  if (detail.includes("only a draft quiz")) return "oe.err.draftOnly";
  if (detail.includes("quiz has no questions")) return "oe.err.noQuestions";
  if (status === 409) return "oe.err.state";
  if (status === 429) return "oe.err.tooMany";
  if (status === 422 && detail.includes("approved")) return "oe.err.unapproved";
  if (status === 422 && detail.includes("not taught")) return "oe.err.notTaught";
  if (status === 422 && detail.includes("title")) return "oe.err.title";
  if (status === 422 && detail.includes("closes_at")) return "oe.err.window";
  return "oe.err.generic";
}
