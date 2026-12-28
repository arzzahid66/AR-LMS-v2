import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import {
  canWriteSyllabus,
  groupByChapter,
  isTeacherScoped,
  markCoveredBody,
  markCoveredSchema,
  movedTopicIds,
  pickSelection,
  progressPercent,
  scopePickers,
  syllabusErrorKey,
  syllabusHref,
  topicCreateBody,
  topicSchema,
  topicUpdateBody,
  type SyllabusPickers,
} from "@/lib/syllabus/rules";

const t = getT();
const CLASS_A = "0190a1b2-3c4d-7e5f-8a9b-0c1d2e3f4a01";
const CLASS_B = "0190a1b2-3c4d-7e5f-8a9b-0c1d2e3f4a02";
const MATH = "0190a1b2-3c4d-7e5f-8a9b-0c1d2e3f4b01";
const ENGLISH = "0190a1b2-3c4d-7e5f-8a9b-0c1d2e3f4b02";
const SEC_A = "0190a1b2-3c4d-7e5f-8a9b-0c1d2e3f4c01";
const SEC_B = "0190a1b2-3c4d-7e5f-8a9b-0c1d2e3f4c02";

const pickers: SyllabusPickers = {
  classes: [
    {
      id: CLASS_A,
      name: "Grade 5",
      subjectIds: [MATH, ENGLISH],
      sections: [
        { id: SEC_A, name: "A" },
        { id: SEC_B, name: "B" },
      ],
    },
    { id: CLASS_B, name: "Grade 6", subjectIds: [ENGLISH], sections: [{ id: SEC_B, name: "A" }] },
  ],
  subjects: [
    { id: MATH, name: "Mathematics" },
    { id: ENGLISH, name: "English" },
  ],
};

