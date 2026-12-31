"use client";

import { useT } from "@/components/locale-provider";
import { useMemo, useState, useTransition, type FormEvent } from "react";
import { FormAlert } from "@/components/auth/form-bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { Switch } from "@/components/ui/switch";
import { saveDomainSettings } from "@/lib/platform/actions";
import {
  DEPLOYMENT_STATUSES,
  SSL_STATUSES,
  baseDomainChanged,
  exampleSchoolHost,
  normalizeHostInput,
  wildcardHost,
  type DomainSettingsForm,
  type DomainSettingsView,
} from "@/lib/platform/domains";
import { domainSettingsSchema } from "@/lib/platform/schemas";
import { fieldErrors } from "@/lib/auth/schemas";

const toForm = (s: DomainSettingsView): DomainSettingsForm => ({
  base_domain: s.base_domain ?? "",
  subdomain_pattern: s.subdomain_pattern,
  custom_domains_enabled: s.custom_domains_enabled,
  hosting_provider: s.hosting_provider ?? "",
  web_host: s.web_host ?? "",
  api_host: s.api_host ?? "",
  admin_host: s.admin_host ?? "",
  deployment_status: s.deployment_status,
  ssl_status: s.ssl_status,
  deployment_notes: s.deployment_notes ?? "",
  ssl_notes: s.ssl_notes ?? "",
});

/**
 * Settings → Domains. API mode saves through the platform API; mock mode is
 * the prototype (local state only, PrototypeNote on the page). No secret
 * fields exist here by design — deployment secrets stay in hosting env.
 */
