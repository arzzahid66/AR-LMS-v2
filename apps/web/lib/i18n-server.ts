import "server-only";
import { cache } from "react";
import { cookies } from "next/headers";
import { getT, LOCALE_COOKIE, resolveLocale, type Locale, type Translate } from "./i18n";

/**
 * The device's chosen language, read from the switcher's cookie. Cached per
 * request so the root layout, area layout and page all agree. No cookie (or
 * a tampered value) means English — Urdu is opt-in only.
 */
export const getServerLocale = cache(async (): Promise<Locale> => {
  return resolveLocale((await cookies()).get(LOCALE_COOKIE)?.value);
});

export async function getServerT(): Promise<Translate> {
  return getT(await getServerLocale());
}
