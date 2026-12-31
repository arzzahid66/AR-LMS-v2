"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { errorDetail, scall } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import {
  markCoveredBody,
  markCoveredSchema,
  syllabusErrorKey,
  topicCreateBody,
  topicSchema,
  topicUpdateBody,
  uuidParam,
} from "@/lib/syllabus/rules";
import { isApiMode } from "@/lib/tenant";
import { getServerT } from "@/lib/i18n-server";

// Syllabus writes (API mode). The API checks the module, the flag, permissions
// and branch/assignment scope; these actions only shape the form and translate
// refusals into plain words.

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

async function guard(): Promise<void> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

async function finish(kind: string, status: number, detail: string, values?: Record<string, string>): Promise<AuthFormState> {
  const t = await getServerT();
  if (kind === "ok") return { done: true, values };
  if (status === 0 || status >= 500) return { error: t("syl.err.lost"), values };
  return { error: t(syllabusErrorKey(status, detail)), values };
}

function revalidate() {
  revalidatePath("/admin/syllabus");
  revalidatePath("/teacher/syllabus");
  revalidatePath("/parent/syllabus");
}

/** Add a topic, or save an edited one when topic_id is present. */
export async function saveTopic(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = {
    topic_id: field(form, "topic_id"),
    class_id: field(form, "class_id"),
    subject_id: field(form, "subject_id"),
    sort_order: field(form, "sort_order"),
    title: field(form, "title"),
    chapter: field(form, "chapter"),
    term: field(form, "term"),
    target_date: field(form, "target_date"),
    description: field(form, "description"),
  };
  const parsed = topicSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = values.topic_id
      ? await client.PATCH("/api/v1/syllabus/topics/{topic_id}", {
          params: { path: { topic_id: values.topic_id } },
          body: topicUpdateBody(parsed.data),
          signal: writeSignal(),
        })
      : await client.POST("/api/v1/syllabus/topics", {
          body: topicCreateBody(parsed.data),
          signal: writeSignal(),
        });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidate();
  return await finish(result.kind, status, detail, values);
}

/** Switch a topic on/off (off = kept in the plan, hidden from parents). */
export async function setTopicActive(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const topicId = field(form, "topic_id");
  const active = field(form, "active") === "true";
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/syllabus/topics/{topic_id}/active", {
      params: { path: { topic_id: topicId }, query: { active } },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidate();
  return await finish(result.kind, status, detail);
}

/** Save a new teaching order: the form carries the full topic id list. */
export async function reorderTopics(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const classId = uuidParam(field(form, "class_id"));
  const subjectId = uuidParam(field(form, "subject_id"));
  let topicIds: string[] = [];
  try {
    const parsed: unknown = JSON.parse(field(form, "topic_ids"));
    if (Array.isArray(parsed)) topicIds = parsed.filter((id): id is string => typeof id === "string");
  } catch {
    topicIds = [];
  }
  if (!classId || !subjectId || topicIds.length === 0) {
    return { error: (await getServerT())("syl.err.reorder") };
  }
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/syllabus/topics/reorder", {
      body: { class_id: classId, subject_id: subjectId, topic_ids: topicIds },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidate();
  return await finish(result.kind, status, detail);
}

/** Mark one topic covered for one section (re-marking updates date/note). */
export async function markCovered(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = {
    topic_id: field(form, "topic_id"),
    section_id: field(form, "section_id"),
    covered_on: field(form, "covered_on"),
    note: field(form, "note"),
  };
  const parsed = markCoveredSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/syllabus/topics/{topic_id}/mark-covered", {
      params: { path: { topic_id: values.topic_id } },
      body: markCoveredBody(parsed.data),
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidate();
  return await finish(result.kind, status, detail, values);
}

/** Undo a covered mark for one section (idempotent on the API). */
export async function unmarkCovered(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const topicId = field(form, "topic_id");
  const sectionId = field(form, "section_id");
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.POST("/api/v1/syllabus/topics/{topic_id}/unmark-covered", {
      params: { path: { topic_id: topicId } },
      body: { section_id: sectionId },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidate();
  return await finish(result.kind, status, detail);
}
