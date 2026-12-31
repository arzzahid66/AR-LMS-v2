"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import type { MessageKey } from "@/messages/en";
import { fieldErrors } from "@/lib/auth/schemas";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { attendanceErrorKey } from "@/lib/roll-call/errors";
import { undoSchema } from "@/lib/roll-call/undo";
import { saveSchema } from "@/lib/roll-call/sheet";
import { scall } from "@/lib/school/api";
import { isApiMode } from "@/lib/tenant";
import { writeProblemKey, writeSignal } from "@/lib/school/write";
import { getServerT } from "@/lib/i18n-server";

/** The school's undo window for parent alerts. The API checks the settings right. */
export async function saveUndoMinutes(_prev: AuthFormState, formData: FormData): Promise<AuthFormState> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
  const t = await getServerT();
  const value = String(formData.get("undo_minutes") ?? "");
  const parsed = undoSchema(t).safeParse({ undo_minutes: value });
  const values = { undo_minutes: value };
  if (!parsed.success) return { fields: fieldErrors(parsed.error), values };
  const r = await scall((c) => c.PUT("/api/v1/attendance/alerts/settings", { body: { undo_minutes: Number(parsed.data.undo_minutes) }, signal: writeSignal() }));
  if (r.kind === "ok") {
    revalidatePath("/admin/attendance");
    return { done: true, values };
  }
  if (r.kind === "unavailable") return { error: t(writeProblemKey(r)), values };
  return { error: t(r.kind === "forbidden" ? "sch.err.forbidden" : "sch.err.generic"), values };
}

/**
 * "refused" = the server answered no (403/404/409/422): the marks will never be accepted as they are.
 * "unavailable" = no answer: the save may or may not have landed, so the offline queue keeps it and retries.
 * error_key lets the queue store why a sheet was refused without storing translated text.
 */
export type SaveResult =
  | { ok: true }
  | { ok: false; kind: "refused" | "unavailable"; error: string; error_key: MessageKey };

/** Save a whole section sheet (API mode only). The API checks who may mark which section and day. */
export async function saveSheet(input: unknown): Promise<SaveResult> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
  const t = await getServerT();
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, kind: "refused", error: t("sch.err.generic"), error_key: "sch.err.generic" };
  const { section_id, date, records, expected_records, base_records } = parsed.data;
  const body = { date, records, ...(base_records ? { base_records } : { expected_records }) };
  const r = await scall((c) =>
    c.PUT("/api/v1/attendance/sections/{section_id}", { params: { path: { section_id } }, body, signal: writeSignal() }),
  );
  const refresh = () => {
    revalidatePath("/teacher", "layout");
    revalidatePath("/admin/attendance", "layout");
  };
  if (r.kind === "ok") {
    refresh();
    return { ok: true };
  }
  if (r.kind === "unavailable") {
    const key = writeProblemKey(r, "rc.err.noAnswer");
    return { ok: false, kind: "unavailable", error: t(key), error_key: key };
  }
  if (r.kind === "not_found") return { ok: false, kind: "refused", error: t("sch.err.notFound"), error_key: "sch.err.notFound" };
  const key = attendanceErrorKey(r.detail);
  // Send the list again without that student; the taps on screen are kept (same section and day).
  // A stale-sheet refusal (rc.err.staleSheet) must NOT refresh: the page would adopt the other
  // saver's marks as its loaded base and a repeat Save would then overwrite them. Keeping the
  // loaded sheet on screen means the repeat Save is refused again until a real reload.
  if (key === "rc.err.markedElsewhere") refresh();
  const errorKey = key ?? (r.kind === "forbidden" ? "sch.err.forbidden" : "sch.err.generic");
  return { ok: false, kind: "refused", error: t(errorKey), error_key: errorKey };
}
