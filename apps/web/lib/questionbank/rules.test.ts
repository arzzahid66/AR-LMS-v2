import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import {
  addableQuestions,
  canApproveQb,
  canManageQb,
  canSeeAnswerKey,
  composeState,
  compositionBody,
  compositionMarks,
  isTeacherScopedQb,
  moved,
  parseFilters,
  parseExpectedPaperFields,
  parseOptions,
  paperUpdateBody,
  qbErrorKey,
  questionActions,
  questionCreateBody,
  questionFields,
  questionBankHref,
  questionSchema,
  reviewSchema,
  sectionMarks,
  type ComposeSection,
  type QbPaperDetail,
  type QuestionForm,
} from "./rules";

const t = getT();
const CLASS = "11111111-1111-4111-8111-111111111111";
const SUBJECT = "22222222-2222-4222-8222-222222222222";

const baseForm: QuestionForm = {
  question_id: "",
  class_id: CLASS,
  subject_id: SUBJECT,
  topic: "Fractions",
  qtype: "mcq",
  difficulty: "medium",
  marks: "2",
  text_en: "What is half of 10?",
  text_ur: "",
  options_json: JSON.stringify([
    { text_en: "5", text_ur: "" },
    { text_en: "10", text_ur: "" },
    { text_en: "", text_ur: "" },
  ]),
  correct_option: "A",
  model_answer_en: "",
  model_answer_ur: "",
};

describe("questionbank permissions and nav", () => {
  it("view/manage/approve gate the menu; accountant and parent get none", () => {
    expect(questionBankHref(["questionbank.view"])).toBe("/admin/questionbank");
    expect(questionBankHref(["questionbank.manage"])).toBe("/admin/questionbank");
    expect(questionBankHref(["questionbank.approve"])).toBe("/admin/questionbank");
    expect(questionBankHref(["fees.view", "fees.manage"])).toBeNull();
    expect(questionBankHref([])).toBeNull();
  });

  it("manage without approve is teacher-scoped", () => {
    expect(isTeacherScopedQb(["questionbank.view", "questionbank.manage"])).toBe(true);
    expect(isTeacherScopedQb(["questionbank.manage", "questionbank.approve"])).toBe(false);
    expect(canManageQb(["questionbank.view"])).toBe(false);
    expect(canApproveQb(["questionbank.approve"])).toBe(true);
  });

  it("answer-key link follows draft/final visibility (security S1)", () => {
    const teacher = ["questionbank.view", "questionbank.manage"];
    const approverOnly = ["questionbank.approve"];
    const viewer = ["questionbank.view"];
    const draftMine = { status: "draft" as const, author_id: "me" };
    const draftTheirs = { status: "draft" as const, author_id: "other" };
    const finalTheirs = { status: "final" as const, author_id: "other" };
    expect(canSeeAnswerKey(draftMine, "me", teacher)).toBe(true);
    expect(canSeeAnswerKey(draftTheirs, "me", teacher)).toBe(false);
    expect(canSeeAnswerKey(finalTheirs, "me", teacher)).toBe(true);
    expect(canSeeAnswerKey(draftTheirs, "me", approverOnly)).toBe(true);
    expect(canSeeAnswerKey(finalTheirs, "me", approverOnly)).toBe(true);
    expect(canSeeAnswerKey(finalTheirs, "me", viewer)).toBe(false);
    expect(canSeeAnswerKey(draftMine, "me", viewer)).toBe(false);
  });

  it("question actions follow the state machine and never self-approve", () => {
    const teacher = ["questionbank.view", "questionbank.manage"];
    const approver = [...teacher, "questionbank.approve"];
    const draft = { status: "draft" as const, author_id: "me" };
    expect(questionActions(draft, "me", teacher)).toMatchObject({ edit: true, submit: true, decide: false });
    const pending = { status: "pending" as const, author_id: "me" };
    expect(questionActions(pending, "me", approver)).toMatchObject({ decide: false, ownPending: true, withdraw: true });
    expect(questionActions({ status: "pending", author_id: "other" }, "me", approver).decide).toBe(true);
    expect(questionActions({ status: "pending", author_id: "other" }, "me", teacher).decide).toBe(false);
    expect(questionActions({ status: "approved", author_id: "me" }, "me", approver)).toMatchObject({
      edit: false,
      submit: false,
      decide: false,
    });
    expect(questionActions({ status: "rejected", author_id: "me" }, "me", teacher)).toMatchObject({
      edit: true,
      submit: true,
    });
  });
});

