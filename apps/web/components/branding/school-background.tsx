/**
 * School background photo layer (owner decision 2026-12-29). Fixed behind
 * everything, cover-cropped centre on phone and desktop, with a readability
 * overlay: login keeps the photo visible under a soft gradient; inside the
 * app a heavy neutral veil keeps tables/forms readable. No photo / toggle
 * off renders nothing, so the neutral page colour shows.
 */
export function SchoolBackground({
  url,
  variant,
}: {
  url: string | null;
  variant: "login" | "app";
}) {
  if (!url) return null;
  return (
    <div aria-hidden="true" className="pointer-events-none fixed inset-0 -z-10 overflow-hidden print:hidden">
      {/* eslint-disable-next-line @next/next/no-img-element -- versioned same-origin photo, cover crop */}
      <img src={url} alt="" className="h-full w-full object-cover object-center" />
      <div
        className={
          variant === "login"
            ? "absolute inset-0 bg-[linear-gradient(180deg,rgb(247_248_250/0.55),rgb(247_248_250/0.82)_55%,rgb(247_248_250/0.94))]"
            : "absolute inset-0 bg-[rgb(247_248_250/0.9)]"
        }
      />
    </div>
  );
}
