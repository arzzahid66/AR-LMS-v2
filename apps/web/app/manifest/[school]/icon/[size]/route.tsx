import { ImageResponse } from "next/og";
import { proxySchoolLogo } from "@/lib/branding/logo-proxy";
import { monogramInitials } from "@/lib/branding/monogram";
import { resolveTenant } from "@/lib/tenant";

// PNG app icons for install (Android needs 192/512 PNG + maskable; iOS home screen needs a PNG).
// Full-bleed school colour with initials kept inside the maskable safe zone.
// Uploaded logo: proxied from the API icon endpoint. Otherwise drawn from branding (monogram).
const SIZES = new Set([180, 192, 512]);
// Notification badge (Android status bar): only the shape counts, so white initials on a clear background.
const BADGE = 96;


export async function GET(request: Request, { params }: { params: Promise<{ school: string; size: string }> }) {
  const { school, size: sizeParam } = await params;
  const badge = sizeParam === "badge";
  const size = badge ? BADGE : Number(sizeParam);
  if (!badge && !SIZES.has(size)) return new Response("Not found", { status: 404 });
  const result = await resolveTenant(school); // same tenant source as the shell (API or mocks)
  if (result.kind !== "ok") return new Response(result.kind, { status: result.kind === "unavailable" ? 503 : 404 });

  const { branding } = result.school;
  const shape = new URL(request.url).searchParams.get("shape") === "circle" ? "circle" : "maskable";
  // Uploaded logo: the API renders the PNG icon (logo on the brand gradient;
  // monogram for SVG). No logo / mock mode: draw the monogram here.
  if (branding.logo_url?.startsWith("/branding/logo")) {
    // Path carries a slug on shared hosts, the exact hostname on a school domain.
    return proxySchoolLogo(school.includes(".") ? { kind: "host", host: school } : school, `/api/v1/tenant/logo/icon/${size}?shape=${shape}`, request);
  }
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: badge ? "transparent" : branding.primary_color,
          borderRadius: shape === "circle" && !badge ? "50%" : undefined,
          color: badge ? "#ffffff" : branding.primary_foreground_color,
          fontSize: size * (badge ? 0.62 : 0.34),
          fontWeight: 700,
        }}
      >
        {monogramInitials(branding.short_name)}
      </div>
    ),
    { width: size, height: size, headers: { "Cache-Control": "public, max-age=86400" } },
  );
}
