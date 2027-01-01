import { describe, expect, it } from "vitest";
import { dashboardTasks, type DashboardTaskAccess } from "./tasks";

const none: DashboardTaskAccess = {
  attendance: false,
  collectFees: false,
  addStudent: false,
  sendNotice: false,
  diaryHref: null,
  leave: false,
};

describe("dashboard daily tasks", () => {
  it("offers every daily job in office order when all doors open (Fatima admin)", () => {
    const tasks = dashboardTasks({ attendance: true, collectFees: true, addStudent: true, sendNotice: true, diaryHref: "/admin/diary", leave: true });
    expect(tasks.map((t) => t.key)).toEqual(["attendance", "collectFees", "addStudent", "sendNotice", "writeDiary", "leave"]);
    expect(tasks.map((t) => t.href)).toEqual([
      "/admin/attendance",
      "/admin/fees/collect",
      "/admin/students/new",
      "/admin/announcements/new",
      "/admin/diary",
      "/admin/attendance/leave",
    ]);
  });

  it("never offers a door this login cannot open (accountant, flags off)", () => {
    expect(dashboardTasks(none)).toEqual([]);
    expect(dashboardTasks({ ...none, collectFees: true }).map((t) => t.key)).toEqual(["collectFees"]);
    // A teacher-style diary door is kept as given, never widened to the office list.
    expect(dashboardTasks({ ...none, diaryHref: "/admin/my-diary" })).toEqual([{ key: "writeDiary", href: "/admin/my-diary" }]);
  });
});
