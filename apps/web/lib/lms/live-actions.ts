"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";
import {
  liveClassCreateBody,
  liveClassErrorKey,
  liveClassSeriesBody,
  liveClassSchema,
  liveClassUpdateBody,
  uuidParam,
} from "@/lib/lms/live-rules";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { errorDetail, scall } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";
import { getServerT } from "@/lib/i18n-server";

// Live-class writes (API mode). The API checks the module, the flag,
// permissions, branch/assignment scope, overlap and the join window;
// these actions only shape the form and translate refusals.

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

async function guard(): Promise<void> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

async function finish(kind: string, status: number, detail: string, values?: Record<string, string>): Promise<AuthFormState> {
  const t = await getServerT();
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
  const t = await getServerT();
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
    audience: field(form, "audience") === "selected" ? "selected" : "section",
    student_ids: form.getAll("student_ids").map(String).join(","),
    repeat: field(form, "repeat") === "weekly" ? "weekly" : "once",
    occurrences: field(form, "occurrences") || "8",
    apply_scope: field(form, "apply_scope") === "future" ? "future" : "single",
  };
  const parsed = liveClassSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = values.session_id
      ? values.apply_scope === "future"
        ? await client.PATCH("/api/v1/lms/live-classes/{session_id}/series", {
            params: { path: { session_id: values.session_id } },
            body: liveClassUpdateBody(parsed.data),
            signal: writeSignal(),
          })
        : await client.PATCH("/api/v1/lms/live-classes/{session_id}", {
            params: { path: { session_id: values.session_id } },
            body: liveClassUpdateBody(parsed.data),
            signal: writeSignal(),
          })
      : values.repeat === "weekly"
        ? await client.POST("/api/v1/lms/live-classes/series", {
            body: liveClassSeriesBody(parsed.data),
            signal: writeSignal(),
          })
        : await client.POST("/api/v1/lms/live-classes", {
            body: liveClassCreateBody(parsed.data),
            signal: writeSignal(),
          });
    status = res.response.status;
    detail = errorDetail(res.error);
    // Series answers are a list, single answers one object: normalise.
    return {
      data: res.data === undefined ? undefined : Array.isArray(res.data) ? res.data : [res.data],
      error: res.error,
      response: res.response,
    };
  });
  revalidate();
  return await finish(result.kind, status, detail, values);
}

/** Cancel one live class (the API guards the state). */
export async function cancelLiveClass(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const sessionId = uuidParam(field(form, "session_id"));
  if (!sessionId) return { error: (await getServerT())("live.err.generic") };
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
  return await finish(result.kind, status, detail);
}

/** Cancel this and future occurrences of a weekly series. */
export async function cancelLiveClassSeries(
  _prev: AuthFormState,
  form: FormData,
): Promise<AuthFormState> {
  await guard();
  const sessionId = uuidParam(field(form, "session_id"));
  if (!sessionId) return { error: (await getServerT())("live.err.generic") };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/lms/live-classes/{session_id}/cancel-series", {
      params: { path: { session_id: sessionId } },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidate();
  return await finish(result.kind, status, detail);
}

export type JoinResult =
  | { ok: true; url: string; firstJoinedAt: string; joinCount: number }
  | { ok: false; error: string };

/**
 * A parent taps Join: record the tap (join attendance) and return
 * the meeting link for the browser to open. The API checks the
 * guardian link, the child's section and the join window.
 */
export async function joinLiveClass(childId: string, sessionId: string): Promise<JoinResult> {
  await guard();
  const t = await getServerT();
  const child = uuidParam(childId);
  const session = uuidParam(sessionId);
  if (!child || !session) return { ok: false, error: t("live.err.generic") };
  let status = 0;
  const result = await scall(async (client) => {
    const res = await client.POST(
      "/api/v1/parent/children/{student_id}/live-classes/{session_id}/join",
      {
        params: { path: { student_id: child, session_id: session } },
        signal: writeSignal(),
      },
    );
    status = res.response.status;
    return res;
  });
  if (result.kind === "ok") {
    revalidate();
    return {
      ok: true,
      url: result.data.meeting_url,
      firstJoinedAt: result.data.first_joined_at,
      joinCount: result.data.join_count,
    };
  }
  if (status === 409) return { ok: false, error: t("live.err.joinWindow") };
  if (status === 0 || status >= 500) return { ok: false, error: t("live.err.joinLost") };
  return { ok: false, error: t("live.err.noAccess") };
}

export type RosterStudent = { student_id: string; name: string; admission_no: string };

/**
 * Students of one section for the recipient picker. The API only
 * answers the office in scope or a teacher assigned to the section.
 */
export async function loadLiveRoster(sectionId: string): Promise<RosterStudent[]> {
  await guard();
  const section = uuidParam(sectionId);
  if (!section) return [];
  const result = await scall((client) =>
    client.GET("/api/v1/lms/live-classes/roster", {
      params: { query: { section_id: section } },
      signal: writeSignal(),
    }),
  );
  return result.kind === "ok" ? result.data : [];
}
