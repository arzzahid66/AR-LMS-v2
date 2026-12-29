import { NoAccess, PageHeader } from "@/components/school/bits";
import { LogoUpload } from "@/components/branding/logo-upload";
import { SchoolBrandingForm } from "@/components/school/branding-form";
import { Card } from "@/components/ui/card";
import {
  removeSchoolBackground,
  removeSchoolLogo,
  updateBackgroundToggles,
  uploadSchoolBackground,
  uploadSchoolLogo,
} from "@/lib/school/actions";
import { BackgroundUpload } from "@/components/branding/background-upload";
import { scall, signal } from "@/lib/school/api";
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
  const brandingState = await scall((c) => {
    const get = c.GET as unknown as (path: string, init: unknown) => Promise<{ data?: unknown; error?: unknown; response: Response }>;
    return get("/api/v1/tenant/branding", { signal: signal() });
  });
  const bg = (brandingState.kind === "ok" ? brandingState.data : {}) as {
    background_url?: string | null;
    has_background?: boolean;
    background_on_login?: boolean;
    background_on_app?: boolean;
  };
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
      <Card className="mb-4 max-w-2xl">
        <BackgroundUpload
          backgroundUrl={bg.background_url ?? null}
          hasBackground={Boolean(bg.has_background)}
          onLogin={Boolean(bg.background_on_login)}
          onApp={Boolean(bg.background_on_app)}
          uploadAction={uploadSchoolBackground}
          removeAction={removeSchoolBackground}
          togglesAction={updateBackgroundToggles}
        />
      </Card>
      <SchoolBrandingForm initial={pickColors(school.branding)} defaultLocale={school.branding.default_locale} />
    </SettingsLayout>
  );
}
