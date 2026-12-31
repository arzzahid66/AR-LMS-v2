import { describe, expect, it } from "vitest";
import { landingHref } from "./landing";

const roles = (...keys: string[]) => keys.map((key) => ({ key }));
const base = { dashboardEnabled: true, announcementsEnabled: true };

describe("signed-in landing", () => {
  it("sends each daily role straight to its work screen", () => {
    expect(landingHref({ ...base, roles: roles("parent"), permissions: [] })).toBe("/parent");
    expect(landingHref({ ...base, roles: roles("teacher"), permissions: ["attendance.view"] })).toBe("/teacher");
    expect(landingHref({ ...base, roles: roles("admin"), permissions: ["students.view"] })).toBe("/admin");
    expect(landingHref({ ...base, roles: roles("accountant"), permissions: ["fees.view"] })).toBe("/admin");
  });

  it("keeps office-capable teachers in the office area", () => {
    expect(
      landingHref({ ...base, roles: roles("teacher", "principal"), permissions: ["attendance.view", "students.view"] }),
    ).toBe("/admin");
    expect(
      landingHref({ dashboardEnabled: false, announcementsEnabled: true, roles: roles("teacher"), permissions: ["attendance.view", "academics.manage"] }),
    ).toBe("/admin/attendance");
  });

  it("falls through to the first useful area when the dashboard is off", () => {
    const off = { dashboardEnabled: false, announcementsEnabled: true };
    expect(landingHref({ ...off, roles: roles("accountant"), permissions: ["fees.view"] })).toBe("/admin/fees");
    expect(landingHref({ ...off, roles: roles("staff"), permissions: ["students.view"] })).toBe("/admin/students");
    expect(landingHref({ ...off, roles: roles("staff"), permissions: ["settings.manage"] })).toBe("/admin/settings");
    expect(landingHref({ ...off, roles: roles("staff"), permissions: [] })).toBe("/admin/my-announcements");
  });

  it("keeps a classroom teacher on /home when the teacher area is closed", () => {
    // Attendance module off strips attendance.view; students.view alone
    // must not land them in the office area (app-off alerts card is /home).
    expect(landingHref({ ...base, roles: roles("teacher"), permissions: ["students.view"] })).toBe("/home");
    expect(
      landingHref({ dashboardEnabled: false, announcementsEnabled: true, roles: roles("teacher"), permissions: ["students.view", "staff.view"] }),
    ).toBe("/home");
    // Office-capable teachers still fall through to office screens.
    expect(
      landingHref({ dashboardEnabled: false, announcementsEnabled: true, roles: roles("teacher", "accountant"), permissions: ["fees.view"] }),
    ).toBe("/admin/fees");
  });

  it("keeps /home only for a login with no work area yet", () => {
    expect(
      landingHref({ roles: roles("staff"), permissions: [], dashboardEnabled: false, announcementsEnabled: false }),
    ).toBe("/home");
  });
});
