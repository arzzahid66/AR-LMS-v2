import type { CSSProperties, ReactNode } from "react";
import { cn } from "@/lib/utils";
import { NavLinks } from "@/components/nav-links";
import { PoweredBy } from "@/components/powered-by";
import { ShellChrome } from "@/components/shell-nav";
import { SignOutForm } from "@/components/sign-out-form";
import { Button } from "@/components/ui/button";
import { signOut } from "@/lib/auth-actions";
import { getT, type Locale } from "@/lib/i18n";
import { ProfileMenu } from "@/components/profile-menu";
import { groupMenuItems, NAV_GROUP_LABEL, navFor, withDockShortLabels, type ShellMenuItem } from "@/lib/nav";
import type { Role } from "@/lib/roles";
import { enabledModules, isApiMode, type ShellTenant } from "@/lib/tenant";
import { SchoolLogo } from "@/components/branding/school-logo";
import { SchoolBackground } from "@/components/branding/school-background";

// Platform console uses neutral colours, never a school's brand.
const NEUTRAL_THEME = {
  "--primary": "#171717",
  "--primary-foreground": "#ffffff",
  "--primary-gradient": "linear-gradient(135deg, #171717, #404040)",
  "--background": "#fafafa",
  "--border": "#c4c4cc",
  "--muted": "#f4f4f5",
  "--muted-foreground": "#525252",
  "--ring": "#404040",
} as CSSProperties;

type ShellProps = {
  /** API-mode school area: a menu built from the user's permissions instead of the role menu. */
  menu?: ShellMenuItem[];
  /** Carried from the address bar into every menu link (the parent's chosen child). */
  keepParam?: string;
  /** Parent PWA (M5): bottom thumb bar on phones instead of the pill row. Default off = today. */
  bottomNav?: boolean;
  /** Phone bottom-bar subset (daily tabs + More); the full menu stays in the desktop sidebar. */
  bottomMenu?: ShellMenuItem[];
  /** Own-account links for the profile dropdown (My profile, Change password). */
  accountLinks?: { href: string; label: string }[];
  role: Role;
  school: ShellTenant | null;
  /** API-mode platform console: the signed-in super admin's email (sign out uses the platform action). */
  admin?: string;
  /** Sign-out action override (the console passes the platform one, so school pages never bundle it). */
  signOutAction?: () => Promise<void>;
  /** API-mode school areas: see SignOutForm. */
  owner?: string;
  /** Device-chosen language from the area layout (English unless Urdu picked). */
  locale?: Locale;
  children: ReactNode;
};

/**
 * Portal shell. School admin/teacher/office and the Super Admin console get
 * the grouped left sidebar + top bar (ShellChrome); the parent portal keeps
 * its bottom-nav PWA shell exactly as before.
 */
