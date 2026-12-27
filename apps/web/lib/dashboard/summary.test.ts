import { describe, expect, it } from "vitest";
import {
  attendanceSegments,
  canSeeDashboard,
  collectionShare,
  hasVisibleBlock,
  percentOf,
  setupSteps,
  type DashboardAttendance,
  type DashboardFees,
  type DashboardSummary,
} from "./summary";

const attendance: DashboardAttendance = {
  date: "2026-12-27",
  enrolled: 1240,
  present: 1102,
  absent: 41,
  late: 18,
  leave: 9,
  half_day: 0,
  unmarked: 70,
  sections_total: 42,
  sections_marked: 39,
  sections_unmarked: 3,
};

const fees: DashboardFees = {
  period: "2026-12",
  billed_minor: 620_000_000,
  collected_minor: 451_250_000,
  collected_today_minor: 3_850_000,
  outstanding_minor: 198_400_000,
  overdue_minor: 64_200_000,
  defaulters_count: 137,
};

const summary = (over: Partial<DashboardSummary>): DashboardSummary => ({
  today: "2026-12-27",
  current_session: null,
  people: null,
  attendance_today: null,
  fees: null,
  ...over,
});

describe("canSeeDashboard", () => {
  it("needs at least one of the four view permissions", () => {
    expect(canSeeDashboard(["students.view"])).toBe(true);
    expect(canSeeDashboard(["staff.view", "fees.view"])).toBe(true);
    expect(canSeeDashboard(["attendance.view"])).toBe(true);
    expect(canSeeDashboard(["fees.manage", "academics.view"])).toBe(false);
    expect(canSeeDashboard([])).toBe(false);
  });
});

describe("percentOf", () => {
  it("uses enrolled as the denominator and rounds", () => {
    expect(percentOf(1102, 1240)).toBe(89);
    expect(percentOf(0, 1240)).toBe(0);
    expect(percentOf(1240, 1240)).toBe(100);
  });

  it("is null with no denominator, so an empty school shows no made-up percent", () => {
    expect(percentOf(0, 0)).toBeNull();
  });
});

describe("attendanceSegments", () => {
  it("keeps unmarked separate from absent and shares sum to the enrolled whole", () => {
    const segments = attendanceSegments(attendance);
    expect(segments.map((s) => s.key)).toEqual(["present", "late", "half_day", "leave", "absent", "unmarked"]);
    expect(segments.find((s) => s.key === "absent")?.count).toBe(41);
    expect(segments.find((s) => s.key === "unmarked")?.count).toBe(70);
    expect(segments.reduce((sum, s) => sum + s.share, 0)).toBeCloseTo(1);
  });

  it("gives zero shares when nobody is enrolled", () => {
    const empty = { ...attendance, enrolled: 0, present: 0, absent: 0, late: 0, leave: 0, unmarked: 0 };
    expect(attendanceSegments(empty).every((s) => s.share === 0)).toBe(true);
  });
});

describe("collectionShare", () => {
  it("is collected against this month over billed", () => {
    expect(collectionShare(fees)).toBeCloseTo(451_250_000 / 620_000_000);
    expect(percentOf(fees.collected_minor, fees.billed_minor)).toBe(73);
  });

  it("is null when nothing was billed and clamped to the bar", () => {
    expect(collectionShare({ ...fees, billed_minor: 0, collected_minor: 0 })).toBeNull();
    expect(collectionShare({ ...fees, collected_minor: fees.billed_minor * 2 })).toBe(1);
  });
});

describe("hasVisibleBlock", () => {
  it("is false when every block is hidden, including a people block with both fields null", () => {
    expect(hasVisibleBlock(summary({}))).toBe(false);
    expect(hasVisibleBlock(summary({ people: { students_active: null, staff_active: null } }))).toBe(false);
  });

  it("is true for any single visible block or people field, zeros included", () => {
    expect(hasVisibleBlock(summary({ people: { students_active: 0, staff_active: null } }))).toBe(true);
    expect(hasVisibleBlock(summary({ people: { students_active: null, staff_active: 86 } }))).toBe(true);
    expect(hasVisibleBlock(summary({ attendance_today: attendance }))).toBe(true);
    expect(hasVisibleBlock(summary({ fees }))).toBe(true);
  });
});

describe("setupSteps", () => {
  it("lists steps in setup order with done flags and links while setup is incomplete", () => {
    const steps = setupSteps({ classes: 1, sections: 0, subjects: 0, teachers: 2, students: 0 });
    expect(steps.map((x) => [x.key, x.done])).toEqual([
      ["class", true], ["section", false], ["subject", false], ["teacher", true], ["student", false],
    ]);
    expect(steps.find((x) => x.key === "teacher")?.href).toBe("/admin/staff");
    expect(steps.find((x) => x.key === "student")?.href).toBe("/admin/students");
    expect(steps.find((x) => x.key === "class")?.href).toBe("/admin/academics");
  });

  it("is empty once every known step is done, and leaves unknown steps out", () => {
    expect(setupSteps({ classes: 1, sections: 1, subjects: 1, teachers: 1, students: 1 })).toEqual([]);
    expect(setupSteps({ classes: null, sections: null, subjects: null, teachers: null, students: null })).toEqual([]);
    expect(setupSteps({ classes: null, sections: null, subjects: null, teachers: null, students: 0 }).map((x) => x.key)).toEqual(["student"]);
  });
});
