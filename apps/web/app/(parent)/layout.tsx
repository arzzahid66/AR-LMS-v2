import { Suspense, type ReactNode } from "react";
import type { Viewport } from "next";
import { headers } from "next/headers";
import { notFound } from "next/navigation";
import { AppShell } from "@/components/app-shell";
import { ParentAlerts, ParentAlertsSync } from "@/components/parent/api-alerts";
import { ParentPwa, ParentPwaCleanup } from "@/components/parent/pwa";
import { SchoolStoreProvider } from "@/components/admin/school-store";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { parentChatEnabled } from "@/lib/chat/flags";
import { parentUnread } from "@/lib/chat/data";
import { logout } from "@/lib/auth/actions";
import { sessionOwner } from "@/lib/auth/api";
import { getT } from "@/lib/i18n";
import { getServerLocale } from "@/lib/i18n-server";
import { getChildren, parentUser } from "@/lib/parent/data";
import { parentPwaEnabled } from "@/lib/parent/pwa-flags";
import { ChildProvider } from "@/components/parent/child-switcher";
import { requireRole } from "@/lib/session";
import { flagRouteOpen } from "@/lib/flag-routes";
import { enabledModules, getCurrentTenant, isApiMode } from "@/lib/tenant";
import { parentView } from "@/lib/views";
import { parentBottomMenu, parentMenu } from "@/lib/parent/menu";
import { PARENT_SHELL } from "@/lib/parent/shell";
import { getSchoolData } from "@/mocks/school-data";

/** PWA only: fill the phone display so the bottom bar can pad for the home indicator.
 *  Flag off keeps the root viewport exactly (fields merge, see generate-viewport docs). */
export async function generateViewport(): Promise<Viewport> {
  try {
    return isApiMode() && parentPwaEnabled(await getCurrentTenant()) ? { viewportFit: "cover" } : {};
  } catch {
    return {};
  }
}

export default async function ParentLayout({ children }: { children: ReactNode }) {
  if (isApiMode()) return <ApiParentLayout>{children}</ApiParentLayout>;
  const role = await requireRole(["parent"]);
  const school = await getCurrentTenant();
  return (
    <AppShell role={role} school={school} locale={await getServerLocale()}>
      {/* Only this parent's own children go to the browser. */}
      <SchoolStoreProvider initial={parentView(getSchoolData(school.tenant.slug))} role={role} modules={enabledModules(school)}>
        <ChildProvider>{children}</ChildProvider>
      </SchoolStoreProvider>
    </AppShell>
  );
}

// API mode: the real parent app. No mock data is read or sent here. A school without the parent app
// (flag off) or without the child list (module `students` off): the API says 403, and the parent gets
// one page and the sign-out button.
async function ApiParentLayout({ children }: { children: ReactNode }) {
  const locale = await getServerLocale();
  const t = getT(locale);
  const me = await parentUser("/parent");
  const school = await getCurrentTenant();
  const childrenResult = await getChildren();
  const off = childrenResult.kind === "forbidden";
  // Typed flag-off URL: true 404 before the loading shell streams a 200
  // (lib/flag-routes.ts). Skipped when the parent app itself is off: that
  // screen (with its phone turn-off card) replaces children by design.
  if (!off && !flagRouteOpen((await headers()).get("x-pathname"), school)) notFound();
  // Server-rendered unread badge (no polling): refreshed on every page load.
  const chatBadge =
    !off && parentChatEnabled(school) && childrenResult.kind === "ok"
      ? await parentUnread(childrenResult.data.map((c) => c.id))
      : 0;
  const modules = enabledModules(school);
  const noList = school.feature_flags.includes("parent_portal") && !modules.includes("students");
  const pwa = parentPwaEnabled(school);
  const owner = await sessionOwner(me.id);
  const menu = off ? [] : parentMenu(school, t, chatBadge);
  return (
    <AppShell
      role="parent"
      school={school}
      menu={menu}
      bottomMenu={parentBottomMenu(menu)}
      accountLinks={[{ href: "/change-password", label: t("auth.home.changePassword") }]}
      keepParam="child"
      signOutAction={logout}
      owner={owner}
      bottomNav={pwa && !off}
      locale={locale}
    >
      {/* Flag off must reach installed phones even when the parent app itself is off
          (portal/module off): cleanup mounts on the off card too. */}
      {!pwa ? <ParentPwaCleanup slug={school.tenant.slug} owner={owner} /> : null}
      {off ? (
        <div className={PARENT_SHELL}>
          <Card role="alert" className="max-w-2xl">
            <CardTitle>{t(noList ? "pp.noList.title" : "pp.off.title")}</CardTitle>
            <CardDescription>{t(noList ? "pp.noList.body" : "pp.off.body")}</CardDescription>
          </Card>
          {/* Children never render on this screen, so More (the usual
              turn-off home) is unreachable: a phone registered before the
              portal/students switch went off would be stranded. The API
              keeps status/unsubscribe reachable; mount the turn-off-only
              card here. It renders nothing when no phone is registered. */}
          <Suspense fallback={null}>
            <ParentAlerts appOff />
          </Suspense>
        </div>
      ) : (
        <>
          {/* Re-sending this phone to the school must not hold back the page. */}
          <Suspense fallback={null}>
            <ParentAlertsSync />
          </Suspense>
          {pwa ? <ParentPwa slug={school.tenant.slug} owner={owner} /> : null}
          {children}
        </>
      )}
    </AppShell>
  );
}
