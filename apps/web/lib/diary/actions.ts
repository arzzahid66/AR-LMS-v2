"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { diaryBody, diaryErrorKey, diarySchema, parseExpectedDiary } from "@/lib/diary/rules";
import type { AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { errorDetail, scall } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";
import { getServerT } from "@/lib/i18n-server";

// Diary writes (API mode). The API checks the module, the flag, the permission,
// the teacher's assignment (or office branch scope) and the edit window; this
// action only shapes the form and translates refusals. Saving edits the one
// entry for a section + subject + day, never a second one, and carries what
// the page loaded (`expected`) so a stale page cannot overwrite a correction.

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
  // The entry the page loaded. Missing/unreadable means a page cached from
  // before this guard existed: refuse instead of saving blind.
  const loaded = form.get("expected_entry");
  const expected = parseExpectedDiary(typeof loaded === "string" ? loaded : null);
  if (expected === undefined) return { error: t("diary.err.changed"), values };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.PUT("/api/v1/diary", { body: diaryBody(parsed.data, expected), signal: writeSignal() });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  // Only on success: revalidating after a refusal would re-render the form
  // with the colleague's correction as the new "loaded" entry, so a second
  // Save click would silently overwrite it (the stale guard must keep
  // refusing, typed text still on screen, until the user reloads).
  if (result.kind === "ok") {
    for (const path of ["/teacher/diary", "/admin/diary", "/admin/my-diary", "/parent/diary", "/parent"]) {
      revalidatePath(path);
    }
    // Hand the stored entry back so the form adopts it as its next
    // `expected`: a typo fix from the same form then re-saves without a
    // reload. The API's stored (stripped) fields, not the submitted text —
    // JS and Python strip differ on some Unicode. Only on success: after a
    // lost/5xx answer the write may not have landed, and adopting would
    // claim a save that never happened.
    const saved = result.data;
    return {
      done: true,
      values,
      data: {
        saved_entry: JSON.stringify({
          section_id: saved.section_id,
          subject_id: saved.subject_id,
          entry_date: saved.entry_date,
          homework: saved.homework,
          note: saved.note,
          due_date: saved.due_date,
        }),
      },
    };
  }
  // No answer or a server fault: the write may or may not have happened.
  if (status === 0 || status >= 500) return { error: t("diary.err.lost"), values };
  return { error: t(diaryErrorKey(status, detail, expected)), values };
}
