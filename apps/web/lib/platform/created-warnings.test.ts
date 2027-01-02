import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import { parseCreatedWarnings } from "./created-warnings";

describe("created-school warnings", () => {
  it("keeps every warning the API sent, in order, verbatim", () => {
    const warnings = [
      "School code link fss02.example.com was not created: that hostname already exists as a active domain of another school, so ?school=FSS02 will not reach this school until that domain is removed.",
      "Second warning.",
    ];
    expect(parseCreatedWarnings(JSON.stringify(warnings))).toEqual(warnings);
  });

  it("no warnings, or a malformed payload, shows nothing", () => {
    expect(parseCreatedWarnings(undefined)).toEqual([]);
    expect(parseCreatedWarnings("[]")).toEqual([]);
    expect(parseCreatedWarnings("not json")).toEqual([]);
    expect(parseCreatedWarnings(JSON.stringify([42, "", "  ", null]))).toEqual([]);
    expect(parseCreatedWarnings(JSON.stringify("one warning"))).toEqual([]);
  });

  it("the warning box heading and note exist in all three locales", () => {
    for (const key of ["platform.created.warningsTitle", "platform.created.warningsNote"] as const) {
      const en = getT("en")(key);
      expect(en.trim().length, key).toBeGreaterThan(0);
      expect(getT("ur")(key), key).not.toBe(en);
      expect(getT("roman")(key), key).not.toBe(en);
    }
  });
});
