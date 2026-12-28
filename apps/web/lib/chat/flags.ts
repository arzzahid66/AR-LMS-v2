import type { ShellTenant } from "@/lib/tenant-map";
import { enabledModules } from "@/lib/tenant";

/** Teacher–parent chat exists for a school only with the flag and the `chat` module
 *  (Phase 2). Either off = no menu entry, no page, and the API answers 403. Mock mode
 *  has no flags, so the prototype never shows it. */
export function chatEnabled(school: ShellTenant): boolean {
  return school.feature_flags.includes("teacher_parent_chat") && enabledModules(school).includes("chat");
}

/** Parents additionally need the parent app itself (`parent_portal`). */
export function parentChatEnabled(school: ShellTenant): boolean {
  return chatEnabled(school) && school.feature_flags.includes("parent_portal");
}