describe("question schema and bodies", () => {
  it("accepts an MCQ and drops blank options, keeping keys in order", () => {
    const parsed = questionSchema(t).safeParse(baseForm);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    expect(questionCreateBody(parsed.data)).toMatchObject({
      class_id: CLASS,
      subject_id: SUBJECT,
      correct_option: "A",
      model_answer_en: null,
      options: [
        { key: "A", text_en: "5", text_ur: null },
        { key: "B", text_en: "10", text_ur: null },
      ],
    });
  });

  it("accepts Urdu-only text and Urdu options", () => {
    const form = {
      ...baseForm,
      text_en: "",
      text_ur: "دس کا آدھا کیا ہے؟",
      options_json: JSON.stringify([
        { text_en: "", text_ur: "پانچ" },
        { text_en: "", text_ur: "دس" },
      ]),
      correct_option: "A",
    };
    expect(questionSchema(t).safeParse(form).success).toBe(true);
  });

  it("refuses no text, repeated options, and a correct key that is not an option", () => {
    expect(questionSchema(t).safeParse({ ...baseForm, text_en: "", text_ur: "" }).success).toBe(false);
    const repeated = JSON.stringify([
      { text_en: "5", text_ur: "" },
      { text_en: "5", text_ur: "" },
    ]);
    expect(questionSchema(t).safeParse({ ...baseForm, options_json: repeated }).success).toBe(false);
    expect(questionSchema(t).safeParse({ ...baseForm, correct_option: "C" }).success).toBe(false);
    expect(questionSchema(t).safeParse({ ...baseForm, marks: "0" }).success).toBe(false);
    expect(questionSchema(t).safeParse({ ...baseForm, marks: "101" }).success).toBe(false);
  });

  it("true/false and short/long shapes carry only their own answer", () => {
    const tf = { ...baseForm, qtype: "true_false" as const, options_json: "[]", correct_option: "false" };
    expect(questionSchema(t).safeParse(tf).success).toBe(true);
    expect(questionFields(tf)).toMatchObject({ options: [], correct_option: "false", model_answer_en: null });
    expect(questionSchema(t).safeParse({ ...tf, correct_option: "A" }).success).toBe(false);

    const short = {
      ...baseForm,
      qtype: "short" as const,
      options_json: "[]",
      correct_option: "",
      model_answer_en: "Half of 10 is 5.",
    };
    expect(questionSchema(t).safeParse(short).success).toBe(true);
    expect(questionFields(short)).toMatchObject({ correct_option: null, model_answer_en: "Half of 10 is 5." });
    expect(questionSchema(t).safeParse({ ...short, model_answer_en: "" }).success).toBe(false);
  });

  it("reject needs a note, approve does not", () => {
    const q = { question_id: CLASS, decision: "reject" as const, note: "" };
    expect(reviewSchema(t).safeParse(q).success).toBe(false);
    expect(reviewSchema(t).safeParse({ ...q, note: "Fix option B" }).success).toBe(true);
    expect(reviewSchema(t).safeParse({ ...q, decision: "approve" as const }).success).toBe(true);
  });

  it("parseOptions is forgiving of junk and re-keys in order", () => {
    expect(parseOptions("not json")).toEqual([]);
    expect(parseOptions(JSON.stringify([{ text_en: " x " }, { nope: 1 }, "junk"]))).toEqual([
      { key: "A", text_en: "x", text_ur: "" },
      { key: "B", text_en: "", text_ur: "" },
    ]);
  });
});

