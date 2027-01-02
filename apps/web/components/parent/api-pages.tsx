import { ParentAlerts } from "@/components/parent/api-alerts";
import { ParentInstallCard } from "@/components/parent/pwa";
import { PageHeader, RowLink } from "@/components/school/bits";
import { getServerT } from "@/lib/i18n-server";
import { parentUser } from "@/lib/parent/data";
import { parentMenu, parentMoreMenu } from "@/lib/parent/menu";
import { parentMoreGroups, type ParentMoreGroupId } from "@/lib/parent/more-groups";
import { navHref } from "@/lib/parent/pwa";
import { parentPwaEnabled } from "@/lib/parent/pwa-flags";
import { getCurrentTenant } from "@/lib/tenant";
import { PARENT_SHELL } from "@/lib/parent/shell";

const GROUP_LABEL: Record<ParentMoreGroupId, "pp.more.group.daily" | "pp.more.group.study" | "pp.more.group.other"> = {
  daily: "pp.more.group.daily",
  study: "pp.more.group.study",
  other: "pp.more.group.other",
};

/**
 * More: the sections the phone's five-tab bar does not carry, grouped under
 * plain headings (every day first, then study, then the rest), then install
 * + alerts. Account things (change password, sign out) live in the profile
 * dropdown, not here; the signed-in line is just a quiet note at the end.
 */
export async function ApiParentMorePage({ child }: { child?: string }) {
  const t = await getServerT();
  const me = await parentUser("/parent/more");
  const school = await getCurrentTenant();
  const groups = parentMoreGroups(parentMoreMenu(parentMenu(school, t)));
  return (
    <div className={PARENT_SHELL}>
      <PageHeader title={t("pp.more")} />
      {groups.map((group) => (
        <section key={group.id} aria-label={t(GROUP_LABEL[group.id])}>
          <h2 className="mb-2 text-sm font-semibold text-muted-foreground">{t(GROUP_LABEL[group.id])}</h2>
          <nav aria-label={t(GROUP_LABEL[group.id])} className="grid gap-2 sm:grid-cols-2">
            {group.items.map((item, index) => (
              <RowLink
                key={item.href}
                href={navHref(item.href, "child", child ?? null)}
                // An odd last row takes the full width instead of leaving an
                // empty cell beside it (tablet and desktop alike).
                className={group.items.length % 2 === 1 && index === group.items.length - 1 ? "sm:col-span-2" : undefined}
              >
                <span className="flex min-h-11 items-center justify-between gap-2 font-medium">
                  {item.label}
                  <span aria-hidden="true" className="text-muted-foreground rtl:rotate-180">
                    ›
                  </span>
                </span>
              </RowLink>
            ))}
          </nav>
        </section>
      ))}
      {/* Install (phone only) and alerts pair up without stretching either
          card to the other's height; both can render nothing, and then the
          row itself goes away instead of leaving a gap. */}
      <div className="grid items-start gap-4 empty:hidden lg:grid-cols-2">
        {parentPwaEnabled(school) ? <ParentInstallCard slug={school.tenant.slug} schoolName={school.tenant.name} /> : null}
        <ParentAlerts />
      </div>
      <p className="break-all text-sm text-muted-foreground">{t("auth.home.signedInAs", { username: me.username })}</p>
    </div>
  );
}
