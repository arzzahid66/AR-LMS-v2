"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { tutorErrorKey } from "@/lib/aitutor/rules";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { errorDetail, scall, UUID_RE } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";
import { getServerT } from "@/lib/i18n-server";

// AI tutor writes (API mode). The API checks the module, the flag, the
// guardian link / permission, the school switch and the daily limits;
// these actions only shape the form and translate refusals into plain
// words. The question goes to the API once and is never stored there
// (hash only) or here; on failure the typed question is handed back to
// the same screen only (keepOnFailure), never to browser storage.

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

async function guard(): Promise<void> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

async function finish(kind: string, status: number, detail: string, values?: Record<string, string>, staff = false): Promise<AuthFormState> {
  const t = await getServerT();
  if (kind === "ok") return { done: true, values };
  if (status === 0 || status >= 500) return { error: t(staff ? "tutor.settings.errLost" : "tutor.err.lost"), values };
  if (staff && status !== 403) return { error: t("tutor.settings.errGeneric"), values };
  return { error: t(tutorErrorKey(status, detail)), values };
}

/** A parent asks about one linked child's class school material. */
export async function askTutor(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const studentId = field(form, "student_id");
  const values = {
    student_id: studentId,
    question: field(form, "question").trim(),
    subject_id: field(form, "subject_id"),
    lang: field(form, "lang"),
  };
  if (!UUID_RE.test(studentId) || (values.subject_id && !UUID_RE.test(values.subject_id))) {
    return { error: (await getServerT())("tutor.err.generic"), values };
  }
  if (values.question.length < 3 || values.question.length > 500) {
    return { fields: { question: (await getServerT())("tutor.err.question") }, values };
  }
  let status = 0;
  let detail = "";
  let data: Record<string, string> | undefined;
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/parent/children/{student_id}/tutor/ask", {
      params: { path: { student_id: studentId } },
      body: {
        question: values.question,
        subject_id: values.subject_id || null,
        lang: values.lang === "en" || values.lang === "ur" ? values.lang : null,
      },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    if (res.data) {
      data = {
        answer: res.data.answer,
        outcome: res.data.outcome,
        citations_json: JSON.stringify(res.data.citations),
        questions_today: String(res.data.questions_today),
        student_daily_limit: String(res.data.student_daily_limit),
      };
    }
    return res;
  });
  revalidatePath("/parent/tutor");
  if (result.kind === "ok" && data) return { done: true, data, values: { ...values, question: "" } };
  return await finish(result.kind, status, detail, values);
}

/** Teacher/office switch: turn the tutor off (or back on) for the school. */
export async function saveTutorSettings(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const enabled = field(form, "enabled") === "true";
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.PATCH("/api/v1/aitutor/settings", {
      body: { enabled },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidatePath("/admin/tutor");
  revalidatePath("/teacher/tutor");
  revalidatePath("/parent/tutor");
  return await finish(result.kind, status, detail, undefined, true);
}
