import type { MessageKey } from "@/messages/en";
import type { ModuleKey } from "@/mocks/tenants";
import { ROLE_HOME, type Role } from "@/lib/roles";

/**
 * Sidebar groups (UI shell slice). Every menu item belongs to one group; the
 * shell renders groups as click-to-expand sections and hides empty ones, so
 * permission/flag gating stays exactly where it was (navFor here, the API-mode
 * layouts' permission checks) — grouping only organises what already passed.
 */
export type NavGroupKey =
  // Teacher area only: plain daily-first headings, like the parent More page
  // (there is no teacher More page; the sidebar / phone More drawer is it).
  | "daily"
  | "study"
  | "other"
  | "overview"
  | "people"
  | "attendance"
  | "fees"
  | "academics"
  | "exams"
  | "more"
  | "communication"
  | "settings"
  | "schools"
  | "plans"
  | "modules"
  | "audit";

export const NAV_GROUP_ORDER: readonly NavGroupKey[] = [
  // Teacher headings first (only /teacher items map here, plus the teacher
  // menu's Students link tagged "other" in its layout).
  "daily",
  "study",
  "other",
  "overview",
  "people",
  "attendance",
  "fees",
  // Daily messages/notices before term-time study/exams (owner 2027-01-01:
  // Fatima admin found the menu difficult; daily work comes first).
  "communication",
  "academics",
  "exams",
  // Rare/term-time admin modules sit together after the daily groups, so
  // the office menu reads short; search still finds every item by name.
  "more",
  "schools",
  "plans",
  "modules",
  "settings",
  "audit",
];

export const NAV_GROUP_LABEL: Record<NavGroupKey, MessageKey> = {
  daily: "nav.group.daily",
  study: "nav.group.study",
  other: "nav.group.other",
  overview: "nav.group.overview",
  people: "nav.group.people",
  attendance: "nav.group.attendance",
  fees: "nav.group.fees",
  academics: "nav.group.academics",
  exams: "nav.group.exams",
  more: "nav.group.more",
  communication: "nav.group.communication",
  settings: "nav.group.settings",
  schools: "nav.group.schools",
  plans: "nav.group.plans",
  modules: "nav.group.modules",
  audit: "nav.group.audit",
};

/** One nested feature under a menu item (e.g. Fees → Collect fee). */
export type ShellMenuChild = { href: string; label: string; badge?: number; disabled?: boolean };

/** A menu item as the shell renders it (labels already translated). */
export type ShellMenuItem = {
  href: string;
  label: string;
  shortLabel?: string;
  badge?: number;
  group?: NavGroupKey;
  children?: ShellMenuChild[];
  disabled?: boolean;
};

export type ShellMenuGroup = { key: NavGroupKey; label: string; items: ShellMenuItem[] };

const GROUP_BY_SEGMENT: Record<string, NavGroupKey> = {
  students: "people",
  staff: "people",
  idcards: "people",
  attendance: "attendance",
  "my-leave": "attendance",
  namaz: "attendance",
  fees: "fees",
  payroll: "fees",
  payslips: "fees",
  "my-payslips": "fees",
  academics: "academics",
  diary: "academics",
  "my-diary": "academics",
  timetable: "academics",
  "my-timetable": "academics",
  syllabus: "academics",
  questionbank: "academics",
  lessons: "academics",
  "live-classes": "academics",
  quizzes: "exams",
  tutor: "academics",
  website: "communication",
  shop: "fees",
  "my-classes": "academics",
  exams: "exams",
  "my-exams": "exams",
  certificates: "exams",
  announcements: "communication",
  "my-announcements": "communication",
  chat: "communication",
  "my-chat": "communication",
  settings: "settings",
  "my-profile": "settings",
  schools: "schools",
  plans: "plans",
  "feature-flags": "modules",
  audit: "audit",
};

/**
 * Teacher area grouping (owner 2027-01-02, easy UX like parent More): plain
 * headings, daily teaching first. Presentation only over the items the
 * teacher layout / navFor already gated by module, flag and permission —
 * hrefs and access are untouched, and a future /teacher section lands in
 * "other" in menu order so no row is ever dropped. The office/admin and
 * parent groupings above are unchanged (their daily work differs).
 */