describe("syllabus rules", () => {
  it("menu follows view/manage; write is the teacher pen or manage", () => {
    expect(syllabusHref(["syllabus.view"])).toBe("/admin/syllabus");
    expect(syllabusHref(["syllabus.manage"])).toBe("/admin/syllabus");
    expect(syllabusHref(["syllabus.write"])).toBeNull();
    expect(syllabusHref(["fees.view"])).toBeNull();
    expect(canWriteSyllabus(["syllabus.write"])).toBe(true);
    expect(canWriteSyllabus(["syllabus.manage"])).toBe(true);
    expect(canWriteSyllabus(["syllabus.view"])).toBe(false);
    expect(isTeacherScoped(["syllabus.view", "syllabus.write"])).toBe(true);
    expect(isTeacherScoped(["syllabus.write", "syllabus.manage"])).toBe(false);
  });

  it("selection defaults to first class/subject/section and never picks an untaught subject", () => {
    expect(pickSelection(pickers, {})).toEqual({ classId: CLASS_A, subjectId: MATH, sectionId: SEC_A });
    expect(pickSelection(pickers, { classId: CLASS_B, subjectId: MATH })).toEqual({
      classId: CLASS_B,
      subjectId: ENGLISH,
      sectionId: SEC_B,
    });
    expect(pickSelection(pickers, { sectionId: "none" }).sectionId).toBeUndefined();
    expect(pickSelection(pickers, { classId: "gone", subjectId: ENGLISH, sectionId: SEC_B })).toEqual({
      classId: CLASS_A,
      subjectId: ENGLISH,
      sectionId: SEC_B,
    });
    expect(pickSelection({ classes: [], subjects: [] }, {})).toEqual({});
    const noSubjects = { classes: [{ ...pickers.classes[0], subjectIds: [] }], subjects: pickers.subjects };
    expect(pickSelection(noSubjects, {}).subjectId).toBeUndefined();
  });

  it("teacher scope narrows classes, subjects and sections to own slots", () => {
    const scoped = scopePickers(pickers, [{ sectionId: SEC_B, classId: CLASS_A, subjectId: MATH }]);
    expect(scoped.classes).toEqual([
      { id: CLASS_A, name: "Grade 5", subjectIds: [MATH], sections: [{ id: SEC_B, name: "B" }] },
    ]);
    expect(scoped.subjects).toEqual([{ id: MATH, name: "Mathematics" }]);
    expect(scopePickers(pickers, []).classes).toEqual([]);
  });

  it("chapters group in teaching order, repeats later start a new group", () => {
    const topics = [
      { id: "1", chapter: "Chapter 1" },
      { id: "2", chapter: "Chapter 1" },
      { id: "3", chapter: null },
      { id: "4", chapter: "Chapter 1" },
    ];
    expect(groupByChapter(topics).map((g) => [g.chapter, g.topics.map((x) => x.id)])).toEqual([
      ["Chapter 1", ["1", "2"]],
      [null, ["3"]],
      ["Chapter 1", ["4"]],
    ]);
    expect(groupByChapter([])).toEqual([]);
  });

  it("move up/down returns the full id list, null at the ends", () => {
    const topics = [{ id: "a" }, { id: "b" }, { id: "c" }];
    expect(movedTopicIds(topics, "b", "up")).toEqual(["b", "a", "c"]);
    expect(movedTopicIds(topics, "b", "down")).toEqual(["a", "c", "b"]);
    expect(movedTopicIds(topics, "a", "up")).toBeNull();
    expect(movedTopicIds(topics, "c", "down")).toBeNull();
    expect(movedTopicIds(topics, "gone", "up")).toBeNull();
  });

  it("progress percent is clamped for the bar", () => {
    expect(progressPercent(33.3)).toBe(33.3);
    expect(progressPercent(140)).toBe(100);
    expect(progressPercent(-5)).toBe(0);
    expect(progressPercent(Number.NaN)).toBe(0);
  });

  it("topic schema trims, blanks become null, order kept on edit", () => {
    const parsed = topicSchema(t).parse({
      topic_id: "",
      class_id: CLASS_A,
      subject_id: MATH,
      sort_order: "",
      title: " Fractions ",
      chapter: " Chapter 1 ",
      term: "",
      target_date: "",
      description: "",
    });
    expect(topicCreateBody(parsed)).toEqual({
      class_id: CLASS_A,
      subject_id: MATH,
      title: "Fractions",
      chapter: "Chapter 1",
      term: null,
      target_date: null,
      description: null,
    });
    expect(topicUpdateBody({ ...parsed, sort_order: "20" }).sort_order).toBe(20);
    expect(topicUpdateBody(parsed).sort_order).toBeNull();
    expect(topicSchema(t).safeParse({ ...parsed, title: "  " }).success).toBe(false);
    expect(topicSchema(t).safeParse({ ...parsed, target_date: "2026-02-31" }).success).toBe(false);
    expect(topicSchema(t).safeParse({ ...parsed, class_id: "nope" }).success).toBe(false);
  });

  it("mark covered needs a real date; blank note becomes null", () => {
    const parsed = markCoveredSchema(t).parse({
      topic_id: CLASS_A,
      section_id: SEC_A,
      covered_on: "2026-12-20",
      note: " ",
    });
    expect(markCoveredBody(parsed)).toEqual({ section_id: SEC_A, covered_on: "2026-12-20", note: null });
    expect(markCoveredSchema(t).safeParse({ ...parsed, covered_on: "" }).success).toBe(false);
  });

  it("refusals become plain words", () => {
    expect(syllabusErrorKey(404, "class not found")).toBe("syl.err.notFound");
    expect(syllabusErrorKey(403, "permission denied")).toBe("syl.err.noAccess");
    expect(syllabusErrorKey(422, "subject is not taught in this class")).toBe("syl.err.notTaught");
    expect(syllabusErrorKey(422, "topic is switched off")).toBe("syl.err.topicOff");
    expect(syllabusErrorKey(422, "covered_on must not be in the future")).toBe("syl.err.futureDate");
    expect(
      syllabusErrorKey(422, "topic_ids must list every topic of this class and subject exactly once"),
    ).toBe("syl.err.reorder");
    expect(syllabusErrorKey(422, "other")).toBe("syl.err.generic");
  });
});
