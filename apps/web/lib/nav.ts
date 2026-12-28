import type { MessageKey } from "@/messages/en";
import type { ModuleKey } from "@/mocks/tenants";
import { ROLE_HOME, type Role } from "@/lib/roles";

type NavEntry = { section: string | null; labelKey: MessageKey; module?: ModuleKey; flag?: string; apiOnly?: true };

// section null = the area's home page. `module`/`flag` = hidden unless that module/flag is on for the school.
const NAV: Record<Role, NavEntry[]> = {
  super_admin: [
    { section: null, labelKey: "nav.home" },
    { section: "schools", labelKey: "nav.schools" },
    { section: "feature-flags", labelKey: "nav.featureFlags" },
    { section: "plans", labelKey: "nav.plans", apiOnly: true }, // real screens only with the platform API
    { section: "audit", labelKey: "nav.audit", apiOnly: true },
  ],
  admin: [
    { section: null, labelKey: "nav.dashboard" },
    { section: "students", labelKey: "nav.students", module: "students" },
    { section: "attendance", labelKey: "nav.attendance", module: "attendance" },
    { section: "fees", labelKey: "nav.fees", module: "fees" },
    { section: "fees/online", labelKey: "nav.onlineFees", module: "fees", flag: "online_fees" },
    { section: "announcements", labelKey: "nav.announcements", module: "announcements", flag: "announcements" },
    { section: "diary", labelKey: "nav.diary", module: "diary", flag: "daily_diary" },
    { section: "timetable", labelKey: "nav.timetable", module: "timetable", flag: "timetable" },
    { section: "exams", labelKey: "nav.exams", module: "exams", flag: "exams_results" },
    { section: "payroll", labelKey: "nav.payroll", module: "payroll", flag: "salaries_expenses" },
    { section: "idcards", labelKey: "nav.idcards", module: "idcards", flag: "id_cards_qr" },
    { section: "certificates", labelKey: "nav.certificates", module: "certificates", flag: "student_certificates" },
    { section: "syllabus", labelKey: "nav.syllabus", module: "syllabus", flag: "class_syllabus" },
    { section: "chat", labelKey: "nav.chat", module: "chat", flag: "teacher_parent_chat" },
    { section: "namaz", labelKey: "nav.namaz", module: "namaz", flag: "namaz_tracker" },
    { section: "settings", labelKey: "nav.settings" },
  ],
  accountant: [
    { section: null, labelKey: "nav.dashboard" },
    { section: "fees", labelKey: "nav.fees", module: "fees" },
    { section: "fees/online", labelKey: "nav.onlineFees", module: "fees", flag: "online_fees" },
    { section: "payroll", labelKey: "nav.payroll", module: "payroll", flag: "salaries_expenses" },
    { section: "students", labelKey: "nav.students", module: "students" },
  ],
  teacher: [
    { section: null, labelKey: "nav.home" },
    { section: "attendance", labelKey: "nav.attendance", module: "attendance" },
    { section: "announcements", labelKey: "nav.announcements", module: "announcements", flag: "announcements" },
    { section: "diary", labelKey: "nav.diary", module: "diary", flag: "daily_diary" },
    { section: "timetable", labelKey: "nav.timetable", module: "timetable", flag: "timetable" },
    { section: "exams", labelKey: "nav.exams", module: "exams", flag: "exams_results" },
    { section: "payslips", labelKey: "nav.myPayslips", module: "payroll", flag: "salaries_expenses" },
    { section: "syllabus", labelKey: "nav.syllabus", module: "syllabus", flag: "class_syllabus" },
    { section: "idcards/scan", labelKey: "nav.gateScan", module: "idcards", flag: "id_cards_qr" },
    { section: "chat", labelKey: "nav.chat", module: "chat", flag: "teacher_parent_chat" },
    { section: "namaz", labelKey: "nav.namaz", module: "namaz", flag: "namaz_tracker" },
  ],
  parent: [
    { section: null, labelKey: "nav.home" },
    { section: "attendance", labelKey: "nav.attendance", module: "attendance" },
    { section: "fees", labelKey: "nav.fees", module: "fees" },
    { section: "fees/online", labelKey: "nav.payOnline", module: "fees", flag: "online_fees" },
    { section: "announcements", labelKey: "nav.announcements", module: "announcements", flag: "announcements" },
    { section: "diary", labelKey: "nav.diary", module: "diary", flag: "daily_diary" },
    { section: "timetable", labelKey: "nav.timetable", module: "timetable", flag: "timetable" },
    { section: "exams", labelKey: "nav.exams", module: "exams", flag: "exams_results" },
    { section: "certificates", labelKey: "nav.certificates", module: "certificates", flag: "student_certificates" },
    { section: "syllabus", labelKey: "nav.syllabus", module: "syllabus", flag: "class_syllabus" },
    { section: "chat", labelKey: "nav.chat", module: "chat", flag: "teacher_parent_chat" },
    { section: "namaz", labelKey: "nav.namaz", module: "namaz", flag: "namaz_tracker" },
  ],
};

export type NavItem = { section: string | null; href: string; labelKey: MessageKey };

/** Menu for a role, without modules/flags that are off for the school. */
export function navFor(role: Role, enabled: ModuleKey[], apiMode = false, flags: readonly string[] = []): NavItem[] {
  const home = ROLE_HOME[role];
  return NAV[role]
    .filter(
      (entry) =>
        (!entry.module || enabled.includes(entry.module)) && (!entry.flag || flags.includes(entry.flag)) && (!entry.apiOnly || apiMode),
    )
    .map((entry) => ({
      section: entry.section,
      href: entry.section ? `${home}/${entry.section}` : home,
      labelKey: entry.labelKey,
    }));
}
