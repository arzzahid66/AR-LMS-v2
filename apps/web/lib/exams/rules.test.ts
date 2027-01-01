import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import {
  DEFAULT_BANDS,
  canSetupExams,
  enteredCount,
  examBody,
  examSchema,
  examsErrorKey,
  examsHref,
  formatMarks,
  loadedExamFields,
  loadedMarkEntries,
  loadedPaperFields,
  marksBody,
  ordinal,
  paperBody,
  paperSchema,
  paperSections,
  parseBands,
  parseExpectedBands,
  parseExpectedExam,
  parseExpectedMarks,
  parseExpectedPaper,
  sortPapers,
  type Exam,
  type MarkEntry,
  type Paper,
} from "./rules";

const t = getT();
const UUID = "11111111-1111-4111-8111-111111111111";
const UUID2 = "22222222-2222-4222-8222-222222222222";
const UUID3 = "33333333-3333-4333-8333-333333333333";

const paper = (patch: Partial<Paper>): Paper => ({
  id: UUID,
  exam_id: UUID2,
  section_id: UUID3,
  section_name: "A",
  class_id: UUID,
  class_name: "Grade 5",
  branch_id: UUID,
  subject_id: UUID2,
  subject_name: "Maths",
  exam_date: "2027-01-05",
  start_time: "09:00:00",
  end_time: "11:00:00",
  total_marks: 100,
  pass_marks: 33,
  created_at: "2026-12-27T00:00:00Z",
  updated_at: "2026-12-27T00:00:00Z",
  ...patch,
});

describe("display shaping", () => {
  it("formats marks without trailing zeros", () => {
    expect(formatMarks(85)).toBe("85");
    expect(formatMarks(85.5)).toBe("85.5");
    expect(formatMarks(85.25)).toBe("85.25");
    expect(formatMarks(85.004)).toBe("85");
  });

  it("ordinals for class positions", () => {
    expect([1, 2, 3, 4, 11, 12, 13, 21, 22, 23].map(ordinal)).toEqual([
      "1st", "2nd", "3rd", "4th", "11th", "12th", "13th", "21st", "22nd", "23rd",
    ]);
  });

  it("papers sort by date, time, class, subject", () => {
    const sorted = sortPapers([
      paper({ subject_name: "Urdu", exam_date: "2027-01-06" }),
      paper({ subject_name: "English" }),
      paper({ subject_name: "Maths", start_time: "08:00:00" }),
    ]);
    expect(sorted.map((p) => p.subject_name)).toEqual(["Maths", "English", "Urdu"]);
  });

  it("paper sections are unique and ordered", () => {
    const sections = paperSections([
      paper({ section_id: UUID2, section_name: "B" }),
      paper({ section_id: UUID3, section_name: "A" }),
      paper({ section_id: UUID2, section_name: "B", subject_name: "Urdu" }),
    ]);
    expect(sections.map((s) => s.sectionName)).toEqual(["A", "B"]);
  });
});

describe("grade bands", () => {
  it("accepts the defaults and sorts high to low", () => {
    const rows = [...DEFAULT_BANDS].reverse().map((b) => ({ min: String(b.min_percent), label: b.label }));
    const parsed = parseBands(rows);
    expect("bands" in parsed && parsed.bands.map((b) => b.label)).toEqual(["A+", "A", "B", "C", "D", "F"]);
  });

  it("refuses duplicate minimums, duplicate labels and no 0 band", () => {
    expect(parseBands([{ min: "50", label: "P" }, { min: "50", label: "F" }])).toEqual({ error: "bands" });
    expect(parseBands([{ min: "50", label: "P" }, { min: "0", label: "p" }])).toEqual({ error: "bands" });
    expect(parseBands([{ min: "50", label: "P" }])).toEqual({ error: "bands" });
    expect(parseBands([])).toEqual({ error: "bands" });
  });

  it("refuses blank labels and out-of-range minimums", () => {
    expect(parseBands([{ min: "0", label: " " }])).toEqual({ error: "bandLabel" });
    expect(parseBands([{ min: "101", label: "A" }, { min: "0", label: "F" }])).toEqual({ error: "bandMin" });
    expect(parseBands([{ min: "", label: "A" }, { min: "0", label: "F" }])).toEqual({ error: "bandMin" });
  });
});

