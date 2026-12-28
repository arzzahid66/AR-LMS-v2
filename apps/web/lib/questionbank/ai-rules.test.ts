import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import {
  aiErrorKey,
  aiGenerateBody,
  aiGenerateSchema,
  aiStatusParam,
  aiUsage,
  aiUsagePct,
  parseAiQTypes,
  type AiGenerateForm,
} from "./ai-rules";

const t = getT();
const CLASS = "11111111-1111-4111-8111-111111111111";
const SUBJECT = "22222222-2222-4222-8222-222222222222";
const LESSON = "33333333-3333-4333-8333-333333333333";
const TEXT = "Photosynthesis is how plants make food from sunlight and water. ".repeat(6);

const baseForm: AiGenerateForm = {
  class_id: CLASS,
  subject_id: SUBJECT,
  topic: "Plants",
  source: "text",
  lesson_id: "",
  source_text: TEXT,
  count: "10",
  qtypes_json: JSON.stringify(["mcq", "true_false", "short"]),
  difficulty: "easy",
  marks: "1",
};

describe("ai quiz draft generate schema", () => {
  it("pasted text: body carries text only, never a lesson", () => {
    const parsed = aiGenerateSchema(t).safeParse(baseForm);
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    const body = aiGenerateBody(parsed.data);
    expect(body.source_text).toBe(TEXT);
    expect(body.lesson_id).toBeNull();
    expect(body.count).toBe(10);
    expect(body.qtypes).toEqual(["mcq", "true_false", "short"]);
  });

  it("lesson source: body carries the lesson only, pasted text dropped", () => {
    const parsed = aiGenerateSchema(t).safeParse({
      ...baseForm,
      source: "lesson",
      lesson_id: LESSON,
      source_text: TEXT,
    });
    expect(parsed.success).toBe(true);
    if (!parsed.success) return;
    const body = aiGenerateBody(parsed.data);
    expect(body.lesson_id).toBe(LESSON);
    expect(body.source_text).toBeNull();
  });

  it("thin text, over-long text, missing lesson, bad count and no types are refused plainly", () => {
    const schema = aiGenerateSchema(t);
    const thin = schema.safeParse({ ...baseForm, source_text: "Too short." });
    expect(thin.success).toBe(false);
    if (!thin.success) expect(thin.error.issues[0].message).toContain("at least 200");
    expect(schema.safeParse({ ...baseForm, source_text: "x".repeat(20_001) }).success).toBe(false);
    expect(schema.safeParse({ ...baseForm, source: "lesson", lesson_id: "" }).success).toBe(false);
    expect(schema.safeParse({ ...baseForm, source: "lesson", lesson_id: "not-a-uuid" }).success).toBe(false);
    expect(schema.safeParse({ ...baseForm, count: "0" }).success).toBe(false);
    expect(schema.safeParse({ ...baseForm, count: "21" }).success).toBe(false);
    expect(schema.safeParse({ ...baseForm, count: "2.5" }).success).toBe(false);
    expect(schema.safeParse({ ...baseForm, qtypes_json: "[]" }).success).toBe(false);
    expect(schema.safeParse({ ...baseForm, class_id: "" }).success).toBe(false);
    expect(schema.safeParse({ ...baseForm, topic: "  " }).success).toBe(false);
  });

  it("types are de-duplicated and unknown values dropped", () => {
    expect(parseAiQTypes(JSON.stringify(["short", "mcq", "short", "long", 7]))).toEqual(["mcq", "short"]);
    expect(parseAiQTypes("not json")).toEqual([]);
    expect(parseAiQTypes("{}")).toEqual([]);
  });
});

describe("ai quiz draft usage meter", () => {
  it("reads today's counts and limits; full only when a limit is reached", () => {
    const usage = aiUsage({
      user_generations_today: 3,
      user_daily_limit: 10,
      school_generations_today: 20,
      school_daily_limit: 20,
      school_drafts_today: 55,
      school_drafts_daily_limit: 200,
    });
    expect(usage).toMatchObject({ userUsed: 3, userLimit: 10, schoolUsed: 20, draftsUsed: 55, full: true });
    expect(aiUsage({ user_generations_today: 1, user_daily_limit: 10 }).full).toBe(false);
    expect(aiUsage(undefined)).toMatchObject({ userUsed: 0, userLimit: 0, full: false });
    expect(aiUsage({ user_generations_today: -2, user_daily_limit: Number.NaN }).userUsed).toBe(0);
  });

  it("bar width is clamped 0-100", () => {
    expect(aiUsagePct(0, 10)).toBe(0);
    expect(aiUsagePct(5, 10)).toBe(50);
    expect(aiUsagePct(15, 10)).toBe(100);
    expect(aiUsagePct(5, 0)).toBe(0);
  });
});

describe("ai quiz draft filters and refusals", () => {
  it("status filter accepts only the three states", () => {
    expect(aiStatusParam("draft")).toBe("draft");
    expect(aiStatusParam("accepted")).toBe("accepted");
    expect(aiStatusParam("all")).toBeUndefined();
    expect(aiStatusParam("pending")).toBeUndefined();
    expect(aiStatusParam(undefined)).toBeUndefined();
  });

  it("refusals map to plain words, never the raw detail", () => {
    expect(aiErrorKey(429, "daily draft-question limit reached")).toBe("qb.ai.err.limit");
    expect(aiErrorKey(404, "draft not found")).toBe("qb.ai.err.notFound");
    expect(aiErrorKey(403, "feature off")).toBe("qb.ai.err.noAccess");
    expect(aiErrorKey(409, "a question with the same text already exists")).toBe("qb.ai.err.duplicate");
    expect(aiErrorKey(409, "a accepted draft cannot be rejected")).toBe("qb.ai.err.state");
    expect(aiErrorKey(422, "not enough lesson text to draft questions from")).toBe("qb.ai.err.thin");
    expect(aiErrorKey(422, "subject not taught in this class")).toBe("qb.err.notTaught");
    expect(aiErrorKey(500, "boom")).toBe("qb.ai.err.generic");
  });
});
