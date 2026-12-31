import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { getT, LOCALE_COOKIE, resolveLocale, type Locale, type Translate } from "./i18n";
import { isPlatformRequest } from "./platform/request";
import { getTenantResult } from "./tenant";

/**
 * The language for this request, cached so the root layout, area layout,
 * page and server actions all agree. The device's chosen language (the
 * switcher's cookie) always wins — a tampered value resolves to English.
 * With no cookie at all, a school portal follows the school's own
 * default_locale (so an Urdu-default school's first screen, headings and
 * refusals are Urdu, not an English shell around Urdu form labels). The
 * Super Admin console and the no-school code-entry screen stay English
 * until the user picks a language.
 */
export const getServerLocale = cache(async (): Promise<Locale> => {
  const jar = await cookies();
  if (jar.has(LOCALE_COOKIE)) return resolveLocale(jar.get(LOCALE_COOKIE)?.value);
  if (await isPlatformRequest()) return "en";
  const tenant = await getTenantResult();
  return tenant.kind === "ok" ? resolveLocale(tenant.school.branding.default_locale) : "en";
});

export async function getServerT(): Promise<Translate> {
  return getT(await getServerLocale());
}
