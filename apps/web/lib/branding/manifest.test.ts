import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

// Owner decision 2027-01-01: the installed app shows the full school name
// under a launcher-shaped (circle) icon, not a cut name over a square box.
const read = (path: string) => readFileSync(new URL(path, import.meta.url), "utf8");

describe("school PWA manifest", () => {
  const route = read("../../app/manifest/[school]/route.ts");

  it("uses the full school name as name and short_name", () => {
    expect(route).toContain("name: tenant.name");
    expect(route).toContain("short_name: tenant.name");
  });

  it("offers maskable icons at 192 and 512 for the circle crop", () => {
    expect(route).toContain('shape=maskable`, sizes: "192x192", type: "image/png", purpose: "maskable"');
    expect(route).toContain('shape=maskable`, sizes: "512x512", type: "image/png", purpose: "maskable"');
  });

  it("draws the any icon as a disc so square-frame launchers match", () => {
    expect(route).toContain('shape=circle`, sizes: "192x192", type: "image/png", purpose: "any"');
    expect(route).toContain('shape=circle`, sizes: "512x512", type: "image/png", purpose: "any"');
  });

  it("keeps the iOS apple icon full-bleed (transparency composites black)", () => {
    const layout = read("../../app/layout.tsx");
    expect(layout).toContain("icon/180?v=3&shape=maskable");
    expect(layout).not.toContain("icon/180?v=3&shape=circle");
  });

  it("does not list the raw uploaded logo (no safe-zone padding)", () => {
    expect(route).not.toContain("branding.logo_url ?");
  });
});
