import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Parent home is daily-first: identity (name/class) stays on top so a
// multi-child parent knows whose screen this is, then today/fees/actions/
// notices/diary, and only then the admission-number/campus reference facts.
// Source-order guard, same pattern as lib/flag-routes.test.ts.
const source = readFileSync(join(process.cwd(), "components/parent/api-parent-home.tsx"), "utf8");
const page = source.slice(source.indexOf("ApiParentHomePage"), source.indexOf("async function ChildCard"));

describe("parent home order", () => {
  it("puts daily cards and actions before admission/campus details", () => {
    const order = [
      "<ChildCard",
      "<TodayCard",
      "<FeesCard",
      "<TaskTiles",
      "<ParentAnnouncementsCard",
      "<ParentDiaryCard",
      "<ChildDetails",
    ].map((marker) => page.indexOf(marker));
    expect(order.every((index) => index >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("keeps admission number and campus out of the top identity card", () => {
    const identity = source.slice(source.indexOf("async function ChildCard"), source.indexOf("async function ChildDetails"));
    expect(identity).not.toContain("pp.admissionNo");
    expect(identity).not.toContain("pp.campus");
    const details = source.slice(source.indexOf("async function ChildDetails"), source.indexOf("async function TodayCard"));
    expect(details).toContain("pp.admissionNo");
    expect(details).toContain("pp.campus");
    expect(details).toContain('data-testid="child-details"');
  });
});
