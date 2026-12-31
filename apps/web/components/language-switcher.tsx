"use client";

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
  menu = false,
  onPick,
}: {
  locale: Locale;
  className?: string;
  /** Inside the profile dropdown: full-width, full labels at every size. */
  menu?: boolean;
  /** Lets the profile dropdown close itself as soon as a language is picked. */
  onPick?: () => void;
}) {
  const t = getT(locale);

  function pick(next: Locale) {
    if (next === locale) {
      onPick?.();
      return;
    }
    saveLocaleChoice(next);
    onPick?.();
    // A full reload, not router.refresh(): refresh updated the shell but
    // left the page segment rendered in the old language (parent fees stayed
    // English under a Roman shell). Reload re-renders html lang/dir, shell
    // and page together in the chosen language.
    window.location.reload();
  }

  return (
    <div
      role="group"
      aria-label={t("locale.label")}
      className={cn(
        "inline-flex shrink-0 items-center rounded-full border border-border bg-card p-0.5 shadow-[var(--shadow-card)]",
        menu && "flex w-full shadow-none",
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
            "min-h-11 cursor-pointer rounded-full px-2 text-[13px] font-semibold leading-none transition-colors lg:px-3 lg:text-sm",
            menu && "flex-1 whitespace-nowrap px-1 text-xs lg:text-[13px]",
            locale === option
              ? "bg-primary bg-[image:var(--primary-gradient)] text-primary-foreground shadow-[0_6px_16px_-8px_var(--primary)]"
              : "text-muted-foreground hover:bg-muted hover:text-foreground",
          )}
        >
          {menu ? (
            <span>{t(`locale.${option}`)}</span>
          ) : (
            <>
              <span className="lg:hidden">{option === "en" ? "EN" : option === "roman" ? "Roman" : t("locale.ur")}</span>
              <span className="hidden lg:inline">{t(`locale.${option}`)}</span>
            </>
          )}
        </button>
      ))}
    </div>
  );
}
