import type { ShellTenant } from "@/lib/tenant-map";
import { enabledModules } from "@/lib/tenant";

/** The timetable exists for a school only with the flag and the module (Phase 2).
 *  Either off = no menu entry, no page, and the API answers 403. Mock mode has no
 *  flags, so the prototype never shows it. */
export function timetableEnabled(school: ShellTenant): boolean {
  return school.feature_flags.includes("timetable") && enabledModules(school).includes("timetable");
}
