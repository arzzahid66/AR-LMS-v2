import type { ShellTenant } from "@/lib/tenant-map";
import { enabledModules } from "@/lib/tenant";

/** The 4-step registration wizard replaces the long new-student form only with the flag and the students module (M2). */
export function registrationWizardEnabled(school: ShellTenant): boolean {
  return school.feature_flags.includes("registration_wizard") && enabledModules(school).includes("students");
}

/** Staff profile pages exist only with the flag and the students module (M2). Flag off = today's list/add screens. */
export function staffProfileEnabled(school: ShellTenant): boolean {
  return school.feature_flags.includes("staff_profile") && enabledModules(school).includes("students");
}

/** The profile-dropdown My profile link, or null when that route 404s
 *  (staff_profile flag or students module off — the exact route guard).
 *  Every My profile link must go through this or staffProfileEnabled:
 *  an ungated link is a dead end, and phone alerts already have their
 *  /home card home in that state (staffAlertsHome). */
export function myProfileHref(
  school: ShellTenant,
  base: "/admin/my-profile" | "/teacher/my-profile",
): string | null {
  return staffProfileEnabled(school) ? base : null;
}

/** Subject-teacher assignments exist only with the flag and the students module (M2).
 *  Flag off = today's academics/staff/teacher screens exactly, no My classes page or links. */
export function teachingAssignmentsEnabled(school: ShellTenant): boolean {
  return school.feature_flags.includes("teaching_assignments") && enabledModules(school).includes("students");
}
