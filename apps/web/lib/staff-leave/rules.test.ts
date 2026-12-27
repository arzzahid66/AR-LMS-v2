import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import { noteSchema } from "@/lib/leave/rules";
import { decideOpen, staffAskErrorKey, staffDecideError } from "@/lib/staff-leave/rules";

describe("staff leave refusals", () => {
  it("says a refused own request in plain words", () => {
    expect(staffAskErrorKey(429, "too many requests today; try tomorrow")).toBe("lv.err.dayLimit");
    expect(staffAskErrorKey(409, "these days overlap another waiting or approved request of yours")).toBe("slv.err.overlap");
    expect(staffAskErrorKey(409, "too many requests are waiting for the school already")).toBe("lv.err.waiting");
    expect(staffAskErrorKey(409, "leave cannot be asked for now")).toBe("slv.err.cannot");
    expect(staffAskErrorKey(422, "choose days from 2026-12-23 to 2027-02-24")).toBe("lv.err.range");
    expect(staffAskErrorKey(403, "not allowed")).toBe("lv.err.off");
  });
  it("says when the office screen has to be reloaded", () => {
    expect(staffDecideError(409, "this request was changed by someone else; reload it")).toEqual({ key: "lv.err.stale", reload: true });
    expect(staffDecideError(403, "you cannot decide your own leave request")).toEqual({ key: "slv.own", reload: true });
    expect(staffDecideError(409, "the staff member withdrew this request")).toEqual({ key: "slv.err.withdrawn", reload: true });
    expect(staffDecideError(409, "the last day has passed, so the decision stays")).toEqual({ key: "lv.err.passed", reload: true });
    expect(staffDecideError(409, "the staff member is not active now")).toEqual({ key: "slv.err.inactive", reload: true });
    expect(staffDecideError(409, "these days overlap another waiting or approved request for this person")).toEqual({
      key: "slv.err.schoolOverlap",
      reload: false,
    });
  });
  it("never offers decide buttons on one's own request or after a stale answer", () => {
    expect(decideOpen({ can_decide: true, own_request: false }, undefined)).toBe(true);
    expect(decideOpen({ can_decide: true, own_request: true }, undefined)).toBe(false);
    expect(decideOpen({ can_decide: false, own_request: false }, undefined)).toBe(false);
    expect(decideOpen({ can_decide: true, own_request: false }, true)).toBe(false);
  });
  it("needs a note to reject, worded for the staff member", () => {
    const schema = noteSchema(getT(), "slv.err.note");
    expect(schema.safeParse("   ").success).toBe(false);
    expect(schema.safeParse(" Exams ").data).toBe("Exams");
  });
});
