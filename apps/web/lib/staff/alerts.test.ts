import { describe, expect, it } from "vitest";
import type { ShellTenant } from "@/lib/tenant-map";
import { staffAlertsCard, staffAlertsEnabled } from "./alerts";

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

describe("staffAlertsCard", () => {
  const base = { enabled: true, phones: 0, sendingConfigured: true };
  it("usual homes: turn-on while enabled, hidden when off with no phone", () => {
    expect(staffAlertsCard(base)).toBe("turn-on");
    expect(staffAlertsCard({ ...base, phones: 1 })).toBe("turn-on");
    expect(staffAlertsCard({ ...base, enabled: false })).toBe("hidden");
  });
  it("usual homes: turn-off-only when switched off or unsendable with a phone registered", () => {
    expect(staffAlertsCard({ ...base, enabled: false, phones: 1 })).toBe("turn-off-only");
    expect(staffAlertsCard({ ...base, phones: 1, sendingConfigured: false })).toBe("turn-off-only");
    // Enabled but the server cannot send yet and no phone: still the turn-on card (it explains).
    expect(staffAlertsCard({ ...base, sendingConfigured: false })).toBe("turn-on");
  });
  it("app-off home: turn-off-only whenever a phone is registered, even while still enabled", () => {
    expect(staffAlertsCard({ ...base, phones: 1, appOff: true })).toBe("turn-off-only");
    expect(staffAlertsCard({ ...base, enabled: false, phones: 1, appOff: true })).toBe("turn-off-only");
    expect(staffAlertsCard({ ...base, phones: 2, sendingConfigured: false, appOff: true })).toBe("turn-off-only");
  });
  it("app-off home: nothing when no phone is registered", () => {
    expect(staffAlertsCard({ ...base, appOff: true })).toBe("hidden");
    expect(staffAlertsCard({ ...base, enabled: false, appOff: true })).toBe("hidden");
  });
});
