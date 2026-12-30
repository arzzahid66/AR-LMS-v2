import { announcementsEnabled } from "@/lib/announcements/flags";
import { parentAiTutorEnabled } from "@/lib/aitutor/flags";
import { parentChatEnabled } from "@/lib/chat/flags";
import { certificatesEnabled } from "@/lib/certificates/flags";
import { diaryEnabled } from "@/lib/diary/flags";
import { examsEnabled } from "@/lib/exams/flags";
import type { getT } from "@/lib/i18n";
import { liveClassesEnabled, lmsEnabled } from "@/lib/lms/flags";
import { parentNamazEnabled } from "@/lib/namaz/flags";
import type { ShellMenuItem } from "@/lib/nav";
import { onlineExamsEnabled } from "@/lib/onlineexams/flags";
import { syllabusEnabled } from "@/lib/syllabus/flags";
import { enabledModules, type ShellTenant } from "@/lib/tenant";
import { timetableEnabled } from "@/lib/timetable/flags";

type T = ReturnType<typeof getT>;

/**
 * The parent sections this school has switched on, in daily-use order.
 * One builder for the shell (desktop sidebar + phone bar) and the More page,
 * so the phone's overflow list can never drift from the menu itself.
 */
export function parentMenu(school: ShellTenant, t: T, chatBadge = 0): ShellMenuItem[] {
  const modules = enabledModules(school);
  return [
    { href: "/parent", label: t("nav.home") },
    ...(modules.includes("attendance")
      ? [{ href: "/parent/attendance", label: t("nav.attendance"), shortLabel: t("nav.attendanceShort") }]
      : []),
    ...(modules.includes("fees") ? [{ href: "/parent/fees", label: t("nav.fees") }] : []),
    ...(parentChatEnabled(school)
      ? [{ href: "/parent/chat", label: t("nav.chat"), shortLabel: t("nav.chatShort"), badge: chatBadge || undefined }]
      : []),
    ...(parentNamazEnabled(school)
      ? [{ href: "/parent/namaz", label: t("nav.namaz"), shortLabel: t("nav.namazShort") }]
      : []),
    ...(announcementsEnabled(school)
      ? [{ href: "/parent/announcements", label: t("nav.announcements"), shortLabel: t("nav.announcementsShort") }]
      : []),
    ...(diaryEnabled(school) ? [{ href: "/parent/diary", label: t("nav.diary"), shortLabel: t("nav.diaryShort") }] : []),
    ...(timetableEnabled(school) ? [{ href: "/parent/timetable", label: t("nav.timetable"), shortLabel: t("nav.timetableShort") }] : []),
    ...(examsEnabled(school) ? [{ href: "/parent/exams", label: t("nav.exams"), shortLabel: t("nav.examsShort") }] : []),
    ...(certificatesEnabled(school)
      ? [{ href: "/parent/certificates", label: t("nav.certificates"), shortLabel: t("nav.certificatesShort") }]
      : []),
    ...(syllabusEnabled(school)
      ? [{ href: "/parent/syllabus", label: t("nav.syllabus"), shortLabel: t("nav.syllabusShort") }]
      : []),
    ...(lmsEnabled(school) ? [{ href: "/parent/lessons", label: t("nav.lessons"), shortLabel: t("nav.lessonsShort") }] : []),
    ...(liveClassesEnabled(school)
      ? [{ href: "/parent/live-classes", label: t("nav.liveClasses"), shortLabel: t("nav.liveClassesShort") }]
      : []),
    ...(onlineExamsEnabled(school)
      ? [{ href: "/parent/quizzes", label: t("nav.quizzes"), shortLabel: t("nav.quizzesShort") }]
      : []),
    ...(parentAiTutorEnabled(school) ? [{ href: "/parent/tutor", label: t("nav.tutor"), shortLabel: t("nav.tutorShort") }] : []),
    { href: "/parent/more", label: t("pp.more") },
  ];
}

export { parentBottomMenu, parentMoreMenu } from "@/lib/parent/bottom-menu";