describe("exam form", () => {
  const values = {
    exam_id: "",
    session_id: UUID,
    name: "First Term",
    position_enabled: "on",
    grade_bands: JSON.stringify(DEFAULT_BANDS.map((b) => ({ min: String(b.min_percent), label: b.label }))),
  };

  it("valid values become the API body", () => {
    const parsed = examSchema(t).parse(values);
    expect(examBody(parsed)).toEqual({
      session_id: UUID,
      name: "First Term",
      position_enabled: true,
      grade_bands: [...DEFAULT_BANDS],
    });
  });

  it("position toggle off and bad bands are refused", () => {
    expect(examBody(examSchema(t).parse({ ...values, position_enabled: undefined })).position_enabled).toBe(false);
    expect(examSchema(t).safeParse({ ...values, grade_bands: "[]" }).success).toBe(false);
    expect(examSchema(t).safeParse({ ...values, name: " " }).success).toBe(false);
    expect(examSchema(t).safeParse({ ...values, session_id: "" }).success).toBe(false);
  });
});

describe("paper form", () => {
  const values = {
    exam_id: UUID,
    paper_id: "",
    section_id: UUID2,
    subject_id: UUID3,
    exam_date: "2027-01-05",
    start_time: "09:00",
    end_time: "11:00",
    total_marks: "100",
    pass_marks: "33",
  };

  it("valid values become the API body with numeric marks", () => {
    expect(paperBody(paperSchema(t).parse(values))).toEqual({
      section_id: UUID2,
      subject_id: UUID3,
      exam_date: "2027-01-05",
      start_time: "09:00",
      end_time: "11:00",
      total_marks: 100,
      pass_marks: 33,
    });
  });

  it("refuses end before start, pass above total and zero total", () => {
    expect(paperSchema(t).safeParse({ ...values, end_time: "09:00" }).success).toBe(false);
    expect(paperSchema(t).safeParse({ ...values, pass_marks: "101" }).success).toBe(false);
    expect(paperSchema(t).safeParse({ ...values, total_marks: "0" }).success).toBe(false);
    expect(paperSchema(t).safeParse({ ...values, exam_date: "" }).success).toBe(false);
  });
});

describe("marks sheet", () => {
  const rows = [
    { enrollment_id: UUID, obtained: "85.5", absent: false },
    { enrollment_id: UUID2, obtained: "", absent: true },
    { enrollment_id: UUID3, obtained: "", absent: false },
  ];

  const loaded = [
    { enrollment_id: UUID, obtained_marks: 80, is_absent: false },
    { enrollment_id: UUID2, obtained_marks: null, is_absent: false },
    { enrollment_id: UUID3, obtained_marks: null, is_absent: false },
  ];

  it("bulk body: absent clears, empty is not-entered, loaded sheet travels", () => {
    expect(marksBody(rows, 100, loaded)).toEqual({
      entries: [
        { enrollment_id: UUID, obtained_marks: 85.5, is_absent: false },
        { enrollment_id: UUID2, obtained_marks: null, is_absent: true },
        { enrollment_id: UUID3, obtained_marks: null, is_absent: false },
      ],
      expected_entries: loaded,
    });
    expect(enteredCount(rows)).toBe(2);
  });

  it("a mark above the total refuses the whole save", () => {
    expect(marksBody([{ enrollment_id: UUID, obtained: "101", absent: false }], 100, loaded)).toBeNull();
    expect(marksBody([{ enrollment_id: UUID, obtained: "-1", absent: false }], 100, loaded)).toBeNull();
    expect(marksBody([{ enrollment_id: UUID, obtained: "abc", absent: false }], 100, loaded)).toBeNull();
    expect(marksBody([], 100, loaded)).toBeNull();
  });

  it("loaded entries keep absent/blank exactly as the sheet showed them", () => {
    const entry = (patch: Partial<MarkEntry>): MarkEntry => ({
      enrollment_id: UUID,
      student_id: UUID2,
      student_name: "Ali",
      admission_no: "A-1",
      roll_no: 1,
      obtained_marks: null,
      is_absent: false,
      entered_by_staff_id: null,
      entered_by_name: null,
      updated_at: null,
      ...patch,
    });
    expect(
      loadedMarkEntries([
        entry({ obtained_marks: 85.5 }),
        entry({ enrollment_id: UUID2, is_absent: true }),
        entry({ enrollment_id: UUID3 }),
      ]),
    ).toEqual([
      { enrollment_id: UUID, obtained_marks: 85.5, is_absent: false },
      { enrollment_id: UUID2, obtained_marks: null, is_absent: true },
      { enrollment_id: UUID3, obtained_marks: null, is_absent: false },
    ]);
  });
});

