import { describe, expect, it } from "vitest";
import type { ShellTenant } from "@/lib/tenant-map";
import { alertsEnabled, attendanceAlertsEnabled } from "./alerts";

const school = (modules: string[], flags: string[]) =>
  ({ modules: modules.map((module_key) => ({ module_key, enabled: true })), feature_flags: flags }) as unknown as ShellTenant;

describe("alertsEnabled", () => {
  it("opens with each push pair alone, portal on", () => {
    expect(alertsEnabled(school(["attendance"], ["parent_portal", "attendance_alerts"]))).toBe(true);
    expect(alertsEnabled(school(["lms"], ["parent_portal", "lms_live_classes"]))).toBe(true);
    expect(alertsEnabled(school(["chat"], ["parent_portal", "teacher_parent_chat"]))).toBe(true);
  });
  it("a pair without the parent portal does not open it", () => {
    expect(alertsEnabled(school(["chat"], ["teacher_parent_chat"]))).toBe(false);
    expect(alertsEnabled(school(["lms"], ["lms_live_classes"]))).toBe(false);
  });
  it("the portal alone does not open it", () => {
    expect(alertsEnabled(school([], ["parent_portal"]))).toBe(false);
  });
  it("a flag without its module does not open it", () => {
    expect(alertsEnabled(school([], ["parent_portal", "attendance_alerts", "lms_live_classes", "teacher_parent_chat"]))).toBe(false);
    expect(alertsEnabled(school(["chat"], ["parent_portal", "lms_live_classes"]))).toBe(false);
  });
  it("a module without its flag does not open it", () => {
    expect(alertsEnabled(school(["attendance", "lms", "chat"], ["parent_portal"]))).toBe(false);
  });
});

describe("attendanceAlertsEnabled", () => {
  it("only the attendance pair opens it", () => {
    expect(attendanceAlertsEnabled(school(["attendance"], ["parent_portal", "attendance_alerts"]))).toBe(true);
    expect(attendanceAlertsEnabled(school(["lms"], ["parent_portal", "lms_live_classes"]))).toBe(false);
    expect(attendanceAlertsEnabled(school(["chat"], ["parent_portal", "teacher_parent_chat"]))).toBe(false);
  });
});
