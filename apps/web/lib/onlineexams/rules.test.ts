import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import {
  answersBody,
  approvedForQuiz,
  canChangeQuiz,
  canOpenQuizzes,
  canSeeResults,
  canWriteQuizzes,
  countdownLabel,
  isTeacherScoped,
  parseExpectedQuestionIds,
  parseExpectedQuizFields,
  quizCreateBody,
  quizUpdateBody,
  quizErrorKey,
  quizSchema,
  quizzesHref,
  remainingMs,
  statusParam,
} from "@/lib/onlineexams/rules";

const t = getT();
const CLASS_A = "0190a1b2-3c4d-7e5f-8a9b-0c1d2e3f4a01";
const MATH = "0190a1b2-3c4d-7e5f-8a9b-0c1d2e3f4b01";
const ME = "0190a1b2-3c4d-7e5f-8a9b-0c1d2e3f4d01";
const OTHER = "0190a1b2-3c4d-7e5f-8a9b-0c1d2e3f4d02";
const Q1 = "0190a1b2-3c4d-7e5f-8a9b-0c1d2e3f4e01";
const Q2 = "0190a1b2-3c4d-7e5f-8a9b-0c1d2e3f4e02";

const base = {
  quiz_id: "",
  class_id: CLASS_A,
  subject_id: MATH,
  title_en: "Fractions quiz",
  title_ur: "",
  instructions_en: "",
  instructions_ur: "",
  duration_minutes: "15",
  opens_at: "",
  closes_at: "",
  question_ids: [Q1, Q2],
};

