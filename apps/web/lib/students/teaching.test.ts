import { describe, expect, it, vi } from "vitest";

// flags.ts reads enabledModules from the server-only tenant module; the real logic is one line.
vi.mock("@/lib/tenant", () => ({
  enabledModules: (school: { modules: { module_key: string; enabled: boolean }[] }) =>
    school.modules.filter((m) => m.enabled).map((m) => m.module_key),
}));
import { teachingAssignmentsEnabled } from "@/lib/students/flags";
import { classTeacherOptions, groupMyClasses, sectionSubjectRows, teachesLabel, unassignedCount, type AssignmentLike } from "@/lib/students/teaching";
import type { ShellTenant } from "@/lib/tenant-map";

const assignment = (over: Partial<AssignmentLike>): AssignmentLike => ({
  id: "a1",
  staff_id: "s1",
  staff_name: "Nadia Iqbal",
  staff_designation: "Teacher",
  section_id: "sec1",
  section_name: "A",
  class_id: "c1",
  class_name: "Grade 5",
  subject_id: "sub1",
  subject_name: "Mathematics",
  ...over,
});

describe("teachingAssignmentsEnabled", () => {
  const school = (flags: string[], modules: string[]) =>
    ({ feature_flags: flags, modules: modules.map((module_key) => ({ module_key, enabled: true })) }) as unknown as ShellTenant;
  it("needs the flag and the students module", () => {
    expect(teachingAssignmentsEnabled(school(["teaching_assignments"], ["students"]))).toBe(true);
    expect(teachingAssignmentsEnabled(school([], ["students"]))).toBe(false);
    expect(teachingAssignmentsEnabled(school(["teaching_assignments"], []))).toBe(false);
    expect(teachingAssignmentsEnabled(school(["staff_profile"], ["students"]))).toBe(false);
  });
});

describe("sectionSubjectRows", () => {
  const subjects = [
    { id: "sub1", name: "Mathematics" },
    { id: "sub2", name: "English" },
    { id: "sub3", name: "Urdu" },
  ];
  it("keeps class subject order and marks unassigned subjects", () => {
    const rows = sectionSubjectRows(subjects, [assignment({ subject_id: "sub2", subject_name: "English" })]);
    expect(rows.map((r) => [r.subjectName, r.assignment?.staff_name ?? null])).toEqual([
      ["Mathematics", null],
      ["English", "Nadia Iqbal"],
      ["Urdu", null],
    ]);
    expect(unassignedCount(rows)).toBe(2);
  });
  it("leaves out assignments for subjects the class no longer teaches", () => {
    const rows = sectionSubjectRows(subjects, [assignment({ subject_id: "gone", subject_name: "Art" })]);
    expect(rows.every((r) => r.assignment === null)).toBe(true);
    expect(unassignedCount(rows)).toBe(3);
  });
  it("no subjects means no rows", () => {
    expect(sectionSubjectRows([], [assignment({})])).toEqual([]);
  });
});

describe("teachesLabel", () => {
  it("is subject, then class-section", () => {
    expect(teachesLabel({ subject_name: "Mathematics", class_name: "Grade 5", section_name: "A" })).toBe("Mathematics · Grade 5 - A");
  });
});

describe("groupMyClasses", () => {
  const ct = { section_id: "sec1", class_name: "Grade 5", section_name: "A", student_count: 24 };
  it("class-teacher sections first, subject-only sections after, both merged once", () => {
    const groups = groupMyClasses(
      [ct],
      [
        assignment({}),
        assignment({ id: "a2", subject_id: "sub2", subject_name: "English" }),
        assignment({ id: "a3", section_id: "sec2", section_name: "B", subject_name: "Mathematics" }),
      ],
    );
    expect(groups).toEqual([
      { key: "sec1", className: "Grade 5", sectionName: "A", isClassTeacher: true, studentCount: 24, subjects: ["Mathematics", "English"] },
      { key: "sec2", className: "Grade 5", sectionName: "B", isClassTeacher: false, studentCount: null, subjects: ["Mathematics"] },
    ]);
  });
  it("class teacher with no subjects, and empty in empty out", () => {
    expect(groupMyClasses([ct], [])[0].subjects).toEqual([]);
    expect(groupMyClasses([], [])).toEqual([]);
  });
  it("de-duplicates a subject repeated for one section", () => {
    const groups = groupMyClasses([], [assignment({}), assignment({ id: "a9" })]);
    expect(groups[0].subjects).toEqual(["Mathematics"]);
  });
});

describe("classTeacherOptions", () => {
  const teachers = [{ id: "a", name: "Ayesha" }, { id: "b", name: "Bilal" }];
  it("keeps the list when the saved teacher is in it or there is none", () => {
    expect(classTeacherOptions(teachers, "b", "Bilal")).toBe(teachers);
    expect(classTeacherOptions(teachers, null)).toBe(teachers);
  });
  it("prepends the saved teacher when missing from the picker list", () => {
    expect(classTeacherOptions(teachers, "z", "Zainab")).toEqual([{ id: "z", name: "Zainab" }, ...teachers]);
    expect(classTeacherOptions(teachers, "z")).toEqual([{ id: "z", name: "z" }, ...teachers]);
  });
});
