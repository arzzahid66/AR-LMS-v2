import { DEFAULT_PRIMARY } from "@/lib/tenant-map";

// Neutral manifest for the bare link (no school chosen yet): the code-entry
// page is installable too, and the installed app opens on /login, which asks
// for the school code once and then remembers it (the school cookie). No
// platform branding (RULES R5.4) — once a school is chosen its own manifest
// (/manifest/<slug>) takes over on every school page.
export function GET() {
  const manifest = {
    id: "/login",
    name: "School Portal",
    short_name: "School",
    start_url: "/login",
    scope: "/",
    display: "standalone",
    lang: "en",
    dir: "ltr",
    background_color: "#f7f8fa",
    theme_color: DEFAULT_PRIMARY,
    icons: [
      { src: "/manifest/icon/192", sizes: "192x192", type: "image/png", purpose: "any" },
      { src: "/manifest/icon/512", sizes: "512x512", type: "image/png", purpose: "any" },
      { src: "/manifest/icon/192", sizes: "192x192", type: "image/png", purpose: "maskable" },
      { src: "/manifest/icon/512", sizes: "512x512", type: "image/png", purpose: "maskable" },
    ],
  };
  return new Response(JSON.stringify(manifest), {
    headers: { "Content-Type": "application/manifest+json" },
  });
}
