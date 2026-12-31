// Typed flag-off URLs must answer a real HTTP 404, not a soft-404.
//
// Every flag-gated page already calls notFound() itself, but that runs below
// the segment's loading.tsx Suspense boundary: the shell (with the loading
// fallback) streams first and commits HTTP 200 before the page throws, so
// the not-found screen arrives inside a 200. The group layouts sit above
// every loading boundary and already hold the school, so they re-check the
// same predicate here, before any byte streams, and notFound() there sets
// the true status. The page guards stay: they are the route's own contract
// (and cover client-side navigation, where status does not apply).
//
// This table mirrors the page guards exactly — same predicate functions,
// never a re-typed flag/module pair. flag-routes.test.ts scans every
// page.tsx guard and fails if a gated route is missing here or opens/closes
// differently, so a new flag page cannot silently drift back to soft-404.
import { aiTutorEnabled, parentAiTutorEnabled } from "@/lib/aitutor/flags";
import { announcementsEnabled } from "@/lib/announcements/flags";
import { certificatesEnabled } from "@/lib/certificates/flags";
import { chatEnabled, parentChatEnabled } from "@/lib/chat/flags";
import { diaryEnabled } from "@/lib/diary/flags";
import { examsEnabled } from "@/lib/exams/flags";
import { idcardsEnabled } from "@/lib/idcards/flags";
import { leaveEnabled } from "@/lib/leave/flags";
import { liveClassesEnabled, lmsEnabled } from "@/lib/lms/flags";
import { namazEnabled, parentNamazEnabled } from "@/lib/namaz/flags";
import { onlineFeesEnabled } from "@/lib/online-fees/flags";
import { onlineExamsEnabled } from "@/lib/onlineexams/flags";
import { payrollEnabled } from "@/lib/payroll/flags";
import { questionBankEnabled } from "@/lib/questionbank/flags";
import { schoolShopEnabled } from "@/lib/shop/flags";
import { staffLeaveEnabled } from "@/lib/staff-leave/flags";
import { staffProfileEnabled, teachingAssignmentsEnabled } from "@/lib/students/flags";
import { syllabusEnabled } from "@/lib/syllabus/flags";
import { timetableEnabled } from "@/lib/timetable/flags";
import type { ShellTenant } from "@/lib/tenant-map";
import { schoolWebsiteEnabled } from "@/lib/website/flags";

type Predicate = (school: ShellTenant) => boolean;

// Route prefix (segment-boundary: the prefix itself and everything under
// it) -> the exact predicate its pages guard with. Longest prefix wins, so
// /admin/attendance/staff/leave is staff leave, not attendance.
const FLAG_ROUTES: readonly (readonly [string, Predicate])[] = [
  // Admin office + own-account (my-*) pages
  ["/admin/announcements", announcementsEnabled],
  ["/admin/my-announcements", announcementsEnabled],
  ["/admin/attendance/leave", leaveEnabled],
  ["/admin/attendance/staff/leave", staffLeaveEnabled],
  ["/admin/certificates", certificatesEnabled],
  ["/admin/chat", chatEnabled],
  ["/admin/my-chat", chatEnabled],
  ["/admin/diary", diaryEnabled],
  ["/admin/my-diary", diaryEnabled],
  ["/admin/exams", examsEnabled],
  ["/admin/my-exams", examsEnabled],
  ["/admin/fees/online", onlineFeesEnabled],
  ["/admin/idcards", idcardsEnabled],
  ["/admin/lessons", lmsEnabled],
  ["/admin/live-classes", liveClassesEnabled],
  ["/admin/my-classes", teachingAssignmentsEnabled],
  ["/admin/my-leave", staffLeaveEnabled],
  ["/admin/my-payslips", payrollEnabled],
  ["/admin/payroll", payrollEnabled],
  ["/admin/my-profile", staffProfileEnabled],
  ["/admin/my-timetable", timetableEnabled],
  ["/admin/timetable", timetableEnabled],
  ["/admin/namaz", namazEnabled],
  ["/admin/questionbank", questionBankEnabled],
  ["/admin/quizzes", onlineExamsEnabled],
  ["/admin/shop", schoolShopEnabled],
  ["/admin/syllabus", syllabusEnabled],
  ["/admin/tutor", aiTutorEnabled],
  ["/admin/website", schoolWebsiteEnabled],
  // Teacher
  ["/teacher/announcements", announcementsEnabled],
  ["/teacher/attendance/leave", leaveEnabled],
  ["/teacher/chat", chatEnabled],
  ["/teacher/diary", diaryEnabled],
  ["/teacher/exams", examsEnabled],
  ["/teacher/idcards", idcardsEnabled],
  ["/teacher/lessons", lmsEnabled],
  ["/teacher/live-classes", liveClassesEnabled],
  ["/teacher/my-classes", teachingAssignmentsEnabled],
  ["/teacher/my-leave", staffLeaveEnabled],
  ["/teacher/my-profile", staffProfileEnabled],
  ["/teacher/namaz", namazEnabled],
  ["/teacher/payslips", payrollEnabled],
  ["/teacher/questionbank", questionBankEnabled],
  ["/teacher/quizzes", onlineExamsEnabled],
  ["/teacher/syllabus", syllabusEnabled],
  ["/teacher/timetable", timetableEnabled],
  ["/teacher/tutor", aiTutorEnabled],
  // Parent (parent variants also require the parent_portal flag)
  ["/parent/announcements", announcementsEnabled],
  ["/parent/attendance/leave", leaveEnabled],
  ["/parent/certificates", certificatesEnabled],
  ["/parent/chat", parentChatEnabled],
  ["/parent/diary", diaryEnabled],
  ["/parent/exams", examsEnabled],
  ["/parent/fees/online", onlineFeesEnabled],
  ["/parent/lessons", lmsEnabled],
  ["/parent/live-classes", liveClassesEnabled],
  ["/parent/namaz", parentNamazEnabled],
  ["/parent/quizzes", onlineExamsEnabled],
  ["/parent/syllabus", syllabusEnabled],
  ["/parent/timetable", timetableEnabled],
  ["/parent/tutor", parentAiTutorEnabled],
];

const BY_LONGEST_PREFIX = [...FLAG_ROUTES].sort((a, b) => b[0].length - a[0].length);

/**
 * False only when `pathname` is a flag-gated route whose feature is off for
 * this school. Ungated routes, unknown routes and a missing pathname (no
 * proxy header) are open: the page guard remains the backstop, and this
 * check must never invent a 404 the page itself would not produce.
 */
export function flagRouteOpen(pathname: string | null | undefined, school: ShellTenant): boolean {
  if (!pathname) return true;
  const path = pathname.length > 1 ? pathname.replace(/\/+$/, "") : pathname;
  // The one non-prefix gate: a staff record page needs staff_profile, but
  // the staff list and the register form beside it do not.
  if (/^\/admin\/staff\/(?!new$)[^/]+$/.test(path)) return staffProfileEnabled(school);
  for (const [prefix, enabled] of BY_LONGEST_PREFIX) {
    if (path === prefix || path.startsWith(`${prefix}/`)) return enabled(school);
  }
  return true;
}