describe("composition", () => {
  const own = new Map([
    ["q1", 2],
    ["q2", 5],
    ["q3", 10],
  ]);
  const sections: ComposeSection[] = [
    {
      title_en: "Section A",
      title_ur: "",
      instructions_en: "",
      instructions_ur: "",
      items: [
        { question_id: "q1", marks_override: "" },
        { question_id: "q2", marks_override: "3" },
      ],
    },
    {
      title_en: "",
      title_ur: "حصہ ب",
      instructions_en: "",
      instructions_ur: "",
      items: [{ question_id: "q3", marks_override: "999" }],
    },
  ];

  it("totals use overrides, falling back to the question's own marks", () => {
    expect(sectionMarks(sections[0], own)).toBe(5);
    expect(sectionMarks(sections[1], own)).toBe(10); // 999 is not a valid override
    expect(compositionMarks(sections, own)).toBe(15);
  });

  it("body blanks become null and invalid overrides become null", () => {
    expect(compositionBody(sections, [])).toEqual({
      expected_sections: [],
      sections: [
        {
          title_en: "Section A",
          title_ur: null,
          instructions_en: null,
          instructions_ur: null,
          questions: [
            { question_id: "q1", marks_override: null },
            { question_id: "q2", marks_override: 3 },
          ],
        },
        {
          title_en: null,
          title_ur: "حصہ ب",
          instructions_en: null,
          instructions_ur: null,
          questions: [{ question_id: "q3", marks_override: null }],
        },
      ],
    });
    expect(compositionBody([{ ...sections[0], title_en: " ", title_ur: "" }], [])).toBeNull();
    // The loaded composition travels as expected_sections for the stale guard.
    expect(compositionBody([], sections)?.expected_sections).toHaveLength(2);
    expect(qbErrorKey(409, "someone else changed this paper's composition; reload the page")).toBe(
      "qb.err.compositionChanged",
    );
    expect(qbErrorKey(409, "someone else changed this paper's details; reload the page")).toBe(
      "qb.err.compositionChanged",
    );
    const loadedPaper = {
      title: "Fractions test",
      exam_label: null,
      duration_minutes: 40,
      instructions_en: null,
      instructions_ur: null,
    };
    expect(parseExpectedPaperFields(JSON.stringify(loadedPaper))).toEqual(loadedPaper);
    expect(parseExpectedPaperFields("")).toBeNull();
    expect(
      paperUpdateBody(
        {
          paper_id: "p1",
          class_id: CLASS,
          subject_id: SUBJECT,
          title: "New title",
          exam_label: "",
          duration_minutes: "40",
          instructions_en: "",
          instructions_ur: "",
        },
        loadedPaper,
      ).expected_fields,
    ).toEqual(loadedPaper);
  });

  it("picker offers only approved questions not already in the paper", () => {
    const approved = [{ id: "q1" }, { id: "q2" }, { id: "q4" }];
    expect(addableQuestions(approved, sections).map((q) => q.id)).toEqual(["q4"]);
  });

  it("moved swaps one step and stops at the ends", () => {
    expect(moved(["a", "b", "c"], 1, "up")).toEqual(["b", "a", "c"]);
    expect(moved(["a", "b", "c"], 1, "down")).toEqual(["a", "c", "b"]);
    expect(moved(["a", "b"], 0, "up")).toEqual(["a", "b"]);
    expect(moved(["a", "b"], 1, "down")).toEqual(["a", "b"]);
  });

  it("editor state keeps an override only when it differs from own marks", () => {
    const paper = {
      sections: [
        {
          id: "s1",
          title_en: "A",
          title_ur: null,
          instructions_en: null,
          instructions_ur: null,
          section_marks: 7,
          questions: [
            { question_id: "q1", number: 1, marks: 2 },
            { question_id: "q2", number: 2, marks: 5 },
          ],
        },
      ],
    } as unknown as QbPaperDetail;
    const state = composeState(paper, new Map([["q1", 2], ["q2", 10]]));
    expect(state[0].items).toEqual([
      { question_id: "q1", marks_override: "" },
      { question_id: "q2", marks_override: "5" },
    ]);
  });
});

describe("filters and refusals", () => {
  it("parseFilters keeps known values and drops junk", () => {
    expect(
      parseFilters({
        class: CLASS,
        subject: "nope",
        status: "approved",
        difficulty: "hard",
        type: "mcq",
        topic: " Fractions ",
        q: "half",
        mine: "1",
      }),
    ).toEqual({
      classId: CLASS,
      subjectId: undefined,
      status: "approved",
      difficulty: "hard",
      qtype: "mcq",
      topic: "Fractions",
      search: "half",
      mine: true,
    });
    expect(parseFilters({ status: "final", mine: "yes" })).toMatchObject({ status: undefined, mine: false });
  });

  it("refusals become plain words", () => {
    expect(qbErrorKey(404, "not found")).toBe("qb.err.notFound");
    expect(qbErrorKey(403, "you cannot approve or reject your own question")).toBe("qb.err.selfApprove");
    expect(qbErrorKey(403, "denied")).toBe("qb.err.noAccess");
    expect(qbErrorKey(429, "too many")).toBe("qb.err.tooMany");
    expect(qbErrorKey(409, "a question with the same text already exists for this class and subject")).toBe(
      "qb.err.duplicate",
    );
    expect(qbErrorKey(409, "every section needs at least one question to finalize")).toBe("qb.err.emptyPaper");
    expect(qbErrorKey(409, "a final paper cannot be changed")).toBe("qb.err.paperFinal");
    expect(qbErrorKey(422, "subject is not taught in this class")).toBe("qb.err.notTaught");
    expect(qbErrorKey(422, "only approved questions of this class and subject may be used")).toBe("qb.err.unapproved");
    expect(qbErrorKey(422, "whatever")).toBe("qb.err.generic");
  });
});
