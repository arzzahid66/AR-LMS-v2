import { describe, expect, it } from "vitest";
import type { ShellTenant } from "@/lib/tenant-map";
import { staffAlertsEnabled } from "./alerts";

const school = (modules: string[], flags: string[]) =>
  ({ modules: modules.map((module_key) => ({ module_key, enabled: true })), feature_flags: flags }) as unknown as ShellTenant;

describe("staffAlertsEnabled", () => {
  it("opens with the live-classes pair alone", () => {
    expect(staffAlertsEnabled(school(["lms"], ["lms_live_classes"]))).toBe(true);
  });
  it("opens with the attendance-alerts pair alone", () => {
    expect(staffAlertsEnabled(school(["attendance"], ["attendance_alerts"]))).toBe(true);
  });
  it("opens with the teacher-chat pair alone", () => {
    expect(staffAlertsEnabled(school(["chat"], ["teacher_parent_chat"]))).toBe(true);
  });
  it("a flag without its module does not open it", () => {
    expect(staffAlertsEnabled(school([], ["lms_live_classes", "attendance_alerts", "teacher_parent_chat"]))).toBe(false);
    expect(staffAlertsEnabled(school(["attendance"], ["lms_live_classes"]))).toBe(false);
  });
  it("a module without its flag does not open it", () => {
    expect(staffAlertsEnabled(school(["lms", "attendance", "chat"], []))).toBe(false);
  });
});
