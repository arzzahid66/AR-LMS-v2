"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";
import {
  answersBody,
  parseExpectedQuestionIds,
  parseExpectedQuizFields,
  quizCreateBody,
  quizErrorKey,
  quizSchema,
  quizUpdateBody,
  uuidParam,
} from "@/lib/onlineexams/rules";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { errorDetail, scall } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";
import { getServerT } from "@/lib/i18n-server";

// Online-quiz writes (API mode). The API checks the module, the flag,
// permissions, branch/assignment scope, approved questions, the one-attempt
// rule and the server expiry; these actions only shape the form and
// translate refusals into plain words. Answers are never stored on the
// phone: they go straight to the API and nothing here caches them.

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

async function guard(): Promise<void> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

async function finish(kind: string, status: number, detail: string, values?: Record<string, string>): Promise<AuthFormState> {
  const t = await getServerT();
  if (kind === "ok") return { done: true, values };
  if (status === 0 || status >= 500) return { error: t("oe.err.lost"), values };
  return { error: t(quizErrorKey(status, detail)), values };
}

function revalidate() {
  revalidatePath("/admin/quizzes");
  revalidatePath("/teacher/quizzes");
  revalidatePath("/parent/quizzes");
}

/** Build a draft quiz, or save an edited draft when quiz_id is present. */
export async function saveQuiz(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const questionIds = form.getAll("question_ids").map((v) => String(v));
  const values = {
    quiz_id: field(form, "quiz_id"),
    class_id: field(form, "class_id"),
    subject_id: field(form, "subject_id"),
    title_en: field(form, "title_en"),
    title_ur: field(form, "title_ur"),
    instructions_en: field(form, "instructions_en"),
    instructions_ur: field(form, "instructions_ur"),
    duration_minutes: field(form, "duration_minutes"),
    opens_at: field(form, "opens_at"),
    closes_at: field(form, "closes_at"),
  };
  const parsed = quizSchema(t).safeParse({ ...values, question_ids: questionIds });
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  // Editing needs the loaded question list; missing/unreadable refuses
  // instead of saving blind over another save.
  const expectedQuestionIds = values.quiz_id
    ? parseExpectedQuestionIds(field(form, "expected_question_ids"))
    : null;
  const expectedFields = values.quiz_id
    ? parseExpectedQuizFields(field(form, "expected_fields"))
    : null;
  if (values.quiz_id && (!expectedQuestionIds || !expectedFields))
    return { error: t("oe.err.quizChanged"), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = values.quiz_id
      ? await client.PATCH("/api/v1/onlineexams/quizzes/{quiz_id}", {
          params: { path: { quiz_id: values.quiz_id } },
          body: quizUpdateBody(parsed.data, expectedQuestionIds ?? [], expectedFields as NonNullable<typeof expectedFields>),
          signal: writeSignal(),
        })
      : await client.POST("/api/v1/onlineexams/quizzes", {
          body: quizCreateBody(parsed.data),
          signal: writeSignal(),
        });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  // Revalidate only on success: refreshing after a stale refusal would
  // re-render the hidden loaded list from the other save, and a second
  // Save would silently overwrite it.
  if (result.kind === "ok") {
    revalidate();
    if (values.quiz_id) {
      revalidatePath(`/admin/quizzes/${values.quiz_id}`);
      revalidatePath(`/teacher/quizzes/${values.quiz_id}`);
    }
  }
  return await finish(result.kind, status, detail, values);
}

/** Publish, unpublish or close one quiz (the API guards the state). */
export async function transitionQuiz(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const quizId = uuidParam(field(form, "quiz_id"));
  const move = field(form, "move");
  if (!quizId || (move !== "publish" && move !== "unpublish" && move !== "close")) {
    return { error: (await getServerT())("oe.err.generic") };
  }
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res =
      move === "publish"
        ? await client.POST("/api/v1/onlineexams/quizzes/{quiz_id}/publish", {
            params: { path: { quiz_id: quizId } },
            signal: writeSignal(),
          })
        : move === "unpublish"
          ? await client.POST("/api/v1/onlineexams/quizzes/{quiz_id}/unpublish", {
              params: { path: { quiz_id: quizId } },
              signal: writeSignal(),
            })
          : await client.POST("/api/v1/onlineexams/quizzes/{quiz_id}/close", {
              params: { path: { quiz_id: quizId } },
              signal: writeSignal(),
            });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidate();
  revalidatePath(`/admin/quizzes/${quizId}`);
  revalidatePath(`/teacher/quizzes/${quizId}`);
  return await finish(result.kind, status, detail);
}

/** Start the child's one attempt (parent phone; timer starts server-side). */
export async function startAttempt(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const childId = uuidParam(field(form, "child_id"));
  const quizId = uuidParam(field(form, "quiz_id"));
  if (!childId || !quizId) return { error: (await getServerT())("oe.err.generic") };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.POST(
      "/api/v1/parent/children/{student_id}/online-quizzes/{quiz_id}/attempt",
      {
        params: { path: { student_id: childId, quiz_id: quizId } },
        signal: writeSignal(),
      },
    );
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidate();
  return await finish(result.kind, status, detail);
}

export type AnswerSaveState = { ok: boolean; error?: string };

/**
 * Save the answers tapped so far (called from the attempt screen as the
 * parent taps, debounced). Plain ok/error only — the attempt itself is
 * re-read from the API, never kept in browser storage.
 */
export async function saveAnswers(
  childId: string,
  quizId: string,
  answers: Record<string, string>,
): Promise<AnswerSaveState> {
  await guard();
  const t = await getServerT();
  const child = uuidParam(childId);
  const quiz = uuidParam(quizId);
  if (!child || !quiz) return { ok: false, error: t("oe.err.generic") };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.PUT(
      "/api/v1/parent/children/{student_id}/online-quizzes/{quiz_id}/attempt/answers",
      {
        params: { path: { student_id: child, quiz_id: quiz } },
        body: { answers: answersBody(answers) },
        signal: writeSignal(),
      },
    );
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  if (result.kind === "ok") return { ok: true };
  if (status === 0 || status >= 500) return { ok: false, error: t("oe.err.lost") };
  return { ok: false, error: t(quizErrorKey(status, detail)) };
}

/**
 * Submit the attempt with the final answers. If the server time limit has
 * already passed, the API marks the saved answers as expired and ignores
 * this late payload — either way the result is score/total only.
 */
export async function submitAttempt(
  childId: string,
  quizId: string,
  answers: Record<string, string>,
): Promise<AnswerSaveState> {
  await guard();
  const t = await getServerT();
  const child = uuidParam(childId);
  const quiz = uuidParam(quizId);
  if (!child || !quiz) return { ok: false, error: t("oe.err.generic") };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.POST(
      "/api/v1/parent/children/{student_id}/online-quizzes/{quiz_id}/attempt/submit",
      {
        params: { path: { student_id: child, quiz_id: quiz } },
        body: { answers: answersBody(answers) },
        signal: writeSignal(),
      },
    );
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidate();
  if (result.kind === "ok") return { ok: true };
  if (status === 0 || status >= 500) return { ok: false, error: t("oe.err.lost") };
  return { ok: false, error: t(quizErrorKey(status, detail)) };
}
