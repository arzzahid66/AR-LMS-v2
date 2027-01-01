"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import {
  examBody,
  examSchema,
  examsErrorKey,
  formatMarks,
  marksBody,
  paperBody,
  parseExpectedBands,
  parseExpectedExam,
  parseExpectedMarks,
  parseExpectedPaper,
  paperSchema,
  uuidParam,
  type MarkRow,
} from "@/lib/exams/rules";
import type { AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { errorDetail, scall } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";
import { getServerT } from "@/lib/i18n-server";

// Exam writes (API mode). The API checks the module, the flag, permissions,
// branch scope, the published lock and every shape rule; these actions only
// shape the form and translate refusals into plain words.

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

async function guard(): Promise<void> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

function revalidateExams(examId?: string) {
  const paths = ["/admin/exams", "/admin/my-exams", "/teacher/exams", "/parent/exams", "/parent"];
  if (examId) {
    paths.push(
      `/admin/exams/${examId}`,
      `/admin/my-exams/${examId}`,
      `/teacher/exams/${examId}`,
      `/parent/exams/${examId}`,
    );
  }
  for (const path of paths) revalidatePath(path);
}

type WriteResult = { kind: string };

/** Shared ending: saved, lost answer, or the API's refusal in plain words. */
async function finish(result: WriteResult, status: number, detail: string, values?: Record<string, string>): Promise<AuthFormState> {
  const t = await getServerT();
  if (result.kind === "ok") return { done: true, values };
  if (status === 0 || status >= 500) return { error: t("ex.err.lost"), values };
  return { error: t(examsErrorKey(status, detail)), values };
}

/** Create an exam (with bands), or edit one (exam fields and bands together,
 * guarded by the fields and band list the page loaded, so a stale page
 * saves nothing). */
export async function saveExam(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = {
    exam_id: field(form, "exam_id"),
    session_id: field(form, "session_id"),
    name: field(form, "name"),
    position_enabled: field(form, "position_enabled"),
    grade_bands: field(form, "grade_bands"),
  };
  const parsed = examSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  const body = examBody(parsed.data);
  const examId = parsed.data.exam_id;
  // The band list the page loaded. Missing/unreadable on an edit means a page
  // cached from before this guard existed: refuse instead of saving blind.
  const loadedBands = form.get("expected_grade_bands");
  const expected_grade_bands = examId ? parseExpectedBands(typeof loadedBands === "string" ? loadedBands : null) : null;
  if (examId && expected_grade_bands === null) return { error: t("ex.err.gradeBandsChanged"), values };
  // The exam fields the page loaded, same stale guard as the bands.
  const loadedExam = form.get("expected_exam");
  const expected_fields = examId ? parseExpectedExam(typeof loadedExam === "string" ? loadedExam : null) : null;
  if (examId && expected_fields === null) return { error: t("ex.err.examChanged"), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    if (!examId) {
      const res = await client.POST("/api/v1/exams", { body, signal: writeSignal() });
      status = res.response.status;
      detail = errorDetail(res.error);
      return res;
    }
    const res = await client.PUT("/api/v1/exams/{exam_id}", {
      params: { path: { exam_id: examId } },
      body: {
        session_id: body.session_id,
        name: body.name,
        position_enabled: body.position_enabled,
        grade_bands: body.grade_bands,
        expected_grade_bands,
        expected_fields: expected_fields as NonNullable<typeof expected_fields>,
      },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  // Only on success: revalidating after a refusal would re-render the form
  // with the other admin's bands as the new "loaded" list, so a second Save
  // click would silently overwrite them (the stale guard must keep refusing
  // until the user reloads and sees the new list).
  if (result.kind === "ok") revalidateExams(examId || undefined);
  return await finish(result, status, detail, values);
}

export async function deleteExam(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const examId = uuidParam(field(form, "exam_id"));
  if (!examId) return { error: t("ex.err.gone") };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.DELETE("/api/v1/exams/{exam_id}", {
      params: { path: { exam_id: examId } },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidateExams(examId);
  if (result.kind === "ok") redirect("/admin/exams");
  return await finish(result, status, detail);
}

/** Publish (locks edits, parents see results) or unpublish (unlocks, hides). */
export async function setExamPublished(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const examId = uuidParam(field(form, "exam_id"));
  const publish = field(form, "publish") === "1";
  if (!examId) return { error: t("ex.err.gone") };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = publish
      ? await client.POST("/api/v1/exams/{exam_id}/publish", {
          params: { path: { exam_id: examId } },
          signal: writeSignal(),
        })
      : await client.POST("/api/v1/exams/{exam_id}/unpublish", {
          params: { path: { exam_id: examId } },
          signal: writeSignal(),
        });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidateExams(examId);
  return await finish(result, status, detail);
}

/** Add or edit one date-sheet paper. An edit names the fields the page
 * loaded, so a stale page cannot put back an old total/pass mark. */
export async function savePaper(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const values = {
    exam_id: field(form, "exam_id"),
    paper_id: field(form, "paper_id"),
    section_id: field(form, "section_id"),
    subject_id: field(form, "subject_id"),
    exam_date: field(form, "exam_date"),
    start_time: field(form, "start_time"),
    end_time: field(form, "end_time"),
    total_marks: field(form, "total_marks"),
    pass_marks: field(form, "pass_marks"),
  };
  const parsed = paperSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  const body = paperBody(parsed.data);
  // The paper fields the page loaded. Missing/unreadable on an edit means a
  // page cached from before this guard existed: refuse instead of saving blind.
  const loadedPaper = form.get("expected_paper");
  const expected_fields = parsed.data.paper_id
    ? parseExpectedPaper(typeof loadedPaper === "string" ? loadedPaper : null)
    : null;
  if (parsed.data.paper_id && expected_fields === null) return { error: t("ex.err.paperChanged"), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = parsed.data.paper_id
      ? await client.PUT("/api/v1/exams/{exam_id}/papers/{paper_id}", {
          params: { path: { exam_id: parsed.data.exam_id, paper_id: parsed.data.paper_id } },
          body: { ...body, expected_fields: expected_fields as NonNullable<typeof expected_fields> },
          signal: writeSignal(),
        })
      : await client.POST("/api/v1/exams/{exam_id}/papers", {
          params: { path: { exam_id: parsed.data.exam_id } },
          body,
          signal: writeSignal(),
        });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  // Only on success: revalidating after a refusal would re-render the form
  // with the other admin's paper as the new "loaded" fields, so a second
  // Save click would silently overwrite them (the stale guard must keep
  // refusing until the user reloads and sees the new paper).
  if (result.kind === "ok") revalidateExams(parsed.data.exam_id);
  return await finish(result, status, detail, values);
}

export async function deletePaper(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const examId = uuidParam(field(form, "exam_id"));
  const paperId = uuidParam(field(form, "paper_id"));
  if (!examId || !paperId) return { error: t("ex.err.gone") };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.DELETE("/api/v1/exams/{exam_id}/papers/{paper_id}", {
      params: { path: { exam_id: examId, paper_id: paperId } },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidateExams(examId);
  return await finish(result, status, detail);
}

/**
 * Bulk-save one paper's marks sheet. The rows travel as one JSON field; the
 * total travels too only so the plain-words message can name it — the API
 * checks every mark against the real total again. The marks the page loaded
 * travel too: if someone else changed them since, the API refuses the whole
 * save (409) instead of putting old marks back.
 */
export async function saveMarks(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const t = await getServerT();
  const examId = uuidParam(field(form, "exam_id"));
  const paperId = uuidParam(field(form, "paper_id"));
  const total = Number(field(form, "total_marks"));
  if (!examId || !paperId || !Number.isFinite(total) || total <= 0) return { error: t("ex.err.gone") };
  let rows: MarkRow[];
  try {
    rows = JSON.parse(field(form, "marks")) as MarkRow[];
  } catch {
    return { error: t("ex.err.invalid") };
  }
  if (!Array.isArray(rows)) return { error: t("ex.err.invalid") };
  // The marks the page loaded. Missing/unreadable means a page cached from
  // before this guard existed: refuse instead of saving blind.
  const loadedMarks = form.get("expected_marks");
  const expected = parseExpectedMarks(typeof loadedMarks === "string" ? loadedMarks : null);
  if (expected === null) return { error: t("ex.err.marksChanged") };
  const body = marksBody(rows, total, expected);
  if (!body) return { error: t("ex.err.marks", { total: formatMarks(total) }) };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.PUT("/api/v1/exams/{exam_id}/papers/{paper_id}/marks", {
      params: { path: { exam_id: examId, paper_id: paperId } },
      body,
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  // Only on success: revalidating after a refusal would re-render the sheet
  // with the other person's marks as the new "loaded" list, so a second Save
  // click would silently overwrite them (the stale guard must keep refusing
  // until the user reloads and sees the new marks).
  if (result.kind === "ok") revalidateExams(examId);
  return await finish(result, status, detail);
}

