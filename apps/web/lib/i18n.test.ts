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

  it("falls back to English for keys not translated yet", () => {
    const untranslated = (Object.keys(en) as (keyof typeof en)[]).find((key) => !(key in ur));
    expect(untranslated).toBeDefined();
    expect(getT("ur")(untranslated!)).toBe(en[untranslated!]);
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

describe("ur.ts parity with en.ts", () => {
  it("every Urdu key is a real English key (no invented keys)", () => {
    for (const key of Object.keys(ur)) {
      expect(en).toHaveProperty(key);
    }
  });

  it("placeholders match the English string exactly", () => {
    const placeholders = (text: string) => [...text.matchAll(/\{(\w+)\}/g)].map((m) => m[1]).sort();
    for (const [key, value] of Object.entries(ur)) {
      expect(placeholders(value), key).toEqual(placeholders(en[key as keyof typeof en]));
    }
  });

  it("no empty translations, and the core surface is covered", () => {
    for (const value of Object.values(ur)) expect(value.trim().length).toBeGreaterThan(0);
    const core = ["nav.", "shell.", "auth.", "login.", "schoolCode.", "dash.", "att.", "fees.", "collect."];
    for (const prefix of core) {
      const keys = Object.keys(en).filter((key) => key.startsWith(prefix) && !key.startsWith("att.short."));
      const done = keys.filter((key) => key in ur);
      expect(done.length, prefix).toBe(keys.length);
    }
  });
});
