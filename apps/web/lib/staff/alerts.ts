import type { ShellTenant } from "@/lib/tenant-map";

/** Staff phone alerts exist for a school only with a whole (module, flag) pair on:
 *  live classes, attendance alerts or teacher chat. Mirrors the API gate
 *  (`push.PUSH_FEATURES`); the status endpoint's `enabled` stays the source of
 *  truth before the card is shown. */
export function staffAlertsEnabled(school: ShellTenant): boolean {
  const flags = school.feature_flags;
  // Inline (not lib/tenant enabledModules, which is server-only) so this stays unit-testable.
  const modules = school.modules.filter((m) => m.enabled).map((m) => m.module_key);
  return (
    (modules.includes("lms") && flags.includes("lms_live_classes")) ||
    (modules.includes("attendance") && flags.includes("attendance_alerts")) ||
    (modules.includes("chat") && flags.includes("teacher_parent_chat"))
  );
}
