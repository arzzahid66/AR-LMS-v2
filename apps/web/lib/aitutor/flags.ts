import type { ShellTenant } from "@/lib/tenant-map";
import { enabledModules } from "@/lib/tenant";

/** The AI tutor exists for a school only with the flag and the module
 *  (Phase 3). Either off = no menu entry, no page, and the API answers 403.
 *  Mock mode has no flags, so the prototype never shows it. */
export function aiTutorEnabled(school: ShellTenant): boolean {
  return school.feature_flags.includes("ai_tutor") && enabledModules(school).includes("aitutor");
}

/** Parents additionally need the parent app itself (`parent_portal`). */
export function parentAiTutorEnabled(school: ShellTenant): boolean {
  return aiTutorEnabled(school) && school.feature_flags.includes("parent_portal");
}
