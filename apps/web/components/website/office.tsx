import Link from "next/link";
import { StaffWebsiteAlertsHint } from "@/components/staff/api-alerts";
import { InquiryUpdateForm, WebsiteSettingsForm } from "@/components/website/forms";
import { PageHeader, Pill } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/api";
import { formatDate } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { isMaskedContact } from "@/lib/masked-contact";
import { admissionInbox, websiteSettings } from "@/lib/website/data";
import {
  INQUIRY_STATUSES,
  STATUS_KEYS,
  canManageWebsite,
  canViewWebsite,
  formatPhone,
  telHref,
  type InquiryStatus,
} from "@/lib/website/rules";
import { cn } from "@/lib/utils";

const shell = "flex w-full flex-col gap-4 [overflow-wrap:anywhere]";

/**
 * Office school-website screen: public page settings + admission inbox.
 * Parent phone numbers live here, so website.view/manage only (office);
 * converting an inquiry records the outcome, admission itself stays in
 * Students. Status filter is a plain link row (works at 360px).
 */
export async function WebsiteOfficePage({ status }: { status: InquiryStatus | "all" }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const me = await requireUser("/admin/website");
  const header = (
    <PageHeader
      title={t("website.title")}
      description={t("website.desc")}
    />
  );
  if (!canViewWebsite(me.permissions) && !canManageWebsite(me.permissions))
    return (
      <div className={shell}>
        {header}
        <NoAccess />
      </div>
    );
  const [settingsResult, inboxResult] = await Promise.all([websiteSettings(), admissionInbox(status)]);
  if (settingsResult.kind !== "ok")
    return (
      <div className={shell}>
        {header}
        <LoadProblem result={settingsResult} />
      </div>
    );
  if (inboxResult.kind !== "ok")
    return (
      <div className={shell}>
        {header}
        <LoadProblem result={inboxResult} />
      </div>
    );
  const settings = settingsResult.data;
  const inbox = inboxResult.data;
  const manage = canManageWebsite(me.permissions);
  const filters: (InquiryStatus | "all")[] = ["all", ...INQUIRY_STATUSES];
  return (
    <div className={shell}>
      {header}
      <p>
        <Link
          href="/school"
          prefetch={false}
          className="inline-flex min-h-11 items-center rounded-full bg-muted px-4 text-sm font-medium text-foreground"
        >
          {t("website.publicLink")}
        </Link>
      </p>
      <Card data-testid="website-settings">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>{t("website.settings.title")}</CardTitle>
          <Pill tone={settings.admissions_open_now ? "good" : "muted"}>
            {t(settings.admissions_open_now ? "website.openNow" : "website.closedNow")}
          </Pill>
        </div>
        <CardDescription>{t("website.settings.body")}</CardDescription>
        <div className="mt-4">
          <WebsiteSettingsForm settings={settings} canManage={manage} />
        </div>
      </Card>
      <Card data-testid="website-inbox">
        <CardTitle>{t("website.inbox.title")}</CardTitle>
        <CardDescription>{t("website.inbox.body")}</CardDescription>
        <div className="mt-2">
          <StaffWebsiteAlertsHint />
        </div>
        <nav aria-label={t("website.inbox.title")} className="mt-3 flex flex-wrap gap-1">
          {filters.map((f) => (
            <Link
              key={f}
              href={f === "all" ? "/admin/website" : `/admin/website?status=${f}`}
              prefetch={false}
              aria-current={status === f ? "page" : undefined}
              className={cn(
                "inline-flex min-h-11 items-center rounded-full px-3 text-sm font-medium",
                status === f ? "bg-primary text-primary-foreground" : "bg-muted text-foreground",
              )}
              data-testid={`inbox-filter-${f}`}
            >
              {f === "all" ? t("website.filter.all") : t(STATUS_KEYS[f])}
              {f !== "all" ? ` (${inbox.counts[f] ?? 0})` : ""}
            </Link>
          ))}
        </nav>
        {inbox.items.length === 0 ? (
          <p className="mt-4 text-sm text-muted-foreground">{t("website.inbox.empty")}</p>
        ) : (
          <ul className="mt-4 flex flex-col gap-3">
            {inbox.items.map((inquiry) => (
              <li key={inquiry.id} className="rounded-xl border p-3" data-testid="inquiry-item">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p dir="auto" className="font-semibold">
                    {inquiry.parent_name}
                  </p>
                  <Pill
                    tone={inquiry.status === "new" ? "warn" : inquiry.status === "converted" ? "good" : "muted"}
                    data-testid="inquiry-status-pill"
                  >
                    {t(STATUS_KEYS[inquiry.status])}
                  </Pill>
                </div>
                <p className="mt-1 text-sm text-muted-foreground">
                  {t("website.childClass", { value: inquiry.child_class })} ·{" "}
                  {t("website.receivedOn", { date: formatDate(inquiry.created_at.slice(0, 10), locale) })}
                </p>
                {inquiry.message ? (
                  <p dir="auto" className="mt-2 text-sm leading-relaxed">
                    {inquiry.message}
                  </p>
                ) : null}
                {isMaskedContact(inquiry.phone) ? (
                  // View-only: the API masked the number, so plain text only —
                  // never a tel: link or copy target for a partial number.
                  <p className="mt-2 flex flex-col gap-1">
                    <span dir="ltr" className="text-sm font-medium" data-testid="inquiry-phone-masked">
                      {formatPhone(inquiry.phone)}
                    </span>
                    <span className="text-sm text-muted-foreground" data-testid="inquiry-masked-note">
                      {t("website.maskedNote")}
                    </span>
                  </p>
                ) : (
                  <p className="mt-2">
                    <a
                      href={telHref(inquiry.phone)}
                      dir="ltr"
                      className="inline-flex min-h-11 items-center text-sm font-medium underline"
                      data-testid="inquiry-call"
                    >
                      {t("website.call", { phone: formatPhone(inquiry.phone) })}
                    </a>
                  </p>
                )}
                <InquiryUpdateForm inquiry={inquiry} canManage={manage} />
              </li>
            ))}
          </ul>
        )}
      </Card>
    </div>
  );
}
