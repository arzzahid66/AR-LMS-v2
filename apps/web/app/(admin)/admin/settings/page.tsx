import Link from "next/link";
import { SectionPlaceholder } from "@/components/section-placeholder";
import { PageHeader } from "@/components/school/bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/api";
import { getServerT } from "@/lib/i18n-server";
import { canManageBranding, settingsItems } from "@/lib/school/permissions";
import { isApiMode } from "@/lib/tenant";
import { SettingsLayout } from "@/components/school/settings-layout";

export default async function Page() {
  // Mock mode (prototype): the placeholder, as before. API mode: the real settings menu.
  if (!isApiMode()) return <SectionPlaceholder section="settings" />;
  const t = await getServerT();
  const me = await requireUser("/admin/settings");
  const items = settingsItems(me.permissions);
  const branding = canManageBranding(me.permissions);
  return (
    <SettingsLayout section="index">
      <PageHeader title={t("nav.settings")} description={t("sch.settings.intro")} />
      {items.length === 0 && !branding ? <p className="text-sm text-muted-foreground">{t("sch.settings.none")}</p> : null}
      <ul className="grid gap-3 md:grid-cols-2">
        {branding ? (
          <li>
            <Link href="/admin/settings/branding" className="block min-h-11 rounded-xl hover:bg-muted">
              <Card>
                <CardTitle>{t("brand.title")}</CardTitle>
                <CardDescription>{t("brand.desc")}</CardDescription>
              </Card>
            </Link>
          </li>
        ) : null}
        {items.map((item) => (
          <li key={item.section}>
            <Link href={`/admin/settings/${item.section}`} className="block min-h-11 rounded-xl hover:bg-muted">
              <Card>
                <CardTitle>{t(item.titleKey)}</CardTitle>
                <CardDescription>{t(item.descKey)}</CardDescription>
              </Card>
            </Link>
          </li>
        ))}
      </ul>
    </SettingsLayout>
  );
}
