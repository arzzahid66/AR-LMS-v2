import type { ShellTenant } from "@/lib/tenant-map";
import { enabledModules } from "@/lib/tenant";

/** The namaz tracker exists for a school only with the flag and the `namaz`
 *  module (Phase 2). Either off = no menu entry, no page, and the API answers
 *  403. Mock mode has no flags, so the prototype never shows it. */
export function namazEnabled(school: ShellTenant): boolean {
  return school.feature_flags.includes("namaz_tracker") && enabledModules(school).includes("namaz");
}

/** Parents additionally need the parent app itself (`parent_portal`). */
export function parentNamazEnabled(school: ShellTenant): boolean {
  return namazEnabled(school) && school.feature_flags.includes("parent_portal");
}
