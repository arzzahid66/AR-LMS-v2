import type { ReactNode } from "react";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { SchoolStoreProvider } from "@/components/admin/school-store";
import { StaffAlertsSync } from "@/components/staff/api-alerts";
import { logout } from "@/lib/auth/actions";
import { requireUser, sessionOwner } from "@/lib/auth/api";
import { getT } from "@/lib/i18n";
import { getServerLocale } from "@/lib/i18n-server";
import { isParentOnly } from "@/lib/parent/rules";
import { announcementsEnabled } from "@/lib/announcements/flags";
import { diaryEnabled } from "@/lib/diary/flags";
import { diaryHref } from "@/lib/diary/rules";
import { timetableEnabled } from "@/lib/timetable/flags";
import { timetableHref } from "@/lib/timetable/rules";
import { examsEnabled } from "@/lib/exams/flags";
import { payrollEnabled } from "@/lib/payroll/flags";
import { staffLeaveEnabled } from "@/lib/staff-leave/flags";
import { teachingAssignmentsEnabled } from "@/lib/students/flags";
import { payrollHref } from "@/lib/payroll/rules";
import { certificatesEnabled } from "@/lib/certificates/flags";
import { certificatesHref } from "@/lib/certificates/rules";
import { syllabusEnabled } from "@/lib/syllabus/flags";
import { syllabusHref } from "@/lib/syllabus/rules";
import { questionBankEnabled } from "@/lib/questionbank/flags";
import { questionBankHref } from "@/lib/questionbank/rules";
import { liveClassesEnabled, lmsEnabled } from "@/lib/lms/flags";
import { lessonsHref } from "@/lib/lms/rules";
import { liveClassesHref } from "@/lib/lms/live-rules";
import { onlineExamsEnabled } from "@/lib/onlineexams/flags";
import { quizzesHref } from "@/lib/onlineexams/rules";
import { chatEnabled } from "@/lib/chat/flags";
import { namazEnabled } from "@/lib/namaz/flags";
import { aiTutorEnabled } from "@/lib/aitutor/flags";
import { canManageTutor, canViewTutor } from "@/lib/aitutor/rules";
import { schoolWebsiteEnabled } from "@/lib/website/flags";
import { canManageWebsite, canViewWebsite } from "@/lib/website/rules";
import { schoolShopEnabled } from "@/lib/shop/flags";
import { canManageShop, canViewShop } from "@/lib/shop/rules";
import { namazHref } from "@/lib/namaz/rules";
import { chatHref } from "@/lib/chat/rules";
import { staffUnread } from "@/lib/chat/data";
import { idcardsEnabled } from "@/lib/idcards/flags";
import { onlineFeesEnabled } from "@/lib/online-fees/flags";
import { leaveEnabled } from "@/lib/leave/flags";
import { myProfileHref } from "@/lib/students/flags";
import { idcardsHref } from "@/lib/idcards/rules";
import { examsHref } from "@/lib/exams/rules";
import { adminDashboardEnabled } from "@/lib/dashboard/flags";
import { canSeeDashboard } from "@/lib/dashboard/summary";
import { adminOwnPage, attendanceHref, canManageBranding, settingsItems } from "@/lib/school/permissions";
import { requireRole } from "@/lib/session";
import { flagRouteOpen } from "@/lib/flag-routes";
import { enabledModules, getCurrentTenant, isApiMode } from "@/lib/tenant";
import { getSchoolData } from "@/mocks/school-data";

