// Dynamic white-label colours (owner defaults). Pure helpers shared by the shell
// theme, Super Admin branding form and school settings. The API fields are
// primary_color + gradient/background/success/warning_color; until the generated
// client carries the newer four, reads/writes go through these defensive helpers.
import type { CSSProperties } from "react";

export const COLOR_FIELDS = ["primary_color", "gradient_color", "background_color", "success_color", "warning_color"] as const;
export type ColorField = (typeof COLOR_FIELDS)[number];
export type BrandColors = Record<ColorField, string>;

export const DEFAULT_COLORS: BrandColors = {
  primary_color: "#1E40AF",
  gradient_color: "#3B82F6",
  background_color: "#EFF6FF",
  success_color: "#10B981",
  warning_color: "#F59E0B",
};
export const DEFAULT_PRIMARY_FOREGROUND = "#ffffff";
/** Page surfaces stay neutral for every school; tenant colours are accents only. */
export const NEUTRAL_PAGE_BACKGROUND = "#f7f8fa";
export const NEUTRAL_MUTED = "#eef1f5";
export const NEUTRAL_BORDER = "#d9dee7";

export const HEX_COLOR_RE = /^#[0-9a-fA-F]{6}$/;
export const isHexColor = (value: unknown): value is string => typeof value === "string" && HEX_COLOR_RE.test(value);

/** Only a plain #RRGGBB may reach a CSS variable; anything else falls back. */
export function safeColor(value: unknown, fallback: string): string {
  return isHexColor(value) ? value : fallback;
}

/** The five colours from any branding-shaped object, defaults filling gaps/bad values. */
export function pickColors(source: Record<string, unknown> | null | undefined): BrandColors {
  return Object.fromEntries(COLOR_FIELDS.map((f) => [f, safeColor(source?.[f], DEFAULT_COLORS[f])])) as BrandColors;
}

function luminance(hex: string): number {
  const channel = (i: number) => {
    const v = parseInt(hex.slice(i, i + 2), 16) / 255;
    return v <= 0.03928 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4;
  };
  return 0.2126 * channel(1) + 0.7152 * channel(3) + 0.0722 * channel(5);
}

/** WCAG contrast ratio (1..21), or null when either colour is not #RRGGBB. */
export function contrastRatio(a: string, b: string): number | null {
  if (!isHexColor(a) || !isHexColor(b)) return null;
  const [hi, lo] = [luminance(a), luminance(b)].sort((x, y) => y - x);
  return (hi + 0.05) / (lo + 0.05);
}

/** Primary on the page background should clear 3:1 (WCAG for UI components/large text). */
export function lowPrimaryContrast(colors: Pick<BrandColors, "primary_color" | "background_color">): boolean {
  const ratio = contrastRatio(colors.primary_color, colors.background_color);
  return ratio !== null && ratio < 3;
}

const mix = (color: string, pct: number, withColor: string) => `color-mix(in srgb, ${color} ${pct}%, ${withColor})`;

/**
 * CSS variables for the whole portal/PWA. Success/warning keep the existing token
 * meaning (soft tint background + dark readable text) derived from the chosen
 * saturated colour, which is also exposed raw as --success-color/--warning-color.
 */
export function themeVars(colors: BrandColors, primaryForeground: string = DEFAULT_PRIMARY_FOREGROUND): CSSProperties {
  const c = pickColors(colors);
  return {
    "--primary": c.primary_color,
    "--primary-foreground": safeColor(primaryForeground, DEFAULT_PRIMARY_FOREGROUND),
    "--gradient": c.gradient_color,
    "--gradient-color": c.gradient_color,
    "--primary-gradient": `linear-gradient(135deg, ${c.primary_color}, ${c.gradient_color})`,
    "--background": "#ffffff",
    "--page-background": NEUTRAL_PAGE_BACKGROUND,
    "--card": "#ffffff",
    "--success": mix(c.success_color, 18, "#ffffff"),
    "--success-color": c.success_color,
    "--success-foreground": mix(c.success_color, 45, "#000000"),
    "--warning": mix(c.warning_color, 22, "#ffffff"),
    "--warning-color": c.warning_color,
    "--warning-foreground": mix(c.warning_color, 45, "#000000"),
    "--muted": NEUTRAL_MUTED,
    "--border": NEUTRAL_BORDER,
    "--ring": c.gradient_color,
  } as CSSProperties;
}
