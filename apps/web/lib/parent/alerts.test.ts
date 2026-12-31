import { describe, expect, it } from "vitest";
import type { ShellTenant } from "@/lib/tenant-map";
import { alertsEnabled, attendanceAlertsEnabled, parentAlertsCard, parentAlertsHintVisible } from "./alerts";

const school = (modules: string[], flags: string[]) =>
  ({ modules: modules.map((module_key) => ({ module_key, enabled: true })), feature_flags: flags }) as unknown as ShellTenant;

describe("alertsEnabled", () => {
  it("opens with each push pair alone, portal on", () => {
    expect(alertsEnabled(school(["attendance"], ["parent_portal", "attendance_alerts"]))).toBe(true);
    expect(alertsEnabled(school(["lms"], ["parent_portal", "lms_live_classes"]))).toBe(true);
    expect(alertsEnabled(school(["chat"], ["parent_portal", "teacher_parent_chat"]))).toBe(true);
    expect(alertsEnabled(school(["announcements"], ["parent_portal", "announcements"]))).toBe(true);
    expect(alertsEnabled(school(["diary"], ["parent_portal", "daily_diary"]))).toBe(true);
    expect(alertsEnabled(school(["exams"], ["parent_portal", "exams_results"]))).toBe(true);
    expect(alertsEnabled(school(["attendance"], ["parent_portal", "leave_requests"]))).toBe(true);
    // Fees-only school: the fees module + the portal itself is the pair
    // (no fees-specific parent flag; online_fees must not gate challans).
    expect(alertsEnabled(school(["fees"], ["parent_portal"]))).toBe(true);
  });
  it("a pair without the parent portal does not open it", () => {
    expect(alertsEnabled(school(["chat"], ["teacher_parent_chat"]))).toBe(false);
    expect(alertsEnabled(school(["lms"], ["lms_live_classes"]))).toBe(false);
    expect(alertsEnabled(school(["announcements"], ["announcements"]))).toBe(false);
    expect(alertsEnabled(school(["diary"], ["daily_diary"]))).toBe(false);
    expect(alertsEnabled(school(["exams"], ["exams_results"]))).toBe(false);
    expect(alertsEnabled(school(["attendance"], ["leave_requests"]))).toBe(false);
    expect(alertsEnabled(school(["fees"], []))).toBe(false);
    expect(alertsEnabled(school(["fees"], ["online_fees"]))).toBe(false);
  });
  it("the portal alone does not open it", () => {
    expect(alertsEnabled(school([], ["parent_portal"]))).toBe(false);
  });
  it("a flag without its module does not open it", () => {
    expect(alertsEnabled(school([], ["parent_portal", "attendance_alerts", "lms_live_classes", "teacher_parent_chat", "announcements", "daily_diary", "exams_results", "leave_requests"]))).toBe(false);
    expect(alertsEnabled(school(["chat"], ["parent_portal", "lms_live_classes"]))).toBe(false);
  });
  it("a module without its flag does not open it", () => {
    expect(alertsEnabled(school(["attendance", "lms", "chat", "announcements", "diary", "exams"], ["parent_portal"]))).toBe(false);
    // The portal flag without the fees module does not open it either.
    expect(alertsEnabled(school(["students"], ["parent_portal"]))).toBe(false);
  });
});

describe("attendanceAlertsEnabled", () => {
  it("only the attendance pair opens it", () => {
    expect(attendanceAlertsEnabled(school(["attendance"], ["parent_portal", "attendance_alerts"]))).toBe(true);
    expect(attendanceAlertsEnabled(school(["lms"], ["parent_portal", "lms_live_classes"]))).toBe(false);
    expect(attendanceAlertsEnabled(school(["chat"], ["parent_portal", "teacher_parent_chat"]))).toBe(false);
    expect(attendanceAlertsEnabled(school(["announcements"], ["parent_portal", "announcements"]))).toBe(false);
    expect(attendanceAlertsEnabled(school(["diary"], ["parent_portal", "daily_diary"]))).toBe(false);
    expect(attendanceAlertsEnabled(school(["exams"], ["parent_portal", "exams_results"]))).toBe(false);
    // Leave decisions ring, but the present-mute stays attendance-alerts-only.
    expect(attendanceAlertsEnabled(school(["attendance"], ["parent_portal", "leave_requests"]))).toBe(false);
    expect(attendanceAlertsEnabled(school(["fees"], ["parent_portal"]))).toBe(false);
  });
});

describe("parentAlertsCard", () => {
  const base = { enabled: true, phones: 0, sendingConfigured: true };
  it("More/Home keep their existing shapes", () => {
    expect(parentAlertsCard(base)).toBe("turn-on");
    expect(parentAlertsCard({ ...base, home: true })).toBe("turn-on");
    expect(parentAlertsCard({ ...base, enabled: false, phones: 1 })).toBe("turn-off-only");
    expect(parentAlertsCard({ ...base, enabled: false })).toBe("hidden");
    expect(parentAlertsCard({ ...base, enabled: false, phones: 1, home: true })).toBe("hidden");
    expect(parentAlertsCard({ ...base, sendingConfigured: false, phones: 1 })).toBe("turn-off-only");
    expect(parentAlertsCard({ ...base, sendingConfigured: false })).toBe("turn-on");
  });
  it("app-off screen: turn-off-only whenever a phone is registered, else nothing", () => {
    // Portal off: status enabled is false.
    expect(parentAlertsCard({ ...base, enabled: false, phones: 1, appOff: true })).toBe("turn-off-only");
    // Students module off: portal + pair still on, so enabled stays true —
    // still no Turn on offer on the app-off screen.
    expect(parentAlertsCard({ ...base, phones: 1, appOff: true })).toBe("turn-off-only");
    expect(parentAlertsCard({ ...base, phones: 2, sendingConfigured: false, appOff: true })).toBe("turn-off-only");
    expect(parentAlertsCard({ ...base, appOff: true })).toBe("hidden");
    expect(parentAlertsCard({ ...base, enabled: false, appOff: true })).toBe("hidden");
  });
});

describe("parentAlertsHintVisible", () => {
  const base = { enabled: true, phones: 0, sendingConfigured: true };
  it("shows only while enabled, sending configured and no phone registered", () => {
    expect(parentAlertsHintVisible(base)).toBe(true);
    expect(parentAlertsHintVisible({ ...base, phones: 1 })).toBe(false);
    expect(parentAlertsHintVisible({ ...base, phones: 2 })).toBe(false);
    expect(parentAlertsHintVisible({ ...base, enabled: false })).toBe(false);
    expect(parentAlertsHintVisible({ ...base, sendingConfigured: false })).toBe(false);
    expect(parentAlertsHintVisible({ enabled: false, phones: 1, sendingConfigured: false })).toBe(false);
  });
});
