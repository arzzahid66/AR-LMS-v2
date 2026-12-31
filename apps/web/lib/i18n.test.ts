import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { en } from "@/messages/en";
import { ur } from "@/messages/ur";
import { getDir, getHtmlLang, getLocale, getT, resolveLocale } from "./i18n";
import { roman } from "@/messages/roman";

describe("getT", () => {
  it("returns the string and fills placeholders", () => {
    const t = getT("en");
    expect(t("nav.students")).toBe("Students");
    expect(t("app.poweredBy", { name: "X" })).toBe("Powered by X");
  });

  it("returns Urdu for translated core keys, placeholders filled", () => {
    const t = getT("ur");
    expect(t("nav.students")).toBe("طلبہ");
    expect(t("auth.signIn")).toBe("سائن ان کریں");
    expect(t("dash.presentOf", { present: "12", total: "30" })).toContain("12");
    expect(t("dash.presentOf", { present: "12", total: "30" })).not.toContain("{");
  });

  it("deep screens are translated, not English fallback", () => {
    // feature/i18n-deep: question bank, shop, payroll, online exams, AI
    // quiz/tutor, LMS, website, certificates, ID cards, syllabus, namaz.
    for (const key of ["qb.title", "shop.desc", "pr.title", "oe.desc", "tutor.parentDesc",
      "lms.desc", "website.title", "cert.desc", "id.desc", "syl.desc", "namaz.parentDesc"] as const) {
      expect(getT("ur")(key), key).not.toBe(en[key]);
      expect(getT("roman")(key), key).not.toBe(en[key]);
    }
    expect(getT("ur")("qb.marksLine", { marks: "5" })).toContain("5");
    expect(getT("roman")("qb.marksLine", { marks: "5" })).not.toContain("{");
  });
});

describe("locale resolution (Urdu is opt-in, English is the default)", () => {
  it("only an exact 'ur' opts in", () => {
    expect(resolveLocale("ur")).toBe("ur");
    expect(resolveLocale("roman")).toBe("roman");
    expect(resolveLocale("en")).toBe("en");
    expect(resolveLocale(undefined)).toBe("en");
    expect(resolveLocale(null)).toBe("en");
    expect(resolveLocale("")).toBe("en");
    expect(resolveLocale("UR")).toBe("en");
    expect(resolveLocale("ur-PK")).toBe("en");
    expect(resolveLocale("../../etc")).toBe("en");
  });

  it("defaults to English on the server (no document/cookie)", () => {
    expect(getLocale()).toBe("en");
  });

  it("Urdu is RTL, English is LTR", () => {
    expect(getDir("ur")).toBe("rtl");
    expect(getDir("en")).toBe("ltr");
    expect(getDir("roman")).toBe("ltr");
    expect(getHtmlLang("roman")).toBe("ur-Latn");
    expect(getT("roman")("nav.students")).not.toBe("Students");
  });
});

describe("ur.ts and roman.ts parity with en.ts", () => {
  it("every translated key is a real English key (no invented keys)", () => {
    for (const key of Object.keys(ur)) expect(en).toHaveProperty(key);
    for (const key of Object.keys(roman)) expect(en).toHaveProperty(key);
  });

  it("placeholders match the English string exactly", () => {
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const dict of [ur, roman]) {
      for (const [key, value] of Object.entries(dict)) {
        expect(placeholders(value), key).toEqual(placeholders(en[key as keyof typeof en]));
      }
    }
  });

  it("full coverage: every English key is translated in both, none empty", () => {
    // scripts/i18n-diff.mjs reports the same counts from the shell.
    for (const dict of [ur, roman]) {
      expect(Object.keys(dict).length).toBe(Object.keys(en).length);
      for (const key of Object.keys(en)) expect(dict).toHaveProperty(key);
      for (const value of Object.values(dict)) expect(value.trim().length).toBeGreaterThan(0);
    }
  });
});

describe("server-rendered headings follow the chosen language", () => {
  it("student-detail headings are translated in Urdu and Roman, not English", () => {
    for (const key of ["acd.detail.guardians", "acd.detail.siblings", "acd.detail.statusTitle", "acd.detail.enrollment"] as const) {
      expect(getT("ur")(key), key).not.toBe(en[key]);
      expect(getT("roman")(key), key).not.toBe(en[key]);
    }
  });

  it("no bare getT() outside client components (it renders English on the server)", () => {
    // A bare getT() reads document.cookie, which does not exist during
    // server rendering, so a server component using it always shows
    // English headings/labels in Urdu/Roman mode. Server components use
    // getServerT(); shared components take an optional locale prop.
    const offenders: string[] = [];
    let scanned = 0;
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.tsx?$/.test(entry.name) && !entry.name.includes(".test.")) {
          scanned += 1;
          const source = readFileSync(path, "utf8");
          if (/^\s*["']use client["']/.test(source)) continue;
          if (/\bgetT\(\)/.test(source)) offenders.push(path);
        }
      }
    };
    walk(join(process.cwd(), "app"));
    walk(join(process.cwd(), "components"));
    expect(scanned).toBeGreaterThan(400); // the scan itself must not silently find nothing
    expect(offenders).toEqual([]);
  });
});
