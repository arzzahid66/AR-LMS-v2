"use client";

import { useRouter } from "next/navigation";
import { cn } from "@/lib/utils";
import { getT, saveLocaleChoice, type Locale } from "@/lib/i18n";

/**
 * English | اردو toggle. Urdu is opt-in per device: picking it saves the
 * locale cookie (+ localStorage mirror) and refreshes, so the server
 * re-renders <html lang/dir> and the shell in the chosen language. Default
 * (no cookie) stays English. Each label is written in its own script so it
 * is findable from either language.
 */
export function LanguageSwitcher({
  locale,
  className,
}: {
  locale: Locale;
  className?: string;
}) {
  const router = useRouter();
  const t = getT(locale);

  function pick(next: Locale) {
    if (next === locale) return;
    saveLocaleChoice(next);
    router.refresh();
  }

  return (
    <div
      role="group"
      aria-label={t("locale.label")}
      className={cn(
        "inline-flex shrink-0 items-center rounded-full border border-border bg-card p-0.5 shadow-[var(--shadow-card)]",
        className,
      )}
    >
      {(["en", "roman", "ur"] as const).map((option) => (
        <button
          key={option}
          type="button"
          aria-pressed={locale === option}
          aria-label={t(`locale.${option}`)}
          lang={option === "roman" ? "ur-Latn" : option}
          onClick={() => pick(option)}
          className={cn(
            // 44px touch target; compact labels on phones so the top bar
            // never squeezes the school name / sign-out off screen.
            "min-h-11 cursor-pointer rounded-full px-2.5 text-[13px] font-semibold leading-none transition-colors lg:px-3 lg:text-sm",
            locale === option
              ? "bg-primary bg-[image:var(--primary-gradient)] text-primary-foreground shadow-[0_6px_16px_-8px_var(--primary)]"
              : "text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
        >
          <span className="lg:hidden">{option === "en" ? "EN" : option === "roman" ? "Roman" : t("locale.ur")}</span>
          <span className="hidden lg:inline">{t(`locale.${option}`)}</span>
        </button>
      ))}
    </div>
  );
}
