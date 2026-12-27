import { NoAccess, PageHeader } from "@/components/school/bits";
import { SchoolBrandingForm } from "@/components/school/branding-form";
import { pickColors } from "@/lib/branding/colors";
import { getT } from "@/lib/i18n";
import { settingsUser } from "@/lib/school/access";
import { canManageBranding } from "@/lib/school/permissions";
import { getCurrentTenant } from "@/lib/tenant";

/** Settings → Branding & colours (API mode): this school's five white-label colours. */
export default async function Page() {
  const t = getT();
  const me = await settingsUser("/admin/settings/branding");
  if (!canManageBranding(me.permissions)) return <NoAccess />;
  const school = await getCurrentTenant();
  return (
    <>
      <PageHeader title={t("brand.title")} description={t("brand.desc")} back={{ href: "/admin/settings", label: t("sch.back") }} />
      <SchoolBrandingForm initial={pickColors(school.branding)} />
    </>
  );
}
