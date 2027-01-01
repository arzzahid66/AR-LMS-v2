import { ParentAlerts } from "@/components/parent/api-alerts";
import { ParentInstallCard } from "@/components/parent/pwa";
import { PageHeader, RowLink } from "@/components/school/bits";
import { Card } from "@/components/ui/card";
import { getServerT } from "@/lib/i18n-server";
import { parentUser } from "@/lib/parent/data";
import { parentMenu, parentMoreMenu } from "@/lib/parent/menu";
import { navHref } from "@/lib/parent/pwa";
import { parentPwaEnabled } from "@/lib/parent/pwa-flags";
import { getCurrentTenant } from "@/lib/tenant";
import { PARENT_SHELL } from "@/lib/parent/shell";

/**
 * More: the sections the phone's five-tab bar does not carry, then install +
 * alerts. Account things (change password, sign out) live in the profile
 * dropdown, not here.
 */
export async function ApiParentMorePage({ child }: { child?: string }) {
  const t = await getServerT();
  const me = await parentUser("/parent/more");
  const school = await getCurrentTenant();
  const sections = parentMoreMenu(parentMenu(school, t));
  return (
    <div className={PARENT_SHELL}>
      <PageHeader title={t("pp.more")} />
      {sections.length > 0 ? (
        <nav aria-label={t("pp.more")} className="grid gap-2 lg:grid-cols-2">
          {sections.map((item) => (
            <RowLink key={item.href} href={navHref(item.href, "child", child ?? null)}>
              <span className="flex min-h-11 items-center justify-between gap-2 font-medium">
                {item.label}
                <span aria-hidden="true" className="text-muted-foreground">
                  ›
                </span>
              </span>
            </RowLink>
          ))}
        </nav>
      ) : null}
      <div className="grid gap-4 lg:grid-cols-2">
        {parentPwaEnabled(school) ? <ParentInstallCard slug={school.tenant.slug} schoolName={school.tenant.name} /> : null}
        <ParentAlerts />
        <Card className="flex flex-col gap-3">
          <p className="break-all text-sm">{t("auth.home.signedInAs", { username: me.username })}</p>
        </Card>
      </div>
    </div>
  );
}
