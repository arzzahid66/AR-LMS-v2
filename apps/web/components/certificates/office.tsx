import Link from "next/link";
import { CertificateActions, IssueForm, TemplateActiveForm, TemplateForm } from "@/components/certificates/forms";
import type { CertSchool } from "@/components/certificates/print";
import { PageHeader, Pill } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { requireUser } from "@/lib/auth/api";
import {
  CERT_KINDS,
  canManageCertificates,
  canViewCertificates,
  kindKey,
  type CertKind,
} from "@/lib/certificates/rules";
import { formatDate, formatDateTime } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { scall, signal } from "@/lib/school/api";
import { getCurrentTenant } from "@/lib/tenant";
import { cn } from "@/lib/utils";

const shell = "flex w-full flex-col gap-6 [overflow-wrap:anywhere]";
const get = () => ({ cache: "no-store" as const, signal: signal() });
const PAGE_SIZE = 50;

export type CertificatesQuery = { q?: string; kind?: string; status?: string; page?: string };

/**
 * Office certificates: templates, issuing, and the issued list with print /
 * revoke. Reads need certificates.view; writes follow certificates.manage
 * (template writes also need an all-branches assignment — the API says so
 * plainly) and the API re-checks branch scope for every one.
 */
export async function OfficeCertificatesPage({ query }: { query: CertificatesQuery }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const me = await requireUser("/admin/certificates");
  if (!canViewCertificates(me.permissions) && !canManageCertificates(me.permissions)) return <NoAccess />;
  const manage = canManageCertificates(me.permissions);
  const q = (query.q ?? "").trim().slice(0, 100);
  const kind = CERT_KINDS.find((k) => k === query.kind) as CertKind | undefined;
  const status = query.status === "issued" || query.status === "revoked" ? query.status : undefined;
  const page = Math.max(1, Number.parseInt(query.page ?? "1", 10) || 1);

  const [templates, issued, school] = await Promise.all([
    scall((c) =>
      c.GET("/api/v1/certificates/templates", { ...get(), params: { query: { include_inactive: true } } }),
    ),
    scall((c) =>
      c.GET("/api/v1/certificates/issued", {
        ...get(),
        params: { query: { kind, status, search: q || undefined, page, page_size: PAGE_SIZE } },
      }),
    ),
    getCurrentTenant(),
  ]);

  const header = <PageHeader title={t("cert.title")} description={t("cert.desc")} />;
  if (templates.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <LoadProblem result={templates} />
      </div>
    );
  }
  if (issued.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <LoadProblem result={issued} />
      </div>
    );
  }

  const certSchool: CertSchool = {
    name: school.tenant.name,
    shortName: school.branding.short_name,
    logoUrl: school.branding.logo_url,
    slug: school.tenant.slug,
  };
  const activeTemplates = templates.data.filter((template) => template.is_active);
  const totalPages = Math.max(1, Math.ceil(issued.data.total / PAGE_SIZE));
  const pageHref = (p: number) => {
    const params = new URLSearchParams();
    if (q) params.set("q", q);
    if (kind) params.set("kind", kind);
    if (status) params.set("status", status);
    if (p > 1) params.set("page", String(p));
    const suffix = params.toString();
    return `/admin/certificates${suffix ? `?${suffix}` : ""}`;
  };

  return (
    <div className={shell}>
      {header}
      {!manage ? (
        <p role="status" className="rounded-xl border border-s-4 border-s-primary bg-card p-4 text-sm shadow-sm">
          {t("cert.viewOnly")}
        </p>
      ) : null}

      {manage ? (
        <Card>
          <CardTitle>{t("cert.issue")}</CardTitle>
          <CardDescription>{t("cert.issueDesc")}</CardDescription>
          <div className="mt-4">
            {activeTemplates.length === 0 ? (
              <p role="status" className="text-sm text-muted-foreground">
                {t("cert.noTemplates")}
              </p>
            ) : (
              <IssueForm school={certSchool} templates={activeTemplates} />
            )}
          </div>
        </Card>
      ) : null}

      <Card>
        <CardTitle>{t("cert.templates")}</CardTitle>
        <CardDescription>{t("cert.templatesDesc")}</CardDescription>
        <div className="mt-4 flex flex-col gap-4">
          {templates.data.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("cert.noTemplates")}
            </p>
          ) : (
            templates.data.map((template) => (
              <details key={template.id} className="rounded-xl border bg-background p-4">
                <summary className="flex min-h-11 cursor-pointer flex-col items-start gap-2 text-sm font-semibold sm:flex-row sm:flex-wrap sm:items-center">
                  <span className="min-w-0 break-words sm:flex-1">{template.name}</span>
                  <span className="flex flex-wrap gap-2">
                    <Pill>{t(kindKey(template.kind))}</Pill>
                    <Pill>{template.orientation === "landscape" ? t("cert.landscape") : t("cert.portrait")}</Pill>
                    {!template.is_active ? <Pill tone="warn">{t("cert.templateOff")}</Pill> : null}
                  </span>
                </summary>
                <p className="mt-2 whitespace-pre-wrap text-sm text-muted-foreground">{template.body}</p>
                {manage ? (
                  <div className="mt-4 flex flex-col gap-4">
                    <TemplateForm template={template} />
                    <TemplateActiveForm template={template} />
                  </div>
                ) : null}
              </details>
            ))
          )}
          {manage ? (
            <details className="rounded-xl border bg-background p-4" open={templates.data.length === 0}>
              <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
                {t("cert.addTemplate")}
              </summary>
              <div className="mt-4">
                <TemplateForm />
              </div>
            </details>
          ) : null}
        </div>
      </Card>

      <Card>
        <CardTitle>{t("cert.issuedList")}</CardTitle>
        <form method="get" className="mt-4 grid gap-3 print:hidden sm:grid-cols-[1fr_auto_auto_auto]">
          <input
            type="search"
            name="q"
            dir="auto"
            defaultValue={q}
            placeholder={t("cert.search")}
            aria-label={t("cert.search")}
            className={fieldClass}
          />
          <select name="kind" defaultValue={kind ?? ""} aria-label={t("cert.kind")} className={fieldClass}>
            <option value="">{t("cert.allKinds")}</option>
            {CERT_KINDS.map((k) => (
              <option key={k} value={k}>
                {t(kindKey(k))}
              </option>
            ))}
          </select>
          <select name="status" defaultValue={status ?? ""} aria-label={t("cert.statusIssued")} className={fieldClass}>
            <option value="">{t("cert.allStatuses")}</option>
            <option value="issued">{t("cert.statusIssued")}</option>
            <option value="revoked">{t("cert.statusRevoked")}</option>
          </select>
          <button type="submit" className={cn(buttonVariants(), "min-h-11 px-6")}>
            {t("cert.searchBtn")}
          </button>
        </form>
        <div className="mt-4 flex flex-col gap-3">
          {issued.data.items.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {q || kind || status ? t("cert.noneMatch") : t("cert.none")}
            </p>
          ) : (
            issued.data.items.map((cert) => (
              <article key={cert.id} className="rounded-xl border bg-background p-4" data-testid="issued-certificate">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 break-words text-base font-semibold">{cert.student_name}</span>
                  <Pill>{t(kindKey(cert.kind))}</Pill>
                  <Pill tone={cert.status === "issued" ? "good" : "warn"}>
                    {cert.status === "issued" ? t("cert.statusIssued") : t("cert.statusRevoked")}
                  </Pill>
                </div>
                <p className="mt-1 text-sm text-muted-foreground">
                  {cert.title} · {cert.serial_no} · {t("cert.admissionNo")} {cert.admission_no}
                  {cert.class_label ? ` · ${cert.class_label}` : ""} · {cert.branch_name} ·{" "}
                  {formatDate(cert.issued_on, locale)}
                </p>
                {cert.status === "revoked" && cert.revoked_at ? (
                  <p className="mt-1 text-sm text-muted-foreground">
                    {t("cert.revokedOn", {
                      date: formatDateTime(cert.revoked_at, locale),
                      reason: cert.revoke_reason ?? "",
                    })}
                  </p>
                ) : null}
                <div className="mt-3">
                  <CertificateActions school={certSchool} cert={cert} canManage={manage} />
                </div>
              </article>
            ))
          )}
        </div>
        {totalPages > 1 ? (
          <nav className="mt-4 flex flex-wrap gap-2 print:hidden" aria-label={t("cert.issuedList")}>
            {page > 1 ? (
              <Link href={pageHref(page - 1)} className={cn(buttonVariants({ variant: "outline" }), "min-h-11")}>
                {page - 1}
              </Link>
            ) : null}
            <span className="inline-flex min-h-11 items-center px-2 text-sm font-semibold">
              {page} / {totalPages}
            </span>
            {page < totalPages ? (
              <Link href={pageHref(page + 1)} className={cn(buttonVariants({ variant: "outline" }), "min-h-11")}>
                {page + 1}
              </Link>
            ) : null}
          </nav>
        ) : null}
      </Card>
    </div>
  );
}
