import { describe, expect, it } from "vitest";
import { navFor } from "./nav";

describe("navFor", () => {
  it("hides modules that are off for the school", () => {
    const hrefs = navFor("admin", ["students", "attendance"]).map((i) => i.href);
    expect(hrefs).toEqual(["/admin", "/admin/students", "/admin/attendance", "/admin/settings"]);
  });

  it("gives the accountant a smaller menu in the admin area", () => {
    const hrefs = navFor("accountant", ["students", "attendance", "fees", "announcements"]).map((i) => i.href);
    expect(hrefs).toEqual(["/admin", "/admin/fees", "/admin/students"]);
  });

  it("announcements need the module and the flag", () => {
    const all = ["students", "attendance", "fees", "announcements"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/announcements");
    expect(navFor("admin", [...all], false, ["announcements"]).map((i) => i.href)).toContain("/admin/announcements");
    expect(navFor("teacher", [...all], false, ["announcements"]).map((i) => i.href)).toContain("/teacher/announcements");
    expect(navFor("parent", ["attendance"], false, ["announcements"]).map((i) => i.href)).not.toContain("/parent/announcements");
  });

  it("daily diary needs the module and the flag", () => {
    const all = ["students", "attendance", "fees", "announcements", "diary"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/diary");
    expect(navFor("admin", [...all], false, ["daily_diary"]).map((i) => i.href)).toContain("/admin/diary");
    expect(navFor("teacher", [...all], false, ["daily_diary"]).map((i) => i.href)).toContain("/teacher/diary");
    expect(navFor("parent", [...all], false, ["daily_diary"]).map((i) => i.href)).toContain("/parent/diary");
    expect(navFor("parent", ["attendance"], false, ["daily_diary"]).map((i) => i.href)).not.toContain("/parent/diary");
  });

  it("teacher-parent chat needs the module and the flag", () => {
    const all = ["students", "attendance", "fees", "chat"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/chat");
    expect(navFor("admin", [...all], false, ["teacher_parent_chat"]).map((i) => i.href)).toContain("/admin/chat");
    expect(navFor("teacher", [...all], false, ["teacher_parent_chat"]).map((i) => i.href)).toContain("/teacher/chat");
    expect(navFor("parent", [...all], false, ["teacher_parent_chat"]).map((i) => i.href)).toContain("/parent/chat");
    expect(navFor("parent", ["attendance"], false, ["teacher_parent_chat"]).map((i) => i.href)).not.toContain("/parent/chat");
    expect(navFor("accountant", [...all], false, ["teacher_parent_chat"]).map((i) => i.href)).not.toContain("/admin/chat");
  });

  it("timetable needs the module and the flag", () => {
    const all = ["students", "attendance", "fees", "announcements", "diary", "timetable"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/timetable");
    expect(navFor("admin", [...all], false, ["timetable"]).map((i) => i.href)).toContain("/admin/timetable");
    expect(navFor("teacher", [...all], false, ["timetable"]).map((i) => i.href)).toContain("/teacher/timetable");
    expect(navFor("parent", [...all], false, ["timetable"]).map((i) => i.href)).toContain("/parent/timetable");
    expect(navFor("parent", ["attendance"], false, ["timetable"]).map((i) => i.href)).not.toContain("/parent/timetable");
  });

it("exams need the module and the flag", () => {
    const all = ["students", "attendance", "fees", "announcements", "diary", "timetable", "exams"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/exams");
    expect(navFor("admin", [...all], false, ["exams_results"]).map((i) => i.href)).toContain("/admin/exams");
    expect(navFor("teacher", [...all], false, ["exams_results"]).map((i) => i.href)).toContain("/teacher/exams");
    expect(navFor("parent", [...all], false, ["exams_results"]).map((i) => i.href)).toContain("/parent/exams");
    expect(navFor("parent", ["attendance"], false, ["exams_results"]).map((i) => i.href)).not.toContain("/parent/exams");
  });

  it("salaries & expenses need the module and the flag", () => {
    const all = ["students", "attendance", "fees", "payroll"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/payroll");
    expect(navFor("admin", [...all], false, ["salaries_expenses"]).map((i) => i.href)).toContain("/admin/payroll");
    expect(navFor("accountant", [...all], false, ["salaries_expenses"]).map((i) => i.href)).toContain("/admin/payroll");
    expect(navFor("teacher", [...all], false, ["salaries_expenses"]).map((i) => i.href)).toContain("/teacher/payslips");
    expect(navFor("parent", [...all], false, ["salaries_expenses"]).map((i) => i.href)).not.toContain("/parent/payroll");
    expect(navFor("admin", ["students"], false, ["salaries_expenses"]).map((i) => i.href)).not.toContain("/admin/payroll");
  });

  it("ID cards need the module and the flag", () => {
    const all = ["students", "attendance", "idcards"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/idcards");
    expect(navFor("admin", [...all], false, ["id_cards_qr"]).map((i) => i.href)).toContain("/admin/idcards");
    expect(navFor("teacher", [...all], false, ["id_cards_qr"]).map((i) => i.href)).toContain("/teacher/idcards/scan");
    expect(navFor("parent", [...all], false, ["id_cards_qr"]).map((i) => i.href)).not.toContain("/parent/idcards");
    expect(navFor("admin", ["students"], false, ["id_cards_qr"]).map((i) => i.href)).not.toContain("/admin/idcards");
  });

  it("syllabus needs the module and the flag", () => {
    const all = ["students", "attendance", "syllabus"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/syllabus");
    expect(navFor("admin", [...all], false, ["class_syllabus"]).map((i) => i.href)).toContain("/admin/syllabus");
    expect(navFor("teacher", [...all], false, ["class_syllabus"]).map((i) => i.href)).toContain("/teacher/syllabus");
    expect(navFor("parent", [...all], false, ["class_syllabus"]).map((i) => i.href)).toContain("/parent/syllabus");
    expect(navFor("accountant", [...all], false, ["class_syllabus"]).map((i) => i.href)).not.toContain("/admin/syllabus");
    expect(navFor("parent", ["attendance"], false, ["class_syllabus"]).map((i) => i.href)).not.toContain("/parent/syllabus");
  });

  it("certificates need the module and the flag", () => {
    const all = ["students", "attendance", "certificates"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/certificates");
    expect(navFor("admin", [...all], false, ["student_certificates"]).map((i) => i.href)).toContain("/admin/certificates");
    expect(navFor("parent", [...all], false, ["student_certificates"]).map((i) => i.href)).toContain("/parent/certificates");
  });

  it("namaz tracker needs the module and the flag", () => {
    const all = ["students", "attendance", "namaz"] as const;
    expect(navFor("admin", [...all]).map((i) => i.href)).not.toContain("/admin/namaz");
    expect(navFor("admin", [...all], false, ["namaz_tracker"]).map((i) => i.href)).toContain("/admin/namaz");
    expect(navFor("teacher", [...all], false, ["namaz_tracker"]).map((i) => i.href)).toContain("/teacher/namaz");
    expect(navFor("parent", [...all], false, ["namaz_tracker"]).map((i) => i.href)).toContain("/parent/namaz");
    expect(navFor("accountant", [...all], false, ["namaz_tracker"]).map((i) => i.href)).not.toContain("/admin/namaz");
    expect(navFor("parent", ["attendance"], false, ["namaz_tracker"]).map((i) => i.href)).not.toContain("/parent/namaz");
  });

  it("platform menu does not depend on school modules", () => {
    expect(navFor("super_admin", []).map((i) => i.href)).toEqual([
      "/platform",
      "/platform/schools",
      "/platform/feature-flags",
    ]);
  });
});
