import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Server actions pull in server-only modules; the render only needs their identity.
vi.mock("@/lib/students/actions", () => ({
  createClass: async () => ({}),
  createSection: async () => ({}),
  createStaff: async () => ({}),
  createStudent: async () => ({}),
  createSubject: async () => ({}),
  enrollStudent: async () => ({}),
  setClassSubjects: async () => ({}),
  setClassTeacher: async () => ({}),
  updateStaffShift: async () => ({}),
  updateStudent: async () => ({}),
}));
import { ClassTeacherForm } from "./forms";

const teachers = [{ id: "t1", name: "Nadia Iqbal" }];

describe("ClassTeacherForm (assign-teacher UX)", () => {
  it("unassigned: visible 'No teacher assigned' chip + clear Assign button, picker closed", () => {
    const html = renderToString(
      createElement(ClassTeacherForm, { sectionId: "s1", sectionLabel: "Grade 5 - A", teachers, current: null, currentName: null }),
    ).replaceAll("<!-- -->", "");
    expect(html).toContain("No teacher assigned");
    expect(html).toContain("Assign class teacher");
    expect(html).toContain("Assign class teacher: Grade 5 - A");
    expect(html).not.toContain("<select");
  });

  it("assigned: chip names the teacher + Change button", () => {
    const html = renderToString(
      createElement(ClassTeacherForm, { sectionId: "s1", sectionLabel: "Grade 5 - A", teachers, current: "t1", currentName: "Nadia Iqbal" }),
    ).replaceAll("<!-- -->", "");
    expect(html).toContain("Class teacher: Nadia Iqbal");
    expect(html).toContain("Change class teacher");
    expect(html).not.toContain("No teacher assigned");
  });

  it("read-only viewer: chip only, no assign button", () => {
    const html = renderToString(
      createElement(ClassTeacherForm, { sectionId: "s1", teachers: [], current: null, currentName: null, manage: false }),
    ).replaceAll("<!-- -->", "");
    expect(html).toContain("No teacher assigned");
    expect(html).not.toContain("Assign class teacher");
  });
});
