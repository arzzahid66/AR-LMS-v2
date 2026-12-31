"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import {
  compositionBody,
  paperCreateBody,
  paperUpdateBody,
  parseExpectedPaperFields,
  paperSchema,
  qbErrorKey,
  questionCreateBody,
  questionFields,
  questionSchema,
  reviewSchema,
  uuidParam,
  type ComposeSection,
} from "@/lib/questionbank/rules";
import { errorDetail, scall } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";
import { getServerT } from "@/lib/i18n-server";

// Question-bank writes (API mode). The API checks module, flag, permissions,
// branch/assignment scope, the duplicate guard and approved-only papers;
// these actions only shape the form and translate refusals into plain words.
// Correct answers travel only in these staff writes, never in a print view.

const field = (form: FormData, name: string) => String(form.get(name) ?? "");
const BASES = ["/admin/questionbank", "/teacher/questionbank"] as const;
const baseOf = (form: FormData) => BASES.find((b) => b === field(form, "base")) ?? BASES[0];

async function guard(): Promise<void> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

async function finish(kind: string, status: number, detail: string, values?: Record<string, string>): Promise<AuthFormState> {
  const t = await getServerT();
  if (kind === "ok") return { done: true, values };
  if (status === 0 || status >= 500) return { error: t("qb.err.lost"), values };
  return { error: t(qbErrorKey(status, detail)), values };
}

function revalidate(paperId?: string) {
  for (const base of BASES) {
    revalidatePath(base);
    if (paperId) {
      revalidatePath(`${base}/papers/${paperId}`);
      revalidatePath(`${base}/papers/${paperId}/print`);
      revalidatePath(`${base}/papers/${paperId}/answer-key`);
    }
  }
}

type Call = { kind: string; status: number; detail: string };

/** Add a question, or save an edited draft / sent-back one. */
export async function saveQuestion(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = {
    question_id: field(form, "question_id"),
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
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = values.question_id
      ? await client.PATCH("/api/v1/questionbank/questions/{question_id}", {
          params: { path: { question_id: values.question_id } },
          body: questionFields(parsed.data),
          signal: writeSignal(),
        })
      : await client.POST("/api/v1/questionbank/questions", {
          body: questionCreateBody(parsed.data),
          signal: writeSignal(),
        });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidate();
  return await finish(result.kind, status, detail, values);
}

/** Send a draft for approval, or take a pending question back to draft. */
export async function transitionQuestion(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const questionId = uuidParam(field(form, "question_id"));
  const move = field(form, "move");
  if (!questionId || (move !== "submit" && move !== "withdraw")) {
    return { error: (await getServerT())("qb.err.generic") };
  }
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res =
      move === "submit"
        ? await client.POST("/api/v1/questionbank/questions/{question_id}/submit", {
            params: { path: { question_id: questionId } },
            signal: writeSignal(),
          })
        : await client.POST("/api/v1/questionbank/questions/{question_id}/withdraw", {
            params: { path: { question_id: questionId } },
            signal: writeSignal(),
          });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidate();
  return await finish(result.kind, status, detail);
}

/** Approve into the bank, or send back with a note (never own question). */
export async function reviewQuestion(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = {
    question_id: field(form, "question_id"),
    decision: field(form, "decision"),
    note: field(form, "note"),
  };
  const parsed = reviewSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res =
      parsed.data.decision === "approve"
        ? await client.POST("/api/v1/questionbank/questions/{question_id}/approve", {
            params: { path: { question_id: parsed.data.question_id } },
            body: { note: parsed.data.note || null },
            signal: writeSignal(),
          })
        : await client.POST("/api/v1/questionbank/questions/{question_id}/reject", {
            params: { path: { question_id: parsed.data.question_id } },
            body: { note: parsed.data.note },
            signal: writeSignal(),
          });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidate();
  return await finish(result.kind, status, detail, values);
}

/** Create a paper (then open it to add questions), or save its details. */
export async function savePaper(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = {
    paper_id: field(form, "paper_id"),
    class_id: field(form, "class_id"),
    subject_id: field(form, "subject_id"),
    title: field(form, "title"),
    exam_label: field(form, "exam_label"),
    duration_minutes: field(form, "duration_minutes"),
    instructions_en: field(form, "instructions_en"),
    instructions_ur: field(form, "instructions_ur"),
  };
  const parsed = paperSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  const expectedFields = values.paper_id
    ? parseExpectedPaperFields(field(form, "expected_fields"))
    : null;
  if (values.paper_id && !expectedFields)
    return { error: t("qb.err.compositionChanged"), values };
  let status = 0;
  let detail = "";
  let createdId = "";
  const result = await scall(async (client) => {
    const res = values.paper_id
      ? await client.PATCH("/api/v1/questionbank/papers/{paper_id}", {
          params: { path: { paper_id: values.paper_id } },
          body: paperUpdateBody(parsed.data, expectedFields as NonNullable<typeof expectedFields>),
          signal: writeSignal(),
        })
      : await client.POST("/api/v1/questionbank/papers", {
          body: paperCreateBody(parsed.data),
          signal: writeSignal(),
        });
    status = res.response.status;
    detail = errorDetail(res.error);
    if (res.data) createdId = res.data.id;
    return res;
  });
  if (result.kind === "ok") revalidate(values.paper_id || createdId || undefined);
  if (result.kind === "ok" && !values.paper_id && createdId) {
    redirect(`${baseOf(form)}/papers/${createdId}`);
  }
  return await finish(result.kind, status, detail, values);
}

/** Replace the whole composition (sections + questions) while drafting. */
export async function saveComposition(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const paperId = uuidParam(field(form, "paper_id"));
  let sections: ComposeSection[] = [];
  try {
    const parsed: unknown = JSON.parse(field(form, "composition_json"));
    if (Array.isArray(parsed)) sections = parsed as ComposeSection[];
  } catch {
    sections = [];
  }
  // The loaded composition must travel with the save; missing/unreadable
  // (a page cached from before the guard) refuses instead of saving blind.
  let expected: ComposeSection[] | null = null;
  try {
    const parsed: unknown = JSON.parse(field(form, "expected_composition_json"));
    if (Array.isArray(parsed)) expected = parsed as ComposeSection[];
  } catch {
    expected = null;
  }
  if (!expected) return { error: t("qb.err.compositionChanged") };
  const body = compositionBody(sections, expected);
  if (!paperId || !body) return { error: t(body ? "qb.err.generic" : "qb.err.sectionTitle") };
  const call: Call = { kind: "", status: 0, detail: "" };
  const result = await scall(async (client) => {
    const res = await client.PUT("/api/v1/questionbank/papers/{paper_id}/composition", {
      params: { path: { paper_id: paperId } },
      body,
      signal: writeSignal(),
    });
    call.status = res.response.status;
    call.detail = errorDetail(res.error);
    return res;
  });
  // Revalidate only on success: refreshing after a stale refusal would
  // re-render the hidden loaded list from the other save, and a second
  // Save would silently overwrite it.
  if (result.kind === "ok") revalidate(paperId);
  return await finish(result.kind, call.status, call.detail);
}

/** Lock a draft paper as final (author or approver; API re-checks). */
export async function finalizePaper(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const paperId = uuidParam(field(form, "paper_id"));
  if (!paperId) return { error: (await getServerT())("qb.err.generic") };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/questionbank/papers/{paper_id}/finalize", {
      params: { path: { paper_id: paperId } },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidate(paperId);
  return await finish(result.kind, status, detail);
}
