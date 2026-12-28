import type { ShellTenant } from "@/lib/tenant-map";
import { enabledModules } from "@/lib/tenant";

/** The school website exists for a school only with the flag and the module
 *  (Phase 3). Either off = no menu entry, no office page, the public page
 *  says unavailable, and the API answers 403. Mock mode has no flags, so
 *  the prototype never shows it. */
export function schoolWebsiteEnabled(school: ShellTenant): boolean {
  return school.feature_flags.includes("school_website") && enabledModules(school).includes("website");
}
