"use client";

import { useLocale, useT } from "@/components/locale-provider";
import Link from "next/link";
import { useMemo, useRef, useState, useTransition, type FormEvent } from "react";
import { FormAlert } from "@/components/auth/form-bits";
import { CopyButton } from "@/components/platform/copy-button";
import { Button } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { formatDateTime } from "@/lib/format";
import {
  activateSchoolDomain,
  addCustomDomain,
  deactivateSchoolDomain,
  primarySchoolDomain,
  regenerateSchoolDomainToken,
  removeSchoolDomain,
  verifySchoolDomain,
} from "@/lib/platform/actions";
import {
  CONFIRM_ACTIONS,
  domainActions,
  domainStatusKey,
  normalizeHostInput,
  patchDomain,
  sortDomains,
  verifyFailureKey,
  type DomainActionKey,
  type DomainListView,
  type SchoolDomainView,
  type VerificationView,
} from "@/lib/platform/domains";
import { customDomainSchema } from "@/lib/platform/schemas";
import { fieldErrors } from "@/lib/auth/schemas";
import { cn } from "@/lib/utils";

const STATUS_CLASS: Record<SchoolDomainView["status"], string> = {
  pending: "bg-amber-100 text-amber-900",
  verified: "bg-blue-100 text-blue-900",
  active: "bg-green-100 text-green-900",
  disabled: "bg-neutral-200 text-neutral-800",
};

const ACTION_LABEL = {
  verify: "domains.verifyNow",
  activate: "domains.activate",
  deactivate: "domains.deactivate",
  primary: "domains.makePrimary",
  remove: "domains.remove",
  regenerate: "domains.regenerate",
} as const;

const CONFIRM_LABEL = {
  activate: "domains.confirm.activate",
  deactivate: "domains.confirm.deactivate",
  primary: "domains.confirm.primary",
  remove: "domains.confirm.remove",
  regenerate: "domains.confirm.regenerate",
} as const;

const API_ACTIONS = {
  verify: verifySchoolDomain,
  activate: activateSchoolDomain,
  deactivate: deactivateSchoolDomain,
  primary: primarySchoolDomain,
  remove: removeSchoolDomain,
  regenerate: regenerateSchoolDomainToken,
} as const;

/**
 * School detail → Domains card. API mode calls the platform API through
 * server actions and patches the local list from each result (no refresh, so
 * the one-time verification panel cannot be lost). Mock mode simulates the
 * same state machine locally for the prototype.
 */
