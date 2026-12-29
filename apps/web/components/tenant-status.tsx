import { SchoolCodeForm } from "@/components/school-code-form";
import { Card } from "@/components/ui/card";
import { getT, type Locale } from "@/lib/i18n";
import { LanguageSwitcher } from "@/components/language-switcher";
import type { TenantResult } from "@/lib/tenant";

/**
 * Shown instead of the app when the school can't be loaded. Neutral (no school
 * branding). On a shared host, "no school chosen" and "code not found" are not
 * dead ends: both offer the school-code entry. On a school domain the host
 * picks the school, so no code form there (`allowSchoolCode` false).
 */
export function TenantStatusPage({
  kind,
  allowSchoolCode = false,
  attemptedCode,
  locale = "en",
}: {
  kind: Exclude<TenantResult["kind"], "ok">;
  allowSchoolCode?: boolean;
  attemptedCode?: string;
  locale?: Locale;
}) {
  const t = getT(locale);
  if (allowSchoolCode && (kind === "no_school" || kind === "not_found")) {
    return (
      <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-4 p-4">
        <div className="flex flex-col items-center gap-3 text-center">
          <span
            aria-hidden="true"
            className="flex size-[72px] items-center justify-center rounded-2xl bg-primary bg-[image:var(--primary-gradient)] text-primary-foreground shadow-[0_14px_30px_-12px_var(--primary)] ring-1 ring-primary/25"
          >
            <svg viewBox="0 0 24 24" className="size-9" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round">
              <path d="M22 9 12 4 2 9l10 5 10-5Z" fill="currentColor" stroke="none" />
              <path d="M6 11.5V16c0 1.7 2.7 3 6 3s6-1.3 6-3v-4.5" />
              <path d="M22 9v5" />
            </svg>
          </span>
          <h1 className="text-[22px] font-bold leading-tight tracking-tight">{t("schoolCode.title")}</h1>
          <p className="max-w-sm text-sm leading-relaxed text-muted-foreground">{t("schoolCode.body")}</p>
        </div>
        <Card className="relative overflow-hidden">
          <span aria-hidden="true" className="absolute inset-x-0 top-0 h-1 bg-primary bg-[image:var(--primary-gradient)]" />
          <SchoolCodeForm attempted={kind === "not_found" ? attemptedCode : undefined} />
        </Card>
        <div className="flex justify-center">
          <LanguageSwitcher locale={locale} />
        </div>
      </main>
    );
  }
  return (
    <main role={kind === "unavailable" ? "alert" : undefined} className="mx-auto flex min-h-dvh max-w-md flex-col justify-center gap-3 p-6">
      <h1 className="text-xl font-semibold">{t(`tenantStatus.${kind}.title`)}</h1>
      <p className="text-sm text-muted-foreground">{t(`tenantStatus.${kind}.body`)}</p>
      {kind === "unavailable" ? (
        // A plain GET form: a full reload asks the server again.
        <form>
          <button
            type="submit"
            className="inline-flex min-h-11 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground"
          >
            {t("app.retry")}
          </button>
        </form>
      ) : null}
      {allowSchoolCode ? (
        // Shared host: a paused/unreachable school must not trap the phone —
        // another school's code can still be entered.
        <div className="mt-4 border-t pt-4">
          <p className="text-sm font-medium">{t("schoolCode.orDifferent")}</p>
          <SchoolCodeForm />
        </div>
      ) : null}
      <div className="mt-2">
        <LanguageSwitcher locale={locale} />
      </div>
    </main>
  );
}
