import { describe, expect, it } from "vitest";
import { parentBottomMenu, parentMoreMenu } from "./bottom-menu";
import type { ShellMenuItem } from "@/lib/nav";

const item = (href: string): ShellMenuItem => ({ href, label: href });
const FULL = [
  "/parent",
  "/parent/attendance",
  "/parent/fees",
  "/parent/chat",
  "/parent/namaz",
  "/parent/announcements",
  "/parent/diary",
  "/parent/timetable",
  "/parent/exams",
  "/parent/more",
].map(item);

describe("parent phone bottom bar", () => {
  it("carries four daily tabs + More, never a scrolling dozen", () => {
    expect(parentBottomMenu(FULL).map((i) => i.href)).toEqual([
      "/parent",
      "/parent/diary",
      "/parent/fees",
      "/parent/chat",
      "/parent/more",
    ]);
  });

  it("More page lists exactly the sections the bar leaves out", () => {
    expect(parentMoreMenu(FULL).map((i) => i.href)).toEqual([
      "/parent/attendance",
      "/parent/namaz",
      "/parent/announcements",
      "/parent/timetable",
      "/parent/exams",
    ]);
  });

  it("a small school fills the bar from its own menu and More stays last", () => {
    const small = ["/parent", "/parent/diary", "/parent/more"].map(item);
    expect(parentBottomMenu(small).map((i) => i.href)).toEqual(["/parent", "/parent/diary", "/parent/more"]);
    expect(parentMoreMenu(small)).toEqual([]);
  });
});
