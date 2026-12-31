import { canSeeDashboard } from "@/lib/dashboard/summary";
import { isParentOnly } from "@/lib/parent/rules";
import { attendanceHref, can, canManageBranding, settingsItems } from "@/lib/school/permissions";

export type LandingInput = {
  roles: readonly { key: string }[];
  permissions: readonly string[];
  dashboardEnabled: boolean;
  announcementsEnabled: boolean;
};

/**
 * Where a signed-in school login starts. `/home` is only the fallback for a
 * login with no daily work area yet (its account/alerts card still lives
 * there); everyone else goes straight to the screen they came to use, so
 * sign-in never lands on a menu-of-menus dead end.
 */
export function landingHref({ roles, permissions, dashboardEnabled, announcementsEnabled }: LandingInput): string {
  if (isParentOnly(roles)) return "/parent";

  const roleKeys = new Set(roles.map((role) => role.key));
  const officeRole = roleKeys.has("admin") || roleKeys.has("principal") || roleKeys.has("accountant");
  // A classroom teacher's day starts with their sections, even though the
  // dashboard permission rule would also let them open the office dashboard.
  if (roleKeys.has("teacher") && !officeRole && !can(permissions, "academics.manage")) {
    // Classroom teacher: the teacher area is their work screen. Without
    // attendance.view that area is closed (module off / permission removed)
    // and its guard redirects to /home, where the app-off phone-alerts
    // turn-off card lives. Incidental office permissions (students.view)
    // must not pull them into the office area instead, or that card is
    // stranded and sign-in lands somewhere they never work.
    return can(permissions, "attendance.view") ? "/teacher" : "/home";
  }
  if (dashboardEnabled && canSeeDashboard(permissions)) return "/admin";

  const attendance = attendanceHref(permissions);
  if (attendance) return attendance;
  if (can(permissions, "fees.view")) return "/admin/fees";
  if (can(permissions, "students.view")) return "/admin/students";
  if (can(permissions, "staff.view")) return "/admin/staff";
  if (can(permissions, "academics.view")) return "/admin/academics";
  if (settingsItems(permissions).length > 0 || canManageBranding(permissions)) return "/admin/settings";
  if (announcementsEnabled) return can(permissions, "announcements.view") ? "/admin/announcements" : "/admin/my-announcements";
  return "/home";
}
