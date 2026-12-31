import { describe, expect, it, vi } from "vitest";

// flags.ts reads enabledModules from the server-only tenant module; the real logic is one line.
vi.mock("@/lib/tenant", () => ({
  enabledModules: (school: { modules: { module_key: string; enabled: boolean }[] }) =>
    school.modules.filter((m) => m.enabled).map((m) => m.module_key),
}));
import { getT } from "@/lib/i18n";
import { myProfileHref, staffProfileEnabled } from "@/lib/students/flags";
import { staffEditSchema, staffSchema } from "@/lib/students/schemas";
import { classTeacherLabel, isMaskedProfile } from "@/lib/students/staff-profile";
import type { ShellTenant } from "@/lib/tenant-map";

const t = getT();
const full = { cnic: "35202-1234567-1", phone: "0300 1234567", email: "nadia@example.com", user_id: "u1", username: "nadia" };

describe("isMaskedProfile", () => {
  it("full values for manage/self are not masked", () => expect(isMaskedProfile(full)).toBe(false));
  it("starred cnic, phone or email means view-only", () => {
    expect(isMaskedProfile({ ...full, cnic: "*****-*******-1" })).toBe(true);
    expect(isMaskedProfile({ ...full, phone: "**** ***4567" })).toBe(true);
    expect(isMaskedProfile({ ...full, email: "n***@example.com" })).toBe(true);
  });
  it("a linked login with a hidden username means view-only, even with no contact details", () => {
    expect(isMaskedProfile({ cnic: null, phone: null, email: null, user_id: "u1", username: null })).toBe(true);
    expect(isMaskedProfile({ cnic: null, phone: null, email: null, user_id: null, username: null })).toBe(false);
  });
});

describe("classTeacherLabel", () => {
  it("joins class and section", () => expect(classTeacherLabel({ class_name: "Grade 5", section_name: "A" })).toBe("Grade 5 · A"));
});

describe("staffProfileEnabled", () => {
  const school = (flags: string[], modules: string[]) =>
    ({ feature_flags: flags, modules: modules.map((module_key) => ({ module_key, enabled: true })) }) as unknown as ShellTenant;
  it("needs the flag and the students module", () => {
    expect(staffProfileEnabled(school(["staff_profile"], ["students"]))).toBe(true);
    expect(staffProfileEnabled(school([], ["students"]))).toBe(false);
    expect(staffProfileEnabled(school(["staff_profile"], []))).toBe(false);
  });
  it("myProfileHref is null exactly when the route 404s (no dead dropdown link)", () => {
    expect(myProfileHref(school(["staff_profile"], ["students"]), "/admin/my-profile")).toBe("/admin/my-profile");
    expect(myProfileHref(school(["staff_profile"], ["students"]), "/teacher/my-profile")).toBe("/teacher/my-profile");
    expect(myProfileHref(school([], ["students"]), "/admin/my-profile")).toBeNull();
    expect(myProfileHref(school(["staff_profile"], []), "/teacher/my-profile")).toBeNull();
    expect(myProfileHref(school([], []), "/admin/my-profile")).toBeNull();
  });
});

describe("staff email/address schema", () => {
  const base = { name: "Nadia Iqbal", designation: "", phone: "", cnic: "", joined_on: "", employee_no: "", branch_id: "b", user_id: "" };
  it("flag-off form (fields absent) still parses, as empty", () => {
    const parsed = staffSchema(t).safeParse(base);
    expect(parsed.success).toBe(true);
    if (parsed.success) expect([parsed.data.email, parsed.data.address]).toEqual(["", ""]);
  });
  it("accepts and trims email/address; rejects a bad email and over-long values", () => {
    expect(staffEditSchema(t).safeParse({ ...base, email: " nadia@example.com ", address: "House 1, Main Street" }).success).toBe(true);
    expect(staffEditSchema(t).safeParse({ ...base, email: "not-an-email" }).success).toBe(false);
    expect(staffEditSchema(t).safeParse({ ...base, email: "n***@example.com" }).success).toBe(false);
    expect(staffEditSchema(t).safeParse({ ...base, address: "x".repeat(501) }).success).toBe(false);
    expect(staffEditSchema(t).safeParse({ ...base, email: `${"x".repeat(250)}@example.com` }).success).toBe(false);
  });
});
