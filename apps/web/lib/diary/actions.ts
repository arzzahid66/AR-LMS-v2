"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { diaryBody, diaryErrorKey, diarySchema } from "@/lib/diary/rules";
import type { AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { errorDetail, scall } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";
import { getServerT } from "@/lib/i18n-server";

// Diary writes (API mode). The API checks the module, the flag, the permission,
// the teacher's assignment (or office branch scope) and the edit window; this
// action only shapes the form and translates refusals. Saving is an upsert:
// the same section + subject + day edits the one entry, never a second one.

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

export async function saveDiaryEntry(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
  const t = await getServerT();
  const values = {
    section_id: field(form, "section_id"),
    subject_id: field(form, "subject_id"),
    entry_date: field(form, "entry_date"),
    homework: field(form, "homework"),
    note: field(form, "note"),
    due_date: field(form, "due_date"),
  };
  const parsed = diarySchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.PUT("/api/v1/diary", { body: diaryBody(parsed.data), signal: writeSignal() });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  for (const path of ["/teacher/diary", "/admin/diary", "/admin/my-diary", "/parent/diary", "/parent"]) {
    revalidatePath(path);
  }
  if (result.kind === "ok") return { done: true, values };
  // No answer or a server fault: the write may or may not have happened.
  if (status === 0 || status >= 500) return { error: t("diary.err.lost"), values };
  return { error: t(diaryErrorKey(status, detail)), values };
}
