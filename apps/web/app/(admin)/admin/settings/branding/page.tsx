import { NoAccess, PageHeader } from "@/components/school/bits";
import { LogoUpload } from "@/components/branding/logo-upload";
import { SchoolBrandingForm } from "@/components/school/branding-form";
import { Card } from "@/components/ui/card";
import { removeSchoolLogo, uploadSchoolLogo } from "@/lib/school/actions";
import { pickColors } from "@/lib/branding/colors";
import { getT } from "@/lib/i18n";
import { settingsUser } from "@/lib/school/access";
import { canManageBranding } from "@/lib/school/permissions";
import { getCurrentTenant } from "@/lib/tenant";
import { SettingsLayout } from "@/components/school/settings-layout";

/** Settings → Branding & colours (API mode): this school's five white-label colours. */
export default async function Page() {
  const t = getT();
  const me = await settingsUser("/admin/settings/branding");
  if (!canManageBranding(me.permissions)) return <NoAccess />;
  const school = await getCurrentTenant();
  return (
    <SettingsLayout section="branding">
      <PageHeader title={t("brand.title")} description={t("brand.desc")} back={{ href: "/admin/settings", label: t("sch.back") }} />
      <Card className="mb-4 max-w-2xl">
        <LogoUpload
          name={school.branding.short_name}
          logoUrl={school.branding.logo_url}
          hasLogo={Boolean(school.branding.logo_url?.startsWith("/branding/logo"))}
          uploadAction={uploadSchoolLogo}
          removeAction={removeSchoolLogo}
        />
      </Card>
      <SchoolBrandingForm initial={pickColors(school.branding)} defaultLocale={school.branding.default_locale} />
    </SettingsLayout>
  );
}
