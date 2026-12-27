import type { ShellTenant } from "@/lib/tenant-map";
import { enabledModules } from "@/lib/tenant";

/** Offline attendance queue exists for a school only with the flag and the attendance module (M3). */
export function offlineEnabled(school: ShellTenant): boolean {
  return school.feature_flags.includes("attendance_offline") && enabledModules(school).includes("attendance");
}
