import { z } from "zod";
import type { components } from "@fss/api-client";
import { uuidParam } from "@/lib/diary/rules";
import type { Translate } from "@/lib/i18n";
import type { MessageKey } from "@/messages/en";

// Pure AI-quiz-draft rules (no Next.js imports): the generate form schema,
// usage-meter maths and refusal wording. Generation is rule-based on the
// school's own server (no external AI service, pasted text never stored);
// drafts are author-private and accepting one only creates a normal draft
// bank question. The API re-checks module, both flags, the teacher pen,
// class+subject scope and the daily limits.

type S = components["schemas"];
export type AiDraft = S["DraftOut"];
export type AiDraftStatus = AiDraft["status"];
export type AiQType = "mcq" | "true_false" | "short";

export const AI_QTYPES: readonly AiQType[] = ["mcq", "true_false", "short"];
export const AI_STATUSES: readonly AiDraftStatus[] = ["draft", "accepted", "rejected"];
export const AI_TEXT_MIN = 200;
export const AI_TEXT_MAX = 20_000;
export const AI_COUNT_MAX = 20;

const uuid = (t: Translate) => z.string().refine((v) => uuidParam(v) === v, t("qb.err.target"));

/** Generate form: exactly one source (pasted text or a lesson), as the API. */
export function aiGenerateSchema(t: Translate) {
  return z
    .object({
      class_id: uuid(t),
      subject_id: uuid(t),
      topic: z.string().trim().min(1, t("qb.err.topic")).max(200),
      source: z.enum(["text", "lesson"]),
      lesson_id: z.string().default(""),
      source_text: z.string().default(""),
      count: z
        .string()
        .trim()
        .refine((v) => /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= AI_COUNT_MAX, t("qb.ai.err.count")),
      qtypes_json: z.string().default("[]"),
      difficulty: z.enum(["easy", "medium", "hard"]),
      marks: z
        .string()
        .trim()
        .refine((v) => /^\d+$/.test(v) && Number(v) >= 1 && Number(v) <= 100, t("qb.err.marks")),
    })
    .superRefine((form, ctx) => {
      if (form.source === "lesson") {
        if (uuidParam(form.lesson_id) !== form.lesson_id) {
          ctx.addIssue({ code: "custom", path: ["lesson_id"], message: t("qb.ai.err.source") });
        }
      } else if (form.source_text.trim().length < AI_TEXT_MIN) {
        ctx.addIssue({ code: "custom", path: ["source_text"], message: t("qb.ai.err.textShort") });
      } else if (form.source_text.length > AI_TEXT_MAX) {
        ctx.addIssue({ code: "custom", path: ["source_text"], message: t("qb.ai.err.textLong") });
      }
      if (parseAiQTypes(form.qtypes_json).length === 0) {
        ctx.addIssue({ code: "custom", path: ["qtypes_json"], message: t("qb.ai.err.types") });
      }
    });
}
export type AiGenerateForm = z.infer<ReturnType<typeof aiGenerateSchema>>;

/** Checked types travel as one JSON field; unknown/duplicate values drop. */
export function parseAiQTypes(raw: string): AiQType[] {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return AI_QTYPES.filter((type) => parsed.includes(type));
  } catch {
    return [];
  }
}

export function aiGenerateBody(form: AiGenerateForm): S["GenerateIn"] {
  return {
    class_id: form.class_id,
    subject_id: form.subject_id,
    topic: form.topic,
    lesson_id: form.source === "lesson" ? form.lesson_id : null,
    source_text: form.source === "text" ? form.source_text : null,
    count: Number(form.count),
    qtypes: parseAiQTypes(form.qtypes_json),
    difficulty: form.difficulty,
    marks: Number(form.marks),
  };
}

/** The status filter the screen asked for; anything else means all. */
export function aiStatusParam(value: string | undefined): AiDraftStatus | undefined {
  return AI_STATUSES.includes(value as AiDraftStatus) ? (value as AiDraftStatus) : undefined;
}

export type AiUsage = {
  userUsed: number;
  userLimit: number;
  schoolUsed: number;
  schoolLimit: number;
  draftsUsed: number;
  draftsLimit: number;
  /** Any daily limit already reached: generating will answer 429. */
  full: boolean;
};

/** Usage dict from the API -> meter values; missing keys read as 0. */
export function aiUsage(usage: Record<string, number> | undefined): AiUsage {
  const get = (key: string) => {
    const value = usage?.[key];
    return typeof value === "number" && Number.isFinite(value) && value > 0 ? Math.floor(value) : 0;
  };
  const meter = {
    userUsed: get("user_generations_today"),
    userLimit: get("user_daily_limit"),
    schoolUsed: get("school_generations_today"),
    schoolLimit: get("school_daily_limit"),
    draftsUsed: get("school_drafts_today"),
    draftsLimit: get("school_drafts_daily_limit"),
  };
  return {
    ...meter,
    full:
      (meter.userLimit > 0 && meter.userUsed >= meter.userLimit) ||
      (meter.schoolLimit > 0 && meter.schoolUsed >= meter.schoolLimit) ||
      (meter.draftsLimit > 0 && meter.draftsUsed >= meter.draftsLimit),
  };
}

/** Bar width 0–100, never past full even if a limit was lowered mid-day. */
export const aiUsagePct = (used: number, limit: number): number =>
  limit <= 0 ? 0 : Math.min(100, Math.max(0, Math.round((used / limit) * 100)));

/** Plain words for an API refusal; the detail text is matched, never shown. */
export function aiErrorKey(status: number, detail: string): MessageKey {
  const d = detail.toLowerCase();
  if (status === 429) return "qb.ai.err.limit";
  if (status === 404) return "qb.ai.err.notFound";
  if (status === 403) return "qb.ai.err.noAccess";
  if (status === 409 && (d.includes("already exists") || d.includes("duplicate"))) return "qb.ai.err.duplicate";
  if (status === 409) return "qb.ai.err.state";
  if (status === 422 && (d.includes("not enough") || d.includes("too thin") || d.includes("add more")))
    return "qb.ai.err.thin";
  if (status === 422 && d.includes("not taught")) return "qb.err.notTaught";
  return "qb.ai.err.generic";
}
