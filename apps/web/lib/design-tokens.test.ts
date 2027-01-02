import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// Reel UI principles guard (2026-12-31) + owner-approved glass preview
// (2027-01-02): five-step type scale, 8-point spacing tokens, 1px top-rim
// bevel on every card/surface, frosted glass on chrome + secondary panels
// only, ambient tenant glow on a neutral page. These pins stop screens
// quietly re-inventing sizes/colours or blurring long lists.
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
    expect(css).toContain("color-mix(in srgb, var(--primary) 12%, transparent)");
    expect(css).toContain("color-mix(in srgb, var(--gradient) 8%, transparent)");
    expect(css).toContain("--ambient-glow:");
  });

  it("every card/surface shadow carries the 1px top-rim bevel", () => {
    expect(css).toContain("--bevel-top: inset 0 1px 0");
    expect(css).toContain("--bevel-top-strong: inset 0 1px 0");
    // Card/hover/pop tokens and the Tailwind shadow scale all start with it,
    // so existing screens inherit the rim without per-screen classes.
    for (const token of ["--shadow-card:", "--shadow-card-hover:", "--shadow-pop:", "--shadow-sm:", "--shadow-lg:"]) {
      const line = css.split("\n").find((l) => l.includes(token));
      expect(line, token).toContain("var(--bevel-top");
    }
    // Rounded card-coloured surfaces with no shadow utility still get the rim.
    expect(css).toContain(':where([class~="bg-card"][class*="rounded"])');
    // Coloured buttons/inputs carry their own white rim.
    expect(read("components/ui/button.tsx")).toContain("inset_0_1px_0_rgb(255_255_255/0.45)");
    expect(read("components/ui/field.ts")).toContain("inset_0_1px_0_#ffffff");
  });

  it("frosted glass is chrome + secondary panels, with opaque fallbacks", () => {
    for (const u of ["@utility glass-float", "@utility glass-panel", "@utility glass-bar"]) {
      expect(css, u).toContain(u);
    }
    expect(css).toContain("blur(18px) saturate(1.4)");
    expect(css).toContain("prefers-reduced-transparency");
    expect(css).toContain("forced-colors: active");
    expect(css).toMatch(/@media print \{[\s\S]*?\.glass-panel/);
    // Chrome: dropdowns, top bar/drawer/dock, parent dock, composer, banner.
    for (const f of [
      "components/profile-menu.tsx",
      "components/shell-nav.tsx",
      "components/pwa/install-banner.tsx",
      "components/nav-links.tsx",
      "components/chat/forms.tsx",
      "components/language-switcher.tsx",
    ]) {
      expect(read(f), f).toContain("glass-float");
    }
    // Sidebar + sticky save bars use the lighter glass-bar.
    for (const f of [
      "components/shell-nav.tsx",
      "components/app-shell.tsx",
      "components/teacher/mark-attendance.tsx",
      "components/roll-call/marking-sheet.tsx",
    ]) {
      expect(read(f), f).toContain("glass-bar");
    }
    // Secondary panels: login/auth/forgot/code-entry/platform login.
    for (const f of [
      "components/auth/auth-page.tsx",
      "components/tenant-status.tsx",
      "app/login/page.tsx",
      "app/(platform)/platform/login/page.tsx",
    ]) {
      expect(read(f), f).toContain("glass-panel");
    }
    // Content stays solid: no blur on the shared Card, parent home or tiles
    // (long lists/tables stay cheap and readable; school title unboxed).
    for (const f of ["components/ui/card.tsx", "components/parent/api-parent-home.tsx", "components/task-tiles.tsx"]) {
      expect(read(f), f).not.toMatch(/glass-(float|panel|bar)|backdrop-blur/);
    }
  });


  it("no saturated gradient top strip hides the bevel on KPI/stat cards (UI/UX send-back)", () => {
    for (const f of [
      "components/admin/dashboard.tsx",
      "components/dashboard/dashboard-view.tsx",
      "components/students/academics-page.tsx",
      "app/not-found.tsx",
    ]) {
      expect(read(f), f).not.toContain("absolute inset-x-0 top-0 h-1");
    }
    // Brand stays where it belongs: icon chips, progress bars, active tab/chip.
    expect(read("components/nav-links.tsx")).toContain("bg-[image:var(--primary-gradient)]");
    expect(read("components/parent/api-shared.tsx")).toContain("bg-[image:var(--primary-gradient)]");
    expect(read("components/parent/child-switcher.tsx")).toContain("bg-[image:var(--primary-gradient)]");
  });

  it("mobile dock is an inset floating frosted pill; parent header is neutral glass (UI/UX send-back)", () => {
    for (const f of ["components/shell-nav.tsx", "components/nav-links.tsx"]) {
      const src = read(f);
      expect(src, f).toContain("glass-float fixed inset-x-3 bottom-[calc(0.75rem+env(safe-area-inset-bottom))]");
      expect(src, f).toContain("rounded-[1.75rem] border px-1.5 py-1");
      expect(src, f).toContain("min-h-14"); // tap targets unchanged
      expect(src, f).not.toContain("fixed inset-x-0 bottom-0");
    }
    // Content clears the floating pill + home indicator.
    expect(read("components/app-shell.tsx")).toContain("pb-[calc(5.75rem+env(safe-area-inset-bottom))]");
    expect(read("components/shell-nav.tsx")).toContain("pb-[calc(5.75rem+env(safe-area-inset-bottom))]");
    // Chat composer clears the pill too: --fss-bottom-nav 5.5rem in both
    // shells (dock top edge is ~4.875rem up), reset at md and in print.
    for (const f of ["components/app-shell.tsx", "components/shell-nav.tsx"]) {
      expect(read(f), f).toContain("[--fss-bottom-nav:5.5rem]");
      expect(read(f), f).not.toContain("[--fss-bottom-nav:5.25rem]");
      expect(read(f), f).toContain("print:[--fss-bottom-nav:0px]");
    }
    // Dock cells at 360px (pill inner width 322px): five shell tabs get
    // 64.4px, so "Attendance" (10 chars) steps to 10px and 12+ chars to 9px
    // instead of truncating; parent tabs stay ≥44px through seven (46px)
    // and 8+ scroll crowded rather than shrinking to 40.3px.
    const shell = read("components/shell-nav.tsx");
    expect(shell).toContain("dockLabel.length >= 12");
    expect(shell).toContain("dockLabel.length >= 10");
    const parent = read("components/nav-links.tsx");
    expect(parent).toContain("const crowded = items.length > 7;");
    expect(parent).toContain("items.length <= 7");
    expect(parent).not.toContain("items.length > 8");
    // /home header grows with the notch inset instead of squeezing into h-14.
    expect(read("app/home/page.tsx")).toContain(
      "min-h-[calc(3.5rem+env(safe-area-inset-top))]",
    );
    // Parent + /home headers: neutral glass-bar, no saturated gradient bar.
    for (const f of ["components/app-shell.tsx", "app/home/page.tsx"]) {
      const header = read(f).split("\n").find((l) => l.includes("<header"));
      expect(header, f).toContain("glass-bar");
      expect(header, f).not.toContain("--primary-gradient");
    }
  });

  it("plain white cards have defined edges under the rim (UI/UX send-back)", () => {
    expect(css).toContain("--border: #c3ccd9");
    expect(read("lib/branding/colors.ts")).toContain('NEUTRAL_BORDER = "#c3ccd9"');
    const card = css.split("\n").find((l) => l.includes("--shadow-card:"));
    expect(card).toContain("var(--bevel-top)"); // 1px highlight kept
    expect(card).toContain("color-mix(in srgb, var(--foreground) 10%, transparent)");
    expect(css).toContain("border-color: color-mix(in srgb, var(--border) 88%, var(--foreground))");
    expect(css).toContain("border-top-color: color-mix(in srgb, var(--border) 72%, #ffffff)");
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
