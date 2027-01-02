import { describe, expect, it } from "vitest";
import { parentBottomMenu, parentMoreMenu } from "./bottom-menu";
import type { ShellMenuItem } from "@/lib/nav";
import { getT } from "@/lib/i18n";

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

  it("Certificates hypothetical: sparse school fills it into a five-tab bar, label whole", () => {
    // Certificates is not a daily tab, but the fill-in can dock it when a
    // school has few sections. Worst real case is five tabs (64.4px cells
    // at 360px): "Certificates" (12 chars) steps to the 9px tier and
    // measures 48.8px, whole with margin — no shorter wording needed.
    // With a fuller menu it stays on More, never crowding the daily tabs.
    for (const locale of ["en", "roman", "ur"] as const) {
      const t = getT(locale);
      const sparse: ShellMenuItem[] = [
        { href: "/parent", label: t("nav.home") },
        { href: "/parent/fees", label: t("nav.fees") },
        { href: "/parent/certificates", label: t("nav.certificates"), shortLabel: t("nav.certificatesShort") },
        { href: "/parent/syllabus", label: t("nav.syllabus"), shortLabel: t("nav.syllabusShort") },
        { href: "/parent/more", label: t("pp.more") },
      ];
      const bar = parentBottomMenu(sparse);
      expect(bar.map((i) => i.href)).toEqual([
        "/parent",
        "/parent/fees",
        "/parent/certificates",
        "/parent/syllabus",
        "/parent/more",
      ]);
      const dock = bar[2].shortLabel ?? bar[2].label;
      expect(dock.length, `${locale} certificates dock "${dock}"`).toBeLessThanOrEqual(locale === "ur" ? 13 : 12);
    }
    const full = [...FULL.slice(0, -1), item("/parent/certificates"), item("/parent/more")];
    expect(parentBottomMenu(full).map((i) => i.href)).not.toContain("/parent/certificates");
    expect(parentMoreMenu(full).map((i) => i.href)).toContain("/parent/certificates");
  });

  it("a small school fills the bar from its own menu and More stays last", () => {
    const small = ["/parent", "/parent/diary", "/parent/more"].map(item);
    expect(parentBottomMenu(small).map((i) => i.href)).toEqual(["/parent", "/parent/diary", "/parent/more"]);
    expect(parentMoreMenu(small)).toEqual([]);
  });
});
