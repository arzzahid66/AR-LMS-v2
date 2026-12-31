import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";

// flags.ts files read enabledModules from the server-only tenant module; the real logic is one line.
vi.mock("@/lib/tenant", () => ({
  enabledModules: (school: { modules: { module_key: string; enabled: boolean }[] }) =>
    school.modules.filter((m) => m.enabled).map((m) => m.module_key),
}));
import { flagRouteOpen } from "./flag-routes";
import type { ShellTenant } from "./tenant-map";

const ALL_MODULES = [
  "students", "attendance", "fees", "announcements", "diary", "timetable", "exams",
  "payroll", "idcards", "certificates", "syllabus", "chat", "namaz", "questionbank",
  "lms", "onlineexams", "aitutor", "website", "shop",
];
const ALL_FLAGS = [
  "parent_portal", "announcements", "leave_requests", "staff_leave",
  "student_certificates", "teacher_parent_chat", "daily_diary", "exams_results",
  "online_fees", "id_cards_qr", "lms_basics", "lms_live_classes", "teaching_assignments",
  "salaries_expenses", "staff_profile", "timetable", "namaz_tracker", "question_bank",
  "online_exams", "school_shop", "class_syllabus", "ai_tutor", "school_website",
];

const school = (modules: string[], flags: string[]) =>
  ({
    modules: ALL_MODULES.map((module_key) => ({ module_key, enabled: modules.includes(module_key) })),
    feature_flags: flags,
  }) as unknown as ShellTenant;

const allOn = school(ALL_MODULES, ALL_FLAGS);
const allOff = school([], []);

// Every page.tsx whose guard is `!isApiMode() || !<x>Enabled(...)` must be
// closed by the layout table when everything is off and open when
// everything is on. This is the drift guard: a new flag page that is not
// added to lib/flag-routes.ts fails here instead of shipping a soft-404.
function gatedRoutes(): string[] {
  const appDir = join(process.cwd(), "app");
  const routes: string[] = [];
  const walk = (dir: string, segments: string[]) => {
    for (const entry of readdirSync(dir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        // Route groups (admin)/(teacher)/(parent)/(platform) add no segment.
        walk(join(dir, entry.name), entry.name.startsWith("(") ? segments : [...segments, entry.name]);
      } else if (entry.name === "page.tsx") {
        const source = readFileSync(join(dir, entry.name), "utf8");
        if (/!isApiMode\(\) \|\| !\w+Enabled\(/.test(source)) {
          routes.push("/" + segments.map((s) => (s.startsWith("[") ? "dummy-id" : s)).join("/"));
        }
      }
    }
  };
  walk(appDir, []);
  return routes;
}

describe("flagRouteOpen", () => {
  it("covers every flag-gated page guard in the app tree", () => {
    const routes = gatedRoutes();
    expect(routes.length).toBeGreaterThan(90); // the scan itself must not silently find nothing
    for (const route of routes) {
      expect(flagRouteOpen(route, allOff), `${route} closed when off`).toBe(false);
      expect(flagRouteOpen(route, allOn), `${route} open when on`).toBe(true);
    }
  });

  it("never invents a 404 for ungated, unknown or look-alike routes", () => {
    for (const route of [
      "/admin", "/admin/students", "/admin/staff", "/admin/staff/new",
      "/admin/fees", "/admin/fees/collect", "/admin/attendance",
      "/admin/attendance/staff", "/admin/attendance/staff/report",
      "/admin/settings", "/admin/chatroom", "/admin/my-profilex",
      "/teacher", "/teacher/attendance", "/parent", "/parent/fees",
      "/parent/fees/dummy-id", "/parent/more", "/home", "/login",
      "/admin/no-such-page", "/teacher/no-such-page",
    ]) {
      expect(flagRouteOpen(route, allOff), route).toBe(true);
    }
    expect(flagRouteOpen(null, allOff)).toBe(true);
    expect(flagRouteOpen(undefined, allOff)).toBe(true);
  });

  it("gates a staff record page but not the list or register form", () => {
    expect(flagRouteOpen("/admin/staff/dummy-id", allOff)).toBe(false);
    expect(flagRouteOpen("/admin/staff/dummy-id", allOn)).toBe(true);
    expect(flagRouteOpen("/admin/staff", allOff)).toBe(true);
    expect(flagRouteOpen("/admin/staff/new", allOff)).toBe(true);
  });

  it("uses the parent predicate (portal flag) on parent routes only", () => {
    const noPortal = school(ALL_MODULES, ALL_FLAGS.filter((f) => f !== "parent_portal"));
    expect(flagRouteOpen("/parent/chat", noPortal)).toBe(false);
    expect(flagRouteOpen("/parent/namaz", noPortal)).toBe(false);
    expect(flagRouteOpen("/parent/tutor", noPortal)).toBe(false);
    expect(flagRouteOpen("/admin/chat", noPortal)).toBe(true);
    expect(flagRouteOpen("/teacher/chat", noPortal)).toBe(true);
    expect(flagRouteOpen("/parent/chat", allOn)).toBe(true);
  });

  it("matches on segment boundaries, children included, trailing slash ignored", () => {
    expect(flagRouteOpen("/admin/chat/", allOff)).toBe(false);
    expect(flagRouteOpen("/admin/chat/dummy-id", allOff)).toBe(false);
    expect(flagRouteOpen("/admin/attendance/staff/leave", allOff)).toBe(false);
    // Staff leave on, student leave off: the nested route follows its own guard.
    const staffLeaveOnly = school(["attendance"], ["staff_leave"]);
    expect(flagRouteOpen("/admin/attendance/staff/leave", staffLeaveOnly)).toBe(true);
    expect(flagRouteOpen("/admin/attendance/leave", staffLeaveOnly)).toBe(false);
  });
});
