import type { ShellTenant } from "@/lib/tenant-map";
import { enabledModules } from "@/lib/tenant";

/** Staff leave requests exist for a school only with the flag and the attendance module (M3). */
export function staffLeaveEnabled(school: ShellTenant): boolean {
  return school.feature_flags.includes("staff_leave") && enabledModules(school).includes("attendance");
}
