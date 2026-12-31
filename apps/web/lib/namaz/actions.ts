"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { isNamazDate, isPrayer, isStatus, namazErrorKey } from "@/lib/namaz/rules";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { scall, UUID_RE } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";
import { getServerT } from "@/lib/i18n-server";

// Namaz writes (API mode). The API checks the module, flag, guardian link /
// permission and the edit window; these actions only shape the form and
// translate refusals into plain words.

async function guard() {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
}

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

/** scall, keeping the status of a refusal (403 off, 404 not yours, 422 window, 429 too fast). */
async function write<T>(run: Parameters<typeof scall<T>>[0]) {
  let status = 0;
  const result = await scall<T>(async (client) => {
    const res = await run(client);
    status = res.response.status;
    return res;
  });
  return { result, status };
}

async function finish(kind: string, status: number): Promise<AuthFormState> {
  const t = await getServerT();
  if (kind === "ok") return { done: true };
  if (status === 0 || status >= 500) return { error: t("namaz.err.lost") };
  return { error: t(namazErrorKey(status)) };
}

function refresh() {
  revalidatePath("/parent/namaz");
  revalidatePath("/teacher/namaz");
  revalidatePath("/admin/namaz");
}

/** Parent marks one prayer for one day (today + past 7 days; unnamed prayers kept). */
export async function setPrayer(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const student_id = field(form, "student_id");
  const log_date = field(form, "log_date");
  const prayer = field(form, "prayer");
  const status = field(form, "status");
  if (!UUID_RE.test(student_id) || !isNamazDate(log_date) || !isPrayer(prayer) || !isStatus(status)) {
    return { error: (await getServerT())("namaz.err.generic") };
  }
  const { result, status: httpStatus } = await write((c) =>
    // log_date in the body, never the URL, so access logs carry no date.
    c.PUT("/api/v1/parent/children/{student_id}/namaz", {
      params: { path: { student_id } },
      body: { log_date, entries: [{ prayer, status }] },
      signal: writeSignal(),
    }),
  );
  refresh();
  return await finish(result.kind, httpStatus);
}

/** Parent clears one prayer entry (allowed any past day; idempotent on the API). */
export async function clearPrayer(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const student_id = field(form, "student_id");
  const log_date = field(form, "log_date");
  const prayer = field(form, "prayer");
  if (!UUID_RE.test(student_id) || !isNamazDate(log_date) || !isPrayer(prayer)) {
    return { error: (await getServerT())("namaz.err.generic") };
  }
  const { result, status } = await write((c) =>
    c.POST("/api/v1/parent/children/{student_id}/namaz/clear", {
      params: { path: { student_id } },
      body: { log_date, prayers: [prayer] },
      signal: writeSignal(),
    }),
  );
  refresh();
  return await finish(result.kind, status);
}

/** Office switch: may teachers see the aggregate-only class summary? (manage only) */
export async function saveNamazSettings(_prev: AuthFormState, form: FormData): Promise<AuthFormState> {
  await guard();
  const enabled = field(form, "teacher_summary_enabled") === "true";
  const { result, status } = await write((c) =>
    c.PUT("/api/v1/namaz/settings", {
      body: { teacher_summary_enabled: enabled },
      signal: writeSignal(),
    }),
  );
  refresh();
  return await finish(result.kind, status);
}