describe("refusal wording and menu links", () => {
  it("maps API refusals to plain words", () => {
    expect(examsErrorKey(409, "exam is published: unpublish it to make changes")).toBe("ex.err.locked");
    expect(examsErrorKey(409, "an exam with that name already exists in this session")).toBe("ex.err.duplicateExam");
    expect(examsErrorKey(409, "this section already has a paper for that subject in this exam")).toBe("ex.err.duplicatePaper");
    expect(examsErrorKey(422, "subject is not taught in this class")).toBe("ex.err.subjectNotTaught");
    expect(examsErrorKey(422, "exam_date must be inside the exam's session")).toBe("ex.err.dateOutside");
    expect(examsErrorKey(422, "add at least one paper before publishing")).toBe("ex.err.noPapersPublish");
    expect(examsErrorKey(404, "exam not found")).toBe("ex.err.gone");
    expect(examsErrorKey(403, "permission denied")).toBe("ex.err.off");
    // stale full-list guard: specific translated key, never the plain fallback
    expect(examsErrorKey(409, "someone else changed this exam's grade bands; reload the page")).toBe("ex.err.gradeBandsChanged");
    expect(examsErrorKey(409, "someone else changed this exam; reload the page")).toBe("ex.err.examChanged");
    expect(examsErrorKey(409, "someone else changed this paper's marks; reload the page")).toBe("ex.err.marksChanged");
    expect(examsErrorKey(409, "someone else changed this paper; reload the page")).toBe("ex.err.paperChanged");
    for (const locale of ["ur", "roman"] as const) {
      expect(getT(locale)("ex.err.gradeBandsChanged")).not.toBe(getT("en")("ex.err.gradeBandsChanged"));
      expect(getT(locale)("ex.err.examChanged")).not.toBe(getT("en")("ex.err.examChanged"));
      expect(getT(locale)("ex.err.marksChanged")).not.toBe(getT("en")("ex.err.marksChanged"));
      expect(getT(locale)("ex.err.paperChanged")).not.toBe(getT("en")("ex.err.paperChanged"));
    }
  });

  it("menu entry follows permissions", () => {
    expect(examsHref(["exams.view", "exams.manage"])).toBe("/admin/exams");
    expect(examsHref(["exams.view"])).toBe("/admin/exams");
    expect(examsHref(["exams.marks"])).toBe("/admin/my-exams");
    expect(examsHref(["students.view"])).toBeNull();
  });

  it("exam setup needs school-wide manage", () => {
    expect(canSetupExams(["exams.manage"], null)).toBe(true);
    expect(canSetupExams(["exams.manage"], [UUID])).toBe(false);
    expect(canSetupExams(["exams.view"], null)).toBe(false);
  });
});

describe("parseExpectedBands (stale grade-bands guard)", () => {
  it("reads the loaded band list", () => {
    expect(parseExpectedBands(JSON.stringify(DEFAULT_BANDS))).toEqual(DEFAULT_BANDS);
    expect(parseExpectedBands("[]")).toEqual([]);
  });
  it("missing or unreadable loaded list is refused, never a blind save", () => {
    expect(parseExpectedBands(null)).toBeNull();
    expect(parseExpectedBands("")).toBeNull();
    expect(parseExpectedBands("not json")).toBeNull();
    expect(parseExpectedBands('{"min_percent":90}')).toBeNull();
    expect(parseExpectedBands('[{"min_percent":"90","label":"A"}]')).toBeNull();
    expect(parseExpectedBands('[{"min_percent":101,"label":"A"}]')).toBeNull();
    expect(parseExpectedBands('[{"min_percent":90,"label":""}]')).toBeNull();
  });
});

