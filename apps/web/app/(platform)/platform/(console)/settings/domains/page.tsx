import { DomainSettings } from "@/components/platform/domain-settings";
import { PrototypeNote } from "@/components/platform/prototype-note";
import { PlatformUnavailable } from "@/components/platform/unavailable";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import type { DomainSettingsView } from "@/lib/platform/domains";
import { load } from "@/lib/platform/api";
import { isApiMode } from "@/lib/tenant";
import { mockDomainSettings } from "@/mocks/platform";

// Settings → Domains: platform base domain + subdomain pattern, custom-domain
// switch, and display-only deployment/hosting fields. No secrets on this page.
export default async function DomainSettingsPage() {
  const t = await getServerT();
  const locale = await getServerLocale();
  const header = (
    <div>
      <h1 className="text-xl font-semibold">{t("domains.title")}</h1>
      <p className="mt-1 text-sm text-muted-foreground">{t("domains.hint")}</p>
    </div>
  );
  if (!isApiMode()) {
    return (
      <div className="flex flex-col gap-4">
        {header}
        <PrototypeNote locale={locale} />
        <DomainSettings initial={mockDomainSettings} mode="mock" />
      </div>
    );
  }
  const settings = await load((c) => c.GET("/platform/v1/settings/domains", { cache: "no-store" }));
  if (!settings) {
    return (
      <div className="flex flex-col gap-4">
        {header}
        <PlatformUnavailable />
      </div>
    );
  }
  const initial: DomainSettingsView = {
    base_domain: settings.base_domain ?? null,
    subdomain_pattern: settings.subdomain_pattern,
    custom_domains_enabled: settings.custom_domains_enabled,
    hosting_provider: settings.hosting_provider ?? null,
    web_host: settings.web_host ?? null,
    api_host: settings.api_host ?? null,
    admin_host: settings.admin_host ?? null,
    deployment_status: settings.deployment_status,
    ssl_status: settings.ssl_status,
    deployment_notes: settings.deployment_notes ?? null,
    ssl_notes: settings.ssl_notes ?? null,
    env_school_base_domain: settings.env_school_base_domain,
    env_platform_host: settings.env_platform_host,
    effective_base_domain: settings.effective_base_domain,
    base_domain_source: settings.base_domain_source,
    example_school_host: settings.example_school_host,
    wildcard_host: settings.wildcard_host,
    guidance: settings.guidance,
    backfilled_domains: settings.backfilled_domains,
    updated_at: settings.updated_at ?? null,
  };
  return (
    <div className="flex flex-col gap-4">
      {header}
      <DomainSettings initial={initial} mode="api" />
    </div>
  );
}
