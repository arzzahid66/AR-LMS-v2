import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Reel UI principles guard (2026-12-31): five-step type scale, 8-point
// spacing tokens, glass only on floating surfaces, ambient tenant glow on a
// neutral page. These pins stop screens quietly re-inventing sizes/colours.
const web = join(__dirname, "..");
const css = readFileSync(join(web, "app/globals.css"), "utf8");
const read = (p: string) => readFileSync(join(web, p), "utf8");

describe("design tokens", () => {
  it("defines exactly the five semantic type steps", () => {
    for (const step of ["caption", "body", "title", "heading", "kpi"]) {
      expect(css, step).toContain(`--text-${step}:`);
      expect(css, step).toContain(`--text-${step}--line-height:`);
    }
  });

  it("spacing tokens are 8-point steps (4px half-step only)", () => {
    expect(css).toContain("--space-half: 0.25rem");
    expect(css).toContain("--space-1: 0.5rem");
    expect(css).toContain("--space-2: 1rem");
    expect(css).toContain("--space-3: 1.5rem");
    expect(css).toContain("--space-4: 2rem");
  });

  it("page background stays neutral; ambient glow is tenant-tinted, not a wash", () => {
    expect(css).toContain("--page-background: #f7f8fa");
    expect(css).toContain("color-mix(in srgb, var(--primary) 7%, transparent)");
    expect(css).toContain("--ambient-glow:");
  });

  it("glass is a floating-surface utility with opaque fallbacks", () => {
    expect(css).toContain("@utility glass-float");
    expect(css).toContain("prefers-reduced-transparency");
    expect(css).toContain("forced-colors: active");
    // Floating surfaces use it…
    for (const f of ["components/profile-menu.tsx", "components/shell-nav.tsx", "components/pwa/install-banner.tsx"]) {
      expect(read(f), f).toContain("glass-float");
    }
    // …whole pages / solid cards do not (contrast + no title box).
    for (const f of ["components/parent/api-parent-home.tsx", "components/auth/auth-page.tsx", "app/login/page.tsx"]) {
      expect(read(f), f).not.toContain("glass-float");
    }
  });

  it("key numbers use the kpi step; no one-off font sizes on hero screens", () => {
    expect(read("components/dashboard/dashboard-view.tsx")).toContain("text-kpi");
    expect(read("components/parent/api-parent-home.tsx")).toContain("text-kpi");
    for (const f of ["app/login/page.tsx", "components/auth/auth-page.tsx", "components/app-shell.tsx"]) {
      expect(read(f), f).not.toMatch(/text-\[(15|22)px\]/);
    }
  });

  it("Urdu leading covers the new type steps", () => {
    for (const step of ["caption", "body", "title", "heading"]) {
      expect(css).toContain(`html[lang="ur"] .text-${step}`);
    }
  });
});
