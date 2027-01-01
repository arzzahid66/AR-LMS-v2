import { ImageResponse } from "next/og";
import { DEFAULT_PRIMARY } from "@/lib/tenant-map";

// Neutral app icon for the bare link (no school chosen yet), matching the
// neutral manifest: a graduation cap on the default primary gradient, kept
// inside the maskable safe zone. A chosen school uses its own icon route.
const SIZES = new Set([180, 192, 512]);

export async function GET(request: Request, { params }: { params: Promise<{ size: string }> }) {
  const { size: sizeParam } = await params;
  const size = Number(sizeParam);
  if (!SIZES.has(size)) return new Response("Not found", { status: 404 });
  const cap = size * 0.52;
  const circle = new URL(request.url).searchParams.get("shape") === "circle";
  return new ImageResponse(
    (
      <div
        style={{
          width: "100%",
          height: "100%",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: `linear-gradient(135deg, ${DEFAULT_PRIMARY}, #3B82F6)`,
          borderRadius: circle ? "50%" : undefined,
        }}
      >
        <svg width={cap} height={cap} viewBox="0 0 24 24" fill="none" stroke="#ffffff" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
          <path d="M22 9 12 4 2 9l10 5 10-5Z" fill="#ffffff" stroke="none" />
          <path d="M6 11.5V16c0 1.7 2.7 3 6 3s6-1.3 6-3v-4.5" />
          <path d="M22 9v5" />
        </svg>
      </div>
    ),
    { width: size, height: size, headers: { "Cache-Control": "public, max-age=86400" } },
  );
}
