import { describe, expect, it } from "vitest";
import { canManageTutor, canViewTutor, parseCitations, tutorErrorKey } from "./rules";

describe("ai tutor rules", () => {
  it("view and manage are separate permissions", () => {
    expect(canViewTutor(["aitutor.view"])).toBe(true);
    expect(canManageTutor(["aitutor.view"])).toBe(false);
    expect(canManageTutor(["aitutor.manage"])).toBe(true);
    expect(canViewTutor([])).toBe(false);
  });

  it("refusals become plain words", () => {
    expect(tutorErrorKey(429, "daily question limit")).toBe("tutor.err.limit");
    expect(tutorErrorKey(403, "the AI tutor is switched off by your school")).toBe("tutor.err.off");
    expect(tutorErrorKey(403, "module not enabled")).toBe("tutor.err.noAccess");
    expect(tutorErrorKey(404, "child not found")).toBe("tutor.err.notFound");
    expect(tutorErrorKey(422, "too short")).toBe("tutor.err.question");
  });

  it("citations parse defensively", () => {
    const good = JSON.stringify([
      { kind: "lesson", id: "x", subject_id: "y", subject_name: "Math", title: "Fractions" },
      { kind: 3 },
      "junk",
    ]);
    expect(parseCitations(good)).toHaveLength(1);
    expect(parseCitations("not json")).toEqual([]);
    expect(parseCitations(undefined)).toEqual([]);
  });
});
