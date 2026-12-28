import { createElement } from "react";
import { renderToString } from "react-dom/server";
import { describe, expect, it, vi } from "vitest";

// Server actions pull in server-only modules; the render only needs their identity.
vi.mock("@/lib/students/actions", () => ({
  assignSubjectTeacher: async () => ({}),
  removeSubjectTeacher: async () => ({}),
  setClassTeacher: async () => ({}),
}));
import { AssignedClasses } from "./assigned-classes";

const base = {
  staffId: "st1",
  classTeacherOf: [{ section_id: "sec1", class_name: "Grade 5", section_name: "A" }],
  teaching: [{ assignment_id: "a1", subject_name: "English", class_name: "Grade 5", section_name: "A" }],
  sections: [{ id: "sec1", label: "Grade 5 - A", subjectIds: ["s1"] }],
  subjects: [{ id: "s1", name: "English" }],
};

describe("AssignedClasses", () => {
  it("shows class teacher + subject assignments with add/remove when allowed", () => {
    const html = renderToString(createElement(AssignedClasses, { ...base, teachingEnabled: true, canManage: true })).replaceAll("<!-- -->", "");
    expect(html).toContain("Assigned classes");
    expect(html).toContain("Grade 5 - A");
    expect(html).toContain("English · Grade 5 - A");
    expect(html).toContain("Make class teacher of a section");
    expect(html).toContain("Remove");
  });

  it("flag off: plain note for subjects, class teacher still shown, no edit without manage", () => {
    const html = renderToString(createElement(AssignedClasses, { ...base, teachingEnabled: false, canManage: false })).replaceAll("<!-- -->", "");
    expect(html).toContain("Subject assignments are not switched on");
    expect(html).toContain("Grade 5 - A");
    expect(html).not.toContain("Make class teacher of a section");
    expect(html).not.toContain("English · Grade 5 - A");
  });
});