export function SchoolDomains({
  schoolId,
  initial,
  mode,
}: {
  schoolId: string;
  initial: DomainListView;
  mode: "api" | "mock";
}) {
  const t = useT();
  const locale = useLocale() ?? "en";
  const schema = useMemo(() => customDomainSchema(t), [t]);
  const [items, setItems] = useState<SchoolDomainView[]>(() => sortDomains(initial.items));
  const [host, setHost] = useState("");
  const [hostError, setHostError] = useState<string | undefined>();
  const [error, setError] = useState<string | undefined>();
  const [result, setResult] = useState<string | undefined>();
  const [verification, setVerification] = useState<{ host: string; data: VerificationView } | null>(null);
  const [confirming, setConfirming] = useState<{ action: DomainActionKey; domain: SchoolDomainView } | null>(null);
  const [pending, start] = useTransition();

  const platformHost = initial.platform_subdomain_host ?? items.find((d) => d.kind === "platform_subdomain")?.host ?? null;

  const mockSeq = useRef(0);
  function mockVerification(forHost: string): VerificationView {
    mockSeq.current += 1;
    const token = `mock-token-${mockSeq.current}`;
    const apex = forHost.split(".").length <= 2;
    return {
      token,
      txt_name: `_fss-verify.${forHost}`,
      txt_value: `fss-verify=${token}`,
      expires_at: "2027-01-04T09:00:00+05:00",
      records: [
        { type: "TXT", name: `_fss-verify.${forHost}`, value: `fss-verify=${token}`, purpose: "ownership" },
        apex
          ? { type: "ALIAS", name: "@", value: "ar-lms-web.vercel.app", purpose: "routing" }
          : { type: "CNAME", name: forHost, value: "ar-lms-web.vercel.app", purpose: "routing" },
      ],
      notes: [],
    };
  }

  function applyMock(action: DomainActionKey, domain: SchoolDomainView) {
    const now = "2026-12-28T09:00:00+05:00";
    if (action === "remove") {
      setItems((prev) => patchDomain(prev, null, domain.id));
      setResult(t("domains.done.remove", { host: domain.host }));
      return;
    }
    if (action === "regenerate") {
      const data = mockVerification(domain.host);
      setItems((prev) =>
        patchDomain(prev, { ...domain, status: "pending", verified_at: null, verification_expires_at: data.expires_at }),
      );
      setVerification({ host: domain.host, data });
      setResult(t("domains.done.regenerate", { host: domain.host }));
      return;
    }
    if (action === "verify") {
      setItems((prev) => patchDomain(prev, { ...domain, status: "verified", verified_at: now, last_checked_at: now, verification_error: null }));
      setResult(t("domains.verifyOk", { host: domain.host }));
      return;
    }
    if (action === "primary") {
      setItems((prev) => sortDomains(prev.map((d) => ({ ...d, is_primary: d.id === domain.id }))));
      setResult(t("domains.done.primary", { host: domain.host }));
      return;
    }
    const next: SchoolDomainView =
      action === "activate"
        ? { ...domain, status: "active", activated_at: now }
        : { ...domain, status: "disabled", is_primary: false };
    setItems((prev) => {
      let patched = patchDomain(prev, next);
      if (action === "deactivate" && domain.is_primary) {
        const promote = patched.find((d) => d.status === "active");
        if (promote) patched = sortDomains(patched.map((d) => ({ ...d, is_primary: d.id === promote.id })));
      }
      return patched;
    });
    setResult(t(action === "activate" ? "domains.done.activate" : "domains.done.deactivate", { host: domain.host }));
  }

  function runAction(action: DomainActionKey, domain: SchoolDomainView) {
    setError(undefined);
    setResult(undefined);
    setConfirming(null);
    if (mode === "mock") {
      applyMock(action, domain);
      return;
    }
    start(async () => {
      const fd = new FormData();
      fd.set("school_id", schoolId);
      fd.set("domain_id", domain.id);
      const state = await API_ACTIONS[action]({}, fd);
      if (state.error) {
        setError(state.error);
        return;
      }
      if (!state.done || !state.data) return;
      if (action === "remove") {
        setItems((prev) => patchDomain(prev, null, domain.id));
        setResult(t("domains.done.remove", { host: domain.host }));
        return;
      }
      if (state.data.domain_json) {
        const next = JSON.parse(state.data.domain_json) as SchoolDomainView;
        setItems((prev) => {
          // Making one primary demotes the old primary in the same step.
          const base = action === "primary" ? prev.map((d) => ({ ...d, is_primary: false })) : prev;
          return patchDomain(base, next);
        });
      }
      if (action === "verify") {
        setResult(
          state.data.verified === "true"
            ? t("domains.verifyOk", { host: domain.host })
            : t(verifyFailureKey(state.data.verify_error), { host: domain.host }),
        );
      } else if (action === "regenerate" && state.data.verification_json) {
        setVerification({ host: domain.host, data: JSON.parse(state.data.verification_json) as VerificationView });
        setResult(t("domains.done.regenerate", { host: domain.host }));
      } else if (action === "activate" || action === "deactivate" || action === "primary") {
        setResult(t(`domains.done.${action}`, { host: domain.host }));
      }
    });
  }

  function onAction(action: DomainActionKey, domain: SchoolDomainView) {
    if (CONFIRM_ACTIONS.has(action)) {
      setConfirming({ action, domain });
      setResult(undefined);
      setError(undefined);
      return;
    }
    runAction(action, domain);
  }

  function submitAdd(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(undefined);
    setResult(undefined);
    const parsed = schema.safeParse({ host });
    if (!parsed.success) {
      setHostError(fieldErrors(parsed.error).host);
      return;
    }
    setHostError(undefined);
    const clean = normalizeHostInput(parsed.data.host);
    if (mode === "mock") {
      if (items.some((d) => d.host === clean)) {
        setError(t("domains.err.hostUsed"));
        return;
      }
      const data = mockVerification(clean);
      const domain: SchoolDomainView = {
        id: `mock-${clean}`,
        host: clean,
        kind: "custom",
        status: "pending",
        is_primary: false,
        verified_at: null,
        activated_at: null,
        verification_expires_at: data.expires_at,
        last_checked_at: null,
        verification_error: null,
        url: `https://${clean}`,
      };
      setItems((prev) => patchDomain(prev, domain));
      setVerification({ host: clean, data });
      setHost("");
      setResult(t("domains.done.add", { host: clean }));
      return;
    }
    start(async () => {
      const fd = new FormData();
      fd.set("school_id", schoolId);
      fd.set("host", clean);
      const state = await addCustomDomain({}, fd);
      if (state.fields?.host) setHostError(state.fields.host);
      if (state.error) setError(state.error);
      if (state.done && state.data?.domain_json && state.data.verification_json) {
        const domain = JSON.parse(state.data.domain_json) as SchoolDomainView;
        setItems((prev) => patchDomain(prev, domain));
        setVerification({ host: domain.host, data: JSON.parse(state.data.verification_json) as VerificationView });
        setHost("");
        setResult(t("domains.done.add", { host: domain.host }));
      }
    });
  }

  return (
    <Card>
      <CardTitle>{t("domains.schoolTitle")}</CardTitle>
      <CardDescription>{t("domains.schoolHint")}</CardDescription>

      <div className="mt-3 rounded-lg bg-muted px-3 py-2 text-sm">
        <p className="text-muted-foreground">{t("domains.platformSubdomain")}</p>
        {platformHost ? (
          <p className="break-all font-semibold" dir="ltr">
            {platformHost}
          </p>
        ) : (
          <p className="font-medium">{t("domains.platformSubdomainNone")}</p>
        )}
        {!initial.base_domain_configured && platformHost ? <p className="mt-1 text-muted-foreground">{t("domains.baseNotConfigured")}</p> : null}
      </div>

      <div className="mt-3 flex flex-col gap-3" aria-busy={pending}>
        <FormAlert message={error} />
        {result ? (
          <p role="status" className="break-words rounded-md bg-green-100 px-3 py-2 text-sm text-green-900">
            {result}
          </p>
        ) : null}

        {verification ? (
          <section aria-label={t("domains.verifyTitle")} className="rounded-xl border border-amber-300 bg-amber-50 p-4 text-amber-950">
            <h3 className="font-semibold">{t("domains.verifyTitle")}</h3>
            <p className="mt-1 text-sm">{t("domains.verifyOnce")}</p>
            <p className="mt-2 text-sm">
              {t("domains.expiresAt", { time: formatDateTime(verification.data.expires_at, locale) })}
            </p>
            <div className="mt-3 flex flex-col gap-3">
              {verification.data.records.map((record) => (
                <div key={`${record.type}-${record.name}`} className="rounded-lg bg-white/70 p-3 text-sm">
                  <p className="font-semibold">
                    {record.type} · <span dir="ltr" className="break-all">{record.name}</span>
                  </p>
                  <p className="mt-1 text-muted-foreground">{record.type === "TXT" ? t("domains.txtPurpose") : t("domains.routePurpose")}</p>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <code dir="ltr" className="min-w-0 flex-1 break-all rounded bg-muted px-2 py-2 text-xs">
                      {record.name}
                    </code>
                    <CopyButton value={record.name} label={t("domains.copyRecord", { type: record.type, name: record.name })} />
                  </div>
                  <div className="mt-2 flex flex-wrap items-center gap-2">
                    <code dir="ltr" className="min-w-0 flex-1 break-all rounded bg-muted px-2 py-2 text-xs">
                      {record.value}
                    </code>
                    <CopyButton value={record.value} label={t("domains.copyValue", { name: record.name })} />
                  </div>
                </div>
              ))}
              <div className="rounded-lg bg-white/70 p-3 text-sm">
                <p className="font-semibold">{t("domains.token")}</p>
                <div className="mt-2 flex flex-wrap items-center gap-2">
                  <code dir="ltr" className="min-w-0 flex-1 break-all rounded bg-muted px-2 py-2 text-xs" data-testid="domain-token">
                    {verification.data.token}
                  </code>
                  <CopyButton value={verification.data.token} label={t("domains.token")} />
                </div>
              </div>
            </div>
            <Button type="button" variant="outline" className="mt-3 min-h-11 w-full md:w-auto" onClick={() => setVerification(null)}>
              {t("domains.dismiss")}
            </Button>
          </section>
        ) : null}

        <ul className="divide-y">
          {items.map((domain) => (
            <li key={domain.id} className="py-3">
              <div className="flex flex-wrap items-center gap-2">
                <span dir="ltr" className="min-w-0 break-all font-semibold">
                  {domain.host}
                </span>
                <span className={cn("rounded-full px-2 py-1 text-xs font-semibold", STATUS_CLASS[domain.status])}>
                  {t(domainStatusKey(domain.status))}
                </span>
                {domain.is_primary ? (
                  <span className="rounded-full bg-primary px-2 py-1 text-xs font-semibold text-primary-foreground">{t("domains.primary")}</span>
                ) : null}
                <span className="text-xs text-muted-foreground">{t(`domains.kind.${domain.kind}`)}</span>
              </div>
              <div className="mt-1 flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                {domain.is_primary ? <span>{t("domains.primaryHint")}</span> : null}
                {domain.verified_at ? <span>{t("domains.verifiedAt", { time: formatDateTime(domain.verified_at, locale) })}</span> : null}
                {domain.activated_at ? <span>{t("domains.activatedAt", { time: formatDateTime(domain.activated_at, locale) })}</span> : null}
                {domain.last_checked_at ? <span>{t("domains.lastChecked", { time: formatDateTime(domain.last_checked_at, locale) })}</span> : null}
                {domain.status === "pending" && domain.verification_expires_at ? (
                  <span>{t("domains.expiresAt", { time: formatDateTime(domain.verification_expires_at, locale) })}</span>
                ) : null}
                {domain.verification_error && domain.status === "pending" ? (
                  <span>{t(verifyFailureKey(domain.verification_error), { host: domain.host })}</span>
                ) : null}
              </div>
              <div className="mt-2 flex flex-wrap gap-2">
                {domainActions(domain).map((action) => (
                  <Button
                    key={action}
                    type="button"
                    variant={action === "verify" || action === "activate" ? "default" : "outline"}
                    className="min-h-11"
                    disabled={pending}
                    onClick={() => onAction(action, domain)}
                  >
                    {t(ACTION_LABEL[action])}
                  </Button>
                ))}
              </div>
              {confirming?.domain.id === domain.id ? (
                <div role="alertdialog" aria-label={t(ACTION_LABEL[confirming.action])} className="mt-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-amber-950">
                  <p className="break-words text-sm">{t(CONFIRM_LABEL[confirming.action as keyof typeof CONFIRM_LABEL], { host: domain.host })}</p>
                  <div className="mt-3 flex flex-wrap gap-2">
                    <Button type="button" className="min-h-11" disabled={pending} onClick={() => runAction(confirming.action, domain)}>
                      {t("domains.confirmYes")}
                    </Button>
                    <Button type="button" variant="outline" className="min-h-11" onClick={() => setConfirming(null)}>
                      {t("domains.cancel")}
                    </Button>
                  </div>
                </div>
              ) : null}
            </li>
          ))}
        </ul>

        <div className="rounded-lg border p-3">
          <h3 className="font-semibold">{t("domains.addTitle")}</h3>
          {initial.custom_domains_enabled ? (
            <form onSubmit={submitAdd} noValidate className="mt-2 flex flex-col gap-3">
              <p className="text-sm text-muted-foreground">{t("domains.addHint")}</p>
              <FormField id="domains-add-host" label={t("domains.addHost")} error={hostError}>
                <input
                  name="host"
                  value={host}
                  onChange={(e) => setHost(e.target.value)}
                  placeholder="portal.fatimaschool.com"
                  className={fieldClass}
                  autoCapitalize="none"
                  autoComplete="off"
                  spellCheck={false}
                  {...fieldAria("domains-add-host", hostError)}
                />
              </FormField>
              <Button type="submit" className="min-h-11 w-full md:w-auto md:self-start" disabled={pending}>
                {t("domains.add")}
              </Button>
            </form>
          ) : (
            <div className="mt-2 flex flex-col items-start gap-2 text-sm">
              <p className="text-muted-foreground">{t("domains.customOffNote")}</p>
              <Link href="/platform/settings/domains" className="inline-flex min-h-11 items-center font-medium underline underline-offset-4">
                {t("domains.openSettings")}
              </Link>
            </div>
          )}
        </div>

        <p className="text-xs text-muted-foreground">
          {t("domains.auditHint")}{" "}
          <Link href={`/platform/audit?school=${schoolId}`} className="inline-flex min-h-11 items-center underline underline-offset-4">
            {t("domains.viewAudit")}
          </Link>
        </p>
      </div>
    </Card>
  );
}
