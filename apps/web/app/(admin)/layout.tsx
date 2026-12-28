import type { ReactNode } from "react";
import { redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { SchoolStoreProvider } from "@/components/admin/school-store";
import { logout } from "@/lib/auth/actions";
import { requireUser, sessionOwner } from "@/lib/auth/api";
import { getT } from "@/lib/i18n";
import { isParentOnly } from "@/lib/parent/rules";
import { announcementsEnabled } from "@/lib/announcements/flags";
import { diaryEnabled } from "@/lib/diary/flags";
import { diaryHref } from "@/lib/diary/rules";
import { timetableEnabled } from "@/lib/timetable/flags";
import { timetableHref } from "@/lib/timetable/rules";
import { examsEnabled } from "@/lib/exams/flags";
import { payrollEnabled } from "@/lib/payroll/flags";
import { payrollHref } from "@/lib/payroll/rules";
import { certificatesEnabled } from "@/lib/certificates/flags";
import { certificatesHref } from "@/lib/certificates/rules";
import { syllabusEnabled } from "@/lib/syllabus/flags";
import { syllabusHref } from "@/lib/syllabus/rules";
import { chatEnabled } from "@/lib/chat/flags";
import { namazEnabled } from "@/lib/namaz/flags";
import { namazHref } from "@/lib/namaz/rules";
import { chatHref } from "@/lib/chat/rules";
import { staffUnread } from "@/lib/chat/data";
import { idcardsEnabled } from "@/lib/idcards/flags";
import { idcardsHref } from "@/lib/idcards/rules";
import { examsHref } from "@/lib/exams/rules";
import { adminDashboardEnabled } from "@/lib/dashboard/flags";
import { canSeeDashboard } from "@/lib/dashboard/summary";
import { attendanceHref, canManageBranding, settingsItems } from "@/lib/school/permissions";
import { requireRole } from "@/lib/session";
import { enabledModules, getCurrentTenant, isApiMode } from "@/lib/tenant";
import { getSchoolData } from "@/mocks/school-data";

export default async function AdminLayout({ children }: { children: ReactNode }) {
  if (isApiMode()) return <ApiAdminLayout>{children}</ApiAdminLayout>;
  const role = await requireRole(["admin", "accountant"]);
  const school = await getCurrentTenant();
  return (
    <AppShell role={role} school={school}>
      {/* Only this school's data goes to the browser. */}
      <SchoolStoreProvider initial={getSchoolData(school.tenant.slug)} role={role} modules={enabledModules(school)}>
        {children}
      </SchoolStoreProvider>
    </AppShell>
  );
}

// API mode: the menu follows the signed-in user's permissions (GET /auth/me). A user with nothing to open here
// goes back to the signed-in home. The API is the real check.
async function ApiAdminLayout({ children }: { children: ReactNode }) {
  const t = getT();
  const me = await requireUser("/admin/settings");
  if (isParentOnly(me.roles)) redirect("/parent");
  const school = await getCurrentTenant();
  // Menu items follow permissions; /auth/me already hides students / academics / staff when module `students` is off.
  const has = (key: string) => me.permissions.includes(key);
  const attendance = attendanceHref(me.permissions);
  const staffDay = has("staff.view") && enabledModules(school).includes("attendance");
  const dashboard = adminDashboardEnabled(school) && canSeeDashboard(me.permissions);
  const chatBadge = chatEnabled(school) && chatHref(me.permissions) ? await staffUnread() : 0;
  const menu = [
    // Home and Dashboard are the same landing for office logins: show only one.
    ...(dashboard ? [{ href: "/admin", label: t("nav.dashboard") }] : [{ href: "/home", label: t("nav.home") }]),
    ...(has("students.view") ? [{ href: "/admin/students", label: t("nav.students") }] : []),
    ...(has("academics.view") ? [{ href: "/admin/academics", label: t("nav.academics") }] : []),
    ...(attendance ? [{ href: attendance, label: t("nav.attendance") }] : []),
    // The office reaches staff attendance through the Attendance page's tabs; anyone else gets its own entry.
    ...(staffDay && attendance !== "/admin/attendance" ? [{ href: "/admin/attendance/staff", label: t("nav.staffAttendance") }] : []),
    ...(has("fees.view") ? [{ href: "/admin/fees", label: t("nav.fees") }] : []),
    // Announcements (flag + module): the office list with view, else one's own inbox.
    ...(announcementsEnabled(school)
      ? [{ href: has("announcements.view") ? "/admin/announcements" : "/admin/my-announcements", label: t("nav.announcements") }]
      : []),
    // Daily diary (flag + module): the office list with view, else one's own teacher screen.
    ...(diaryEnabled(school) && diaryHref(me.permissions) ? [{ href: diaryHref(me.permissions) as string, label: t("nav.diary") }] : []),
    // Timetable (flag + module): the office grid with manage, else one's own teacher week.
    ...(timetableEnabled(school) && timetableHref(me.permissions) ? [{ href: timetableHref(me.permissions) as string, label: t("nav.timetable") }] : []),
    // Exams & results (flag + module): office screens with view/manage, else own teacher marks screen.
    ...(examsEnabled(school) && examsHref(me.permissions) ? [{ href: examsHref(me.permissions) as string, label: t("nav.exams") }] : []),
    // Salaries & expenses (flag + module): office screens with payroll view/manage.
    ...(payrollEnabled(school) && payrollHref(me.permissions)
      ? [{ href: payrollHref(me.permissions) as string, label: t("nav.payroll") }]
      : []),
    // ID cards + QR gate (flag + module): office list with view/manage, else the gate screen.
    ...(idcardsEnabled(school) && idcardsHref(me.permissions)
      ? [{ href: idcardsHref(me.permissions) as string, label: t(idcardsHref(me.permissions) === "/admin/idcards" ? "nav.idcards" : "nav.gateScan") }]
      : []),
    // Certificates (flag + module): office page with view/manage.
    ...(certificatesEnabled(school) && certificatesHref(me.permissions)
      ? [{ href: certificatesHref(me.permissions) as string, label: t("nav.certificates") }]
      : []),
    // Syllabus (flag + module): shared office/teacher screen with view/manage.
    ...(syllabusEnabled(school) && syllabusHref(me.permissions)
      ? [{ href: syllabusHref(me.permissions) as string, label: t("nav.syllabus") }]
      : []),
    // Messages (flag + module): office inbox, else moderation, else own teacher inbox.
    ...(chatEnabled(school) && chatHref(me.permissions)
      ? [{ href: chatHref(me.permissions) as string, label: t("nav.chat"), badge: chatBadge || undefined }]
      : []),
    // Namaz tracker (flag + module): teacher-summary switch with view/manage.
    ...(namazEnabled(school) && namazHref(me.permissions)
      ? [{ href: namazHref(me.permissions) as string, label: t("nav.namaz") }]
      : []),
    ...(has("staff.view") ? [{ href: "/admin/staff", label: t("nav.staff") }] : []),
    ...(settingsItems(me.permissions).length > 0 || canManageBranding(me.permissions) ? [{ href: "/admin/settings", label: t("nav.settings") }] : []),
  ];
  if (menu.length === 1) redirect("/home");
  return (
    <AppShell role="admin" school={school} admin={me.username} menu={menu} signOutAction={logout} owner={await sessionOwner(me.id)}>
      {children}
    </AppShell>
  );
}
