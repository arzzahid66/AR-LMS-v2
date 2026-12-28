import type { ShellTenant } from "@/lib/tenant-map";
import { enabledModules } from "@/lib/tenant";

/** Online quizzes exist for a school only with the flag and the module
 *  (Phase 3). Either off = no menu entry, no page, and the API answers 403.
 *  Mock mode has no flags, so the prototype never shows it. */
export function onlineExamsEnabled(school: ShellTenant): boolean {
  return school.feature_flags.includes("online_exams") && enabledModules(school).includes("onlineexams");
}
