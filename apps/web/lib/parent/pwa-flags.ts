import type { ShellTenant } from "@/lib/tenant-map";

/** The parent PWA (bottom nav, offline shell, install card) exists for a school only with
 *  both flags (M5). Either off = today's parent app exactly. Mock mode has no flags, so
 *  the prototype never shows it. */
export function parentPwaEnabled(school: ShellTenant): boolean {
  const flags = school.feature_flags;
  return flags.includes("parent_pwa") && flags.includes("parent_portal");
}
