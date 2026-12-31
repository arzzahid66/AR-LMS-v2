import type { ModuleKey } from "@/mocks/tenants";
import type { ShellTenant } from "@/lib/tenant-map";

// Parent phone alerts: one shared push subscription, opened by any whole
// (module, flag) pair that can send a push — attendance, live classes,
// teacher chat, announcements, the daily diary, exam results, leave
// request decisions or fee challans — plus the
// parent portal itself. Mirrors the API gate
// (`push.PUSH_FEATURES` + `parent_portal`); the status endpoint's `enabled`
// stays the source of truth before the card is shown.

const PUSH_PAIRS = [
  ["attendance", "attendance_alerts"],
  ["lms", "lms_live_classes"],
  ["chat", "teacher_parent_chat"],
  ["announcements", "announcements"],
  ["diary", "daily_diary"],
  ["exams", "exams_results"],
  ["attendance", "leave_requests"],
  ["fees", "parent_portal"],
] as const;

function pairOn(school: ShellTenant, module: ModuleKey, flag: string): boolean {
  // Inline (not lib/tenant enabledModules, which is server-only) so this stays unit-testable.
  const modules = school.modules.filter((m) => m.enabled).map((m) => m.module_key);
  return modules.includes(module) && school.feature_flags.includes(flag);
}

/** A parent can turn phone alerts on at this school (portal + any push pair). */
export function alertsEnabled(school: ShellTenant): boolean {
  return (
    school.feature_flags.includes("parent_portal") &&
    PUSH_PAIRS.some(([module, flag]) => pairOn(school, module, flag))
  );
}

/** Attendance alerts specifically (the office day panel): live/chat-only
 *  schools must not grow attendance surfaces. */
export function attendanceAlertsEnabled(school: ShellTenant): boolean {
  return school.feature_flags.includes("parent_portal") && pairOn(school, "attendance", "attendance_alerts");
}

export type ParentAlertsCard = "hidden" | "turn-on" | "turn-off-only";

/**
 * Which card a parent sees, from the API status alone. `appOff` is the
 * layout's app-off screen (parent portal or `students` module off): the
 * More/Home pages never render there, so that screen is the only place a
 * registered phone can be turned off — turn-off-only even when the status
 * still says `enabled` (students off, portal + pair on), and nothing at
 * all when no phone is registered. Home is a turn-on hint only.
 */
export function parentAlertsCard({
  enabled,
  phones,
  sendingConfigured,
  home = false,
  appOff = false,
}: {
  enabled: boolean;
  phones: number;
  sendingConfigured: boolean;
  home?: boolean;
  appOff?: boolean;
}): ParentAlertsCard {
  if (appOff) return phones > 0 ? "turn-off-only" : "hidden";
  if (!enabled && (home || phones === 0)) return "hidden";
  return !enabled || (!sendingConfigured && phones > 0) ? "turn-off-only" : "turn-on";
}

/**
 * The quiet hint on a screen whose new items can ring (chat, announcements,
 * diary, exams, leave decisions, fee challans): only while the status says alerts are enabled for this parent,
 * sending is configured, and no phone is registered yet. Gone once any
 * phone is on (the card stays on More/Home). The school-level gate
 * (`alertsEnabled`) is checked by the caller before the status read.
 */
export function parentAlertsHintVisible({
  enabled,
  phones,
  sendingConfigured,
}: {
  enabled: boolean;
  phones: number;
  sendingConfigured: boolean;
}): boolean {
  return enabled && sendingConfigured && phones === 0;
}
