import type { ShellTenant } from "@/lib/tenant-map";
import { enabledModules } from "@/lib/tenant";

/** ID cards + QR gate exist for a school only with the flag and the module
 *  (Phase 2). Either off = no menu entry, no page, and the API answers 403.
 *  Mock mode has no flags, so the prototype never shows it. */
export function idcardsEnabled(school: ShellTenant): boolean {
  return school.feature_flags.includes("id_cards_qr") && enabledModules(school).includes("idcards");
}
