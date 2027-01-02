import type { ReactNode } from "react";
import { headers } from "next/headers";
import { notFound, redirect } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { SchoolStoreProvider } from "@/components/admin/school-store";
import { OfflineQueue } from "@/components/roll-call/offline-queue";
import { StaffAlertsSync } from "@/components/staff/api-alerts";
import { logout } from "@/lib/auth/actions";
import { requireUser, sessionOwner } from "@/lib/auth/api";
import { getT } from "@/lib/i18n";
import { getServerLocale } from "@/lib/i18n-server";
import { isParentOnly } from "@/lib/parent/rules";
import { announcementsEnabled } from "@/lib/announcements/flags";
import { diaryEnabled } from "@/lib/diary/flags";
import { canWriteDiary } from "@/lib/diary/rules";
import { timetableEnabled } from "@/lib/timetable/flags";
import { examsEnabled } from "@/lib/exams/flags";
import { payrollEnabled } from "@/lib/payroll/flags";
import { idcardsEnabled } from "@/lib/idcards/flags";
import { canScanCards } from "@/lib/idcards/rules";
import { syllabusEnabled } from "@/lib/syllabus/flags";
import { chatEnabled } from "@/lib/chat/flags";
import { namazEnabled } from "@/lib/namaz/flags";
import { staffUnread } from "@/lib/chat/data";
import { canViewSyllabus } from "@/lib/syllabus/rules";
import { questionBankEnabled } from "@/lib/questionbank/flags";
import { canOpenQb } from "@/lib/questionbank/rules";
import { liveClassesEnabled, lmsEnabled } from "@/lib/lms/flags";
import { canOpenLessons } from "@/lib/lms/rules";
import { onlineExamsEnabled } from "@/lib/onlineexams/flags";
import { canOpenQuizzes } from "@/lib/onlineexams/rules";
import { offlineEnabled } from "@/lib/roll-call/flags";
import { aiTutorEnabled } from "@/lib/aitutor/flags";
import { canManageTutor, canViewTutor } from "@/lib/aitutor/rules";
import { staffLeaveEnabled } from "@/lib/staff-leave/flags";
import { myProfileHref, teachingAssignmentsEnabled } from "@/lib/students/flags";
import { can } from "@/lib/school/permissions";
import { requireRole } from "@/lib/session";
import { flagRouteOpen } from "@/lib/flag-routes";
import { enabledModules, getCurrentTenant, isApiMode } from "@/lib/tenant";
import { teacherView } from "@/lib/views";
import { getSchoolData } from "@/mocks/school-data";

export default async function TeacherLayout({ children }: { children: ReactNode }) {
  if (isApiMode()) return <ApiTeacherLayout>{children}</ApiTeacherLayout>;
  const role = await requireRole(["teacher"]);
  const school = await getCurrentTenant();
  return (
    <AppShell role={role} school={school} locale={await getServerLocale()}>
      {/* Only the teacher's own sections go to the browser. */}
      <SchoolStoreProvider initial={teacherView(getSchoolData(school.tenant.slug))} role={role} modules={enabledModules(school)}>
        {children}
      </SchoolStoreProvider>
    </AppShell>
  );
}

