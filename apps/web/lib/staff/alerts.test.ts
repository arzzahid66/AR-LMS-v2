import { describe, expect, it } from "vitest";
import type { ShellTenant } from "@/lib/tenant-map";
import { staffAlertsCard, staffAlertsEnabled, staffAlertsHome, staffAlertsHref } from "./alerts";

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
  it("opens with the school-website pair alone (office inquiry pushes)", () => {
    expect(staffAlertsEnabled(school(["website"], ["school_website"]))).toBe(true);
  });
  it("opens with the announcements pair alone", () => {
    expect(staffAlertsEnabled(school(["announcements"], ["announcements"]))).toBe(true);
  });
  it("opens with the leave-requests pair alone (new requests ring deciders)", () => {
    expect(staffAlertsEnabled(school(["attendance"], ["leave_requests"]))).toBe(true);
  });
  it("the diary pair alone does not open it (diary push rings parents only)", () => {
    expect(staffAlertsEnabled(school(["diary"], ["daily_diary"]))).toBe(false);
  });
  it("the exams pair alone does not open it (exam result push rings parents only)", () => {
    expect(staffAlertsEnabled(school(["exams"], ["exams_results"]))).toBe(false);
  });
  it("the fees pair alone does not open it (fee challan push rings parents only)", () => {
    expect(staffAlertsEnabled(school(["fees"], ["parent_portal"]))).toBe(false);
  });
  it("a flag without its module does not open it", () => {
    expect(staffAlertsEnabled(school([], ["lms_live_classes", "attendance_alerts", "teacher_parent_chat", "school_website", "announcements", "leave_requests"]))).toBe(false);
    expect(staffAlertsEnabled(school(["attendance"], ["lms_live_classes"]))).toBe(false);
  });
  it("a module without its flag does not open it", () => {
    expect(staffAlertsEnabled(school(["lms", "attendance", "chat", "website", "announcements"], []))).toBe(false);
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

describe("staffAlertsHome", () => {
  it("profile off: full card on /home whatever attendance.view says", () => {
    expect(staffAlertsHome({ profileEnabled: false, attendanceView: true })).toBe("full");
    expect(staffAlertsHome({ profileEnabled: false, attendanceView: false })).toBe("full");
  });
  it("profile on: app-off turn-off only when the teacher area is closed, else no duplicate", () => {
    expect(staffAlertsHome({ profileEnabled: true, attendanceView: false })).toBe("app-off");
    expect(staffAlertsHome({ profileEnabled: true, attendanceView: true })).toBe("none");
  });
  it("full home card follows the usual status rules (turn-on / turn-off-only / hidden)", () => {
    const base = { enabled: true, phones: 0, sendingConfigured: true };
    expect(staffAlertsCard(base)).toBe("turn-on");
    expect(staffAlertsCard({ ...base, enabled: false, phones: 1 })).toBe("turn-off-only");
    expect(staffAlertsCard({ ...base, enabled: false })).toBe("hidden");
  });
});

describe("staffAlertsHref", () => {
  it("profile on: the area's My profile card, as before", () => {
    expect(staffAlertsHref("/teacher/chat", true)).toBe("/teacher/my-profile#phone-alerts");
    expect(staffAlertsHref("/teacher/live-classes", true)).toBe("/teacher/my-profile#phone-alerts");
    expect(staffAlertsHref("/admin/website", true)).toBe("/admin/my-profile#phone-alerts");
    expect(staffAlertsHref("/admin", true)).toBe("/admin/my-profile#phone-alerts");
    expect(staffAlertsHref("/admin/my-announcements", true)).toBe("/admin/my-profile#phone-alerts");
    expect(staffAlertsHref("/teacher/announcements", true)).toBe("/teacher/my-profile#phone-alerts");
    expect(staffAlertsHref("/admin/attendance", true)).toBe("/admin/my-profile#phone-alerts");
    expect(staffAlertsHref("/teacher", true)).toBe("/teacher/my-profile#phone-alerts");
  });
  it("profile off: /home card from every area, never a 404 profile", () => {
    expect(staffAlertsHref("/teacher/chat", false)).toBe("/home?alerts=1#phone-alerts");
    expect(staffAlertsHref("/teacher/live-classes", false)).toBe("/home?alerts=1#phone-alerts");
    expect(staffAlertsHref("/admin/website", false)).toBe("/home?alerts=1#phone-alerts");
    expect(staffAlertsHref("/admin", false)).toBe("/home?alerts=1#phone-alerts");
    expect(staffAlertsHref("/admin/my-announcements", false)).toBe("/home?alerts=1#phone-alerts");
    expect(staffAlertsHref("/teacher/announcements", false)).toBe("/home?alerts=1#phone-alerts");
    expect(staffAlertsHref("/admin/attendance", false)).toBe("/home?alerts=1#phone-alerts");
    expect(staffAlertsHref("/teacher", false)).toBe("/home?alerts=1#phone-alerts");
  });
});