describe("parseExpectedMarks (stale marks guard)", () => {
  const loaded = [
    { enrollment_id: UUID, obtained_marks: 85.5, is_absent: false },
    { enrollment_id: UUID2, obtained_marks: null, is_absent: true },
    { enrollment_id: UUID3, obtained_marks: null, is_absent: false },
  ];
  it("reads the loaded sheet", () => {
    expect(parseExpectedMarks(JSON.stringify(loaded))).toEqual(loaded);
  });
  it("missing or unreadable loaded sheet is refused, never a blind save", () => {
    expect(parseExpectedMarks(null)).toBeNull();
    expect(parseExpectedMarks("")).toBeNull();
    expect(parseExpectedMarks("not json")).toBeNull();
    expect(parseExpectedMarks("[]")).toBeNull();
    expect(parseExpectedMarks('[{"enrollment_id":"nope","obtained_marks":1,"is_absent":false}]')).toBeNull();
    expect(parseExpectedMarks(`[{"enrollment_id":"${UUID}","obtained_marks":"85","is_absent":false}]`)).toBeNull();
    expect(parseExpectedMarks(`[{"enrollment_id":"${UUID}","obtained_marks":-1,"is_absent":false}]`)).toBeNull();
    expect(parseExpectedMarks(`[{"enrollment_id":"${UUID}","obtained_marks":1}]`)).toBeNull();
    expect(
      parseExpectedMarks(
        JSON.stringify([loaded[0], loaded[0]]),
      ),
    ).toBeNull();
  });
});

describe("parseExpectedPaper (stale paper guard)", () => {
  const loaded = loadedPaperFields(paper({}));
  it("names back exactly the fields the page loaded, times to the minute", () => {
    expect(loaded).toEqual({
      section_id: UUID3,
      subject_id: UUID2,
      exam_date: "2027-01-05",
      start_time: "09:00",
      end_time: "11:00",
      total_marks: 100,
      pass_marks: 33,
    });
    expect(parseExpectedPaper(JSON.stringify(loaded))).toEqual(loaded);
  });
  it("missing or unreadable loaded fields are refused, never a blind save", () => {
    expect(parseExpectedPaper(null)).toBeNull();
    expect(parseExpectedPaper("")).toBeNull();
    expect(parseExpectedPaper("not json")).toBeNull();
    expect(parseExpectedPaper("[]")).toBeNull();
    expect(parseExpectedPaper(JSON.stringify({ ...loaded, section_id: "nope" }))).toBeNull();
    expect(parseExpectedPaper(JSON.stringify({ ...loaded, total_marks: "100" }))).toBeNull();
    expect(parseExpectedPaper(JSON.stringify({ ...loaded, total_marks: 0 }))).toBeNull();
    expect(parseExpectedPaper(JSON.stringify({ ...loaded, pass_marks: 101 }))).toBeNull();
    expect(parseExpectedPaper(JSON.stringify({ ...loaded, end_time: "09:00" }))).toBeNull();
    const missing = { ...loaded, pass_marks: undefined };
    expect(parseExpectedPaper(JSON.stringify(missing))).toBeNull();
  });
});

describe("parseExpectedExam (stale exam guard)", () => {
  const exam = {
    session_id: UUID,
    name: "First Term",
    position_enabled: false,
  } as Exam;
  const loaded = loadedExamFields(exam);
  it("names back exactly the fields the page loaded", () => {
    expect(loaded).toEqual({ session_id: UUID, name: "First Term", position_enabled: false });
    expect(parseExpectedExam(JSON.stringify(loaded))).toEqual(loaded);
  });
  it("missing or unreadable loaded fields are refused, never a blind save", () => {
    expect(parseExpectedExam(null)).toBeNull();
    expect(parseExpectedExam("")).toBeNull();
    expect(parseExpectedExam("not json")).toBeNull();
    expect(parseExpectedExam("[]")).toBeNull();
    expect(parseExpectedExam(JSON.stringify({ ...loaded, session_id: "nope" }))).toBeNull();
    expect(parseExpectedExam(JSON.stringify({ ...loaded, name: " " }))).toBeNull();
    expect(parseExpectedExam(JSON.stringify({ ...loaded, position_enabled: "on" }))).toBeNull();
    const missing = { ...loaded, position_enabled: undefined };
    expect(parseExpectedExam(JSON.stringify(missing))).toBeNull();
  });
});
