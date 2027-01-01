import { resolveTenant } from "@/lib/tenant";

const STATUS = { no_school: 404, not_found: 404, suspended: 403, unavailable: 503 } as const;

// Per-school PWA manifest (RULES R5.4). The school is in the URL so the browser
// does not need cookies to fetch it. Same tenant source as the shell (API or mocks).
export async function GET(_request: Request, { params }: { params: Promise<{ school: string }> }) {
  const { school } = await params;
  const result = await resolveTenant(school);
  if (result.kind !== "ok") return new Response(result.kind, { status: STATUS[result.kind] });

  const { tenant, branding } = result.school;
  // On a school domain tenant.slug is the hostname: the host itself picks the
  // school, so the start URL carries no ?school= slug.
  const startUrl = tenant.slug.includes(".") ? "/" : `/?school=${tenant.slug}`;
  const manifest = {
    id: startUrl,
    name: tenant.name,
    // Owner decision 2027-01-01: the home-screen label is the full school
    // name too (launchers may ellipsise it, but we no longer cut it here).
    short_name: tenant.name,
    // Owner decision 2027-01-01: the home-screen label is the full school
    // name too (launchers may ellipsise it, but we no longer cut it here).
    start_url: startUrl,
    scope: "/",
    display: "standalone",
    lang: "en",
    dir: "ltr",
    background_color: "#f7f8fa",
    theme_color: branding.primary_color,
    // Maskable PNGs at both sizes so Android launchers crop the icon to
    // their shape (circle/squircle) instead of showing a square box; the
    // icon route keeps the logo/initials inside the maskable safe zone.
    // The raw uploaded logo is not listed: it has no safe-zone padding.
    // "any" icons are drawn as a disc with transparent corners so launchers
    // that do not crop (square frame) show the same round icon; "maskable"
    // icons are full-bleed for launchers that crop to their own shape.
    // ?v= busts phone caches when the icon design changes.
    icons: [
      { src: `/manifest/${tenant.slug}/icon/192?v=3&shape=circle`, sizes: "192x192", type: "image/png", purpose: "any" },
      { src: `/manifest/${tenant.slug}/icon/512?v=3&shape=circle`, sizes: "512x512", type: "image/png", purpose: "any" },
      { src: `/manifest/${tenant.slug}/icon/192?v=3&shape=maskable`, sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: `/manifest/${tenant.slug}/icon/512?v=3&shape=maskable`, sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
  return new Response(JSON.stringify(manifest), {
    headers: {
      "Content-Type": "application/manifest+json",
      // Name/icon changes must reach phones immediately; a cached manifest
      // makes a reinstall keep the old home-screen label.
      "Cache-Control": "no-store",
    },
  });
}