// API mode: /auth/me decides. Without attendance.view (no permission, or the module is off) there is nothing here.
async function ApiTeacherLayout({ children }: { children: ReactNode }) {
  const locale = await getServerLocale();
  const t = getT(locale);
  const me = await requireUser("/teacher");
  if (isParentOnly(me.roles)) redirect("/parent");
  if (!can(me.permissions, "attendance.view")) redirect("/home");
  const school = await getCurrentTenant();
  // Typed flag-off URL: true 404 before the loading shell streams a 200
  // (lib/flag-routes.ts). After the auth/home redirects above.
  if (!flagRouteOpen((await headers()).get("x-pathname"), school)) notFound();
  const chatBadge = chatEnabled(school) && can(me.permissions, "chat.view") ? await staffUnread() : 0;
  const menu = [
    // One Home item, opening the teacher day itself. A separate /home item
    // bounced straight back here (landing redirect), so two tabs opened the
    // same screen and Home never highlighted.
    {
      href: "/teacher",
      label: t("nav.home"),
      ...(staffLeaveEnabled(school) ? { children: [{ href: "/teacher/my-leave", label: t("nav.myLeave") }] } : {}),
    },
    // Attendance is the teacher's first daily job: name it in the menu/dock/search.
    // The page itself is the class picker, then the chosen section's sheet.
    { href: "/teacher/attendance", label: t("nav.attendance") },
    ...(teachingAssignmentsEnabled(school) ? [{ href: "/teacher/my-classes", label: t("nav.myClasses") }] : []),
    ...(announcementsEnabled(school) ? [{ href: "/teacher/announcements", label: t("nav.announcements") }] : []),
    ...(diaryEnabled(school) && (can(me.permissions, "diary.view") || canWriteDiary(me.permissions))
      ? [{ href: "/teacher/diary", label: t("nav.diary") }]
      : []),
    ...(timetableEnabled(school) && can(me.permissions, "timetable.view")
      ? [{ href: "/teacher/timetable", label: t("nav.timetable") }]
      : []),
    ...(examsEnabled(school) && (can(me.permissions, "exams.marks") || can(me.permissions, "exams.view"))
      ? [{ href: "/teacher/exams", label: t("nav.exams") }]
      : []),
    // Own payslips (flag + module): linked staff only, no permission needed.
    ...(payrollEnabled(school) ? [{ href: "/teacher/payslips", label: t("nav.myPayslips") }] : []),
    // Gate scan (flag + module): teachers hold idcards.scan by default.
    ...(idcardsEnabled(school) && canScanCards(me.permissions)
      ? [{ href: "/teacher/idcards/scan", label: t("nav.gateScan") }]
      : []),
    // Syllabus (flag + module): own classes only, narrowed by the API.
    ...(syllabusEnabled(school) && canViewSyllabus(me.permissions)
      ? [{ href: "/teacher/syllabus", label: t("nav.syllabus") }]
      : []),
    // Question bank (flag + module): own taught classes, staff only.
    ...(questionBankEnabled(school) && canOpenQb(me.permissions)
      ? [{ href: "/teacher/questionbank", label: t("nav.questionBank") }]
      : []),
    // Lessons (flag + module): own taught classes, staff only.
    ...(lmsEnabled(school) && canOpenLessons(me.permissions)
      ? [{ href: "/teacher/lessons", label: t("nav.lessons") }]
      : []),
    // Live classes (own flag + module): own sessions, staff only.
    ...(liveClassesEnabled(school) && canOpenLessons(me.permissions)
      ? [{ href: "/teacher/live-classes", label: t("nav.liveClasses") }]
      : []),
    // Online quizzes (flag + module): own taught classes, staff only.
    ...(onlineExamsEnabled(school) && canOpenQuizzes(me.permissions)
      ? [{ href: "/teacher/quizzes", label: t("nav.quizzes") }]
      : []),
    // AI tutor (flag + module): same gate as the /teacher/tutor page itself.
    ...(aiTutorEnabled(school) && (canViewTutor(me.permissions) || canManageTutor(me.permissions))
      ? [{ href: "/teacher/tutor", label: t("nav.tutor") }]
      : []),
    ...(chatEnabled(school) && can(me.permissions, "chat.view")
      ? [{ href: "/teacher/chat", label: t("nav.chat"), badge: chatBadge || undefined }]
      : []),
    // Namaz tracker (flag + module): aggregate-only class summary, view permission.
    ...(namazEnabled(school) && can(me.permissions, "namaz.view")
      ? [{ href: "/teacher/namaz", label: t("nav.namaz") }]
      : []),
    // Occasional lookup for a teacher, not daily teaching: Other things.
    ...(can(me.permissions, "students.view") ? [{ href: "/admin/students", label: t("nav.students"), group: "other" as const }] : []),
  ];
  const owner = await sessionOwner(me.id);
  return (
    <AppShell role="teacher" school={school} admin={me.username} menu={menu} signOutAction={logout} owner={owner} locale={locale} accountLinks={[
        ...(myProfileHref(school, "/teacher/my-profile")
          ? [{ href: "/teacher/my-profile", label: t("nav.myProfile") }]
          : []),
        { href: "/change-password", label: t("auth.home.changePassword") },
      ]}>
      {/* Offline attendance queue (flag attendance_offline): banner + sender on every teacher screen. */}
      {offlineEnabled(school) ? <OfflineQueue owner={owner} /> : null}
      {/* Phone alerts (live-class reminders): keep this phone registered to this login. */}
      <StaffAlertsSync />
      {children}
    </AppShell>
  );
}
