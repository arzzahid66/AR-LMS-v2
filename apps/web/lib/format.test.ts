import { readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { formatCount, formatDate, formatDateTime, formatLongDate, formatMonth } from "./format";

describe("English shapes are unchanged (regression pin)", () => {
  it("date, month, long date, date-time and count read exactly as before locales", () => {
    expect(formatDate("2026-12-31", "en")).toBe("31 Dec 2026");
    expect(formatMonth("2026-12", "en")).toBe("December 2026");
    expect(formatLongDate("2026-12-31", "en")).toBe("Thursday, 31 December 2026");
    expect(formatDateTime("2026-12-31T10:30:00+05:00", "en")).toBe("31 Dec 2026, 10:30");
    expect(formatDateTime("2026-12-31T22:05:00+05:00", "en")).toBe("31 Dec 2026, 22:05");
    expect(formatCount(1234567)).toBe("1,234,567");
  });
});

describe("Urdu dates speak Urdu, digits stay Latin", () => {
  it("month and weekday names are Urdu, never English", () => {
    for (const text of [
      formatDate("2026-12-31", "ur"),
      formatMonth("2026-12", "ur"),
      formatLongDate("2026-12-31", "ur"),
      formatDateTime("2026-12-31T10:30:00+05:00", "ur"),
    ]) {
      expect(text).toContain("دسمبر");
      expect(text).not.toContain("Dec");
      expect(text).not.toMatch(/[۰-۹]/); // no Arabic-Indic digits (messages/ur.ts rule)
    }
    expect(formatLongDate("2026-12-31", "ur")).toContain("جمعرات");
    expect(formatDate("2026-12-31", "ur")).toContain("31");
    expect(formatDateTime("2026-12-31T22:05:00+05:00", "ur")).toContain("22:05");
  });
});

describe("Roman dates use plain Roman month/weekday names", () => {
  it("matches the spellings in messages/roman.ts", () => {
    expect(formatDate("2026-12-31", "roman")).toBe("31 Dec 2026");
    expect(formatMonth("2026-12", "roman")).toBe("December 2026");
    expect(formatLongDate("2026-12-31", "roman")).toBe("Jumeraat, 31 December 2026");
    expect(formatLongDate("2027-01-01", "roman")).toBe("Jumma, 1 January 2027");
    expect(formatDateTime("2026-12-31T22:05:00+05:00", "roman")).toBe("31 Dec 2026, 22:05");
  });

  it("Karachi wall clock, not UTC (an instant just after midnight PKT)", () => {
    // 2026-12-31T19:30Z is 2027-01-01 00:30 in Karachi.
    expect(formatDateTime("2026-12-31T19:30:00Z", "roman")).toBe("1 Jan 2027, 00:30");
    expect(formatDateTime("2026-12-31T19:30:00Z", "en")).toBe("1 Jan 2027, 00:30");
  });
});

describe("every screen passes its locale to the date formatters", () => {
  it("no formatDate/formatMonth/formatLongDate/formatDateTime call without a locale argument", () => {
    // The locale is a required argument, so TypeScript already refuses a
    // bare call; this scan also catches the bypasses types cannot see:
    // passing the formatter itself (`.map(formatMonth)` feeds it the index)
    // and hand-rolled toLocale* date text in a screen.
    const offenders: string[] = [];
    let scanned = 0;
    let calls = 0;
    const walk = (dir: string) => {
      for (const entry of readdirSync(dir, { withFileTypes: true })) {
        const path = join(dir, entry.name);
        if (entry.isDirectory()) walk(path);
        else if (/\.tsx$/.test(entry.name) && !entry.name.includes(".test.")) {
          scanned += 1;
          const source = readFileSync(path, "utf8");
          if (/toLocaleDateString|toLocaleString\(/.test(source)) offenders.push(`${path}: toLocale* date text`);
          const importRanges = [...source.matchAll(/^import[\s\S]*?;$/gm)].map((m) => [m.index, m.index + m[0].length] as const);
          for (const match of source.matchAll(/\b(formatDateTime|formatLongDate|formatDate|formatMonth)\b/g)) {
            if (importRanges.some(([from, to]) => match.index >= from && match.index < to)) continue;
            const rest = source.slice(match.index + match[0].length);
            if (/^\s*[,}]/.test(rest) || /^\s*\)/.test(rest)) {
              offenders.push(`${path}: bare ${match[0]} reference`);
              continue;
            }
            if (!rest.startsWith("(")) continue; // import specifier
            calls += 1;
            // A top-level comma inside the call means the locale was passed.
            let depth = 0;
            let hasLocale = false;
            for (const ch of rest) {
              if (ch === "(") depth += 1;
              else if (ch === ")") { depth -= 1; if (depth === 0) break; }
              else if (ch === "," && depth === 1) hasLocale = true;
            }
            if (!hasLocale) offenders.push(`${path}: ${match[0]}() without locale`);
          }
        }
      }
    };
    walk(join(process.cwd(), "app"));
    walk(join(process.cwd(), "components"));
    expect(scanned).toBeGreaterThan(400); // the scan itself must not silently find nothing
    expect(calls).toBeGreaterThan(150);
    expect(offenders).toEqual([]);
  });
});
