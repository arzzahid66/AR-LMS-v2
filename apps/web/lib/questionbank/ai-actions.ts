"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { aiErrorKey, aiGenerateBody, aiGenerateSchema } from "@/lib/questionbank/ai-rules";
import { questionFields, questionSchema, uuidParam } from "@/lib/questionbank/rules";
import { errorDetail, scall } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";
import { getServerT } from "@/lib/i18n-server";

// AI quiz draft writes (API mode). The API checks the module, both flags,
// the teacher pen and class+subject scope, the daily limits and the
// duplicate guard; these actions only shape the form and translate
// refusals into plain words. Pasted lesson text goes to the API once and
// is never stored there or here; on failure the typed text is handed back
// to the same screen only (keepOnFailure), never to browser storage.

const field = (form: FormData, name: string) => String(form.get(name) ?? "");
const BASES = ["/admin/questionbank", "/teacher/questionbank"] as const;

async function guard(): Promise<void> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

async function finish(kind: string, status: number, detail: string, values?: Record<string, string>): Promise<AuthFormState> {
  const t = await getServerT();
  if (kind === "ok") return { done: true, values };
  if (status === 0 || status >= 500) return { error: t("qb.ai.err.lost"), values };
  return { error: t(aiErrorKey(status, detail)), values };
}

function revalidate() {
  for (const base of BASES) revalidatePath(base);
}

/** Make draft questions from pasted text or a lesson (daily limits apply). */
export async function generateAiDrafts(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = {
    class_id: field(form, "class_id"),
    subject_id: field(form, "subject_id"),
    topic: field(form, "topic"),
    source: field(form, "source") === "lesson" ? "lesson" : "text",
    lesson_id: field(form, "lesson_id"),
    source_text: field(form, "source_text"),
    count: field(form, "count"),
    qtypes_json: field(form, "qtypes_json"),
    difficulty: field(form, "difficulty"),
    marks: field(form, "marks"),
  };
  const parsed = aiGenerateSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  let made = 0;
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/questionbank/ai-drafts/generate", {
      body: aiGenerateBody(parsed.data),
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    if (res.data) made = res.data.generated_count;
    return res;
  });
  revalidate();
  if (result.kind === "ok") {
    // The pasted text is not handed back after success: it is not kept.
    return { done: true, data: { made: String(made) }, values: { ...values, source_text: "" } };
  }
  return await finish(result.kind, status, detail, values);
}

/** Teacher edits one of their own drafts before accepting it. */
export async function saveAiDraft(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const draftId = uuidParam(field(form, "draft_id"));
  const values = {
    draft_id: field(form, "draft_id"),
    question_id: field(form, "draft_id"),
    class_id: field(form, "class_id"),
    subject_id: field(form, "subject_id"),
    topic: field(form, "topic"),
    qtype: field(form, "qtype"),
    difficulty: field(form, "difficulty"),
    marks: field(form, "marks"),
    text_en: field(form, "text_en"),
    text_ur: field(form, "text_ur"),
    options_json: field(form, "options_json"),
    correct_option: field(form, "correct_option"),
    model_answer_en: field(form, "model_answer_en"),
    model_answer_ur: field(form, "model_answer_ur"),
  };
  const parsed = questionSchema(t).safeParse(values);
  if (!draftId || !parsed.success) {
    return { fields: parsed.success ? undefined : fieldErrors(parsed.error), values };
  }
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.PATCH("/api/v1/questionbank/ai-drafts/{draft_id}", {
      params: { path: { draft_id: draftId } },
      body: questionFields(parsed.data),
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidate();
  return await finish(result.kind, status, detail, values);
}

/** Accept into the bank (as a draft question) or reject the draft. */
export async function decideAiDraft(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const draftId = uuidParam(field(form, "draft_id"));
  const move = field(form, "move");
  if (!draftId || (move !== "accept" && move !== "reject")) {
    return { error: (await getServerT())("qb.ai.err.generic") };
  }
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res =
      move === "accept"
        ? await client.POST("/api/v1/questionbank/ai-drafts/{draft_id}/accept", {
            params: { path: { draft_id: draftId } },
            signal: writeSignal(),
          })
        : await client.POST("/api/v1/questionbank/ai-drafts/{draft_id}/reject", {
            params: { path: { draft_id: draftId } },
            signal: writeSignal(),
          });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidate();
  return await finish(result.kind, status, detail);
}
