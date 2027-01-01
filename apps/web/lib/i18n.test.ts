import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { en } from "@/messages/en";
import { ur } from "@/messages/ur";
import { detailOrPlain, getDir, getHtmlLang, getLocale, getT, resolveLocale } from "./i18n";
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

describe("server-action error messages follow the chosen language", () => {
  it("client render reads the server locale via useT(), not bare getT()", () => {
    // A client component's first HTML is server-rendered, where bare
    // getT() cannot read the locale cookie and renders English until
    // hydration swaps it (the Urdu/Roman flash). Render-path calls use
    // useT() (LocaleProvider in the root layout carries the server
    // locale). Event handlers/offline wrappers take that t too — pinned
    // by the bare-getT() guard below.
    const offenders: string[] = [];
    let scanned = 0;
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.tsx$/.test(entry.name) && !entry.name.includes(".test.")) {
          const source = readFileSync(path, "utf8");
          if (!/^\s*["']use client["']/.test(source)) continue;
          scanned += 1;
          if (/const t = getT\(\);/.test(source) || /\{getT\(\)\(/.test(source)) offenders.push(path);
        }
      }
    };
    walk(join(process.cwd(), "app"));
    walk(join(process.cwd(), "components"));
    expect(scanned).toBeGreaterThan(100);
    expect(offenders).toEqual([]);
    const layout = readFileSync(join(process.cwd(), "app", "layout.tsx"), "utf8");
    expect(layout).toContain("<LocaleProvider locale={locale}>");
    // No-cookie requests follow the school's default_locale everywhere
    // (layout, headings, actions) via getServerLocale — not cookie-only.
    const server = readFileSync(join(process.cwd(), "lib", "i18n-server.ts"), "utf8");
    expect(server).toContain("default_locale");
    expect(server).toContain("jar.has(LOCALE_COOKIE)");
    expect(layout).toContain("await getServerLocale()");
  });

  it("no bare getT() in server actions or server-only lib files", () => {
    // Server actions run on the server, where a bare getT() cannot read the
    // locale cookie and always answers in English — including every mapped
    // API refusal (the *ErrorKey tables) and validation message. Actions use
    // await getServerT(). Client wrappers (lib/chat/offline.ts,
    // lib/fee-desk/offline.ts) take the caller's useT() instead.
    const offenders: string[] = [];
    let scanned = 0;
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.tsx?$/.test(entry.name) && !entry.name.includes(".test.")) {
          const source = readFileSync(path, "utf8");
          if (!/^\s*["']use server["']/.test(source) && !source.includes('"server-only"')) continue;
          scanned += 1;
          if (/\bgetT\(\)/.test(source)) offenders.push(path);
        }
      }
    };
    walk(join(process.cwd(), "lib"));
    walk(join(process.cwd(), "app"));
    expect(scanned).toBeGreaterThan(30); // the scan itself must not silently find nothing
    expect(offenders).toEqual([]);
  });

  it("no raw API detail is interpolated into a user-facing message", () => {
    // Unmapped API detail is English only; it may reach the user only through
    // detailOrPlain (English mode), never as a {detail} interpolation or a
    // directly displayed issue.message in Urdu/Roman.
    const offenders: string[] = [];
    let scanned = 0;
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.tsx?$/.test(entry.name) && !entry.name.includes(".test.")) {
          scanned += 1;
          if (path.endsWith(join("lib", "i18n.ts"))) continue; // detailOrPlain itself
          const source = readFileSync(path, "utf8");
          // {detail} / {detail: r.detail} / {detail: "..."} — not an already
          // translated server message passed as a variable (roleError), and
          // not CustomEvent payloads.
          if (/,\s*\{\s*detail\s*\}/.test(source) || /\{\s*detail:\s*(r\.detail|detail\b|")/.test(source)) offenders.push(path);
          // Zod issue.message in lib comes from t-built schemas; only a
          // component displaying an API issue needs the English-mode gate.
          if (!path.includes(join("lib", "")) && /issue\.message/.test(source) && !source.includes('getLocale() === "en"')) offenders.push(path);
        }
      }
    };
    walk(join(process.cwd(), "lib"));
    walk(join(process.cwd(), "components"));
    walk(join(process.cwd(), "app"));
    expect(scanned).toBeGreaterThan(500);
    expect(offenders).toEqual([]);
  });

  it("detailOrPlain keeps API detail in English, plain refusal in Urdu/Roman", () => {
    const detail = "some unmapped refusal";
    expect(detailOrPlain(getT("en"), "en", "sch.err.rejected", "sch.err.rejectedPlain", detail)).toContain(detail);
    for (const locale of ["ur", "roman"] as const) {
      const text = detailOrPlain(getT(locale), locale, "sch.err.rejected", "sch.err.rejectedPlain", detail);
      expect(text).not.toContain(detail);
      expect(text).not.toBe(en["sch.err.rejectedPlain"]);
    }
    expect(detailOrPlain(getT("en"), "en", "sch.err.rejected", "sch.err.rejectedPlain", "")).toBe(
      en["sch.err.rejectedPlain"],
    );
  });

  it("Urdu alert leading beats the sized-text utilities in globals.css", () => {
    // html[lang="ur"] [role="alert"] and html[lang="ur"] .text-sm have equal
    // specificity, so the alert rule only wins while it comes later — coming
    // first silently squeezed multi-line Urdu refusals to 1.85.
    const css = readFileSync(join(process.cwd(), "app", "globals.css"), "utf8");
    const sized = css.indexOf('html[lang="ur"] .text-sm');
    const alert = css.indexOf('html[lang="ur"] [role="alert"]');
    expect(sized).toBeGreaterThan(-1);
    expect(alert).toBeGreaterThan(sized);
    expect(css.slice(alert, alert + 120)).toMatch(/line-height:\s*2\.[2-9]/);
  });

  it("stale full-list forms carry the loaded list and actions send it", () => {
    // Class subjects + grade bands replace the whole list: the form must carry
    // the loaded list and the action must send it as expected_*, or a stale
    // page silently restores a removed item. The API refuses a missing list.
    const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
    expect(read("components/students/forms.tsx")).toContain('name="expected_subject_ids"');
    expect(read("lib/students/actions.ts")).toContain("expected_subject_ids");
    expect(read("components/exams/forms.tsx")).toContain('name="expected_grade_bands"');
    expect(read("lib/exams/actions.ts")).toContain("expected_grade_bands");
    // Exam metadata replace: same guard, loaded fields in a hidden field.
    expect(read("components/exams/forms.tsx")).toContain('name="expected_exam"');
    expect(read("lib/exams/actions.ts")).toContain("parseExpectedExam");
    // Marks bulk-upsert: same guard, loaded sheet in a hidden field.
    expect(read("components/exams/forms.tsx")).toContain('name="expected_marks"');
    expect(read("lib/exams/actions.ts")).toContain("expected_marks");
    expect(read("lib/exams/rules.ts")).toContain("expected_entries");
    // Paper composition + online-quiz snapshot replace: same guard.
    expect(read("components/questionbank/compose.tsx")).toContain('name="expected_composition_json"');
    expect(read("lib/questionbank/actions.ts")).toContain("expected_composition_json");
    expect(read("lib/questionbank/rules.ts")).toContain("expected_sections");
    expect(read("components/onlineexams/forms.tsx")).toContain('name="expected_question_ids"');
    expect(read("lib/onlineexams/actions.ts")).toContain("expected_question_ids");
    expect(read("lib/onlineexams/rules.ts")).toContain("expected_question_ids");
    expect(read("components/onlineexams/forms.tsx")).toContain('name="expected_fields"');
    expect(read("components/questionbank/forms.tsx")).toContain('name="expected_fields"');
    expect(read("lib/onlineexams/actions.ts")).toContain("parseExpectedQuizFields");
    expect(read("lib/questionbank/actions.ts")).toContain("parseExpectedPaperFields");
    for (const key of [
      "acd.err.classSubjectsChanged",
      "ex.err.gradeBandsChanged",
      "ex.err.examChanged",
      "ex.err.marksChanged",
      "qb.err.compositionChanged",
      "oe.err.quizChanged",
    ] as const) {
      expect(getT("ur")(key), key).not.toBe(en[key]);
      expect(getT("roman")(key), key).not.toBe(en[key]);
    }
  });

  it("no bare getT() anywhere but useT()'s outside-provider fallback", () => {
    // Bare getT() reads only the switcher's cookie. On a no-cookie
    // Urdu/Roman-default school the screen follows default_locale, so a
    // confirm/alert/offline-lost message from bare getT() spoke English
    // inside an Urdu screen. Handlers and offline wrappers now take the
    // caller's useT() (provider locale: cookie choice wins, tampered
    // cookie English, platform English by default).
    const offenders: string[] = [];
    let scanned = 0;
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.tsx?$/.test(entry.name) && !entry.name.includes(".test.")) {
          scanned += 1;
          if (path.endsWith(join("components", "locale-provider.tsx"))) continue;
          const source = readFileSync(path, "utf8")
            .replace(/\/\*[\s\S]*?\*\//g, "")
            .replace(/^\s*\/\/.*$/gm, "");
          if (/\bgetT\(\)/.test(source)) offenders.push(path);
        }
      }
    };
    walk(join(process.cwd(), "app"));
    walk(join(process.cwd(), "components"));
    walk(join(process.cwd(), "lib"));
    expect(scanned).toBeGreaterThan(500);
    expect(offenders).toEqual([]);
    // The wrappers require the caller's t — no silent cookie fallback.
    const read = (path: string) => readFileSync(join(process.cwd(), path), "utf8");
    expect(read("lib/fee-desk/offline.ts")).toContain("(t: Translate, action: Action");
    expect(read("lib/chat/offline.ts")).toContain("(t: Translate, action: Action");
    expect(read("components/sign-out-form.tsx")).toContain("const t = useT();");
    expect(read("components/students/login-bits.tsx")).toContain("useLocale()");
    // Confirm/alert/offline keys themselves are translated, not fallback.
    for (const key of [
      "shell.signOutOffline",
      "fd.pending.signOutConfirm",
      "rc.offline.signOutConfirm",
      "pl.leave",
      "lv.err.lost",
      "lv.err.lostDecision",
      "chat.err.lost",
      "limit.students_cap",
    ] as const) {
      expect(getT("ur")(key), key).not.toBe(en[key]);
      expect(getT("roman")(key), key).not.toBe(en[key]);
    }
  });

  it("plain-refusal keys are translated in Urdu and Roman", () => {
    for (const key of [
      "sch.err.rejectedPlain",
      "platform.err.rejectedPlain",
      "shop.err.conflictPlain",
      "imp.issue.unknown",
      "domains.err.hostUsed",
    ] as const) {
      expect(getT("ur")(key), key).not.toBe(en[key]);
      expect(getT("roman")(key), key).not.toBe(en[key]);
    }
  });
});
