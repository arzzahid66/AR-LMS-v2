import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
  activeGroupKey,
  BOTTOM_NAV_PRIORITY,
  bottomNavItems,
  dockShortLabelKey,
  breadcrumbsFor,
  groupForHref,
  groupMenuItems,
  navFor,
  searchMenuItems,
  TEACHER_BOTTOM_NAV_PRIORITY,
  withDockShortLabels,
  type ShellMenuItem,
} from "./nav";
import { getT } from "./i18n";
import type { MessageKey } from "@/messages/en";

describe("navFor", () => {
  it("hides modules that are off for the school", () => {
    const hrefs = navFor("admin", ["students", "attendance"]).map((i) => i.href);
    expect(hrefs).toEqual(["/admin", "/admin/students", "/admin/attendance", "/admin/settings"]);
  });

  it("gives the accountant a smaller menu in the admin area", () => {
    const hrefs = navFor("accountant", ["students", "attendance", "fees", "announcements"]).map((i) => i.href);
    expect(hrefs).toEqual(["/admin", "/admin/fees", "/admin/students"]);
  });

  it("announcements need the module and the flag", () => {
    const all = ["students", "attendance", "fees", "announcements"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/announcements");
    expect(navFor("admin", [...all], false, ["announcements"]).map((i) => i.href)).toContain("/admin/announcements");
    expect(navFor("teacher", [...all], false, ["announcements"]).map((i) => i.href)).toContain("/teacher/announcements");
    expect(navFor("parent", ["attendance"], false, ["announcements"]).map((i) => i.href)).not.toContain("/parent/announcements");
  });

  it("daily diary needs the module and the flag", () => {
    const all = ["students", "attendance", "fees", "announcements", "diary"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/diary");
    expect(navFor("admin", [...all], false, ["daily_diary"]).map((i) => i.href)).toContain("/admin/diary");
    expect(navFor("teacher", [...all], false, ["daily_diary"]).map((i) => i.href)).toContain("/teacher/diary");
    expect(navFor("parent", [...all], false, ["daily_diary"]).map((i) => i.href)).toContain("/parent/diary");
    expect(navFor("parent", ["attendance"], false, ["daily_diary"]).map((i) => i.href)).not.toContain("/parent/diary");
  });

  it("teacher-parent chat needs the module and the flag", () => {
    const all = ["students", "attendance", "fees", "chat"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/chat");
    expect(navFor("admin", [...all], false, ["teacher_parent_chat"]).map((i) => i.href)).toContain("/admin/chat");
    expect(navFor("teacher", [...all], false, ["teacher_parent_chat"]).map((i) => i.href)).toContain("/teacher/chat");
    expect(navFor("parent", [...all], false, ["teacher_parent_chat"]).map((i) => i.href)).toContain("/parent/chat");
    expect(navFor("parent", ["attendance"], false, ["teacher_parent_chat"]).map((i) => i.href)).not.toContain("/parent/chat");
    expect(navFor("accountant", [...all], false, ["teacher_parent_chat"]).map((i) => i.href)).not.toContain("/admin/chat");
  });

  it("timetable needs the module and the flag", () => {
    const all = ["students", "attendance", "fees", "announcements", "diary", "timetable"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/timetable");
    expect(navFor("admin", [...all], false, ["timetable"]).map((i) => i.href)).toContain("/admin/timetable");
    expect(navFor("teacher", [...all], false, ["timetable"]).map((i) => i.href)).toContain("/teacher/timetable");
    expect(navFor("parent", [...all], false, ["timetable"]).map((i) => i.href)).toContain("/parent/timetable");
    expect(navFor("parent", ["attendance"], false, ["timetable"]).map((i) => i.href)).not.toContain("/parent/timetable");
  });

it("exams need the module and the flag", () => {
    const all = ["students", "attendance", "fees", "announcements", "diary", "timetable", "exams"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/exams");
    expect(navFor("admin", [...all], false, ["exams_results"]).map((i) => i.href)).toContain("/admin/exams");
    expect(navFor("teacher", [...all], false, ["exams_results"]).map((i) => i.href)).toContain("/teacher/exams");
    expect(navFor("parent", [...all], false, ["exams_results"]).map((i) => i.href)).toContain("/parent/exams");
    expect(navFor("parent", ["attendance"], false, ["exams_results"]).map((i) => i.href)).not.toContain("/parent/exams");
  });

  it("salaries & expenses need the module and the flag", () => {
    const all = ["students", "attendance", "fees", "payroll"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/payroll");
    expect(navFor("admin", [...all], false, ["salaries_expenses"]).map((i) => i.href)).toContain("/admin/payroll");
    expect(navFor("accountant", [...all], false, ["salaries_expenses"]).map((i) => i.href)).toContain("/admin/payroll");
    expect(navFor("teacher", [...all], false, ["salaries_expenses"]).map((i) => i.href)).toContain("/teacher/payslips");
    expect(navFor("parent", [...all], false, ["salaries_expenses"]).map((i) => i.href)).not.toContain("/parent/payroll");
    expect(navFor("admin", ["students"], false, ["salaries_expenses"]).map((i) => i.href)).not.toContain("/admin/payroll");
  });

  it("ID cards need the module and the flag", () => {
    const all = ["students", "attendance", "idcards"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/idcards");
    expect(navFor("admin", [...all], false, ["id_cards_qr"]).map((i) => i.href)).toContain("/admin/idcards");
    expect(navFor("teacher", [...all], false, ["id_cards_qr"]).map((i) => i.href)).toContain("/teacher/idcards/scan");
    expect(navFor("parent", [...all], false, ["id_cards_qr"]).map((i) => i.href)).not.toContain("/parent/idcards");
    expect(navFor("admin", ["students"], false, ["id_cards_qr"]).map((i) => i.href)).not.toContain("/admin/idcards");
  });

  it("syllabus needs the module and the flag", () => {
    const all = ["students", "attendance", "syllabus"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/syllabus");
    expect(navFor("admin", [...all], false, ["class_syllabus"]).map((i) => i.href)).toContain("/admin/syllabus");
    expect(navFor("teacher", [...all], false, ["class_syllabus"]).map((i) => i.href)).toContain("/teacher/syllabus");
    expect(navFor("parent", [...all], false, ["class_syllabus"]).map((i) => i.href)).toContain("/parent/syllabus");
    expect(navFor("accountant", [...all], false, ["class_syllabus"]).map((i) => i.href)).not.toContain("/admin/syllabus");
    expect(navFor("parent", ["attendance"], false, ["class_syllabus"]).map((i) => i.href)).not.toContain("/parent/syllabus");
  });

  it("certificates need the module and the flag", () => {
    const all = ["students", "attendance", "certificates"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/certificates");
    expect(navFor("admin", [...all], false, ["student_certificates"]).map((i) => i.href)).toContain("/admin/certificates");
    expect(navFor("parent", [...all], false, ["student_certificates"]).map((i) => i.href)).toContain("/parent/certificates");
  });

  it("namaz tracker needs the module and the flag", () => {
    const all = ["students", "attendance", "namaz"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/namaz");
    expect(navFor("admin", [...all], false, ["namaz_tracker"]).map((i) => i.href)).toContain("/admin/namaz");
    expect(navFor("teacher", [...all], false, ["namaz_tracker"]).map((i) => i.href)).toContain("/teacher/namaz");
    expect(navFor("parent", [...all], false, ["namaz_tracker"]).map((i) => i.href)).toContain("/parent/namaz");
    expect(navFor("accountant", [...all], false, ["namaz_tracker"]).map((i) => i.href)).not.toContain("/admin/namaz");
    expect(navFor("parent", ["attendance"], false, ["namaz_tracker"]).map((i) => i.href)).not.toContain("/parent/namaz");
  });

  it("question bank needs the module and the flag, staff only", () => {
    const all = ["students", "attendance", "questionbank"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/questionbank");
    expect(navFor("admin", [...all], false, ["question_bank"]).map((i) => i.href)).toContain("/admin/questionbank");
    expect(navFor("teacher", [...all], false, ["question_bank"]).map((i) => i.href)).toContain("/teacher/questionbank");
    expect(navFor("parent", [...all], false, ["question_bank"]).map((i) => i.href)).not.toContain("/parent/questionbank");
    expect(navFor("accountant", [...all], false, ["question_bank"]).map((i) => i.href)).not.toContain("/admin/questionbank");
    expect(navFor("teacher", ["attendance"], false, ["question_bank"]).map((i) => i.href)).not.toContain("/teacher/questionbank");
  });

  it("lessons need the module and the flag, staff and parents", () => {
    const all = ["students", "attendance", "lms"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/lessons");
    expect(navFor("admin", [...all], false, ["lms_basics"]).map((i) => i.href)).toContain("/admin/lessons");
    expect(navFor("teacher", [...all], false, ["lms_basics"]).map((i) => i.href)).toContain("/teacher/lessons");
    expect(navFor("parent", [...all], false, ["lms_basics"]).map((i) => i.href)).toContain("/parent/lessons");
    expect(navFor("accountant", [...all], false, ["lms_basics"]).map((i) => i.href)).not.toContain("/admin/lessons");
    expect(navFor("parent", ["attendance"], false, ["lms_basics"]).map((i) => i.href)).not.toContain("/parent/lessons");
  });

  it("online quizzes need the module and the flag, staff and parents", () => {
    const all = ["students", "attendance", "onlineexams"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/quizzes");
    expect(navFor("admin", [...all], false, ["online_exams"]).map((i) => i.href)).toContain("/admin/quizzes");
    expect(navFor("teacher", [...all], false, ["online_exams"]).map((i) => i.href)).toContain("/teacher/quizzes");
    expect(navFor("parent", [...all], false, ["online_exams"]).map((i) => i.href)).toContain("/parent/quizzes");
    expect(navFor("accountant", [...all], false, ["online_exams"]).map((i) => i.href)).not.toContain("/admin/quizzes");
    expect(navFor("parent", ["attendance"], false, ["online_exams"]).map((i) => i.href)).not.toContain("/parent/quizzes");
  });

  it("ai tutor needs the module and the flag, staff and parents", () => {
    const all = ["students", "attendance", "aitutor"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/tutor");
    expect(navFor("admin", [...all], false, ["ai_tutor"]).map((i) => i.href)).toContain("/admin/tutor");
    expect(navFor("teacher", [...all], false, ["ai_tutor"]).map((i) => i.href)).toContain("/teacher/tutor");
    expect(navFor("parent", [...all], false, ["ai_tutor"]).map((i) => i.href)).toContain("/parent/tutor");
    expect(navFor("accountant", [...all], false, ["ai_tutor"]).map((i) => i.href)).not.toContain("/admin/tutor");
    expect(navFor("parent", ["attendance"], false, ["ai_tutor"]).map((i) => i.href)).not.toContain("/parent/tutor");
  });

  it("school website needs the module and the flag, admin only", () => {
    const all = ["students", "attendance", "website"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/website");
    expect(navFor("admin", [...all], false, ["school_website"]).map((i) => i.href)).toContain("/admin/website");
    expect(navFor("teacher", [...all], false, ["school_website"]).map((i) => i.href)).not.toContain("/teacher/website");
    expect(navFor("accountant", [...all], false, ["school_website"]).map((i) => i.href)).not.toContain("/admin/website");
    expect(navFor("parent", [...all], false, ["school_website"]).map((i) => i.href)).not.toContain("/parent/website");
  });

  it("school shop needs the module and the flag, admin and accountant only", () => {
    const all = ["students", "attendance", "shop"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/shop");
    expect(navFor("admin", [...all], false, ["school_shop"]).map((i) => i.href)).toContain("/admin/shop");
    expect(navFor("accountant", [...all], false, ["school_shop"]).map((i) => i.href)).toContain("/admin/shop");
    expect(navFor("teacher", [...all], false, ["school_shop"]).map((i) => i.href)).not.toContain("/teacher/shop");
    expect(navFor("parent", [...all], false, ["school_shop"]).map((i) => i.href)).not.toContain("/parent/shop");
  });

  it("platform menu does not depend on school modules", () => {
    expect(navFor("super_admin", []).map((i) => i.href)).toEqual([
      "/platform",
      "/platform/schools",
      "/platform/feature-flags",
    ]);
  });
});

const label = (key: string) => key;
const MENU: ShellMenuItem[] = [
  { href: "/admin", label: "Dashboard" },
  { href: "/admin/students", label: "Students", children: [{ href: "/admin/students/import", label: "Import students" }] },
  { href: "/admin/staff", label: "Staff" },
  { href: "/admin/attendance", label: "Attendance" },
  { href: "/admin/fees", label: "Fees", children: [{ href: "/admin/fees/collect", label: "Collect fee" }] },
  { href: "/admin/fees/online", label: "Online payments" },
  { href: "/admin/payroll", label: "Salaries & expenses" },
  { href: "/admin/academics", label: "Classes and subjects" },
  { href: "/admin/diary", label: "Daily diary" },
  { href: "/admin/exams", label: "Exams & results" },
  { href: "/admin/announcements", label: "Announcements" },
  { href: "/admin/chat", label: "Messages", badge: 3 },
  { href: "/admin/settings", label: "Settings" },
];

describe("sidebar grouping", () => {
  it("maps every portal route to a group", () => {
    expect(groupForHref("/admin")).toBe("overview");
    expect(groupForHref("/admin/students")).toBe("people");
    expect(groupForHref("/admin/idcards/scan")).toBe("attendance");
    expect(groupForHref("/admin/idcards")).toBe("people");
    expect(groupForHref("/teacher/my-leave")).toBe("other");
    expect(groupForHref("/admin/namaz")).toBe("more");
    expect(groupForHref("/admin/fees/online")).toBe("fees");
    expect(groupForHref("/teacher/payslips")).toBe("other");
    expect(groupForHref("/admin/syllabus")).toBe("more");
    expect(groupForHref("/admin/questionbank")).toBe("more");
    expect(groupForHref("/teacher/questionbank/papers/x")).toBe("study");
    expect(groupForHref("/admin/lessons")).toBe("more");
    expect(groupForHref("/teacher/lessons")).toBe("daily");
    expect(groupForHref("/admin/quizzes")).toBe("more");
    expect(groupForHref("/teacher/quizzes/x")).toBe("study");
    expect(groupForHref("/admin/certificates")).toBe("more");
    expect(groupForHref("/admin/my-chat")).toBe("communication");
    expect(groupForHref("/admin/my-profile")).toBe("settings");
    expect(groupForHref("/change-password")).toBe("overview"); // layouts tag it settings explicitly
    expect(groupForHref("/platform/schools")).toBe("schools");
    expect(groupForHref("/platform/plans")).toBe("plans");
    expect(groupForHref("/platform/feature-flags")).toBe("modules");
    expect(groupForHref("/platform/audit")).toBe("audit");
  });

  it("rare admin modules share More tools; teacher daily-first, parent unchanged", () => {
    for (const seg of ["syllabus","certificates","questionbank","lessons","live-classes","quizzes","tutor","website","shop","namaz"]) {
      expect(groupForHref(`/admin/${seg}`)).toBe("more");
    }
    // Daily admin work stays in its daily group.
    expect(groupForHref("/admin/diary")).toBe("academics");
    expect(groupForHref("/admin/timetable")).toBe("academics");
    expect(groupForHref("/admin/exams")).toBe("exams");
    expect(groupForHref("/admin/chat")).toBe("communication");
    expect(groupForHref("/admin/payroll")).toBe("fees");
    // Teacher: plain daily-first headings, never More tools. Parent unchanged.
    expect(groupForHref("/teacher/lessons")).toBe("daily");
    expect(groupForHref("/teacher/live-classes")).toBe("daily");
    expect(groupForHref("/teacher/quizzes")).toBe("study");
    expect(groupForHref("/parent/lessons")).toBe("academics");
    expect(groupForHref("/parent/certificates")).toBe("exams");
    expect(groupForHref("/parent/namaz")).toBe("attendance");
    // More tools sits after Exams, before Settings; empty when flags off.
    const groups = groupMenuItems(
      [...MENU, { href: "/admin/lessons", label: "Lessons" }, { href: "/admin/shop", label: "School shop" }],
      label,
    );
    expect(groups.map((g) => g.key)).toEqual([
      "overview","people","attendance","fees","communication","academics","exams","more","settings",
    ]);
    expect(groups.find((g) => g.key === "more")?.items.map((i) => i.label)).toEqual(["Lessons", "School shop"]);
    // Search still finds rare items by name, under the plain group label.
    expect(searchMenuItems(groups, "lessons")).toEqual([
      { href: "/admin/lessons", label: "Lessons", groupLabel: "more" },
    ]);
    expect(activeGroupKey(groups, "/admin/lessons/42")).toBe("more");
    // Accountant counter stays with Fees & money in mock nav.
    const accountant = navFor("accountant", ["shop"], false, ["school_shop"]);
    expect(accountant.find((i) => i.href === "/admin/shop")?.group).toBe("fees");
  });

  it("QA probe: breadcrumb/search/active follow More tools; accountant override wins", () => {
    const groups = groupMenuItems(
      [
        ...MENU,
        { href: "/admin/lessons", label: "Lessons" },
        { href: "/admin/tutor", label: "AI tutor" },
        // API-mode accountant shape: explicit fees group beats /admin/shop -> more.
        { href: "/admin/shop", label: "School shop", group: "fees" as const },
      ],
      label,
    );
    expect(breadcrumbsFor(groups, "/admin/lessons/42")).toEqual([
      { label: "more" },
      { label: "Lessons", href: "/admin/lessons" },
    ]);
    expect(breadcrumbsFor(groups, "/admin/lessons")).toEqual([]); // section page: no duplicate crumb
    expect(breadcrumbsFor(groups, "/admin/shop/sales/9")).toEqual([
      { label: "fees" },
      { label: "School shop", href: "/admin/shop" },
    ]);
    expect(activeGroupKey(groups, "/admin/shop")).toBe("fees");
    expect(activeGroupKey(groups, "/admin/tutor")).toBe("more");
    // Searching the group name finds the rare items, never the accountant's shop.
    expect(searchMenuItems(groups, "more").map((h) => h.href)).toEqual(["/admin/lessons", "/admin/tutor"]);
    expect(searchMenuItems(groups, "school shop")).toEqual([
      { href: "/admin/shop", label: "School shop", groupLabel: "fees" },
    ]);
    // No rare items allowed -> no empty More tools group.
    expect(groupMenuItems(MENU, label).map((g) => g.key)).not.toContain("more");
  });

  it("QA probe: mock navFor groups — admin rare in More, teacher daily/study/other, parent never", () => {
    const flags = [
      "student_certificates", "class_syllabus", "question_bank", "lms_basics", "lms_live_classes",
      "online_exams", "ai_tutor", "school_website", "school_shop", "namaz_tracker",
    ];
    const admin = navFor(
      "admin",
      ["certificates", "syllabus", "questionbank", "lms", "onlineexams", "aitutor", "website", "shop", "namaz"],
      false,
      flags,
    );
    expect(admin.filter((i) => i.group === "more").map((i) => i.href)).toEqual([
      "/admin/certificates", "/admin/syllabus", "/admin/questionbank", "/admin/lessons",
      "/admin/live-classes", "/admin/quizzes", "/admin/tutor", "/admin/website", "/admin/shop", "/admin/namaz",
    ]);
    const teacher = navFor("teacher", ["syllabus", "questionbank", "lms", "onlineexams", "aitutor", "namaz"], false, flags);
    expect(teacher.map((i) => [i.href, i.group])).toEqual([
      ["/teacher", "daily"],
      ["/teacher/syllabus", "study"],
      ["/teacher/questionbank", "study"],
      ["/teacher/lessons", "daily"],
      ["/teacher/live-classes", "daily"],
      ["/teacher/quizzes", "study"],
      ["/teacher/tutor", "study"],
      ["/teacher/namaz", "other"],
    ]);
    const parent = navFor("parent", ["certificates", "syllabus", "lms", "onlineexams", "aitutor", "namaz"], false, flags);
    expect(parent.map((i) => [i.href, i.group])).toEqual([
      ["/parent", "overview"],
      ["/parent/certificates", "exams"],
      ["/parent/syllabus", "academics"],
      ["/parent/lessons", "academics"],
      ["/parent/live-classes", "academics"],
      ["/parent/quizzes", "exams"],
      ["/parent/tutor", "academics"],
      ["/parent/namaz", "attendance"],
    ]);
  });

  it("orders groups and hides empty ones (permission/flag gating upstream)", () => {
    const groups = groupMenuItems(MENU, label);
    expect(groups.map((g) => g.key)).toEqual([
      "overview",
      "people",
      "attendance",
      "fees",
      "communication",
      "academics",
      "exams",
      "settings",
    ]);
    expect(groups.find((g) => g.key === "people")?.items.map((i) => i.label)).toEqual(["Students", "Staff"]);
    // A fees-only accountant menu shows no empty People/Exams/Settings groups.
    const accountant = groupMenuItems(
      MENU.filter((i) => ["/admin", "/admin/fees"].includes(i.href)),
      label,
    );
    expect(accountant.map((g) => g.key)).toEqual(["overview", "fees"]);
  });

  it("navFor tags each item with its group and keeps module/flag gating", () => {
    const items = navFor("admin", ["students", "fees"], false, ["online_fees"]);
    expect(items.map((i) => [i.href, i.group])).toEqual([
      ["/admin", "overview"],
      ["/admin/students", "people"],
      ["/admin/fees", "fees"],
      ["/admin/fees/online", "fees"],
      ["/admin/settings", "settings"],
    ]);
    const platform = navFor("super_admin", [], true);
    expect(platform.map((i) => i.group)).toEqual(["overview", "schools", "modules", "plans", "audit"]);
  });

  it("search only finds allowed items and nested features", () => {
    const groups = groupMenuItems(MENU, label);
    expect(searchMenuItems(groups, "collect")).toEqual([
      { href: "/admin/fees/collect", label: "Collect fee", groupLabel: "fees", parentLabel: "Fees" },
    ]);
    expect(searchMenuItems(groups, "STUDENTS").map((h) => h.href)).toContain("/admin/students");
    expect(searchMenuItems(groups, "payroll")).toEqual([]); // label search, not hidden routes
    expect(searchMenuItems(groups, "  ")).toEqual([]);
    const limited = groupMenuItems(MENU.filter((i) => i.href !== "/admin/fees"), label);
    expect(searchMenuItems(limited, "collect")).toEqual([]);
  });

  it("breadcrumbs and active group follow the route, including nested features", () => {
    const groups = groupMenuItems(MENU, label);
    // Section pages get no crumb: sidebar highlight + page title already say it.
    expect(breadcrumbsFor(groups, "/admin")).toEqual([]);
    expect(breadcrumbsFor(groups, "/admin/students")).toEqual([]);
    expect(breadcrumbsFor(groups, "/admin/fees/collect")).toEqual([
      { label: "fees" },
      { label: "Fees", href: "/admin/fees" },
      { label: "Collect fee" },
    ]);
    expect(breadcrumbsFor(groups, "/admin/students/42")).toEqual([{ label: "people" }, { label: "Students", href: "/admin/students" }]);
    expect(breadcrumbsFor(groups, "/nowhere")).toEqual([]);
    expect(activeGroupKey(groups, "/admin/chat/abc")).toBe("communication");
    expect(activeGroupKey(groups, "/admin/students/import")).toBe("people");
  });
});

describe("teachers nav entry", () => {
  it("query hrefs group and activate by path", async () => {
    const { groupForHref: g, navItemActive } = await import("./nav");
    expect(g("/admin/academics?tab=teaching")).toBe("academics"); // layouts tag it People explicitly
    expect(navItemActive("/admin/academics?tab=teaching", "/admin/academics")).toBe(true);
    const groups = groupMenuItems(
      [{ href: "/admin/academics?tab=teaching", label: "Teachers", group: "people" }],
      label,
    );
    expect(groups[0].key).toBe("people");
  });
});

describe("query shortcut does not steal breadcrumb/group", () => {
  it("academics page stays Academics, not People/Teachers", () => {
    const groups = groupMenuItems(
      [
        { href: "/admin/academics?tab=teaching", label: "Teachers", group: "people" },
        { href: "/admin/academics", label: "Classes and subjects" },
      ],
      label,
    );
    expect(breadcrumbsFor(groups, "/admin/academics")).toEqual([]);
    expect(activeGroupKey(groups, "/admin/academics")).toBe("academics");
  });
});

describe("platform Settings → Domains nav", () => {
  const items: ShellMenuItem[] = [
    { href: "/platform", label: "Home", group: "overview" },
    { href: "/platform/schools", label: "Schools", group: "schools", children: [{ href: "/platform/schools", label: "All schools" }, { href: "/platform/schools/new", label: "Add a school" }] },
    { href: "/platform/settings", label: "Settings", group: "settings", children: [{ href: "/platform/settings/domains", label: "Domains" }] },
    { href: "/platform/audit", label: "Audit log", group: "audit" },
  ];
  const groups = groupMenuItems(items, (key) => key);

  it("domains route groups under Settings, after Schools and before Audit", () => {
    expect(groupForHref("/platform/settings/domains")).toBe("settings");
    expect(groups.map((g) => g.key)).toEqual(["overview", "schools", "settings", "audit"]);
  });

  it("search, breadcrumb and active group follow the domains route", () => {
    expect(searchMenuItems(groups, "domains")).toEqual([
      { href: "/platform/settings/domains", label: "Domains", groupLabel: "settings", parentLabel: "Settings" },
    ]);
    expect(breadcrumbsFor(groups, "/platform/settings/domains")).toEqual([
      { label: "settings" },
      { label: "Settings", href: "/platform/settings" },
      { label: "Domains" },
    ]);
    expect(activeGroupKey(groups, "/platform/settings/domains")).toBe("settings");
  });
});

describe("phone bottom bar picks", () => {
  const menu = (hrefs: string[]) =>
    groupMenuItems(
      hrefs.map((href) => ({ href, label: href.split("/").filter(Boolean)[1] ?? "Dashboard" })),
      (key) => key,
    );

  it("office: Home, Students, Attendance, Fees (never Online payments too)", () => {
    const groups = menu([
      "/admin",
      "/admin/students",
      "/admin/attendance",
      "/admin/fees",
      "/admin/fees/online",
      "/admin/settings",
    ]);
    const picks = bottomNavItems(groups, "Home");
    expect(picks.map((i) => i.href)).toEqual(["/admin", "/admin/students", "/admin/attendance", "/admin/fees"]);
    expect(picks[0].shortLabel).toBe("Home");
  });

  it("teacher without students/fees gets their daily jobs", () => {
    const groups = menu(["/teacher", "/teacher/attendance", "/teacher/my-diary", "/teacher/my-timetable", "/teacher/my-exams"]);
    expect(bottomNavItems(groups, "Home").map((i) => i.href)).toEqual([
      "/teacher",
      "/teacher/attendance",
      "/teacher/my-diary",
      "/teacher/my-timetable",
    ]);
  });

  it("small menus fill from what is allowed and never invent items", () => {
    const groups = menu(["/admin", "/admin/fees"]);
    expect(bottomNavItems(groups, "Home").map((i) => i.href)).toEqual(["/admin", "/admin/fees"]);
    expect(bottomNavItems([], "Home")).toEqual([]);
  });

  it("disabled items are never picked", () => {
    const groups = groupMenuItems(
      [
        { href: "/admin", label: "Dashboard" },
        { href: "/admin/students", label: "Students", disabled: true },
        { href: "/admin/attendance", label: "Attendance" },
      ],
      (key) => key,
    );
    expect(bottomNavItems(groups, "Home").map((i) => i.href)).toEqual(["/admin", "/admin/attendance"]);
  });
});

describe("dock labels fit a 360px five-tab cell (64.4px)", () => {
  // Every section that can reach the staff/platform dock: the priority
  // lists plus the fallback fill (bottomNavItems takes any allowed item
  // when the menu is sparse), each with the full label its menu carries.
  // Budget from measured text widths at the dock font tiers (11px under 10
  // chars, 10px at 10-11, 9px at 12): Latin dock labels up to 12 chars and
  // Urdu up to 13 measured whole with margin in the 64.4px cell; the
  // longest, "Certificates" (12), is 48.8px at 9px. A section whose full
  // label outgrows the budget in any locale must carry a short label.
  const AUDIT: [href: string, labelKey: MessageKey][] = [
    ["/admin/students", "nav.students"],
    ["/admin/attendance", "nav.attendance"],
    ["/admin/attendance/staff", "nav.staffAttendance"],
    ["/admin/fees", "nav.fees"],
    ["/teacher/my-classes", "nav.myClasses"],
    ["/admin/diary", "nav.diary"],
    ["/admin/my-diary", "nav.diary"],
    ["/admin/timetable", "nav.timetable"],
    ["/admin/my-timetable", "nav.timetable"],
    ["/admin/exams", "nav.exams"],
    ["/admin/my-exams", "nav.exams"],
    ["/admin/chat", "nav.chat"],
    ["/admin/my-chat", "nav.chat"],
    ["/admin/announcements", "nav.announcements"],
    ["/admin/my-announcements", "nav.announcements"],
    ["/teacher/announcements", "nav.announcements"],
    ["/admin/staff", "nav.staff"],
    ["/admin/academics", "nav.academics"],
    ["/platform/schools", "nav.schools"],
    ["/platform/feature-flags", "nav.featureFlags"],
    ["/platform/plans", "nav.plans"],
    ["/teacher/lessons", "nav.lessons"],
    ["/teacher/live-classes", "nav.liveClasses"],
    // Fallback fill only (sparse menus): still dock-reachable.
    ["/admin/payroll", "nav.payroll"],
    ["/admin/idcards", "nav.idcards"],
    ["/teacher/idcards/scan", "nav.gateScan"],
    ["/admin/certificates", "nav.certificates"],
    ["/admin/syllabus", "nav.syllabus"],
    ["/admin/questionbank", "nav.questionBank"],
    ["/admin/quizzes", "nav.quizzes"],
    ["/admin/tutor", "nav.tutor"],
    ["/teacher/tutor", "nav.tutor"],
    ["/admin/website", "nav.website"],
    ["/admin/shop", "nav.shop"],
    ["/admin/namaz", "nav.namaz"],
    ["/admin/settings", "nav.settings"],
    ["/platform/audit", "nav.audit"],
    ["/teacher/payslips", "nav.myPayslips"],
  ];
  const BUDGET = { en: 12, roman: 12, ur: 13 } as const;
  const LOCALES = ["en", "roman", "ur"] as const;

  it("audit covers every bottom-nav priority segment", () => {
    const segments = new Set(AUDIT.map(([href]) => href.split("/").filter(Boolean)[1]));
    for (const seg of [...BOTTOM_NAV_PRIORITY, ...TEACHER_BOTTOM_NAV_PRIORITY]) {
      expect(segments.has(seg), seg).toBe(true);
    }
  });

  it("every dock label fits the budget in English, Roman and Urdu", () => {
    for (const locale of LOCALES) {
      const t = getT(locale);
      // The two tabs the shell itself adds.
      expect(t("nav.home").length, `${locale} home`).toBeLessThanOrEqual(BUDGET[locale]);
      expect(t("nav.more").length, `${locale} more`).toBeLessThanOrEqual(BUDGET[locale]);
      for (const [href, labelKey] of AUDIT) {
        const shortKey = dockShortLabelKey(href);
        const dock = shortKey ? t(shortKey) : t(labelKey);
        expect(dock.length, `${locale} ${href} dock "${dock}"`).toBeLessThanOrEqual(BUDGET[locale]);
        if (t(labelKey).length > BUDGET[locale]) {
          expect(shortKey, `${locale} ${href} full "${t(labelKey)}" needs a short label`).toBeDefined();
        }
      }
    }
  });

  it("Announcements docks as Notices and Classes and subjects as Classes", () => {
    expect(getT("en")("nav.announcementsShort")).toBe("Notices");
    expect(getT("roman")("nav.announcementsShort")).toBe("Notice");
    expect(getT("ur")("nav.announcementsShort")).toBe("نوٹس");
    expect(getT("en")("nav.academicsShort")).toBe("Classes");
    expect(getT("roman")("nav.academicsShort")).toBe("Classen");
    expect(getT("ur")("nav.academicsShort")).toBe("کلاسیں");
  });

  it("sparse office menu docks Notices + Classes, full labels kept for aria/sidebar", () => {
    const t = getT("en");
    const menu = withDockShortLabels(
      [
        { href: "/admin", label: t("nav.dashboard") },
        { href: "/admin/fees", label: t("nav.fees") },
        { href: "/admin/announcements", label: t("nav.announcements") },
        { href: "/admin/academics", label: t("nav.academics") },
        // No Staff entry: staff outranks academics in the priority list, so
        // this sparse menu (no students/attendance/staff) is the one where
        // Notices and Classes dock together.
        { href: "/admin/settings", label: t("nav.settings") },
      ],
      t,
    );
    const picks = bottomNavItems(groupMenuItems(menu, (key) => key), t("nav.home"));
    expect(picks.map((i) => i.shortLabel ?? i.label)).toEqual(["Home", "Fees", "Notices", "Classes"]);
    expect(picks.map((i) => i.label)).toEqual(["Dashboard", "Fees", "Announcements", "Classes and subjects"]);
  });

  it("query shortcuts and gate scan keep their own label", () => {
    expect(dockShortLabelKey("/admin/academics?tab=teaching")).toBeUndefined();
    expect(dockShortLabelKey("/teacher/idcards/scan")).toBeUndefined();
    expect(dockShortLabelKey("/admin/attendance/staff")).toBe("nav.staffAttendanceShort");
    expect(dockShortLabelKey("/admin/attendance")).toBeUndefined();
  });
});

describe("teacher navigation easy grouping (no teacher More page)", () => {
  // API-mode teacher menu in layout build order, every module/flag/permission
  // on; Students carries the layout's explicit "other" tag.
  const TEACHER_MENU: ShellMenuItem[] = [
    { href: "/teacher", label: "Home", children: [{ href: "/teacher/my-leave", label: "My leave" }] },
    { href: "/teacher/attendance", label: "Attendance" },
    { href: "/teacher/my-classes", label: "My classes" },
    { href: "/teacher/announcements", label: "Announcements" },
    { href: "/teacher/diary", label: "Daily diary" },
    { href: "/teacher/timetable", label: "Timetable" },
    { href: "/teacher/exams", label: "Exams & results" },
    { href: "/teacher/payslips", label: "My payslips" },
    { href: "/teacher/idcards/scan", label: "Gate scan" },
    { href: "/teacher/syllabus", label: "Syllabus" },
    { href: "/teacher/questionbank", label: "Question bank" },
    { href: "/teacher/lessons", label: "Lessons" },
    { href: "/teacher/live-classes", label: "Live classes" },
    { href: "/teacher/quizzes", label: "Quizzes" },
    { href: "/teacher/tutor", label: "AI tutor" },
    { href: "/teacher/chat", label: "Messages", badge: 2 },
    { href: "/teacher/namaz", label: "Namaz" },
    { href: "/admin/students", label: "Students", group: "other" },
  ];

  it("plain headings, daily first, every allowed href exactly once", () => {
    const groups = groupMenuItems(TEACHER_MENU, label);
    expect(groups.map((g) => g.key)).toEqual(["daily", "study", "other"]);
    expect(groups[0].items.map((i) => i.href)).toEqual([
      "/teacher", "/teacher/attendance", "/teacher/my-classes", "/teacher/diary", "/teacher/timetable",
      "/teacher/announcements", "/teacher/chat", "/teacher/lessons",
      "/teacher/live-classes", "/teacher/idcards/scan",
    ]);
    expect(groups[1].items.map((i) => i.href)).toEqual([
      "/teacher/exams", "/teacher/quizzes", "/teacher/syllabus", "/teacher/questionbank",
      "/teacher/tutor",
    ]);
    expect(groups[2].items.map((i) => i.href)).toEqual([
      "/admin/students", "/teacher/namaz", "/teacher/payslips",
    ]);
    const all = groups.flatMap((g) => g.items.map((i) => i.href));
    expect([...all].sort()).toEqual(TEACHER_MENU.map((i) => i.href).sort());
    // Children and badges ride along untouched.
    expect(groups[0].items[0].children).toEqual([{ href: "/teacher/my-leave", label: "My leave" }]);
    expect(groups[0].items.find((i) => i.href === "/teacher/chat")?.badge).toBe(2);
  });

  it("few-flag school: empty headings omitted, unknown section kept in Other", () => {
    const groups = groupMenuItems(
      [
        { href: "/teacher", label: "Home" },
        { href: "/teacher/diary", label: "Daily diary" },
        { href: "/teacher/future-thing", label: "Future" },
      ],
      label,
    );
    expect(groups.map((g) => g.key)).toEqual(["daily", "other"]);
    expect(groups[1].items.map((i) => i.href)).toEqual(["/teacher/future-thing"]);
    expect(groupForHref("/teacher")).toBe("daily");
    expect(groupForHref("/teacher/future-thing/x")).toBe("other");
    // Office/parent routes keep their own grouping.
    expect(groupForHref("/admin/diary")).toBe("academics");
    expect(groupForHref("/admin/students")).toBe("people");
    expect(groupForHref("/parent/diary")).toBe("academics");
  });

  it("search, breadcrumb and active group follow the plain headings", () => {
    const groups = groupMenuItems(TEACHER_MENU, label);
    expect(searchMenuItems(groups, "payslips")).toEqual([
      { href: "/teacher/payslips", label: "My payslips", groupLabel: "other" },
    ]);
    expect(searchMenuItems(groups, "attendance")).toEqual([
      { href: "/teacher/attendance", label: "Attendance", groupLabel: "daily" },
    ]);
    expect(breadcrumbsFor(groups, "/teacher/diary/42")).toEqual([
      { label: "daily" },
      { label: "Daily diary", href: "/teacher/diary" },
    ]);
    expect(breadcrumbsFor(groups, "/teacher/diary")).toEqual([]);
    expect(activeGroupKey(groups, "/teacher/exams/9/marks")).toBe("study");
    expect(activeGroupKey(groups, "/teacher/my-leave")).toBe("daily"); // child of Home
    expect(activeGroupKey(groups, "/admin/students/7")).toBe("other");
  });

  it("phone bottom bar: teacher daily jobs, Students stays in the drawer", () => {
    const groups = groupMenuItems(TEACHER_MENU, label);
    expect(bottomNavItems(groups, "Home").map((i) => i.href)).toEqual([
      "/teacher", "/teacher/attendance", "/teacher/diary", "/teacher/timetable",
    ]);
  });

  it("API teacher layout carries the AI tutor row behind the page's own gate", () => {
    const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
    const layout = read("app/(teacher)/layout.tsx");
    const gate = "aiTutorEnabled(school) && (canViewTutor(me.permissions) || canManageTutor(me.permissions))";
    // Same gate as the admin menu row; the tutor page itself 404s without
    // aiTutorEnabled and refuses without view/manage (staff.tsx).
    expect(layout).toContain(gate);
    expect(read("app/(admin)/layout.tsx")).toContain(gate);
    expect(layout).toContain('{ href: "/teacher/tutor", label: t("nav.tutor") }');
    // Built with the study items: after quizzes, before chat.
    const quizzes = layout.indexOf('href: "/teacher/quizzes"');
    const tutor = layout.indexOf('href: "/teacher/tutor"');
    const chat = layout.indexOf('href: "/teacher/chat"');
    expect(quizzes).toBeGreaterThan(-1);
    expect(tutor).toBeGreaterThan(quizzes);
    expect(chat).toBeGreaterThan(tutor);
    expect(groupForHref("/teacher/tutor")).toBe("study");
  });
});
