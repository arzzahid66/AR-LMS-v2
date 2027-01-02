import { describe, expect, it } from "vitest";
import { normalizeSchoolCode, schoolCodeHref } from "@/lib/school-code";

describe("school code entry", () => {
  it("accepts a plain code as typed", () => {
    expect(normalizeSchoolCode("test-school")).toBe("test-school");
    expect(normalizeSchoolCode("al-noor")).toBe("al-noor");
  });

  it("forgives capitals, spaces, underscores and stray hyphens", () => {
    expect(normalizeSchoolCode("  Test School ")).toBe("test-school");
    expect(normalizeSchoolCode("TEST_SCHOOL")).toBe("test-school");
    expect(normalizeSchoolCode("-test--school-")).toBe("test-school");
  });

  it("forgives a separator inside an FSS code, as printed on a card", () => {
    expect(normalizeSchoolCode("FSS01")).toBe("fss01");
    expect(normalizeSchoolCode("FSS 01")).toBe("fss01");
    expect(normalizeSchoolCode("FSS-01")).toBe("fss01");
    expect(normalizeSchoolCode(" fss_02 ")).toBe("fss02");
    expect(normalizeSchoolCode("https://example.com/login?school=FSS-01")).toBe("fss01");
  });

  it("reads the code out of a pasted school link", () => {
    expect(normalizeSchoolCode("https://ar-lms-web.vercel.app/login?school=test-school")).toBe("test-school");
    expect(normalizeSchoolCode("https://example.com/?x=1&school=Al-Noor#top")).toBe("al-noor");
  });

  it("rejects what cannot be a code", () => {
    expect(normalizeSchoolCode("")).toBeNull();
    expect(normalizeSchoolCode("   ")).toBeNull();
    expect(normalizeSchoolCode("test.school")).toBeNull();
    expect(normalizeSchoolCode("test/school")).toBeNull();
    expect(normalizeSchoolCode("school!")).toBeNull();
    expect(normalizeSchoolCode("a".repeat(64))).toBeNull();
  });

  it("builds the login link the proxy turns into the school cookie", () => {
    expect(schoolCodeHref("test-school")).toBe("/login?school=test-school");
  });
});
