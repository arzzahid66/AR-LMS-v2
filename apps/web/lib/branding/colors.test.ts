import { describe, expect, it } from "vitest";
import { DEFAULT_COLORS, contrastRatio, isHexColor, lowPrimaryContrast, pickColors, safeColor, themeVars } from "./colors";

describe("brand colours", () => {
  it("defaults are the owner palette", () => {
    expect(DEFAULT_COLORS).toEqual({
      primary_color: "#1E40AF",
      gradient_color: "#3B82F6",
      background_color: "#EFF6FF",
      success_color: "#10B981",
      warning_color: "#F59E0B",
    });
    expect(pickColors(null)).toEqual(DEFAULT_COLORS);
    expect(pickColors({})).toEqual(DEFAULT_COLORS);
  });

  it("keeps valid hex (any case) and replaces missing/unsafe values with defaults", () => {
    const picked = pickColors({ primary_color: "#15803d", gradient_color: "red; x", background_color: null, success_color: "#000000" });
    expect(picked.primary_color).toBe("#15803d");
    expect(picked.gradient_color).toBe(DEFAULT_COLORS.gradient_color);
    expect(picked.background_color).toBe(DEFAULT_COLORS.background_color);
    expect(picked.success_color).toBe("#000000");
    expect(picked.warning_color).toBe(DEFAULT_COLORS.warning_color);
    expect(isHexColor("#abc")).toBe(false);
    expect(safeColor("url(x)", "#fff")).toBe("#fff");
  });

  it("contrast: defaults pass, near-identical primary/background warns", () => {
    expect(contrastRatio("#000000", "#ffffff")).toBeCloseTo(21);
    expect(contrastRatio("blue", "#ffffff")).toBeNull();
    expect(lowPrimaryContrast(DEFAULT_COLORS)).toBe(false);
    expect(lowPrimaryContrast({ primary_color: "#EFF6FF", background_color: "#EFF6FF" })).toBe(true);
    expect(lowPrimaryContrast({ primary_color: "nope", background_color: "#EFF6FF" })).toBe(false);
  });

  it("themeVars maps all five colours onto the portal tokens", () => {
    const vars = themeVars(DEFAULT_COLORS) as Record<string, string>;
    expect(vars["--primary"]).toBe("#1E40AF");
    expect(vars["--gradient"]).toBe("#3B82F6");
    expect(vars["--primary-gradient"]).toContain("#1E40AF");
    expect(vars["--primary-gradient"]).toContain("#3B82F6");
    expect(vars["--background"]).toBe("#ffffff");
    expect(vars["--page-background"]).toBe("#f7f8fa");
    expect(vars["--card"]).toBe("#ffffff");
    expect(vars["--muted"]).toBe("#eef1f5");
    expect(vars["--border"]).toBe("#d9dee7");
    expect(vars["--success-color"]).toBe("#10B981");
    expect(vars["--success"]).toContain("#10B981");
    expect(vars["--warning-color"]).toBe("#F59E0B");
    expect(vars["--warning"]).toContain("#F59E0B");
  });
});

describe("neutral page background", () => {
  it("saturated tenant background never washes the page", () => {
    const vars = themeVars({ ...DEFAULT_COLORS, primary_color: "#16a34a", gradient_color: "#65a30d", background_color: "#a3e635" }) as Record<string, string>;
    expect(vars["--background"]).toBe("#ffffff");
    expect(vars["--page-background"]).toBe("#f7f8fa");
    expect(vars["--muted"]).not.toContain("#a3e635");
    expect(vars["--border"]).not.toContain("#a3e635");
    expect(vars["--primary"]).toBe("#16a34a");
  });
});
