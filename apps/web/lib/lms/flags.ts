import type { ShellTenant } from "@/lib/tenant-map";
import { enabledModules } from "@/lib/tenant";

/** LMS lessons exist for a school only with the flag and the module
 *  (Phase 3). Either off = no menu entry, no page, and the API answers 403.
 *  Mock mode has no flags, so the prototype never shows it. */
export function lmsEnabled(school: ShellTenant): boolean {
  return school.feature_flags.includes("lms_basics") && enabledModules(school).includes("lms");
}

/** Live classes exist for a school only with their own flag and the
 *  lms module (the lessons flag is not required). Either off = no
 *  menu entry, no page, and the API answers 403. */
export function liveClassesEnabled(school: ShellTenant): boolean {
  return school.feature_flags.includes("lms_live_classes") && enabledModules(school).includes("lms");
}
