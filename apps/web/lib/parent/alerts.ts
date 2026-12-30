import type { ModuleKey } from "@/mocks/tenants";
import type { ShellTenant } from "@/lib/tenant-map";

// Parent phone alerts: one shared push subscription, opened by any whole
// (module, flag) pair that can send a push — attendance, live classes or
// teacher chat — plus the parent portal itself. Mirrors the API gate
// (`push.PUSH_FEATURES` + `parent_portal`); the status endpoint's `enabled`
// stays the source of truth before the card is shown.

const PUSH_PAIRS = [
  ["attendance", "attendance_alerts"],
  ["lms", "lms_live_classes"],
  ["chat", "teacher_parent_chat"],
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
