import Link from "next/link";
import type { ReactNode } from "react";
import { SchoolLogo } from "@/components/branding/school-logo";
import { CopyButton } from "@/components/platform/copy-button";
import { SchoolCodeChip } from "@/components/platform/school-code-chip";
import { FeeCheckBadge } from "@/components/platform/fee-check-badge";
import { BrandingForm, ModuleSwitches, PlanForm, StatusForm } from "@/components/platform/school-controls";
import { SchoolDomains } from "@/components/platform/school-domains";
import { StatusBadge } from "@/components/platform/status-badge";
import { StudentsCount } from "@/components/platform/students-count";
import { PlatformUnavailable } from "@/components/platform/unavailable";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { pickColors } from "@/lib/branding/colors";
import { formatCount, formatDate, formatDateTime } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { load, pcall, type PlatformPlan, type SchoolDetail } from "@/lib/platform/api";
import type { DomainListView } from "@/lib/platform/domains";
import { MODULE_KEYS } from "@/lib/platform/schemas";
import type { TenantStatus } from "@/mocks/tenants";

/** API-mode school page: branding, modules, plan, usage, suspend / reactivate with a reason. */
export async function ApiSchoolDetail({ id }: { id: string }) {
  const school = await load((c) => c.GET("/platform/v1/schools/{tenant_id}", { params: { path: { tenant_id: id } }, cache: "no-store" }));
  const plans = await load((c) => c.GET("/platform/v1/plans", { cache: "no-store" }));
  if (!school || !plans) return <PlatformUnavailable />;
  // Domains failing must not hide the whole school page: the card shows its own error state.
  const domainsResult = await pcall((c) =>
    c.GET("/platform/v1/schools/{tenant_id}/domains", { params: { path: { tenant_id: id } }, cache: "no-store" }),
  );
  const domains: DomainListView | null = domainsResult.kind === "ok" ? domainsResult.data : null;
  return <Body school={school} plans={plans} domains={domains} />;
}