export function AppShell({ role, school, admin, signOutAction, owner, menu, keepParam, bottomNav, bottomMenu, accountLinks, locale = "en", children }: ShellProps) {
  const t = getT(locale);
  // Dock short labels ("Notices", "Classes") attach here, once, so every
  // menu source (API layouts, mock navFor, platform) docks whole labels at
  // 360px; sidebar/search/aria keep the full label. See DOCK_SHORT_LABEL_KEYS.
  const items: ShellMenuItem[] = withDockShortLabels(
    menu ??
      navFor(role, school ? enabledModules(school) : [], isApiMode(), school?.feature_flags ?? []).map((item) => ({
        href: item.href,
        label: t(item.labelKey),
        group: item.group,
      })),
    t,
  );
  const dockMenu = bottomMenu ? withDockShortLabels(bottomMenu, t) : undefined;
  const title = school ? school.tenant.name : t("shell.platformConsole");
  const userLabel = admin ?? t("shell.signedInAs", { role: t(`role.${role}`) });
  const userInitials =
    (admin ?? t(`role.${role}`))
      .split(/[\s@._-]+/)
      .filter(Boolean)
      .slice(0, 2)
      .map((part) => part[0]?.toUpperCase())
      .join("") || "?";

  if (role === "parent" || bottomNav) {
    return (
      <div className="flex min-h-dvh flex-col" style={school ? undefined : NEUTRAL_THEME}>
        <SchoolBackground url={school?.branding.background_on_app ? school.branding.background_url : null} variant="app" />
        <header className="glass-bar sticky top-0 z-30 flex min-h-14 items-center gap-2 border-b px-3 pt-[env(safe-area-inset-top)] sm:gap-3 sm:px-4 print:hidden">
          {school ? <SchoolLogo name={school.branding.short_name} logoUrl={school.branding.logo_url} size={32} /> : null}
          <div className="min-w-0 flex-1">
            <p className="truncate text-base font-semibold leading-tight">{title}</p>
            <p className="hidden truncate text-caption text-muted-foreground sm:block">{userLabel}</p>
          </div>
          {/* Language + sign out live in the profile dropdown, not the bar. */}
          <ProfileMenu
            title={title}
            userLabel={userLabel}
            userInitials={userInitials}
            languageLabel={t("locale.label")}
            locale={locale}
            accountLinks={accountLinks}
            signOut={
              <SignOutForm action={signOutAction ?? signOut} owner={owner}>
                <Button type="submit" variant="outline" className="px-3">
                  {t("shell.signOut")}
                </Button>
              </SignOutForm>
            }
          />
        </header>

        {items.length > 0 && !bottomNav ? (
          <div className="border-b md:hidden print:hidden">
            <NavLinks items={items} label={t("nav.menu")} keepParam={keepParam} />
          </div>
        ) : null}

        <div className="flex flex-1">
          {items.length > 0 ? (
            <aside
              data-testid="parent-sidebar"
              className="glass-bar sticky top-14 hidden h-[calc(100dvh-3.5rem)] w-52 shrink-0 flex-col border-e md:flex lg:w-64 print:hidden"
            >
              <div className="min-h-0 flex-1 overflow-y-auto overscroll-contain p-3">
                <NavLinks items={items} label={t("nav.menu")} keepParam={keepParam} vertical />
              </div>
            </aside>
          ) : null}
          <div
            className={cn(
              "flex min-w-0 flex-1 flex-col",
              // Nothing hides behind the floating dock (0.75rem offset + pill + home-indicator inset).
              bottomNav &&
                items.length > 0 &&
                "pb-[calc(5.75rem+env(safe-area-inset-bottom))] [--fss-bottom-nav:5.5rem] md:pb-0 md:[--fss-bottom-nav:0px] print:pb-0 print:[--fss-bottom-nav:0px]",
            )}
          >
            <main className="mx-auto w-full max-w-6xl flex-1 p-4 sm:p-5 md:p-6 lg:max-w-[1440px] lg:p-8">{children}</main>
            {school?.branding.show_powered_by ? <PoweredBy /> : null}
          </div>
        </div>
        {bottomNav && items.length > 0 ? <NavLinks items={dockMenu ?? items} label={t("nav.menu")} keepParam={keepParam} bottom /> : null}
      </div>
    );
  }

  // Super Admin console: nested school actions + Settings → Domains.
  const shellItems: ShellMenuItem[] =
    role === "super_admin"
      ? [
          ...items.map((item) =>
            item.href === "/platform/schools"
              ? {
                  ...item,
                  children: [{ href: "/platform/schools/new", label: t("nav.sub.addSchool") }],
                }
              : item,
          ),
          {
            href: "/platform/settings",
            label: t("nav.settings"),
            group: "settings" as const,
            children: [{ href: "/platform/settings/domains", label: t("nav.sub.domains") }],
          },
        ]
      : items;
  const groups = groupMenuItems(shellItems, (key) => t(NAV_GROUP_LABEL[key]));
  // Bell: unread messages when the chat item carries a badge, else the
  // announcements inbox this user may open. Nothing allowed = no bell.
  const chatItem = shellItems.find((item) => /\/(my-)?chat$/.test(item.href));
  const noticeItem = shellItems.find((item) => /\/(my-)?announcements$/.test(item.href));
  const notifications = chatItem
    ? { href: chatItem.href, badge: chatItem.badge }
    : noticeItem
      ? { href: noticeItem.href, badge: noticeItem.badge }
      : null;
  return (
    <div style={school ? undefined : NEUTRAL_THEME}>
      <SchoolBackground url={school?.branding.background_on_app ? school.branding.background_url : null} variant="app" />
      <ShellChrome
        groups={groups}
        title={title}
        userLabel={userLabel}
        userInitials={userInitials}
        keepParam={keepParam}
        notifications={notifications}
        strings={{
          menu: t("nav.menu"),
          openMenu: t("shell.openMenu"),
          closeMenu: t("shell.closeMenu"),
          collapseSidebar: t("shell.collapseSidebar"),
          expandSidebar: t("shell.expandSidebar"),
          searchLabel: t("shell.searchMenu"),
          searchPlaceholder: t("shell.searchPlaceholder"),
          searchNoResults: t("shell.searchNoResults"),
          notifications: t("shell.notifications"),
          unread: t("shell.unreadCount", { count: "{count}" }),
          breadcrumb: t("shell.breadcrumb"),
          home: t("nav.home"),
          more: t("nav.more"),
          quickMenu: t("nav.quickMenu"),
          language: t("locale.label"),
        }}
        brand={
          <>
            {school ? (
              <SchoolLogo name={school.branding.short_name} logoUrl={school.branding.logo_url} size={42} className="rounded-xl shadow-[0_8px_18px_-8px_var(--primary)] ring-1 ring-primary/25" />
            ) : (
              <SchoolLogo name={title} logoUrl={null} size={42} primaryColor="#171717" gradientColor="#525252" className="rounded-lg" />
            )}
            <span className="shell-brand-text min-w-0">
              <span className="block truncate text-base font-bold leading-tight tracking-tight">{title}</span>
              <span className="block truncate text-caption text-muted-foreground">{t(`role.${role}`)}</span>
            </span>
          </>
        }
        locale={locale}
        accountLinks={accountLinks}
        signOut={
          <SignOutForm action={signOutAction ?? signOut} owner={owner}>
            <Button type="submit" variant="outline" className="px-3">
              {t("shell.signOut")}
            </Button>
          </SignOutForm>
        }
      >
        {children}
        {school?.branding.show_powered_by ? <PoweredBy /> : null}
      </ShellChrome>
    </div>
  );
}
