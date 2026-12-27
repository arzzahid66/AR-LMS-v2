import type { ShellTenant } from "@/lib/tenant-map";

/** The real admin dashboard exists only with the flag (M5). No module requirement:
 *  each block is null unless its own module + view permission allow it, so the page
 *  simply shows fewer cards. Flag off = today's redirect (API) / mock dashboard. */
export function adminDashboardEnabled(school: ShellTenant): boolean {
  return school.feature_flags.includes("admin_dashboard");
}