describe("online quiz rules", () => {
  it("menu follows any of view/write/manage; write is the teacher pen or manage", () => {
    expect(quizzesHref(["onlineexams.view"])).toBe("/admin/quizzes");
    expect(quizzesHref(["onlineexams.write"])).toBe("/admin/quizzes");
    expect(quizzesHref(["onlineexams.manage"])).toBe("/admin/quizzes");
    expect(quizzesHref(["fees.view"])).toBeNull();
    expect(canOpenQuizzes([])).toBe(false);
    expect(canWriteQuizzes(["onlineexams.write"])).toBe(true);
    expect(canWriteQuizzes(["onlineexams.manage"])).toBe(true);
    expect(canWriteQuizzes(["onlineexams.view"])).toBe(false);
    expect(isTeacherScoped(["onlineexams.view", "onlineexams.write"])).toBe(true);
    expect(isTeacherScoped(["onlineexams.write", "onlineexams.manage"])).toBe(false);
  });

  it("changing: office anyone's, teacher only own, closed locked for all", () => {
    const draft = { status: "draft" as const, author_id: OTHER };
    const own = { status: "published" as const, author_id: ME };
    const closed = { status: "closed" as const, author_id: ME };
    expect(canChangeQuiz(["onlineexams.manage"], draft, ME)).toBe(true);
    expect(canChangeQuiz(["onlineexams.write"], draft, ME)).toBe(false);
    expect(canChangeQuiz(["onlineexams.write"], own, ME)).toBe(true);
    expect(canChangeQuiz(["onlineexams.view"], own, ME)).toBe(false);
    expect(canChangeQuiz(["onlineexams.manage"], closed, ME)).toBe(false);
  });

  it("results: author and office only, never view-only or another teacher", () => {
    expect(canSeeResults(["onlineexams.manage"], { author_id: OTHER }, ME)).toBe(true);
    expect(canSeeResults(["onlineexams.write"], { author_id: ME }, ME)).toBe(true);
    expect(canSeeResults(["onlineexams.write"], { author_id: OTHER }, ME)).toBe(false);
    expect(canSeeResults(["onlineexams.view"], { author_id: ME }, ME)).toBe(false);
  });

  it("builder keeps only approved MCQ/true-false and strips the answer key", () => {
    const bank = [
      { id: Q1, status: "approved", qtype: "mcq", text_en: "2+2?", text_ur: null, options: [{ key: "A", text_en: "4", text_ur: null }], marks: 2, topic: "Add", correct_option: "A", model_answer_en: null },
      { id: Q2, status: "draft", qtype: "mcq", text_en: "Draft", text_ur: null, options: [], marks: 1, topic: "", correct_option: "B", model_answer_en: null },
      { id: OTHER, status: "approved", qtype: "short", text_en: "Explain", text_ur: null, options: [], marks: 5, topic: "", correct_option: null, model_answer_en: "secret" },
    ] as never[];
    const approved = approvedForQuiz(bank);
    expect(approved.map((q) => q.id)).toEqual([Q1]);
    expect(JSON.stringify(approved)).not.toContain("correct_option");
    expect(JSON.stringify(approved)).not.toContain("model_answer");
    expect(JSON.stringify(approved)).not.toContain("secret");
  });

  it("schema: title, duration, window and picked questions", () => {
    expect(quizSchema(t).safeParse(base).success).toBe(true);
    // Browser form check passes a single ticked id as a string.
    expect(quizSchema(t).safeParse({ ...base, question_ids: Q1 }).success).toBe(true);
    expect(quizSchema(t).safeParse({ ...base, title_en: "", title_ur: "کوئز" }).success).toBe(true);
    expect(quizSchema(t).safeParse({ ...base, title_en: "" }).success).toBe(false);
    expect(quizSchema(t).safeParse({ ...base, duration_minutes: "0" }).success).toBe(false);
    expect(quizSchema(t).safeParse({ ...base, duration_minutes: "181" }).success).toBe(false);
    expect(quizSchema(t).safeParse({ ...base, duration_minutes: "1.5" }).success).toBe(false);
    expect(quizSchema(t).safeParse({ ...base, question_ids: [] }).success).toBe(false);
    expect(quizSchema(t).safeParse({ ...base, question_ids: [Q1, Q1] }).success).toBe(false);
    expect(quizSchema(t).safeParse({ ...base, question_ids: ["not-a-uuid"] }).success).toBe(false);
    expect(
      quizSchema(t).safeParse({ ...base, opens_at: "2026-12-29T09:00", closes_at: "2026-12-29T08:00" }).success,
    ).toBe(false);
    expect(
      quizSchema(t).safeParse({ ...base, opens_at: "2026-12-29T09:00", closes_at: "2026-12-29T10:00" }).success,
    ).toBe(true);
  });

  it("create body converts school-time window to ISO and blanks to null", () => {
    const parsed = quizSchema(t).parse({ ...base, opens_at: "2026-12-29T09:00" });
    const body = quizCreateBody(parsed);
    expect(body.class_id).toBe(CLASS_A);
    expect(body.duration_minutes).toBe(15);
    expect(body.opens_at).toBe("2026-12-29T04:00:00.000Z"); // Asia/Karachi UTC+5
    expect(body.closes_at).toBeNull();
    expect(body.title_ur).toBeNull();
    expect(body.question_ids).toEqual([Q1, Q2]);
  });

  it("update body carries the loaded question list; parser refuses junk", () => {
    const parsed = quizSchema(t).parse(base);
    const loaded = {
      title_en: "Fractions",
      title_ur: null,
      instructions_en: null,
      instructions_ur: null,
      duration_minutes: 15,
      opens_at: null,
      closes_at: null,
    };
    expect(quizUpdateBody(parsed, [Q1], loaded).expected_question_ids).toEqual([Q1]);
    expect(quizUpdateBody(parsed, [Q1], loaded).expected_fields).toEqual(loaded);
    expect(parseExpectedQuizFields(JSON.stringify(loaded))).toEqual(loaded);
    expect(parseExpectedQuizFields("")).toBeNull();
    expect(parseExpectedQuizFields(JSON.stringify({ ...loaded, duration_minutes: 0 }))).toBeNull();
    expect(quizErrorKey(409, "someone else changed this quiz's details; reload the page")).toBe(
      "oe.err.quizChanged",
    );
    expect(parseExpectedQuestionIds(JSON.stringify([Q1, Q2]))).toEqual([Q1, Q2]);
    expect(parseExpectedQuestionIds("")).toBeNull();
    expect(parseExpectedQuestionIds("[]")).toBeNull();
    expect(parseExpectedQuestionIds(JSON.stringify([Q1, Q1]))).toBeNull();
    expect(parseExpectedQuestionIds(JSON.stringify(["nope"]))).toBeNull();
    expect(quizErrorKey(409, "someone else changed this quiz's questions; reload the page")).toBe(
      "oe.err.quizChanged",
    );
  });

  it("answers are shaped: uuid questions, plain option keys, capped", () => {
    expect(answersBody({ [Q1]: "B", [Q2]: "true" })).toEqual([
      { quiz_question_id: Q1, selected_option: "B" },
      { quiz_question_id: Q2, selected_option: "true" },
    ]);
    expect(answersBody({ [Q1]: "Z", [Q2]: "yes", "not-a-uuid": "A" })).toEqual([]);
    expect(answersBody({})).toEqual([]);
  });

  it("countdown is display-only maths from the server expiry", () => {
    const expiry = "2026-12-28T10:15:00.000Z";
    expect(remainingMs(expiry, Date.parse("2026-12-28T10:00:00.000Z"))).toBe(15 * 60_000);
    expect(remainingMs(expiry, Date.parse("2026-12-28T10:20:00.000Z"))).toBe(0);
    expect(remainingMs("not-a-date", 0)).toBe(0);
    expect(countdownLabel(15 * 60_000)).toBe("15:00");
    expect(countdownLabel(61_000)).toBe("1:01");
    expect(countdownLabel(3_661_000)).toBe("1:01:01");
    expect(countdownLabel(0)).toBe("0:00");
  });

  it("status filter and plain refusal wording", () => {
    expect(statusParam("draft")).toBe("draft");
    expect(statusParam("archived")).toBeUndefined();
    expect(quizErrorKey(404, "quiz not found")).toBe("oe.err.notFound");
    expect(quizErrorKey(403, "denied")).toBe("oe.err.noAccess");
    expect(quizErrorKey(409, "this child already has an attempt for this quiz")).toBe("oe.err.alreadyStarted");
    expect(quizErrorKey(409, "quiz is not open")).toBe("oe.err.notOpen");
    expect(quizErrorKey(409, "attempt is already finished")).toBe("oe.err.finished");
    expect(quizErrorKey(409, "quiz already has attempts; close it instead")).toBe("oe.err.hasAttempts");
    expect(quizErrorKey(422, "every question must be an approved MCQ/true-false question")).toBe("oe.err.unapproved");
    expect(quizErrorKey(429, "too many")).toBe("oe.err.tooMany");
  });
});