const TEACHER_GROUP_BY_SEGMENT: Record<string, NavGroupKey> = {
  attendance: "daily",
  "my-classes": "daily",
  diary: "daily",
  timetable: "daily",
  announcements: "daily",
  chat: "daily",
  lessons: "daily",
  "live-classes": "daily",
  idcards: "daily", // gate scan, the morning job
  exams: "study",
  quizzes: "study",
  syllabus: "study",
  questionbank: "study",
  tutor: "study",
  payslips: "other", // monthly, not daily
  namaz: "other",
  "my-leave": "other",
  "my-profile": "other",
};

/** Daily-first reading order inside the teacher headings (menu order kept for unknown hrefs). */
const TEACHER_HREF_ORDER: readonly string[] = [
  "/teacher",
  "/teacher/attendance",
  "/teacher/my-classes",
  "/teacher/diary",
  "/teacher/timetable",
  "/teacher/announcements",
  "/teacher/chat",
  "/teacher/lessons",
  "/teacher/live-classes",
  "/teacher/idcards/scan",
  "/teacher/exams",
  "/teacher/quizzes",
  "/teacher/syllabus",
  "/teacher/questionbank",
  "/teacher/tutor",
  "/admin/students",
  "/teacher/namaz",
  "/teacher/payslips",
  "/teacher/my-leave",
];

/**
 * Admin-only rare modules: used now and then, not every day. They share one
 * plain "More tools" group after the daily groups (owner 2027-01-01: Fatima
 * admin found 22 items difficult). Teacher/parent menus keep their own
 * grouping — for them lessons/live classes are daily work.
 */
const ADMIN_RARE_SEGMENTS = new Set([
  "syllabus",
  "certificates",
  "questionbank",
  "lessons",
  "live-classes",
  "quizzes",
  "tutor",
  "website",
  "shop",
  "namaz",
]);

/** Which sidebar group a route belongs to (API-mode menus carry no group metadata). */
export function groupForHref(href: string): NavGroupKey {
  const parts = href.split("?")[0].split("/").filter(Boolean);
  // Teacher area: plain daily-first headings (see TEACHER_GROUP_BY_SEGMENT).
  // Home itself is the first daily row, so the daily heading opens first.
  if (parts[0] === "teacher") {
    return (parts[1] && TEACHER_GROUP_BY_SEGMENT[parts[1]]) || (parts[1] ? "other" : "daily");
  }
  // Gate scan is a daily attendance job, not a people record.
  if (parts[1] === "idcards" && parts[2] === "scan") return "attendance";
  const segment = parts[1];
  if (parts[0] === "admin" && segment && ADMIN_RARE_SEGMENTS.has(segment)) return "more";
  return (segment && GROUP_BY_SEGMENT[segment]) || "overview";
}

/**
 * Flat menu → ordered groups. Item order inside a group follows the input;
 * groups with no allowed items never appear.
 */
export function groupMenuItems(items: readonly ShellMenuItem[], labelFor: (key: NavGroupKey) => string): ShellMenuGroup[] {
  const byKey = new Map<NavGroupKey, ShellMenuItem[]>();
  for (const item of items) {
    const key = item.group ?? groupForHref(item.href);
    const list = byKey.get(key) ?? [];
    list.push(item);
    byKey.set(key, list);
  }
  return NAV_GROUP_ORDER.filter((key) => byKey.has(key)).map((key) => {
    const items = byKey.get(key) as ShellMenuItem[];
    // Teacher headings read daily-first whatever order the layout built the
    // menu in; unknown hrefs keep their menu order after the known ones.
    if (key === "daily" || key === "study" || key === "other") {
      const rank = (item: ShellMenuItem) => {
        const index = TEACHER_HREF_ORDER.indexOf(item.href.split("?")[0]);
        return index >= 0 ? index : TEACHER_HREF_ORDER.length;
      };
      items.sort((a, b) => rank(a) - rank(b));
    }
    return { key, label: labelFor(key), items };
  });
}

/** Sub-pages keep their section active; area homes match exactly (same rule as the parent bar). */
export function navItemActive(href: string, pathname: string): boolean {
  const path = href.split("?")[0];
  const isSection = path.split("/").length > 2;
  return pathname === path || (isSection && pathname.startsWith(`${path}/`));
}

export type NavSearchHit = { href: string; label: string; groupLabel: string; parentLabel?: string };

