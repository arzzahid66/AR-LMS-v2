"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { timetableBody, timetableErrorKey, timetableSchema } from "@/lib/timetable/rules";
import type { AuthFormState } from "@/lib/auth/form-state";
import { fieldErrors } from "@/lib/auth/schemas";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { errorDetail, scall } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";
import { getServerT } from "@/lib/i18n-server";

// Timetable writes (API mode, office only). The API checks the module, the
// flag, `timetable.manage`, branch scope, class subjects and clashes; these
// actions only shape the form and translate refusals — a 409 clash comes back
// as the plain-words reason so the office knows what to move.

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

function revalidateTimetable() {
  for (const path of ["/admin/timetable", "/admin/timetable/print", "/admin/my-timetable", "/teacher/timetable", "/parent/timetable", "/parent"]) {
    revalidatePath(path);
  }
}

export async function saveTimetableEntry(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
  const t = await getServerT();
  const values = {
    entry_id: field(form, "entry_id"),
    section_id: field(form, "section_id"),
    weekday: field(form, "weekday"),
    period_no: field(form, "period_no"),
    start_time: field(form, "start_time"),
    end_time: field(form, "end_time"),
    subject_id: field(form, "subject_id"),
    staff_id: field(form, "staff_id"),
    room: field(form, "room"),
    is_break: field(form, "is_break"),
    label: field(form, "label"),
  };
  const parsed = timetableSchema(t).safeParse(values);
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  let status = 0;
  let detail = "";
  const body = timetableBody(parsed.data);
  const entryId = parsed.data.entry_id;
  const result = await scall(async (client) => {
    const res = entryId
      ? await client.PUT("/api/v1/timetable/{entry_id}", {
          params: { path: { entry_id: entryId } },
          body,
          signal: writeSignal(),
        })
      : await client.POST("/api/v1/timetable", { body, signal: writeSignal() });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidateTimetable();
  if (result.kind === "ok") return { done: true, values };
  // No answer or a server fault: the write may or may not have happened.
  if (status === 0 || status >= 500) return { error: t("tt.err.lost"), values };
  return { error: t(timetableErrorKey(status, detail)), values };
}

export async function deleteTimetableEntry(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
  const t = await getServerT();
  const entryId = field(form, "entry_id");
  if (!/^[0-9a-f-]{36}$/i.test(entryId)) return { error: t("tt.err.gone") };
  let status = 0;
  let detail = "";
  const result = await scall(async (client) => {
    const res = await client.DELETE("/api/v1/timetable/{entry_id}", {
      params: { path: { entry_id: entryId } },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidateTimetable();
  if (result.kind === "ok") return { done: true };
  if (status === 0 || status >= 500) return { error: t("tt.err.lost") };
  return { error: t(timetableErrorKey(status, detail)) };
}
