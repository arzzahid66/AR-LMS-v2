import type { ShellTenant } from "@/lib/tenant-map";
import { enabledModules } from "@/lib/tenant";

/** Announcements exist for a school only with the flag and the module (M5). Either off =
 *  no menu entry, no page, and the API answers 403. Mock mode has no flags, so the
 *  prototype never shows them. */
export function announcementsEnabled(school: ShellTenant): boolean {
  return school.feature_flags.includes("announcements") && enabledModules(school).includes("announcements");
}