/** Menu/feature search over the items this user may already open (never widens access). */
export function searchMenuItems(groups: readonly ShellMenuGroup[], query: string): NavSearchHit[] {
  const q = query.trim().toLowerCase();
  if (!q) return [];
  const hits: NavSearchHit[] = [];
  for (const group of groups) {
    for (const item of group.items) {
      if (item.disabled) continue;
      if (item.label.toLowerCase().includes(q) || group.label.toLowerCase().includes(q)) {
        hits.push({ href: item.href, label: item.label, groupLabel: group.label });
      }
      for (const child of item.children ?? []) {
        if (child.disabled || child.href === item.href) continue;
        if (child.label.toLowerCase().includes(q)) {
          hits.push({ href: child.href, label: child.label, groupLabel: group.label, parentLabel: item.label });
        }
      }
    }
  }
  return hits.slice(0, 8);
}

export type Crumb = { label: string; href?: string };

/** Breadcrumb trail for the current route: group → item → nested feature. */
export function breadcrumbsFor(groups: readonly ShellMenuGroup[], pathname: string): Crumb[] {
  let best: { group: ShellMenuGroup; item: ShellMenuItem; child?: ShellMenuChild; length: number } | null = null;
  for (const group of groups) {
    for (const item of group.items) {
      if (item.disabled) continue;
      // A plain href beats a query href of the same path (Teachers → academics?tab=teaching
      // must not steal the Classes & subjects breadcrumb).
      const plain = !item.href.includes("?");
      if (
        navItemActive(item.href, pathname) &&
        (!best || item.href.length > best.length || (plain && best.item.href.includes("?") && item.href.split("?")[0].length === best.length))
      ) {
        best = { group, item, length: item.href.split("?")[0].length };
      }
      for (const child of item.children ?? []) {
        if (child.disabled || child.href === item.href) continue;
        if (navItemActive(child.href, pathname) && (!best || child.href.length > best.length)) {
          best = { group, item, child, length: child.href.length };
        }
      }
    }
  }
  if (!best) return [];
  const { group, item, child } = best;
  const itemPath = item.href.split("?")[0];
  // On the section page itself the sidebar highlight + page title already say
  // where you are; a "People / Students" crumb above the "Students" title is
  // the same words a third time. Crumbs are for deeper pages only.
  if (!child && pathname === itemPath) return [];
  if (group.key === "overview" && !child) return [{ label: item.label }];
  // Settings group > Settings item > Domains read as a duplicate crumb:
  // when group and item share a label, keep only the item (it has the href).
  // The item crumb always links back to the section list on deeper pages.
  const crumbs: Crumb[] =
    group.label === item.label
      ? [{ label: item.label, href: item.href }]
      : [{ label: group.label }, { label: item.label, href: item.href }];
  if (child) crumbs.push({ label: child.label });
  return crumbs;
}

/** The group that must auto-expand for a route, if any. */
export function activeGroupKey(groups: readonly ShellMenuGroup[], pathname: string): NavGroupKey | null {
  // Plain hrefs first, so a query shortcut (Teachers) does not open the wrong group.
  for (const group of groups) {
    for (const item of group.items) {
      if (!item.href.includes("?") && navItemActive(item.href, pathname)) return group.key;
    }
  }
  for (const group of groups) {
    for (const item of group.items) {
      if (navItemActive(item.href, pathname)) return group.key;
      if ((item.children ?? []).some((child) => navItemActive(child.href, pathname))) return group.key;
    }
  }
  return null;
}

/**
 * Phone bottom bar (staff + platform shells): the four everyday destinations
 * for this user's already-allowed menu, in thumb order. Home first, then the
 * daily jobs (students, attendance, fees for the office; classes, diary,
 * timetable for a teacher); the shell adds a fifth "More" tab that opens the
 * full drawer, so nothing allowed becomes unreachable. Picking only ever
 * chooses among items the permission/flag gating already passed.
 */
export const BOTTOM_NAV_PRIORITY = [
  "students",
  "attendance",
  "fees",
  "my-classes",
  "diary",
  "my-diary",
  "timetable",
  "my-timetable",
  "exams",
  "my-exams",
  "chat",
  "my-chat",
  "announcements",
  "my-announcements",
  "staff",
  "academics",
  "schools",
  "feature-flags",
  "plans",
] as const;

export const TEACHER_BOTTOM_NAV_PRIORITY = [
  "attendance",
  "my-classes",
  "diary",
  "my-diary",
  "timetable",
  "my-timetable",
  "chat",
  "announcements",
  "lessons",
  "live-classes",
] as const;

