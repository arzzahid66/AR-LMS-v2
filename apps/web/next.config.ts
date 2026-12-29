import type { NextConfig } from "next";

const nextConfig: NextConfig = {
  poweredByHeader: false,
  // Background photo upload promises 8 MB; server actions default to 1 MB.
  experimental: { serverActions: { bodySizeLimit: "9mb" } },
  // The generated API client is a workspace package shipped as TypeScript source.
  transpilePackages: ["@fss/api-client"],
  // The parent alerts service worker (public/sw.js): always the newest one, and nothing it may load
  // from elsewhere (Next.js PWA guide).
  async headers() {
    return [
      {
        source: "/:path*",
        headers: [
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "X-Frame-Options", value: "DENY" },
          { key: "Referrer-Policy", value: "strict-origin-when-cross-origin" },
          { key: "Permissions-Policy", value: "camera=(), microphone=(), geolocation=()" },
        ],
      },
      // Question bank (Phase 3): pages carry correct/model answers, whole
      // papers and AI quiz drafts, so the HTML/RSC itself is never stored by
      // any cache (the API
      // already answers no-store; the service worker is allowlist-only and
      // never touches these routes). Exact + wildcard: both spellings.
      ...["/admin/questionbank", "/admin/questionbank/:path*", "/teacher/questionbank", "/teacher/questionbank/:path*"].map(
        (source) => ({ source, headers: [{ key: "Cache-Control", value: "no-store" }] }),
      ),
      // Lessons (Phase 3): staff pages carry unpublished drafts and the
      // parent page is one child's class list, so no cache stores them.
      ...["/admin/lessons", "/admin/lessons/:path*", "/teacher/lessons", "/teacher/lessons/:path*", "/parent/lessons"].map(
        (source) => ({ source, headers: [{ key: "Cache-Control", value: "no-store" }] }),
      ),
      // Online quizzes (Phase 3): staff pages carry draft quizzes and
      // results, the parent page carries one child's questions, saved
      // answers and score, so no cache stores them (API already no-store;
      // the service worker never touches these routes).
      ...["/admin/quizzes", "/admin/quizzes/:path*", "/teacher/quizzes", "/teacher/quizzes/:path*", "/parent/quizzes"].map(
        (source) => ({ source, headers: [{ key: "Cache-Control", value: "no-store" }] }),
      ),
      // AI tutor (Phase 3): staff pages carry usage counts, the parent page
      // is one child's ask screen, so no cache stores them (API no-store;
      // questions/answers are never stored on the phone either).
      ...["/admin/tutor", "/teacher/tutor", "/parent/tutor"].map(
        (source) => ({ source, headers: [{ key: "Cache-Control", value: "no-store" }] }),
      ),
      // School website (Phase 3): the office page carries parent phone
      // numbers and the public page must never show a stale admissions
      // window, so no cache stores either (API already no-store; the
      // service worker never touches these routes).
      ...["/admin/website", "/school"].map(
        (source) => ({ source, headers: [{ key: "Cache-Control", value: "no-store" }] }),
      ),
      // School shop (Phase 3): the counter page carries prices, stock and
      // customer names, so no cache stores it (API already no-store; the
      // service worker never touches these routes).
      ...["/admin/shop", "/admin/shop/:path*"].map(
        (source) => ({ source, headers: [{ key: "Cache-Control", value: "no-store" }] }),
      ),
      {
        source: "/sw.js",
        headers: [
          { key: "Content-Type", value: "application/javascript; charset=utf-8" },
          { key: "Cache-Control", value: "no-cache, no-store, must-revalidate" },
          { key: "X-Content-Type-Options", value: "nosniff" },
          { key: "Content-Security-Policy", value: "default-src 'self'; script-src 'self'" },
        ],
      },
    ];
  },
};

export default nextConfig;
