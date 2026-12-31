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

export type StaffAlertsCard = "hidden" | "turn-on" | "turn-off-only";

/**
 * Which card a staff login sees, from the API status alone. `appOff` is the
 * signed-in home a login lands on when the teacher area is closed (no
 * `attendance.view` — the attendance module off strips it, and the teacher
 * layout guard redirects there): My profile and Live classes, the card's
 * usual homes, never render, so that screen is the only place a registered
 * phone can be turned off — turn-off-only even when the status still says
 * `enabled` (a chat/live pair still on), and nothing at all when no phone
 * is registered. Mirrors `parentAlertsCard`.
 */
export function staffAlertsCard({
  enabled,
  phones,
  sendingConfigured,
  appOff = false,
}: {
  enabled: boolean;
  phones: number;
  sendingConfigured: boolean;
  appOff?: boolean;
}): StaffAlertsCard {
  if (appOff) return phones > 0 ? "turn-off-only" : "hidden";
  if (!enabled && phones === 0) return "hidden";
  return !enabled || (!sendingConfigured && phones > 0) ? "turn-off-only" : "turn-on";
}
