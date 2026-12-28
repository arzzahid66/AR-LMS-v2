import type { ShellTenant } from "@/lib/tenant-map";

/** Online fees exist for a school only with the flag and the fees module
 *  (Phase 2). Either off = no menu entry, no page, and the API answers 403.
 *  Mock mode has no flags, so the prototype never shows it. */
export function onlineFeesEnabled(school: ShellTenant): boolean {
  return (
    school.feature_flags.includes("online_fees") &&
    school.modules.some((m) => m.module_key === "fees" && m.enabled)
  );
}
