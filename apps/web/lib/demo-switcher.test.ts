import { describe, expect, it } from "vitest";
import { showDemoSchoolSwitcher } from "./demo-switcher";

describe("showDemoSchoolSwitcher", () => {
  it("hides the demo school switcher in production", () => {
    expect(showDemoSchoolSwitcher({ FSS_ENV: "production" })).toBe(false);
  });

  it("keeps it only in local dev (fail-closed)", () => {
    expect(showDemoSchoolSwitcher({ FSS_ENV: "local" })).toBe(true);
    expect(showDemoSchoolSwitcher({})).toBe(false);
    expect(showDemoSchoolSwitcher({ FSS_ENV: "staging" })).toBe(false);
  });
});
