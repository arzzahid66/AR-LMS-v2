import type { CSSProperties, ReactNode } from "react";
import type { Metadata, Viewport } from "next";
import { LocaleProvider } from "@/components/locale-provider";
import { TenantStatusPage } from "@/components/tenant-status";
import { getDir, getHtmlLang, getT, resolveLocale } from "@/lib/i18n";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { cookies } from "next/headers";
import { LOCALE_COOKIE } from "@/lib/i18n";
import { isPlatformRequest } from "@/lib/platform/request";
import { currentTenantSelection, getTenantResult } from "@/lib/tenant";
import { themeVars } from "@/lib/branding/colors";
import { pwaShortName } from "@/lib/branding/short-name";
import { DEFAULT_PRIMARY } from "@/lib/tenant-map";
import "./globals.css";

export async function generateMetadata(): Promise<Metadata> {
  if (await isPlatformRequest()) return { title: (await getServerT())("shell.platformConsole"), manifest: null, icons: null }; // never a school's identity
  const result = await getTenantResult();
  if (result.kind !== "ok") {
    // Bare link / unknown code on a shared host: the neutral manifest, so the
    // code-entry page is installable before a school is chosen. A paused or
    // unreachable school (or a school domain) gets no manifest at all.
    const selection = await currentTenantSelection();
    const codeEntry = selection.kind === "slug" && (result.kind === "no_school" || result.kind === "not_found");
    return {
      title: getT(await getServerLocale())(`tenantStatus.${result.kind}.title`),
      manifest: codeEntry ? "/manifest" : null,
      icons: codeEntry ? { icon: "/manifest/icon/192", apple: "/manifest/icon/180" } : null,
      appleWebApp: codeEntry ? { capable: true, title: "School", statusBarStyle: "default" as const } : null,
    };
  }
  const { tenant, branding } = result.school;
  return {
    title: tenant.name,
    applicationName: pwaShortName(branding.short_name),
    manifest: `/manifest/${tenant.slug}`,
    // iOS ignores SVG home-screen icons, so "apple" uses the PNG icon route.
    icons: { icon: branding.logo_url ?? `/manifest/${tenant.slug}/icon/192`, apple: `/manifest/${tenant.slug}/icon/180` },
    appleWebApp: { capable: true, title: pwaShortName(branding.short_name), statusBarStyle: "default" },
  };
}

export async function generateViewport(): Promise<Viewport> {
  if (await isPlatformRequest()) return { width: "device-width", initialScale: 1, themeColor: "#171717" };
  const result = await getTenantResult();
  const themeColor = result.kind === "ok" ? result.school.branding.primary_color : DEFAULT_PRIMARY;
  return { width: "device-width", initialScale: 1, themeColor };
}

export default async function RootLayout({ children }: { children: ReactNode }) {
  // Device-chosen language (English unless the user picked Urdu). The Super
  // Admin console stays English/LTR; school portals follow the choice.
  const cookieLocale = await getServerLocale();
  const tenantForLocale = (await isPlatformRequest()) ? null : await getTenantResult();
  const hasChoice = (await cookies()).has(LOCALE_COOKIE);
  const locale = hasChoice || tenantForLocale?.kind !== "ok" ? cookieLocale : resolveLocale(tenantForLocale.school.branding.default_locale);
  // The Super Admin host has no school: no tenant lookup, no school theme (a school outage must not hide the console).
  if (await isPlatformRequest()) {
    return (
      <html lang={getHtmlLang(locale)} dir={getDir(locale)}>
        <body className="min-h-dvh antialiased">
          <LocaleProvider locale={locale}>{children}</LocaleProvider>
        </body>
      </html>
    );
  }
  const result = await getTenantResult();
  // White-label theme: the school's colours become CSS variables (RULES R5.4).
  const theme: CSSProperties | undefined =
    result.kind === "ok" ? themeVars(result.school.branding, result.school.branding.primary_foreground_color) : undefined;
  const selection = result.kind === "ok" ? null : await currentTenantSelection();

  return (
    <html lang={getHtmlLang(locale)} dir={getDir(locale)} style={theme}>
      <body className="min-h-dvh antialiased">
        <LocaleProvider locale={locale}>
        {/* No school chosen / unknown code: the code-entry screen. Suspended or
            API down: a neutral page, never another school's portal. */}
        {result.kind === "ok" ? (
          children
        ) : (
          <TenantStatusPage
            locale={locale}
            kind={result.kind}
            allowSchoolCode={selection?.kind === "slug"}
            attemptedCode={selection?.kind === "slug" && selection.slug ? selection.slug : undefined}
          />
        )}
        </LocaleProvider>
      </body>
    </html>
  );
}
