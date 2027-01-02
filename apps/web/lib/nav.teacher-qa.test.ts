import { describe, expect, it } from "vitest";
import { en } from "@/messages/en";
import { roman } from "@/messages/roman";
import { ur } from "@/messages/ur";
import type { ModuleKey } from "@/mocks/tenants";
import {
  activeGroupKey,
  bottomNavItems,
  breadcrumbsFor,
  groupMenuItems,
  navFor,
  searchMenuItems,
  type NavGroupKey,
  type ShellMenuItem,
} from "./nav";

/**
 * QA probe (teacher-more-easy, 4ed6527): independent of the slice's own
 * tests. Exhaustive subsets of the API teacher menu and of the mock flag
 * set, golden office/parent/platform grouping, bottom-bar picks, i18n.
 */

const label = (key: NavGroupKey) => key;

// API-mode teacher menu (app/(teacher)/layout.tsx build order), every
// module/flag/permission on. Students carries the layout's "other" tag.
const API_TEACHER_MENU: ShellMenuItem[] = [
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
  { href: "/teacher/chat", label: "Messages", badge: 3 },
  { href: "/teacher/namaz", label: "Namaz tracker" },
  { href: "/admin/students", label: "Students", group: "other" },
];

const EXPECTED_GROUP: Record<string, NavGroupKey> = {
  "/teacher": "daily",
  "/teacher/attendance": "daily",
  "/teacher/my-classes": "daily",
  "/teacher/announcements": "daily",
  "/teacher/diary": "daily",
  "/teacher/timetable": "daily",
  "/teacher/lessons": "daily",
  "/teacher/live-classes": "daily",
  "/teacher/idcards/scan": "daily",
  "/teacher/chat": "daily",
  "/teacher/exams": "study",
  "/teacher/quizzes": "study",
  "/teacher/syllabus": "study",
  "/teacher/questionbank": "study",
  "/teacher/tutor": "study",
  "/teacher/payslips": "other",
  "/teacher/namaz": "other",
  "/admin/students": "other",
};

const ALL_MODULES: ModuleKey[] = [
  "students", "attendance", "fees", "announcements", "diary", "timetable",
  "exams", "payroll", "idcards", "certificates", "syllabus", "chat",
  "namaz", "questionbank", "lms", "onlineexams", "aitutor", "website", "shop",
];
const ALL_FLAGS = [
  "online_fees", "announcements", "daily_diary", "timetable", "exams_results",
  "salaries_expenses", "id_cards_qr", "student_certificates", "class_syllabus",
  "question_bank", "lms_basics", "lms_live_classes", "online_exams", "ai_tutor",
  "school_website", "school_shop", "teacher_parent_chat", "namaz_tracker",
];

function grouped(role: Parameters<typeof navFor>[0], modules = ALL_MODULES, flags: readonly string[] = ALL_FLAGS) {
  const items = navFor(role, modules, true, flags).map((i) => ({
    href: i.href,
    label: i.href,
    group: i.group,
  }));
  return groupMenuItems(items, label);
}
const shape = (groups: ReturnType<typeof groupMenuItems>) =>
  groups.map((g) => [g.key, g.items.map((i) => i.href)] as const);