/**
 * Dock wording per section. At 360px a five-tab dock cell is 64.4px, so a
 * long sidebar label truncates there ("Announcements" 13 chars, "Classes
 * and subjects" 20, "Exams & results" 15 — all measured wider than the cell
 * even at the 9px step-down tier). The dock therefore reads a short label
 * ("Notices", "Classes", "Results"); the sidebar, search, breadcrumbs and
 * the tab's aria-label keep the full label. One map for every menu source
 * (API layouts, mock navFor, platform) so a new layout cannot forget it;
 * sections absent here already fit whole in every locale (audited in
 * nav.test.ts, which also forces a short label for any future section whose
 * full label outgrows the cell). The fallback fill in bottomNavItems can
 * dock any allowed section, not just the priority ones, so rare sections
 * (payroll, website, payslips…) are mapped too.
 */
export const DOCK_SHORT_LABEL_KEYS: Record<string, MessageKey> = {
  announcements: "nav.announcementsShort",
  "my-announcements": "nav.announcementsShort",
  academics: "nav.academicsShort",
  exams: "nav.examsShort",
  "my-exams": "nav.examsShort",
  diary: "nav.diaryShort",
  "my-diary": "nav.diaryShort",
  chat: "nav.chatShort",
  "my-chat": "nav.chatShort",
  timetable: "nav.timetableShort",
  "my-timetable": "nav.timetableShort",
  "feature-flags": "nav.featureFlagsShort",
  "live-classes": "nav.liveClassesShort",
  lessons: "nav.lessonsShort",
  certificates: "nav.certificatesShort",
  syllabus: "nav.syllabusShort",
  questionbank: "nav.questionBankShort",
  quizzes: "nav.quizzesShort",
  tutor: "nav.tutorShort",
  namaz: "nav.namazShort",
  payroll: "nav.payrollShort",
  payslips: "nav.payslipsShort",
  "my-payslips": "nav.payslipsShort",
  idcards: "nav.idcardsShort",
  website: "nav.websiteShort",
};

/** Short dock label key for a menu href, if its section needs one. */
export function dockShortLabelKey(href: string): MessageKey | undefined {
  // A query shortcut keeps its own label: Teachers (/admin/academics?tab=
  // teaching) must not dock as "Classes".
  if (href.includes("?")) return undefined;
  const parts = href.split("/").filter(Boolean);
  // Staff attendance is its own dock candidate when it is the only
  // attendance entry; "Staff attendance" truncates, the student day view
  // ("Attendance") fits and keeps its full label.
  if (parts[1] === "attendance" && parts[2] === "staff") return "nav.staffAttendanceShort";
  // Gate scan fits whole; only the ID-card list needs the short form
  // (Roman "Shanakhti card" leaves ~1px margin in the cell).
  if (parts[1] === "idcards" && parts[2] === "scan") return undefined;
  return parts[1] ? DOCK_SHORT_LABEL_KEYS[parts[1]] : undefined;
}

/** Attach dock short labels to a built menu (labels already translated). */
export function withDockShortLabels(
  items: readonly ShellMenuItem[],
  labelFor: (key: MessageKey) => string,
): ShellMenuItem[] {
  return items.map((item) => {
    const key = dockShortLabelKey(item.href);
    return key ? { ...item, shortLabel: labelFor(key) } : item;
  });
}

