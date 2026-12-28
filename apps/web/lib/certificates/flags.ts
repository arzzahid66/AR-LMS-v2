import type { ShellTenant } from "@/lib/tenant-map";
import { enabledModules } from "@/lib/tenant";

/** Certificates exist for a school only with the flag and the module
 *  (Phase 2). Either off = no menu entry, no page, and the API answers 403.
 *  Mock mode has no flags, so the prototype never shows it. */
export function certificatesEnabled(school: ShellTenant): boolean {
  return school.feature_flags.includes("student_certificates") && enabledModules(school).includes("certificates");
}