describe("QA probe: teacher grouping is a pure partition", () => {
  it("every subset of the full API teacher menu: each href once, right heading, no empty heading", () => {
    const order: NavGroupKey[] = ["daily", "study", "other"];
    for (let mask = 0; mask < 1 << API_TEACHER_MENU.length; mask++) {
      const input = API_TEACHER_MENU.filter((_, i) => mask & (1 << i));
      const inputOrder = input.map((i) => i.href);
      const groups = groupMenuItems(input, label);
      const flat = groups.flatMap((g) => g.items);
      const fail = (why: string) => {
        throw new Error(`mask ${mask} (${inputOrder.join(",")}): ${why}`);
      };
      if (flat.length !== input.length) fail("row count changed");
      if ([...flat.map((i) => i.href)].sort().join() !== [...inputOrder].sort().join()) fail("href multiset changed");
      if (input.map((i) => i.href).join() !== inputOrder.join()) fail("input array mutated");
      let last = -1;
      for (const group of groups) {
        if (group.items.length === 0) fail(`empty heading ${group.key}`);
        const rank = order.indexOf(group.key);
        if (rank <= last) fail(`heading order ${groups.map((g) => g.key)}`);
        last = rank;
        for (const item of group.items) {
          if (EXPECTED_GROUP[item.href] !== group.key) fail(`${item.href} under ${group.key}`);
          if (!input.includes(item)) fail(`${item.href} is not the same item object (children/badge lost)`);
        }
      }
    }
  }, 30_000);

  it("every mock flag combination: teacher hrefs exactly once under daily/study/other only", () => {
    for (let mask = 0; mask < 1 << ALL_FLAGS.length; mask++) {
      const flags = ALL_FLAGS.filter((_, i) => mask & (1 << i));
      const menu = navFor("teacher", ALL_MODULES, false, flags);
      const groups = groupMenuItems(
        menu.map((i) => ({ href: i.href, label: i.href, group: i.group })),
        label,
      );
      const flat = groups.flatMap((g) => g.items.map((i) => i.href));
      if ([...flat].sort().join() !== menu.map((i) => i.href).sort().join()) {
        throw new Error(`flags ${flags.join(",")}: hrefs changed`);
      }
      for (const group of groups) {
        if (!["daily", "study", "other"].includes(group.key)) {
          throw new Error(`flags ${flags.join(",")}: teacher heading ${group.key}`);
        }
        for (const item of group.items) {
          if (EXPECTED_GROUP[item.href] !== group.key) {
            throw new Error(`flags ${flags.join(",")}: ${item.href} under ${group.key}`);
          }
        }
      }
    }
  }, 30_000);

  it("unknown, query and disabled teacher rows are kept, in menu order after known rows", () => {
    const groups = groupMenuItems(
      [
        { href: "/teacher/zz-future", label: "Future Z" },
        { href: "/teacher/payslips", label: "My payslips" },
        { href: "/teacher/aa-future?tab=1", label: "Future A" },
        { href: "/teacher/diary?day=today", label: "Diary" },
        { href: "/teacher", label: "Home" },
        { href: "/teacher/chat", label: "Messages", disabled: true },
      ],
      label,
    );
    expect(shape(groups)).toEqual([
      ["daily", ["/teacher", "/teacher/diary?day=today", "/teacher/chat"]],
      ["other", ["/teacher/payslips", "/teacher/zz-future", "/teacher/aa-future?tab=1"]],
    ]);
    // Disabled rows never reach the bottom bar or search.
    expect(bottomNavItems(groups, "Home").map((i) => i.href)).not.toContain("/teacher/chat");
    expect(searchMenuItems(groups, "Messages")).toEqual([]);
    expect(activeGroupKey(groups, "/teacher/zz-future/deep")).toBe("other");
    expect(breadcrumbsFor(groups, "/teacher/payslips/9")).toEqual([
      { label: "other" },
      { label: "My payslips", href: "/teacher/payslips" },
    ]);
  });
});

describe("QA probe: office / parent / platform grouping unchanged (golden, all modules+flags)", () => {
  it("admin", () => {
    expect(shape(grouped("admin"))).toEqual([
      ["overview", ["/admin"]],
      ["people", ["/admin/students", "/admin/idcards"]],
      ["attendance", ["/admin/attendance"]],
      ["fees", ["/admin/fees", "/admin/fees/online", "/admin/payroll"]],
      ["communication", ["/admin/announcements", "/admin/chat"]],
      ["academics", ["/admin/diary", "/admin/timetable"]],
      ["exams", ["/admin/exams"]],
      ["more", [
        "/admin/certificates", "/admin/syllabus", "/admin/questionbank", "/admin/lessons",
        "/admin/live-classes", "/admin/quizzes", "/admin/tutor", "/admin/website", "/admin/shop", "/admin/namaz",
      ]],
      ["settings", ["/admin/settings"]],
    ]);
  });

  it("accountant, parent, super admin never see teacher headings", () => {
    expect(shape(grouped("accountant"))).toEqual([
      ["overview", ["/admin"]],
      ["people", ["/admin/students"]],
      ["fees", ["/admin/fees", "/admin/fees/online", "/admin/payroll", "/admin/shop"]],
    ]);
    expect(shape(grouped("parent"))).toEqual([
      ["overview", ["/parent"]],
      ["attendance", ["/parent/attendance", "/parent/namaz"]],
      ["fees", ["/parent/fees", "/parent/fees/online"]],
      ["communication", ["/parent/announcements", "/parent/chat"]],
      ["academics", ["/parent/diary", "/parent/timetable", "/parent/syllabus", "/parent/lessons", "/parent/live-classes", "/parent/tutor"]],
      ["exams", ["/parent/exams", "/parent/certificates", "/parent/quizzes"]],
    ]);
    expect(shape(grouped("super_admin"))).toEqual([
      ["overview", ["/platform"]],
      ["schools", ["/platform/schools"]],
      ["plans", ["/platform/plans"]],
      ["modules", ["/platform/feature-flags"]],
      ["audit", ["/platform/audit"]],
    ]);
  });

  it("mock teacher (attendance row in both menus; tutor in both)", () => {
    expect(shape(grouped("teacher"))).toEqual([
      ["daily", [
        "/teacher", "/teacher/attendance", "/teacher/diary", "/teacher/timetable",
        "/teacher/announcements", "/teacher/chat", "/teacher/lessons",
        "/teacher/live-classes", "/teacher/idcards/scan",
      ]],
      ["study", ["/teacher/exams", "/teacher/quizzes", "/teacher/syllabus", "/teacher/questionbank", "/teacher/tutor"]],
      ["other", ["/teacher/namaz", "/teacher/payslips"]],
    ]);
  });
});