async function Body({ school, plans, domains }: { school: SchoolDetail; plans: PlatformPlan[]; domains: DomainListView | null }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const suspended = school.status === "suspended";
  const branding = school.branding;
  const colors = pickColors(branding as unknown as Record<string, unknown> | null);
  const moduleState = new Map(school.modules.map((m) => [m.module_key, m]));
  const modules = MODULE_KEYS.map((key) => ({ key, label: t(`module.${key}`), enabled: moduleState.get(key)?.enabled ?? false }));
  const sub = school.subscription;

  return (
    <div className="flex flex-col gap-4">
      <Link href="/platform/schools" className="inline-flex min-h-11 items-center self-start text-sm font-medium hover:underline">
        <span aria-hidden="true" className="rtl:rotate-180">←</span>&nbsp;{t("school.back")}
      </Link>

      <div className="min-w-0">
        <div className="flex flex-wrap items-center gap-2">
          <h1 className="text-xl font-semibold">{school.name}</h1>
          <StatusBadge status={school.status as TenantStatus} locale={locale} />
        </div>
        <div className="mt-1 flex flex-wrap items-center gap-2">
          <SchoolCodeChip code={school.school_code} />
          <CopyButton value={school.school_code} label={t("platform.copySchoolCode")} />
        </div>
        <p className="text-sm text-muted-foreground">{t("school.subdomain", { slug: school.slug })}</p>
        {school.primary_host ? <p className="text-sm text-muted-foreground">{t("platform.host", { host: school.primary_host })}</p> : null}
        <p className="text-sm text-muted-foreground">
          {sub ? t("school.since", { plan: sub.plan_name, date: formatDate(sub.starts_on, locale) }) : t("platform.noPlan")}
        </p>
        <Link href={`/platform/audit?school=${school.id}`} className="mt-1 inline-flex min-h-11 items-center text-sm underline underline-offset-4">
          {t("platform.viewAudit")}
        </Link>
      </div>

      {suspended ? (
        <p role="status" className="rounded-md bg-red-100 px-3 py-2 text-sm text-red-900">
          {t("school.suspendedNote")}
        </p>
      ) : null}

      <Card>
        <CardTitle>{suspended ? t("platform.reactivateTitle") : t("platform.suspendTitle")}</CardTitle>
        <CardDescription>{suspended ? t("platform.reactivateHint") : t("platform.suspendHint")}</CardDescription>
        <div className="mt-3">
          <StatusForm schoolId={school.id} suspended={suspended} />
        </div>
      </Card>

      <Card>
        <CardTitle>{t("platform.col.feeCheck")}</CardTitle>
        <CardDescription>{t("platform.feeCheck.hint")}</CardDescription>
        <div className="mt-3 flex flex-col items-start gap-1 text-sm" data-testid="fee-check">
          <FeeCheckBadge check={school.fee_check} />
          {school.fee_check ? (
            <>
              <p>
                {school.fee_check.last_checked_at
                  ? t("platform.feeCheck.lastChecked", { time: formatDateTime(school.fee_check.last_checked_at, locale) })
                  : t("platform.feeCheck.noneFinished")}
              </p>
              {school.fee_check.last_checked_at ? (
                <p className="text-muted-foreground">
                  {t("platform.feeCheck.counts", { challans: formatCount(school.fee_check.challans_checked), payments: formatCount(school.fee_check.payments_checked) })}
                </p>
              ) : null}
            </>
          ) : null}
        </div>
      </Card>

      <div className="grid gap-4 md:grid-cols-2">
        <Card>
          <CardTitle>{t("school.usage")}</CardTitle>
          <dl className="mt-3 grid grid-cols-2 gap-3 text-sm">
            <Stat label={t("schools.col.branches")} value={formatCount(school.branches_count)} />
            <Stat label={t("platform.col.students")} value={<StudentsCount school={school} />} />
            <Stat label={t("platform.col.users")} value={formatCount(school.users_count)} />
            <Stat label={t("platform.col.lastLogin")} value={school.last_login_at ? formatDateTime(school.last_login_at, locale) : t("platform.neverLoggedIn")} />
            <Stat label={t("platform.created")} value={formatDateTime(school.created_at, locale)} />
          </dl>
        </Card>
        <Card>
          <CardTitle>{t("platform.plan")}</CardTitle>
          <PlanForm schoolId={school.id} plans={plans.filter((p) => p.is_active || p.id === sub?.plan_id).map((p) => ({ id: p.id, name: p.name }))} currentPlanId={sub?.plan_id} />
        </Card>
      </div>

      {domains ? (
        <SchoolDomains schoolId={school.id} initial={domains} mode="api" />
      ) : (
        <Card>
          <CardTitle>{t("domains.schoolTitle")}</CardTitle>
          <div className="mt-3">
            <PlatformUnavailable />
          </div>
        </Card>
      )}

      <Card>
        <CardTitle>{t("school.modules")}</CardTitle>
        <CardDescription>{t("school.modulesHint")}</CardDescription>
        <ModuleSwitches schoolId={school.id} modules={modules} />
      </Card>

      {branding ? (
        <Card>
          <CardTitle>{t("school.branding")}</CardTitle>
          {/* Colours come from the school's own branding data. */}
          <div className="mt-3 flex items-center gap-3 rounded-lg px-3 py-3" style={{ background: `linear-gradient(135deg, ${colors.primary_color}, ${colors.gradient_color})`, color: branding.primary_foreground_color }}>
            <SchoolLogo
              name={branding.short_name}
              logoUrl={branding.logo_url}
              size={40}
              primaryColor={colors.primary_color}
              gradientColor={colors.gradient_color}
              foregroundColor={branding.primary_foreground_color}
            />
            <span className="min-w-0 truncate font-semibold">{school.name}</span>
          </div>
          <BrandingForm
            schoolId={school.id}
            initial={{
              name: school.name,
              short_name: branding.short_name,
              ...colors,
              primary_foreground_color: branding.primary_foreground_color,
              logo_url: branding.logo_url,
              has_logo: branding.has_logo ?? false,
              show_powered_by: branding.show_powered_by,
            }}
          />
        </Card>
      ) : null}
    </div>
  );
}

function Stat({ label, value }: { label: string; value: ReactNode }) {
  return (
    <div>
      <dt className="text-muted-foreground">{label}</dt>
      <dd className="font-semibold">{value}</dd>
    </div>
  );
}
