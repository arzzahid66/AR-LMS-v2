"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { scall } from "@/lib/school/api";
import { saveSchema, staffErrorKey } from "@/lib/staff-attendance/sheet";
import { isApiMode } from "@/lib/tenant";
import { writeProblemKey, writeSignal } from "@/lib/school/write";
import { getServerT } from "@/lib/i18n-server";

export type StaffSaveResult = { ok: true } | { ok: false; error: string; needsReason?: boolean };

/** Save the changed rows of a branch's staff sheet. The API checks who may mark which branch and day. */
export async function saveStaffSheet(input: unknown): Promise<StaffSaveResult> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
  const t = await getServerT();
  const parsed = saveSchema.safeParse(input);
  if (!parsed.success) return { ok: false, error: t("sch.err.generic") };
  const r = await scall((c) => c.PUT("/api/v1/attendance/staff/sheet", { body: parsed.data, signal: writeSignal() }));
  const refresh = () => revalidatePath("/admin/attendance", "layout");
  if (r.kind === "ok") {
    refresh();
    return { ok: true };
  }
  if (r.kind === "unavailable") return { ok: false, error: t(writeProblemKey(r, "rc.err.noAnswer")) };
  if (r.kind === "not_found") return { ok: false, error: t("sch.err.notFound") };
  const key = staffErrorKey(r.detail);
  // Send the latest records again; what was typed stays on screen (same branch and day).
  // Safe to refresh here (unlike a plain full-list form): typed rows keep their loaded
  // version, the form flags them as conflicts against the fresh rows and blocks Save
  // until the office explicitly chooses "Keep my entry" or "Use saved entry" per person.
  const stale = key === "sta.err.stale" || key === "sta.err.listChanged";
  if (stale) refresh();
  // needsReason: the day ended while the sheet was open. No refresh, or the page would move to the new day.
  return { ok: false, needsReason: key === "sta.err.reason", error: key ? t(key) : r.kind === "forbidden" ? t("sch.err.forbidden") : t("sch.err.generic") };
}

/** Save the school's staff late rules. The API checks the flag and staff.manage. */
export async function saveLateSettings(input: {
  school_start_time: string;
  grace_minutes: number;
  lates_per_deduction_day: number;
}): Promise<StaffSaveResult> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction())) redirect("/login");
  const t = await getServerT();
  const valid =
    /^\d{2}:\d{2}$/.test(input.school_start_time) &&
    Number.isInteger(input.grace_minutes) &&
    input.grace_minutes >= 0 &&
    input.grace_minutes <= 120 &&
    Number.isInteger(input.lates_per_deduction_day) &&
    input.lates_per_deduction_day >= 1 &&
    input.lates_per_deduction_day <= 31;
  if (!valid) return { ok: false, error: t("sta.late.err") };
  const r = await scall((c) =>
    c.PUT("/api/v1/attendance/staff/late-settings", { body: input, signal: writeSignal() }),
  );
  if (r.kind === "ok") {
    revalidatePath("/admin/attendance", "layout");
    return { ok: true };
  }
  return { ok: false, error: t("sta.late.err") };
}
