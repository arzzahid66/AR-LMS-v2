import type { ShellTenant } from "@/lib/tenant-map";

/** Staff phone alerts exist for a school only with a whole (module, flag) pair on:
 *  live classes, attendance alerts, teacher chat, the school website
 *  (office admission-inquiry pushes), announcements or leave requests.
 *  Mirrors the API gate
 *  (`push.PUSH_FEATURES`); the status endpoint's `enabled` stays the source of
 *  truth before the card is shown. */
export function staffAlertsEnabled(school: ShellTenant): boolean {
  const flags = school.feature_flags;
  // Inline (not lib/tenant enabledModules, which is server-only) so this stays unit-testable.
  const modules = school.modules.filter((m) => m.enabled).map((m) => m.module_key);
  return (
    (modules.includes("lms") && flags.includes("lms_live_classes")) ||
    (modules.includes("attendance") && flags.includes("attendance_alerts")) ||
    (modules.includes("chat") && flags.includes("teacher_parent_chat")) ||
    (modules.includes("website") && flags.includes("school_website")) ||
    (modules.includes("announcements") && flags.includes("announcements")) ||
    (modules.includes("attendance") && flags.includes("leave_requests"))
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

export type StaffAlertsHome = "none" | "full" | "app-off";

/**
 * Which alerts card `/home` carries. My profile (the card's usual home)
 * exists only with `staff_profile` + the students module; without it both
 * profile routes 404, so `/home` is the card's full home (turn-on while
 * enabled, turn-off-only when off with a phone) whatever `attendance.view`
 * says — a chat/website-only login must still reach it. With the profile
 * reachable, `/home` only carries the app-off turn-off card when the
 * teacher area is closed (no `attendance.view`); otherwise no duplicate.
 */
export function staffAlertsHome({
  profileEnabled,
  attendanceView,
}: {
  profileEnabled: boolean;
  attendanceView: boolean;
}): StaffAlertsHome {
  if (!profileEnabled) return "full";
  return attendanceView ? "none" : "app-off";
}

/** Where hints / the compact Manage link send a login to the full card:
 *  My profile when that route exists, else the `/home` card — never a 404. */
export function staffAlertsHref(base: string, profileEnabled: boolean): string {
  // ?alerts=1: an explicit arrival for the card. /home otherwise redirects
  // to the login's landing screen, which would strand the card.
  if (!profileEnabled) return "/home?alerts=1#phone-alerts";
  return `${base.startsWith("/admin") ? "/admin/my-profile" : "/teacher/my-profile"}#phone-alerts`;
}