export default async function AdminLayout({ children }: { children: ReactNode }) {
  if (isApiMode()) return <ApiAdminLayout>{children}</ApiAdminLayout>;
  const role = await requireRole(["admin", "accountant"]);
  const school = await getCurrentTenant();
  return (
    <AppShell role={role} school={school} locale={await getServerLocale()}>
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
  const locale = await getServerLocale();
  const t = getT(locale);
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
    // Dashboard is the office landing. With it off there is no Home item:
    // /home now redirects to the first useful area, so a Home tab would only
    // duplicate that area's tab and never highlight.
    ...(dashboard ? [{ href: "/admin", label: t("nav.dashboard") }] : []),
    ...(has("students.view")
      ? [
          {
            href: "/admin/students",
            label: t("nav.students"),
            // No "All students" child: the Students item itself is that link.
            ...(has("students.manage")
              ? {
                  children: [
                    { href: "/admin/students/new", label: t("nav.sub.registerStudent") },
                    { href: "/admin/students/import", label: t("nav.sub.importStudents") },
                    { href: "/admin/students/parent-logins", label: t("nav.sub.parentLogins") },
                  ],
                }
              : {}),
          },
        ]
      : []),
    ...(has("academics.view") ? [{ href: "/admin/academics", label: t("nav.academics") }] : []),
    ...(attendance
      ? [
          {
            href: attendance,
            label: t("nav.attendance"),
            // Nested office features; a teacher's own-classes entry stays a single link.
            ...(attendance === "/admin/attendance"
              ? {
                  children: [
                    ...(staffDay ? [{ href: "/admin/attendance/staff", label: t("nav.staffAttendance") }] : []),
                    ...(leaveEnabled(school) ? [{ href: "/admin/attendance/leave", label: t("nav.sub.leaveRequests") }] : []),
                  ],
                }
              : {}),
          },
        ]
      : []),
    // The office reaches staff attendance through the Attendance page's tabs; anyone else gets its own entry.
    ...(staffDay && attendance !== "/admin/attendance" ? [{ href: "/admin/attendance/staff", label: t("nav.staffAttendance") }] : []),
    ...(has("fees.view")
      ? [
          {
            href: "/admin/fees",
            label: t("nav.fees"),
            children: [
              ...(has("fees.manage")
                ? [
                    { href: "/admin/fees/collect", label: t("nav.sub.collectFee") },
                    { href: "/admin/fees/generate", label: t("nav.sub.generateChallans") },
                  ]
                : []),
              { href: "/admin/fees/defaulters", label: t("nav.sub.defaulters") },
              { href: "/admin/fees/reports", label: t("nav.sub.feeReports") },
              { href: "/admin/fees/discounts", label: t("nav.sub.feeDiscounts") },
              { href: "/admin/fees/check", label: t("nav.sub.checkChallan") },
              ...(onlineFeesEnabled(school) ? [{ href: "/admin/fees/online", label: t("nav.onlineFees") }] : []),
              { href: "/admin/fees/setup", label: t("nav.sub.feeSetup") },
            ],
          },
        ]
      : []),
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
    // Question bank (flag + module): shared office/teacher screen, staff only.
    ...(questionBankEnabled(school) && questionBankHref(me.permissions)
      ? [{ href: questionBankHref(me.permissions) as string, label: t("nav.questionBank") }]
      : []),
    // Lessons (flag + module): shared office/teacher screen, staff only.
    ...(lmsEnabled(school) && lessonsHref(me.permissions)
      ? [{ href: lessonsHref(me.permissions) as string, label: t("nav.lessons") }]
      : []),
    // Live classes (own flag + module): shared office/teacher screen, staff only.
    ...(liveClassesEnabled(school) && liveClassesHref(me.permissions)
      ? [{ href: liveClassesHref(me.permissions) as string, label: t("nav.liveClasses") }]
      : []),
    // Online quizzes (flag + module): shared office/teacher screen, staff only.
    ...(onlineExamsEnabled(school) && quizzesHref(me.permissions)
      ? [{ href: quizzesHref(me.permissions) as string, label: t("nav.quizzes") }]
      : []),
    // Messages (flag + module): office inbox, else moderation, else own teacher inbox.
    ...(chatEnabled(school) && chatHref(me.permissions)
      ? [
          {
            href: chatHref(me.permissions) as string,
            label: t("nav.chat"),
            badge: chatBadge || undefined,
            children: [
              ...(has("chat.moderate")
                ? [
                    { href: "/admin/chat/moderation", label: t("chat.moderation") },
                    { href: "/admin/chat/reports", label: t("chat.reports") },
                  ]
                : []),
              ...(has("chat.manage") ? [{ href: "/admin/chat/settings", label: t("nav.settings") }] : []),
            ],
          },
        ]
      : []),
    // Namaz tracker (flag + module): teacher-summary switch with view/manage.
    ...(namazEnabled(school) && namazHref(me.permissions)
      ? [{ href: namazHref(me.permissions) as string, label: t("nav.namaz") }]
      : []),
    // Rare modules (More tools group): these three had pages but no menu
    // entry in API mode, so Fatima admin could only reach them by typed URL.
    // Gate = the page's own guard exactly (flag+module, view or manage).
    ...(aiTutorEnabled(school) && (canViewTutor(me.permissions) || canManageTutor(me.permissions))
      ? [{ href: "/admin/tutor", label: t("nav.tutor") }]
      : []),
    ...(schoolWebsiteEnabled(school) && (canViewWebsite(me.permissions) || canManageWebsite(me.permissions))
      ? [{ href: "/admin/website", label: t("nav.website") }]
      : []),
    ...(schoolShopEnabled(school) && (canViewShop(me.permissions) || canManageShop(me.permissions))
      ? [
          {
            href: "/admin/shop",
            label: t("nav.shop"),
            // The counter is the accountant's daily work: keep it with
            // Fees & money for them, More tools for the office admin.
            ...(me.roles.some((r) => r.key === "accountant") && !me.roles.some((r) => r.key === "admin" || r.key === "principal")
              ? { group: "fees" as const }
              : {}),
          },
        ]
      : []),
    // Teachers: teaching assignments (who teaches what), beside Staff in People.
    ...(has("academics.view") ? [{ href: "/admin/academics?tab=teaching", label: t("nav.teachers"), group: "people" as const }] : []),
    ...(has("staff.view")
      ? [
          {
            href: "/admin/staff",
            label: t("nav.staff"),
            ...(has("staff.manage") ? { children: [{ href: "/admin/staff/new", label: t("nav.sub.addStaff") }] } : {}),
          },
        ]
      : []),
    ...(settingsItems(me.permissions).length > 0 || canManageBranding(me.permissions)
      ? [
          {
            href: "/admin/settings",
            label: t("nav.settings"),
            children: [
              ...settingsItems(me.permissions).map((item) => ({ href: `/admin/settings/${item.section}`, label: t(item.titleKey) })),
              ...(canManageBranding(me.permissions) ? [{ href: "/admin/settings/branding", label: t("nav.sub.branding") }] : []),
            ],
          },
        ]
      : []),
  ];
  // Nothing to open in the menu: back to the signed-in home — except own-account
  // pages (/admin/my-*), which a Home-only login still owns (when the
  // staff_profile flag + students module make My profile exist, it is its
  // phone-alerts turn-on home; flag/module off, that route 404s by design
  // and the card lives on /home instead — staffAlertsHome. Each my-* page
  // keeps its own guard, API is the real check). x-pathname is
  // set/overwritten by proxy.ts; absent = redirect.
  if (menu.length === 0 && !adminOwnPage((await headers()).get("x-pathname"))) redirect("/home");
  // Typed flag-off URL: true 404 before the loading shell streams a 200
  // (lib/flag-routes.ts). After the home-only redirect above, so a
  // home-only login still lands on /home exactly as before.
  if (!flagRouteOpen((await headers()).get("x-pathname"), school)) notFound();
  return (
    <AppShell
      role="admin"
      school={school}
      admin={me.username}
      menu={menu}
      accountLinks={[
        ...(myProfileHref(school, "/admin/my-profile")
          ? [{ href: "/admin/my-profile", label: t("nav.myProfile") }]
          : []),
        // Own-account pages: /home used to be their only entry, and it now
        // redirects to the landing screen, so they live with the account.
        ...(staffLeaveEnabled(school) ? [{ href: "/admin/my-leave", label: t("nav.myLeave") }] : []),
        ...(teachingAssignmentsEnabled(school) ? [{ href: "/admin/my-classes", label: t("nav.myClasses") }] : []),
        ...(payrollEnabled(school) ? [{ href: "/admin/my-payslips", label: t("nav.myPayslips") }] : []),
        { href: "/change-password", label: t("auth.home.changePassword") },
      ]}
      signOutAction={logout}
      owner={await sessionOwner(me.id)}
      locale={locale}
    >
      {/* Phone alerts: admin-area staff keep this phone registered to this login too
          (their turn-on card is on My profile; without sync a password change would
          silently stop their alerts). No staff record = the API says so, nothing runs. */}
      <StaffAlertsSync from="/admin" />
      {children}
    </AppShell>
  );
}