export function DomainSettings({ initial, mode }: { initial: DomainSettingsView; mode: "api" | "mock" }) {
  const t = useT();
  const schema = useMemo(() => domainSettingsSchema(t), [t]);
  const [saved, setSaved] = useState<DomainSettingsView>(initial);
  const [form, setForm] = useState<DomainSettingsForm>(() => toForm(initial));
  const [errors, setErrors] = useState<Record<string, string>>({});
  const [error, setError] = useState<string | undefined>();
  const [result, setResult] = useState<string | undefined>();
  const [confirming, setConfirming] = useState(false);
  const [pending, start] = useTransition();

  const set = <K extends keyof DomainSettingsForm>(key: K, value: DomainSettingsForm[K]) => {
    setForm((prev) => ({ ...prev, [key]: value }));
    setResult(undefined);
  };

  const example = exampleSchoolHost(form.subdomain_pattern, form.base_domain || saved.effective_base_domain || "");
  const wildcard = wildcardHost(form.subdomain_pattern, form.base_domain || saved.effective_base_domain || "");
  const baseChanged = baseDomainChanged(saved.base_domain, form.base_domain);

  const sourceText =
    saved.base_domain_source === "settings"
      ? t("domains.source.settings", { host: saved.effective_base_domain ?? "" })
      : saved.base_domain_source === "env"
        ? t("domains.source.env", { host: saved.effective_base_domain ?? "" })
        : t("domains.source.none");

  function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(undefined);
    setResult(undefined);
    const raw = {
      base_domain: form.base_domain,
      subdomain_pattern: form.subdomain_pattern,
      custom_domains_enabled: form.custom_domains_enabled ? "on" : undefined,
      hosting_provider: form.hosting_provider,
      web_host: form.web_host,
      api_host: form.api_host,
      admin_host: form.admin_host,
      deployment_status: form.deployment_status,
      ssl_status: form.ssl_status,
      deployment_notes: form.deployment_notes,
      ssl_notes: form.ssl_notes,
    };
    const parsed = schema.safeParse(raw);
    if (!parsed.success) {
      setErrors(fieldErrors(parsed.error));
      setConfirming(false);
      return;
    }
    setErrors({});
    // Changing (or clearing) the base domain backfills every school: confirm first.
    if (baseChanged && !confirming) {
      setConfirming(true);
      return;
    }
    setConfirming(false);
    start(async () => {
      if (mode === "mock") {
        const base = normalizeHostInput(form.base_domain) || null;
        const next: DomainSettingsView = {
          ...saved,
          ...form,
          base_domain: base,
          hosting_provider: form.hosting_provider.trim() || null,
          web_host: normalizeHostInput(form.web_host) || null,
          api_host: normalizeHostInput(form.api_host) || null,
          admin_host: normalizeHostInput(form.admin_host) || null,
          deployment_notes: form.deployment_notes.trim() || null,
          ssl_notes: form.ssl_notes.trim() || null,
          effective_base_domain: base ?? (saved.env_school_base_domain || null),
          base_domain_source: base ? "settings" : saved.env_school_base_domain ? "env" : "none",
          backfilled_domains: baseChanged && base ? 6 : 0,
        };
        setSaved(next);
        setForm(toForm(next));
        setResult(
          next.backfilled_domains > 0
            ? t("domains.savedBackfill", { count: String(next.backfilled_domains) })
            : t("domains.savedNoBackfill"),
        );
        return;
      }
      const fd = new FormData();
      for (const [key, value] of Object.entries(raw)) if (value !== undefined) fd.set(key, value);
      const state = await saveDomainSettings({}, fd);
      if (state.fields) setErrors(state.fields);
      if (state.error) setError(state.error);
      if (state.done && state.data?.settings_json) {
        const next = JSON.parse(state.data.settings_json) as DomainSettingsView;
        setSaved(next);
        setForm(toForm(next));
        const backfilled = Number(state.data.backfilled_domains ?? next.backfilled_domains ?? 0);
        setResult(backfilled > 0 ? t("domains.savedBackfill", { count: String(backfilled) }) : t("domains.savedNoBackfill"));
      }
    });
  }

  const textField = (
    name: "base_domain" | "subdomain_pattern" | "hosting_provider" | "web_host" | "api_host" | "admin_host",
    label: string,
    hint?: string,
  ) => (
    <FormField id={`domains-${name}`} label={label} hint={hint} error={errors[name]}>
      <input
        name={name}
        value={form[name]}
        onChange={(e) => set(name, e.target.value)}
        className={fieldClass}
        autoCapitalize="none"
        autoComplete="off"
        spellCheck={false}
        {...fieldAria(`domains-${name}`, errors[name])}
      />
    </FormField>
  );

  return (
    <form onSubmit={submit} noValidate className="flex flex-col gap-4" aria-busy={pending}>
      <FormAlert message={error} />
      {result ? (
        <p role="status" className="break-words rounded-md bg-green-100 px-3 py-2 text-sm text-green-900">
          {result}
        </p>
      ) : null}

      <Card>
        <CardTitle>{t("domains.baseTitle")}</CardTitle>
        <CardDescription>{t("domains.baseHint")}</CardDescription>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {textField("base_domain", t("domains.baseDomain"), t("domains.baseDomainHint"))}
          {textField("subdomain_pattern", t("domains.pattern"), t("domains.patternHint"))}
        </div>
        <dl className="mt-4 grid gap-3 text-sm md:grid-cols-2">
          <div className="rounded-lg bg-muted px-3 py-2">
            <dt className="text-muted-foreground">{t("domains.example")}</dt>
            <dd className="break-all font-semibold" dir="ltr">
              {example ?? t("domains.exampleNone")}
            </dd>
          </div>
          <div className="rounded-lg bg-muted px-3 py-2">
            <dt className="text-muted-foreground">{t("domains.wildcard")}</dt>
            <dd className="break-all font-semibold" dir="ltr">
              {wildcard ?? "—"}
            </dd>
          </div>
          <div className="rounded-lg bg-muted px-3 py-2 md:col-span-2">
            <dt className="text-muted-foreground">{t("domains.source")}</dt>
            <dd className="font-medium">{sourceText}</dd>
            <dd className="mt-1 break-all text-muted-foreground" dir="ltr">
              {t("domains.envBase", { host: saved.env_school_base_domain || t("domains.envNone") })}
            </dd>
            <dd className="break-all text-muted-foreground" dir="ltr">
              {t("domains.envPlatform", { host: saved.env_platform_host || t("domains.envNone") })}
            </dd>
          </div>
        </dl>
        <p className="mt-3 text-sm text-muted-foreground">{t("domains.envSync")}</p>
      </Card>

      <Card>
        <CardTitle>{t("domains.customTitle")}</CardTitle>
        <CardDescription>{t("domains.customHint")}</CardDescription>
        <div className="mt-3 flex min-h-11 items-center justify-between gap-3">
          <span className="font-medium">{t("domains.customEnabled")}</span>
          <Switch
            checked={form.custom_domains_enabled}
            onCheckedChange={(next) => set("custom_domains_enabled", next)}
            label={t("domains.customEnabled")}
            stateLabel={form.custom_domains_enabled ? t("domains.customOn") : t("domains.customOff")}
          />
        </div>
      </Card>

      <Card>
        <CardTitle>{t("domains.deployTitle")}</CardTitle>
        <CardDescription>{t("domains.deployHint")}</CardDescription>
        <div className="mt-4 grid gap-4 md:grid-cols-2">
          {textField("hosting_provider", t("domains.provider"), t("domains.providerHint"))}
          {textField("web_host", t("domains.webHost"), t("domains.hostHint"))}
          {textField("api_host", t("domains.apiHost"), t("domains.hostHint"))}
          {textField("admin_host", t("domains.adminHost"), t("domains.hostHint"))}
          <FormField id="domains-deployment_status" label={t("domains.deploymentStatus")} error={errors.deployment_status}>
            <select
              name="deployment_status"
              value={form.deployment_status}
              onChange={(e) => set("deployment_status", e.target.value as DomainSettingsForm["deployment_status"])}
              className={fieldClass}
              {...fieldAria("domains-deployment_status", errors.deployment_status)}
            >
              {DEPLOYMENT_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {t(`domains.status.${status}`)}
                </option>
              ))}
            </select>
          </FormField>
          <FormField id="domains-ssl_status" label={t("domains.sslStatus")} error={errors.ssl_status}>
            <select
              name="ssl_status"
              value={form.ssl_status}
              onChange={(e) => set("ssl_status", e.target.value as DomainSettingsForm["ssl_status"])}
              className={fieldClass}
              {...fieldAria("domains-ssl_status", errors.ssl_status)}
            >
              {SSL_STATUSES.map((status) => (
                <option key={status} value={status}>
                  {t(`domains.ssl.${status}`)}
                </option>
              ))}
            </select>
          </FormField>
          <FormField id="domains-deployment_notes" label={t("domains.deploymentNotes")} hint={t("domains.notesHint")} error={errors.deployment_notes}>
            <textarea
              name="deployment_notes"
              rows={3}
              maxLength={1000}
              value={form.deployment_notes}
              onChange={(e) => set("deployment_notes", e.target.value)}
              className={fieldClass}
              {...fieldAria("domains-deployment_notes", errors.deployment_notes)}
            />
          </FormField>
          <FormField id="domains-ssl_notes" label={t("domains.sslNotes")} hint={t("domains.notesHint")} error={errors.ssl_notes}>
            <textarea
              name="ssl_notes"
              rows={3}
              maxLength={1000}
              value={form.ssl_notes}
              onChange={(e) => set("ssl_notes", e.target.value)}
              className={fieldClass}
              {...fieldAria("domains-ssl_notes", errors.ssl_notes)}
            />
          </FormField>
        </div>
      </Card>

      <Card>
        <CardTitle>{t("domains.guidanceTitle")}</CardTitle>
        <ul className="mt-3 list-disc space-y-2 break-words ps-5 text-sm">
          {wildcard ? (
            <>
              <li>{t("domains.guidanceWildcard", { wildcard })}</li>
              <li>{t("domains.guidanceVercel", { wildcard })}</li>
            </>
          ) : (
            <li>{t("domains.guidanceNoBase")}</li>
          )}
          <li>{t("domains.guidanceCustom")}</li>
          <li>{t("domains.envSync")}</li>
        </ul>
      </Card>

      {confirming ? (
        <div role="alertdialog" aria-labelledby="domains-confirm-title" className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950">
          <p id="domains-confirm-title" className="font-semibold">
            {t("domains.confirmTitle")}
          </p>
          <p className="mt-1 break-words text-sm">
            {normalizeHostInput(form.base_domain)
              ? t("domains.confirmBase", { from: saved.base_domain ?? t("domains.envNone"), to: normalizeHostInput(form.base_domain) })
              : t("domains.confirmClear")}
          </p>
          <div className="mt-3 flex flex-wrap gap-2">
            <Button type="submit" disabled={pending} className="min-h-11">
              {t("domains.confirmSave")}
            </Button>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setConfirming(false)}>
              {t("domains.cancel")}
            </Button>
          </div>
        </div>
      ) : (
        <Button type="submit" disabled={pending} className="min-h-11 w-full md:w-auto md:self-start">
          {t("domains.save")}
        </Button>
      )}
    </form>
  );
}
