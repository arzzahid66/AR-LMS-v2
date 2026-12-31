"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";
import {
  lessonCreateBody,
  lessonErrorKey,
  lessonSchema,
  lessonUpdateBody,
  uuidParam,
} from "@/lib/lms/rules";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { errorDetail, scall } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";
import { getServerT } from "@/lib/i18n-server";

// LMS lesson writes (API mode). The API checks the module, the flag,
// permissions and branch/assignment scope; these actions only shape the
// form and translate refusals into plain words.

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

async function guard(): Promise<void> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

async function finish(kind: string, status: number, detail: string, values?: Record<string, string>): Promise<AuthFormState> {
  const t = await getServerT();
  if (kind === "ok") return { done: true, values };
  if (status === 0 || status >= 500) return { error: t("lms.err.lost"), values };
  return { error: t(lessonErrorKey(status, detail)), values };
}

function revalidate() {
  revalidatePath("/admin/lessons");
  revalidatePath("/teacher/lessons");
  revalidatePath("/parent/lessons");
}

/** Add a draft lesson, or save an edited one when lesson_id is present. */
export async function saveLesson(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = {
    lesson_id: field(form, "lesson_id"),
    class_id: field(form, "class_id"),
    subject_id: field(form, "subject_id"),
    sort_order: field(form, "sort_order"),
    title_en: field(form, "title_en"),
    title_ur: field(form, "title_ur"),
    description_en: field(form, "description_en"),
    description_ur: field(form, "description_ur"),
    video_url: field(form, "video_url"),
    pdf_url: field(form, "pdf_url"),
  };
  const parsed = lessonSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = values.lesson_id
      ? await client.PATCH("/api/v1/lms/lessons/{lesson_id}", {
          params: { path: { lesson_id: values.lesson_id } },
          body: lessonUpdateBody(parsed.data),
          signal: writeSignal(),
        })
      : await client.POST("/api/v1/lms/lessons", {
          body: lessonCreateBody(parsed.data),
          signal: writeSignal(),
        });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidate();
  return await finish(result.kind, status, detail, values);
}

/** Publish, unpublish or archive one lesson (the API guards the state). */
export async function transitionLesson(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const lessonId = uuidParam(field(form, "lesson_id"));
  const move = field(form, "move");
  if (!lessonId || (move !== "publish" && move !== "unpublish" && move !== "archive")) {
    return { error: (await getServerT())("lms.err.generic") };
  }
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res =
      move === "publish"
        ? await client.POST("/api/v1/lms/lessons/{lesson_id}/publish", {
            params: { path: { lesson_id: lessonId } },
            signal: writeSignal(),
          })
        : move === "unpublish"
          ? await client.POST("/api/v1/lms/lessons/{lesson_id}/unpublish", {
              params: { path: { lesson_id: lessonId } },
              signal: writeSignal(),
            })
          : await client.POST("/api/v1/lms/lessons/{lesson_id}/archive", {
              params: { path: { lesson_id: lessonId } },
              signal: writeSignal(),
            });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidate();
  return await finish(result.kind, status, detail);
}
