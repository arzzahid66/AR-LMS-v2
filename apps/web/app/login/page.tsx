import { redirect } from "next/navigation";
import { AuthPage } from "@/components/auth/auth-page";
import { LoginForm } from "@/components/auth/login-form";
import { PoweredBy } from "@/components/powered-by";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { signIn } from "@/lib/auth-actions";
import { showDemoSchoolSwitcher } from "@/lib/demo-switcher";
import { getT, type Locale } from "@/lib/i18n";
import { getServerLocale } from "@/lib/i18n-server";
import { LanguageSwitcher } from "@/components/language-switcher";
import type { Role } from "@/lib/roles";
import { getSession } from "@/lib/auth/api";
import { currentTenantSelection, getCurrentTenant, isApiMode, type ShellTenant } from "@/lib/tenant";
import { TenantStatusPage } from "@/components/tenant-status";
import { mockTenants } from "@/mocks/tenants";
import { SchoolLogo } from "@/components/branding/school-logo";
import { SchoolCodeChip } from "@/components/platform/school-code-chip";
import { InstallBanner } from "@/components/pwa/install-banner";

const SCHOOL_ROLES: Role[] = ["admin", "accountant", "teacher", "parent"];

export default async function LoginPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const locale = await getServerLocale();
  const t = getT(locale);
  // "Not your school?" escape hatch: the code-entry screen again (shared hosts
  // only — on a school domain the host picks the school). Entering a code
  // switches school and signs the old school out (proxy.ts).
  if ((await searchParams).change !== undefined && (await currentTenantSelection()).kind === "slug") {
    return <TenantStatusPage kind="no_school" allowSchoolCode locale={locale} />;
  }
  const school = await getCurrentTenant();
  if (isApiMode()) return <ApiLogin school={school} locale={locale} />;
  const { tenant, branding } = school;

  return (
    <main className="mx-auto flex min-h-dvh w-full max-w-md flex-col justify-center gap-4 p-4">
      <div className="flex flex-col items-center gap-3 text-center">
        <SchoolLogo name={branding.short_name} logoUrl={branding.logo_url} size={72} className="rounded-2xl shadow-[0_14px_30px_-12px_var(--primary)] ring-1 ring-primary/25" />
        <h1 className={`text-heading font-bold tracking-tight ${branding.background_on_login && branding.background_url ? "text-[color-mix(in_srgb,var(--primary)_55%,#052e16)] [text-shadow:-1.5px_0_0_#fff,1.5px_0_0_#fff,0_-1.5px_0_#fff,0_1.5px_0_#fff,-1px_-1px_0_#fff,1px_-1px_0_#fff,-1px_1px_0_#fff,1px_1px_0_#fff,0_2px_10px_rgba(255,255,255,0.95)]" : ""}`}>{tenant.name}</h1>
        <p className="text-sm text-muted-foreground"><SchoolCodeChip code={tenant.school_code} label="code" /></p>
        <LanguageSwitcher locale={locale} />
      </div>

      <Card className="glass-panel">
        <CardTitle>{t("login.title")}</CardTitle>
        <CardDescription>{t("login.prototypeNotice")}</CardDescription>
        <form action={signIn} className="mt-4 flex flex-col gap-2">
          <p className="text-sm font-medium">{t("login.chooseRole")}</p>
          {SCHOOL_ROLES.map((role) => (
            <Button key={role} type="submit" name="role" value={role} className="w-full">
              {t(`role.${role}`)}
            </Button>
          ))}
        </form>
      </Card>

      {/* Prototype-only helpers below: a real school portal never lists other schools or our console. */}
      {showDemoSchoolSwitcher() ? (
      <Card className="glass-panel border-dashed">
        <p className="text-sm font-medium">{t("login.switchSchool")}</p>
        <ul className="mt-2 flex flex-col gap-1">
          {mockTenants.map((s) => (
            <li key={s.tenant.slug}>
              {/* Plain <a> on purpose: a full page load picks up the new school's branding (a client-side
                  Link keeps the old page). It also means Next never prefetches it (see proxy.ts). */}
              <a
                href={`/login?school=${s.tenant.slug}`}
                aria-current={s.tenant.slug === tenant.slug ? "true" : undefined}
                className="flex min-h-11 items-center rounded-md px-3 text-sm hover:bg-muted aria-[current]:font-semibold"
              >
                {s.tenant.name}
              </a>
            </li>
          ))}
        </ul>
        <form action={signIn} className="mt-3 border-t pt-3">
          <p className="mb-2 text-sm font-medium">{t("login.platformHeading")}</p>
          <Button type="submit" name="role" value="super_admin" variant="outline" className="w-full">
            {t("role.super_admin")}
          </Button>
        </form>
      </Card>
      ) : null}

      {branding.show_powered_by ? <PoweredBy /> : null}
      <a href="/login?change=1" className="flex min-h-11 items-center justify-center text-center text-sm text-muted-foreground underline underline-offset-4">
        {t("schoolCode.change")}
      </a>
      <InstallBanner slug={tenant.slug} schoolName={tenant.name} />
    </main>
  );
}

// API mode (M1): username + password against the school's API. Already signed in: go on.
async function ApiLogin({ school, locale }: { school: ShellTenant; locale: Locale }) {
  const t = getT(locale);
  const session = await getSession();
  if (session.kind === "user") redirect(session.me.must_change_password ? "/change-password" : "/home");
  return (
    <AuthPage school={school} title={t("login.title")} footer={
        <>
          {/* On a school domain (slug is the hostname) ?school= cannot switch
              schools, so the demo switcher would be dead links: hide it there. */}
          {showDemoSchoolSwitcher() && !school.tenant.slug.includes(".") ? (
            <SchoolSwitcher current={school.tenant.slug} locale={locale} />
          ) : null}
          {!school.tenant.slug.includes(".") ? (
            <a href="/login?change=1" className="flex min-h-11 items-center justify-center text-center text-sm text-muted-foreground underline underline-offset-4">
              {t("schoolCode.change")}
            </a>
          ) : null}
        </>
      }>
      <LoginForm />
      <div className="flex justify-center">
        <LanguageSwitcher locale={locale} />
      </div>
      <InstallBanner slug={school.tenant.slug} schoolName={school.tenant.name} />
    </AuthPage>
  );
}

/** Dev/prototype only: a real school portal never lists other schools (removed in the deploy slice, C2). */
function SchoolSwitcher({ current, locale }: { current: string; locale: Locale }) {
  const t = getT(locale);
  return (
    <Card className="glass-panel border-dashed">
      <p className="text-sm font-medium">{t("login.switchSchool")}</p>
      <ul className="mt-2 flex flex-col gap-1">
        {mockTenants.map((s) => (
          <li key={s.tenant.slug}>
            {/* Plain <a>: a full page load picks up the new school (see proxy.ts). */}
            <a
              href={`/login?school=${s.tenant.slug}`}
              aria-current={s.tenant.slug === current ? "true" : undefined}
              className="flex min-h-11 items-center rounded-md px-3 text-sm hover:bg-muted aria-[current]:font-semibold"
            >
              {s.tenant.name}
            </a>
          </li>
        ))}
      </ul>
    </Card>
  );
}