describe("QA probe: phone bottom bar", () => {
  it("teacher API and mock menus: Home / Attendance / Diary / Timetable", () => {
    expect(bottomNavItems(groupMenuItems(API_TEACHER_MENU, label), "Home").map((i) => i.href)).toEqual([
      "/teacher", "/teacher/attendance", "/teacher/diary", "/teacher/timetable",
    ]);
    expect(bottomNavItems(grouped("teacher"), "Home").map((i) => i.href)).toEqual([
      "/teacher", "/teacher/attendance", "/teacher/diary", "/teacher/timetable",
    ]);
  });

  it("office/platform picks unchanged; Students only fills a teacher bar with no daily rows left", () => {
    expect(bottomNavItems(grouped("admin"), "Home").map((i) => i.href)).toEqual([
      "/admin", "/admin/students", "/admin/attendance", "/admin/fees",
    ]);
    expect(bottomNavItems(grouped("super_admin"), "Home").map((i) => i.href)).toEqual([
      "/platform", "/platform/schools", "/platform/feature-flags", "/platform/plans",
    ]);
    const sparse = groupMenuItems(
      [
        { href: "/teacher", label: "Home" },
        { href: "/teacher/diary", label: "Diary" },
        { href: "/admin/students", label: "Students", group: "other" as const },
      ],
      label,
    );
    expect(bottomNavItems(sparse, "Home").map((i) => i.href)).toEqual([
      "/teacher", "/teacher/diary", "/admin/students",
    ]);
  });

  it("every subset: picks are allowed, unique, at most 4, Home first", () => {
    for (let mask = 0; mask < 1 << API_TEACHER_MENU.length; mask++) {
      const input = API_TEACHER_MENU.filter((_, i) => mask & (1 << i));
      const picks = bottomNavItems(groupMenuItems(input, label), "Home");
      const hrefs = picks.map((i) => i.href);
      if (picks.length > 4 || new Set(hrefs).size !== hrefs.length) throw new Error(`mask ${mask}: ${hrefs}`);
      for (const href of hrefs) {
        if (!input.some((i) => i.href === href)) throw new Error(`mask ${mask}: unallowed pick ${href}`);
      }
      if (input.some((i) => i.href === "/teacher") && hrefs[0] !== "/teacher") {
        throw new Error(`mask ${mask}: Home not first (${hrefs})`);
      }
      // With Home (always present in both real teacher menus) plus the three
      // daily thumb rows, Students never takes a tab.
      const daily = ["/teacher", "/teacher/my-classes", "/teacher/diary", "/teacher/timetable"];
      if (daily.every((h) => input.some((i) => i.href === h)) && hrefs.includes("/admin/students")) {
        throw new Error(`mask ${mask}: Students took a bottom tab (${hrefs})`);
      }
    }
  }, 30_000);
});

describe("QA probe: heading i18n matches parent More wording in all locales", () => {
  it("en / roman / ur", () => {
    for (const [navKey, moreKey] of [
      ["nav.group.daily", "pp.more.group.daily"],
      ["nav.group.study", "pp.more.group.study"],
      ["nav.group.other", "pp.more.group.other"],
    ] as const) {
      expect(en[navKey]).toBe(en[moreKey]);
      expect(roman[navKey]).toBe(roman[moreKey]);
      expect(ur[navKey]).toBe(ur[moreKey]);
      expect(roman[navKey]).not.toBe(en[navKey]);
      expect(ur[navKey]).not.toBe(en[navKey]);
    }
  });
});
