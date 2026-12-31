import { en, type MessageKey } from "@/messages/en";
import { ur } from "@/messages/ur";
import { roman } from "@/messages/roman";

// Urdu UI foundation (Phase 3): English stays the default everywhere; Urdu is
// opt-in per device via the language switcher, which saves this cookie (and a
// localStorage mirror). Server components read it with getServerLocale()
// (lib/i18n-server.ts); client components get it from document.cookie here.
// Keys missing from ur.ts fall back to English, so a half-translated screen
// still works instead of showing raw keys.
export type Locale = "en" | "ur" | "roman";

export const LOCALE_COOKIE = "fss_locale";
export const LOCALE_STORAGE_KEY = "fss_locale";
export const DEFAULT_LOCALE: Locale = "en";

/** Only "ur" opts in; anything else (missing, tampered, old value) is English. */
export function resolveLocale(value: string | null | undefined): Locale {
  return value === "ur" || value === "roman" ? value : "en";
}

const messages: Record<Locale, Record<MessageKey, string>> = {
  en,
  ur: { ...en, ...ur },
  roman: { ...en, ...roman },
};
const directions: Record<Locale, "ltr" | "rtl"> = { en: "ltr", ur: "rtl", roman: "ltr" };
const htmlLangs: Record<Locale, string> = { en: "en", ur: "ur", roman: "ur-Latn" };
export function getHtmlLang(locale: Locale): string { return htmlLangs[locale]; }

export function getDir(locale: Locale): "ltr" | "rtl" {
  return directions[locale];
}

/**
 * The locale for a bare getT() call. In the browser it reads the switcher's
 * cookie, so every existing client component follows the chosen language.
 * On the server it cannot read cookies synchronously and would always
 * render English, so server components must use getServerT() (or pass an
 * explicit locale from getServerLocale() to a shared component's optional
 * `locale` prop). lib/i18n.test.ts guards this: no bare getT() outside
 * client components.
 */
export function getLocale(): Locale {
  if (typeof document === "undefined") return DEFAULT_LOCALE;
  const match = document.cookie.match(new RegExp(`(?:^|; )${LOCALE_COOKIE}=([^;]*)`));
  return resolveLocale(match ? decodeURIComponent(match[1]) : null);
}

export type Translate = (key: MessageKey, vars?: Record<string, string>) => string;

export function getT(locale: Locale = getLocale()): Translate {
  return (key, vars) => {
    let text = messages[locale][key] ?? en[key];
    for (const [name, value] of Object.entries(vars ?? {})) {
      text = text.replaceAll(`{${name}}`, value);
    }
    return text;
  };
}

/**
 * An API refusal we have no translation for yet. The API's `detail` text is
 * English only, so it is shown as-is only in English mode; in Urdu/Roman the
 * plain translated refusal is shown instead of English inside the sentence.
 * Mapped refusals (the *ErrorKey tables) never reach this fallback.
 */
export function detailOrPlain(
  t: Translate,
  locale: Locale,
  withDetail: MessageKey,
  plain: MessageKey,
  detail: string,
): string {
  return locale === "en" && detail ? t(withDetail, { detail }) : t(plain);
}

/** Save the switcher's choice on this device (cookie is the source of truth). */
export function saveLocaleChoice(next: Locale): void {
  const secure = window.location.protocol === "https:" ? "; secure" : "";
  document.cookie = `${LOCALE_COOKIE}=${next}; path=/; max-age=${60 * 60 * 24 * 365}; samesite=lax${secure}`;
  try {
    window.localStorage.setItem(LOCALE_STORAGE_KEY, next);
  } catch {
    // Private mode etc.: the cookie above still carries the choice.
  }
}
