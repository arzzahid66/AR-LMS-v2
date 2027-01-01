import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { PARENT_GRID, PARENT_SHELL } from "./shell";

// Parent pages were each capped max-w-md (448px), so on desktop they sat in a
// narrow phone column with the rest of the screen empty and task-tile labels
// wrapping. One shared shell now: full width up to a readable desktop measure,
// phone column unchanged (the cap never binds at 360px). Source guard, same
// pattern as lib/parent/home-order.test.ts.
const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");

// Every parent surface that lays out a page. Chat (two panes), timetable
// (week grid) and live classes (video measure) are deliberately wider and
// keep their own width; the mock attendance calendar card keeps max-w-md so
// square day cells cannot balloon (see components/parent/parent-attendance).
const SHELL_PAGES = [
  "components/parent/api-parent-home.tsx",
  "components/parent/api-pages.tsx",
  "components/parent/api-attendance.tsx",
  "components/parent/api-fees.tsx",
  "components/parent/api-leave.tsx",
  "components/announcements/parent.tsx",
  "components/diary/parent.tsx",
  "components/exams/parent.tsx",
  "components/certificates/parent.tsx",
  "components/syllabus/parent.tsx",
  "components/namaz/parent.tsx",
  "components/aitutor/parent.tsx",
  "components/lms/parent.tsx",
  "components/onlineexams/parent.tsx",
  "app/(parent)/layout.tsx",
  "app/(parent)/parent/fees/online/page.tsx",
];

describe("parent page shell", () => {
  it("widens past the phone column on desktop, full width on phone", () => {
    for (const shell of [PARENT_SHELL, PARENT_GRID]) {
      expect(shell).toContain("w-full");
      expect(shell).toContain("max-w-5xl");
      expect(shell).not.toContain("max-w-md");
    }
    expect(PARENT_GRID).toContain("lg:grid-cols-2");
  });

  it("is the one width every parent page uses (no copied max-w-md column)", () => {
    for (const page of SHELL_PAGES) {
      const source = read(page);
      expect(source, page).toMatch(/PARENT_(SHELL|GRID)/);
      expect(source, page).not.toContain("max-w-md");
    }
  });

  it("keeps the offline banner and mobile timetable list on the same measure", () => {
    expect(read("components/parent/pwa.tsx")).not.toContain("max-w-md");
    expect(read("components/timetable/parent.tsx")).not.toContain("max-w-md");
  });

  // QA probe: the mock-mode parent pages hard-code the measure instead of
  // importing PARENT_SHELL, so the SHELL_PAGES guard above cannot see them
  // drift back to a phone column. Mock attendance keeps max-w-md on its
  // calendar card only (square cells must not balloon).
  it("keeps the mock-mode parent pages on the same measure", () => {
    for (const page of ["components/parent/parent-home.tsx", "components/parent/parent-fees.tsx"]) {
      const source = read(page);
      expect(source, page).toContain("max-w-5xl");
      expect(source, page).not.toContain("max-w-md");
    }
    expect(read("components/parent/parent-attendance.tsx")).toContain("max-w-5xl");
  });
});
