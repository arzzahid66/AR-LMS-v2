import Link from "next/link";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { getServerT } from "@/lib/i18n-server";
import { cn } from "@/lib/utils";

/**
 * The 404 screen: one centred card, never a bare block at the top with the
 * rest of the viewport empty below it. Colours come from the tenant gradient
 * (`--primary-gradient`, deep violet → indigo on the pilot school; the
 * platform console's neutral theme overrides it), so no school ever sees
 * another school's brand here. Copy is the existing app.notFound* strings,
 * read with the device's chosen language on the server — a bare client-side translate here
 * would always render English under an RTL <html> for Urdu users.
 *
 * The same card renders standalone (layout-thrown / unknown route: full
 * viewport) and inside a shell <main> (page-thrown 404s keep their layout,
 * and the platform console's own not-found). In-shell it must centre in
 * the space the shell actually leaves: guessing that space with a dvh
 * calc missed the breadcrumb row and the powered-by footer, so the page
 * scrolled 25–39px (QA, 31 Dec 2026). Instead globals.css makes a <main>
 * holding this card a flex column and the card wrapper flex-1, so it
 * fills exactly the remaining height whatever chrome surrounds it.
 * `inShell` forces the shell sizing.
 */
export async function NotFoundCard({ inShell = false }: { inShell?: boolean }) {
  const t = await getServerT();
  return (
    <div
      data-not-found=""
      className={cn(
        "flex items-center justify-center bg-[radial-gradient(34rem_22rem_at_50%_40%,color-mix(in_srgb,var(--primary)_10%,transparent),transparent_70%)]",
        inShell
          ? "w-full py-4 md:py-6"
          : "min-h-dvh px-4 py-10 pb-[max(2.5rem,env(safe-area-inset-bottom))] pt-[max(2.5rem,env(safe-area-inset-top))] [main_&]:min-h-0 [main_&]:px-0 [main_&]:py-4 md:[main_&]:py-6",
      )}
    >
      <Card className="relative w-full max-w-md overflow-hidden px-6 py-8 text-center shadow-[var(--shadow-pop)] sm:px-8 sm:py-10">
        <span aria-hidden="true" className="absolute inset-x-0 top-0 h-1 bg-primary bg-[image:var(--primary-gradient)]" />
        <span
          aria-hidden="true"
          className="mx-auto flex size-16 items-center justify-center rounded-2xl bg-primary bg-[image:var(--primary-gradient)] text-primary-foreground shadow-[0_14px_30px_-12px_var(--primary)] ring-1 ring-primary/25"
        >
          <svg
            viewBox="0 0 24 24"
            className="size-8"
            fill="none"
            stroke="currentColor"
            strokeWidth="1.8"
            strokeLinecap="round"
            strokeLinejoin="round"
          >
            <circle cx="12" cy="12" r="9" />
            <path d="m15.5 8.5-2 5-5 2 2-5 5-2Z" />
          </svg>
        </span>
        <h1 className="mt-5 text-2xl font-bold tracking-tight">{t("app.notFoundTitle")}</h1>
        <p className="mx-auto mt-2 max-w-sm text-sm text-muted-foreground">{t("app.notFoundBody")}</p>
        <Link href="/" className={buttonVariants({ className: "mt-6 min-h-11 w-full px-6 sm:w-auto" })}>
          {t("app.goHome")}
        </Link>
      </Card>
    </div>
  );
}

export default function NotFound() {
  return <NotFoundCard />;
}
