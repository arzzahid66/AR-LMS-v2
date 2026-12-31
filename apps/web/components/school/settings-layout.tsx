import Link from "next/link";
import type { ReactNode } from "react";
import { getServerT } from "@/lib/i18n-server";
import { SETTINGS_HELP, type SettingsSection } from "@/lib/school/settings-help";
import { cn } from "@/lib/utils";

/**
 * Settings pages: the form/list keeps a readable measure and a contextual
 * help rail fills the desktop width beside it (sticky, tenant-coloured).
 * On phones the rail collapses below the content — nothing is hidden, and
 * no wide empty column is left unmanaged. Logical properties only, so the
 * rail mirrors to the left in Urdu RTL.
 */
export async function SettingsLayout({
  section,
  children,
  className,
}: {
  section: SettingsSection;
  children: ReactNode;
  className?: string;
}) {
  const t = await getServerT();
  return (
    <div
      data-testid="settings-layout"
      className={cn("grid items-start gap-5 lg:grid-cols-[minmax(0,1fr)_320px] xl:grid-cols-[minmax(0,1fr)_360px] xl:gap-6", className)}
    >
      <div className="flex min-w-0 flex-col gap-4">{children}</div>
      <aside
        data-testid="settings-help-rail"
        aria-label={t("sch.help.title")}
        className="min-w-0 lg:sticky lg:top-24"
      >
        <div className="overflow-hidden rounded-2xl border bg-card shadow-[var(--shadow-card)]">
          <div className="bg-primary bg-[image:var(--primary-gradient)] px-5 py-4 text-primary-foreground">
            <p className="flex items-center gap-2.5 text-base font-bold leading-tight">
              <span
                aria-hidden="true"
                className="flex size-9 shrink-0 items-center justify-center rounded-full bg-white/20 text-base font-bold ring-1 ring-white/35"
              >
                ?
              </span>
              {t("sch.help.title")}
            </p>
          </div>
          <ol className="flex flex-col gap-3.5 px-5 py-4">
            {SETTINGS_HELP[section].map((key, i) => (
              <li key={key} className="flex items-start gap-3 text-sm leading-relaxed text-foreground/90">
                <span
                  aria-hidden="true"
                  className="mt-0.5 flex size-6 shrink-0 items-center justify-center rounded-full bg-primary/10 text-xs font-bold text-primary ring-1 ring-inset ring-primary/25"
                >
                  {i + 1}
                </span>
                <span className="min-w-0">{t(key)}</span>
              </li>
            ))}
          </ol>
          {section !== "index" ? (
            <div className="border-t px-3 py-2">
              <Link
                href="/admin/settings"
                className="flex min-h-11 items-center gap-2 rounded-xl px-2.5 text-sm font-semibold text-primary outline-none transition-colors hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              >
                <span aria-hidden="true" className="rtl:-scale-x-100">←</span>
                {t("sch.help.back")}
              </Link>
            </div>
          ) : null}
        </div>
      </aside>
    </div>
  );
}
