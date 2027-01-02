import { describe, expect, it } from "vitest";
import { en } from "@/messages/en";
import { roman } from "@/messages/roman";
import { ur } from "@/messages/ur";
import { parentMoreMenu } from "./bottom-menu";
import { parentMoreGroups } from "./more-groups";
import { navHref } from "./pwa";
import type { ShellMenuItem } from "@/lib/nav";

const item = (href: string): ShellMenuItem => ({ href, label: href });
const shape = (menu: ShellMenuItem[]) =>
  parentMoreGroups(menu).map((g) => [g.id, g.items.map((i) => i.href)]);

// QA probe (fix/parent-more-easy): edge cases beyond the slice test.
describe("parent More groups QA probe", () => {
  it("few-section school: bottom bar absorbs everything, More groups empty", () => {
    const menu = ["/parent", "/parent/attendance", "/parent/namaz", "/parent/more"].map(item);
    expect(parentMoreMenu(menu)).toEqual([]);
    expect(shape(parentMoreMenu(menu))).toEqual([]);
  });

  it("only namaz left for More: one Other group, one row (odd-row span case)", () => {
    const menu = ["/parent", "/parent/diary", "/parent/fees", "/parent/chat", "/parent/namaz", "/parent/more"].map(item);
    expect(shape(parentMoreMenu(menu))).toEqual([["other", ["/parent/namaz"]]]);
  });

  it("single-section groups: empty daily/study/other headings never render", () => {
    expect(shape(["/parent/exams"].map(item))).toEqual([["study", ["/parent/exams"]]]);
    expect(shape(["/parent/timetable"].map(item))).toEqual([["daily", ["/parent/timetable"]]]);
    expect(shape([])).toEqual([]);
  });

  it("unknown sections keep menu order inside Other, known ones still group", () => {
    const menu = ["/parent/transport", "/parent/namaz", "/parent/library", "/parent/lessons"].map(item);
    expect(shape(menu)).toEqual([
      ["daily", ["/parent/lessons"]],
      ["other", ["/parent/transport", "/parent/namaz", "/parent/library"]],
    ]);
  });

  it("bar sections handed in directly are kept under Other, never dropped", () => {
    const menu = ["/parent", "/parent/diary", "/parent/fees", "/parent/chat"].map(item);
    expect(shape(menu)).toEqual([["other", ["/parent", "/parent/diary", "/parent/fees", "/parent/chat"]]]);
  });

  it("two children: each grouped row carries the chosen child, none chosen stays bare", () => {
    const groups = parentMoreGroups(["/parent/attendance", "/parent/exams", "/parent/namaz"].map(item));
    const hrefs = (child: string | null) =>
      groups.flatMap((g) => g.items.map((i) => navHref(i.href, "child", child)));
    expect(hrefs("kid-1")).toEqual([
      "/parent/attendance?child=kid-1",
      "/parent/exams?child=kid-1",
      "/parent/namaz?child=kid-1",
    ]);
    expect(hrefs("kid-2").every((h) => h.endsWith("?child=kid-2"))).toBe(true);
    expect(hrefs(null)).toEqual(["/parent/attendance", "/parent/exams", "/parent/namaz"]);
  });

  it("group headings exist in EN, Roman Urdu and Urdu", () => {
    for (const key of ["pp.more.group.daily", "pp.more.group.study", "pp.more.group.other"] as const) {
      expect(en[key]?.length).toBeGreaterThan(0);
      expect(roman[key]?.length).toBeGreaterThan(0);
      expect(ur[key]?.length).toBeGreaterThan(0);
    }
  });
});
