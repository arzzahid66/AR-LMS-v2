"use client";

import { createContext, useContext, type ReactNode } from "react";
import { getT, type Locale, type Translate } from "@/lib/i18n";

// The server-chosen locale for this request (cookie choice, else the
// school's default), handed down by the root layout. Client components
// read it through useT() so their first server-rendered HTML is already
// in the user's language — a bare getT() cannot read the cookie on the
// server and rendered English until hydration swapped it (the flash).
const LocaleContext = createContext<Locale | null>(null);

export function LocaleProvider({ locale, children }: { locale: Locale; children: ReactNode }) {
  return <LocaleContext.Provider value={locale}>{children}</LocaleContext.Provider>;
}

/** The request locale, or null outside the provider (tests, islands). */
export function useLocale(): Locale | null {
  return useContext(LocaleContext);
}

/**
 * Translate in the request locale. Outside the provider it falls back to
 * the old behaviour (the switcher's cookie in the browser), so a stray
 * island never breaks — it just loses the first-HTML guarantee.
 */
export function useT(): Translate {
  const locale = useContext(LocaleContext);
  return locale ? getT(locale) : getT();
}