export function bottomNavItems(groups: readonly ShellMenuGroup[], homeLabel: string): ShellMenuItem[] {
  const items = groups.flatMap((group) => group.items).filter((item) => !item.disabled);
  const segment = (item: ShellMenuItem) => item.href.split("?")[0].split("/").filter(Boolean)[1];
  const picks: ShellMenuItem[] = [];
  const pickedSegments = new Set<string>();
  const take = (item: ShellMenuItem | undefined) => {
    if (!item || picks.length >= 4 || picks.some((p) => p.href === item.href)) return;
    const seg = segment(item);
    // One tab per section: Fees wins over Online payments, never both.
    if (seg && pickedSegments.has(seg)) return;
    if (seg) pickedSegments.add(seg);
    picks.push(item);
  };
  // Area home ("/admin", "/teacher", "/platform") reads as "Home" in the bar
  // even when the sidebar calls it Dashboard.
  const home = items.find((item) => item.href.split("?")[0].split("/").filter(Boolean).length === 1);
  if (home) picks.push({ ...home, shortLabel: homeLabel });
  // A teacher's thumb jobs are their classes, diary and timetable — not the
  // office's Students list, which stays in the drawer under Other things.
  const priority = home?.href.split("?")[0] === "/teacher" ? TEACHER_BOTTOM_NAV_PRIORITY : BOTTOM_NAV_PRIORITY;
  for (const seg of priority) {
    // Shortest href in the section is the section home ("/admin/fees" over
    // "/admin/fees/online", "/admin/attendance" over its sub-pages).
    const candidates = items
      .filter((item) => segment(item) === seg && !item.href.includes("?"))
      .sort((a, b) => a.href.length - b.href.length);
    take(candidates[0]);
  }
  for (const item of items) take(item);
  return picks;
}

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
    { section: "questionbank", labelKey: "nav.questionBank", module: "questionbank", flag: "question_bank" },
    { section: "lessons", labelKey: "nav.lessons", module: "lms", flag: "lms_basics" },
    { section: "live-classes", labelKey: "nav.liveClasses", module: "lms", flag: "lms_live_classes" },
    { section: "quizzes", labelKey: "nav.quizzes", module: "onlineexams", flag: "online_exams" },
    { section: "tutor", labelKey: "nav.tutor", module: "aitutor", flag: "ai_tutor" },
    { section: "website", labelKey: "nav.website", module: "website", flag: "school_website" },
    { section: "shop", labelKey: "nav.shop", module: "shop", flag: "school_shop" },
    { section: "chat", labelKey: "nav.chat", module: "chat", flag: "teacher_parent_chat" },
    { section: "namaz", labelKey: "nav.namaz", module: "namaz", flag: "namaz_tracker" },
    { section: "settings", labelKey: "nav.settings" },
  ],
  accountant: [
    { section: null, labelKey: "nav.dashboard" },
    { section: "fees", labelKey: "nav.fees", module: "fees" },
    { section: "fees/online", labelKey: "nav.onlineFees", module: "fees", flag: "online_fees" },
    { section: "payroll", labelKey: "nav.payroll", module: "payroll", flag: "salaries_expenses" },
    { section: "shop", labelKey: "nav.shop", module: "shop", flag: "school_shop" },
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
    { section: "questionbank", labelKey: "nav.questionBank", module: "questionbank", flag: "question_bank" },
    { section: "lessons", labelKey: "nav.lessons", module: "lms", flag: "lms_basics" },
    { section: "live-classes", labelKey: "nav.liveClasses", module: "lms", flag: "lms_live_classes" },
    { section: "quizzes", labelKey: "nav.quizzes", module: "onlineexams", flag: "online_exams" },
    { section: "tutor", labelKey: "nav.tutor", module: "aitutor", flag: "ai_tutor" },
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
    { section: "lessons", labelKey: "nav.lessons", module: "lms", flag: "lms_basics" },
    { section: "live-classes", labelKey: "nav.liveClasses", module: "lms", flag: "lms_live_classes" },
    { section: "quizzes", labelKey: "nav.quizzes", module: "onlineexams", flag: "online_exams" },
    { section: "tutor", labelKey: "nav.tutor", module: "aitutor", flag: "ai_tutor" },
    { section: "chat", labelKey: "nav.chat", module: "chat", flag: "teacher_parent_chat" },
    { section: "namaz", labelKey: "nav.namaz", module: "namaz", flag: "namaz_tracker" },
  ],
};

export type NavItem = { section: string | null; href: string; labelKey: MessageKey; group: NavGroupKey };

/** Menu for a role, without modules/flags that are off for the school. */
export function navFor(role: Role, enabled: ModuleKey[], apiMode = false, flags: readonly string[] = []): NavItem[] {
  const home = ROLE_HOME[role];
  return NAV[role]
    .filter(
      (entry) =>
        (!entry.module || enabled.includes(entry.module)) && (!entry.flag || flags.includes(entry.flag)) && (!entry.apiOnly || apiMode),
    )
    .map((entry) => {
      const href = entry.section ? `${home}/${entry.section}` : home;
      const group =
        role === "accountant" && entry.section === "shop" ? "fees" : groupForHref(href);
      return { section: entry.section, href, labelKey: entry.labelKey, group };
    });
}
