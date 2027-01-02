import { describe, expect, it } from "vitest";
import { parentMoreMenu } from "./bottom-menu";
import { parentMoreGroups } from "./more-groups";
import { navHref } from "./pwa";
import type { ShellMenuItem } from "@/lib/nav";

const item = (href: string): ShellMenuItem => ({ href, label: href });

// Every section parentMenu can build, in menu order.
const FULL_MENU = [
  "/parent",
  "/parent/attendance",
  "/parent/fees",
  "/parent/chat",
  "/parent/namaz",
  "/parent/announcements",
  "/parent/diary",
  "/parent/timetable",
  "/parent/exams",
  "/parent/certificates",
  "/parent/syllabus",
  "/parent/lessons",
  "/parent/live-classes",
  "/parent/quizzes",
  "/parent/tutor",
  "/parent/more",
].map(item);

describe("parent More page groups", () => {
  it("groups the full More list daily first, then study, then other", () => {
    const groups = parentMoreGroups(parentMoreMenu(FULL_MENU));
    expect(groups.map((g) => [g.id, g.items.map((i) => i.href)])).toEqual([
      [
        "daily",
        ["/parent/attendance", "/parent/announcements", "/parent/timetable", "/parent/lessons", "/parent/live-classes"],
      ],
      ["study", ["/parent/exams", "/parent/syllabus", "/parent/quizzes", "/parent/tutor", "/parent/certificates"]],
      ["other", ["/parent/namaz"]],
    ]);
  });

  it("covers every More href exactly once, whatever the school switched on", () => {
    for (let mask = 0; mask < 1 << FULL_MENU.length; mask += 1) {
      const menu = FULL_MENU.filter((_, i) => mask & (1 << i));
      const more = parentMoreMenu(menu);
      const grouped = parentMoreGroups(more).flatMap((g) => g.items.map((i) => i.href));
      expect([...grouped].sort()).toEqual(more.map((i) => i.href).sort());
      expect(new Set(grouped).size).toBe(grouped.length);
    }
  });

  it("an unknown future section still appears, under other, never dropped", () => {
    const groups = parentMoreGroups(["/parent/exams", "/parent/transport", "/parent/attendance"].map(item));
    expect(groups.map((g) => [g.id, g.items.map((i) => i.href)])).toEqual([
      ["daily", ["/parent/attendance"]],
      ["study", ["/parent/exams"]],
      ["other", ["/parent/transport"]],
    ]);
  });

  it("empty groups are left out and an empty list stays empty", () => {
    expect(parentMoreGroups([])).toEqual([]);
    expect(parentMoreGroups(["/parent/namaz"].map(item)).map((g) => g.id)).toEqual(["other"]);
  });

  it("grouped rows keep the chosen child in their link", () => {
    const hrefs = parentMoreGroups(parentMoreMenu(FULL_MENU)).flatMap((g) =>
      g.items.map((i) => navHref(i.href, "child", "kid-2")),
    );
    expect(hrefs).toHaveLength(11);
    expect(hrefs.every((href) => href.endsWith("?child=kid-2"))).toBe(true);
  });
});
