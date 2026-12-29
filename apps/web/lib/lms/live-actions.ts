"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";
import { getT } from "@/lib/i18n";
import {
  liveClassCreateBody,
  liveClassErrorKey,
  liveClassSchema,
  liveClassUpdateBody,
  uuidParam,
} from "@/lib/lms/live-rules";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { errorDetail, scall } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";

// Live-class writes (API mode). The API checks the module, the flag,
// permissions, branch/assignment scope, overlap and the join window;
// these actions only shape the form and translate refusals.

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

async function guard(): Promise<void> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

function finish(kind: string, status: number, detail: string, values?: Record<string, string>): AuthFormState {
  const t = getT();
  if (kind === "ok") return { done: true, values };
  if (status === 0 || status >= 500) return { error: t("live.err.lost"), values };
  return { error: t(liveClassErrorKey(status, detail)), values };
}

function revalidate() {
  revalidatePath("/admin/live-classes");
  revalidatePath("/teacher/live-classes");
  revalidatePath("/parent/live-classes");
}

/** Schedule a live class, or save an edited one when session_id is present. */
export async function saveLiveClass(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = getT();
  const values = {
    session_id: field(form, "session_id"),
    section_id: field(form, "section_id"),
    subject_id: field(form, "subject_id"),
    teacher_id: field(form, "teacher_id"),
    title: field(form, "title"),
    meeting_url: field(form, "meeting_url"),
    starts_at: field(form, "starts_at"),
    ends_at: field(form, "ends_at"),
    notes: field(form, "notes"),
  };
  const parsed = liveClassSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = values.session_id
      ? await client.PATCH("/api/v1/lms/live-classes/{session_id}", {
          params: { path: { session_id: values.session_id } },
          body: liveClassUpdateBody(parsed.data),
          signal: writeSignal(),
        })
      : await client.POST("/api/v1/lms/live-classes", {
          body: liveClassCreateBody(parsed.data),
          signal: writeSignal(),
        });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidate();
  return finish(result.kind, status, detail, values);
}

/** Cancel one live class (the API guards the state). */
export async function cancelLiveClass(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const sessionId = uuidParam(field(form, "session_id"));
  if (!sessionId) return { error: getT()("live.err.generic") };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/lms/live-classes/{session_id}/cancel", {
      params: { path: { session_id: sessionId } },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidate();
  return finish(result.kind, status, detail);
}
