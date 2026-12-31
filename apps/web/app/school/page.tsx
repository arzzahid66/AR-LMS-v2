import Link from "next/link";
import { SchoolLogo } from "@/components/branding/school-logo";
import { InquiryForm } from "@/components/website/forms";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { formatDate } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { getCurrentTenant } from "@/lib/tenant";
import { publicSchoolPage } from "@/lib/website/public-server";
import { formatPhone, telHref } from "@/lib/website/rules";

export const dynamic = "force-dynamic";

/**
 * Public school page (no login) on the school's own host/slug: its name,
 * logo and colours (root layout theme), the office's headline/about/
 * contact, the admissions window, and — while admissions are open — the
 * no-account inquiry form. Module/flag off reads as unavailable, never
 * another school's page.
 */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const q = await searchParams;
  const schoolParam = Array.isArray(q.school) ? q.school[0] : q.school;
  const result = await publicSchoolPage(schoolParam);
  const shell = await getCurrentTenant().catch(() => null);

  if (result.kind !== "ok") {
    return (
      <main className="mx-auto flex w-full max-w-xl flex-col gap-4 p-4 [overflow-wrap:anywhere]">
        <Card role="alert" data-testid="school-unavailable">
          <CardTitle>{t("website.public.unavailableTitle")}</CardTitle>
          <CardDescription>{t("website.public.unavailableBody")}</CardDescription>
        </Card>
      </main>
    );
  }
  const page = result.page;
  const hasContact = page.contact_phone || page.contact_email || page.contact_address;
  return (
    <main className="mx-auto flex w-full w-full flex-col gap-4 p-4 [overflow-wrap:anywhere]">
      <header className="flex items-center gap-3">
        <SchoolLogo
          name={page.short_name || page.school_name}
          logoUrl={page.logo_url ?? shell?.branding.logo_url}
          size={56}
          primaryColor={page.primary_color}
          gradientColor={page.gradient_color}
        />
        <div className="min-w-0">
          <h1 dir="auto" className="break-words text-xl font-bold leading-tight">
            {page.school_name}
          </h1>
          {page.headline ? (
            <p dir="auto" className="text-base font-medium text-primary">
              {page.headline}
            </p>
          ) : null}
        </div>
      </header>

      {page.about ? (
        <Card data-testid="school-about">
          <p dir="auto" className="whitespace-pre-line text-base leading-relaxed">
            {page.about}
          </p>
        </Card>
      ) : null}

      <Card data-testid="school-admissions">
        <CardTitle>
          {t(page.admissions_open ? "website.public.admissionsOpen" : "website.public.admissionsClosed")}
        </CardTitle>
        {page.admissions_opens_on && !page.admissions_open ? (
          <CardDescription>
            {t("website.public.opensOn", { date: formatDate(page.admissions_opens_on, locale) })}
          </CardDescription>
        ) : null}
        {page.admissions_closes_on && page.admissions_open ? (
          <CardDescription>
            {t("website.public.closesOn", { date: formatDate(page.admissions_closes_on, locale) })}
          </CardDescription>
        ) : null}
        {page.admissions_open ? (
          <div className="mt-4 flex flex-col gap-3">
            <div>
              <h2 className="text-base font-semibold">{t("website.public.formTitle")}</h2>
              <p className="text-sm text-muted-foreground">{t("website.public.formBody")}</p>
            </div>
            <InquiryForm school={schoolParam} />
          </div>
        ) : null}
      </Card>

      {hasContact ? (
        <Card data-testid="school-contact">
          <CardTitle>{t("website.public.contactTitle")}</CardTitle>
          <ul className="mt-2 flex flex-col gap-1 text-base">
            {page.contact_phone ? (
              <li>
                <a href={telHref(page.contact_phone)} dir="ltr" className="inline-flex min-h-11 items-center font-medium underline">
                  {formatPhone(page.contact_phone)}
                </a>
              </li>
            ) : null}
            {page.contact_email ? (
              <li>
                <a href={`mailto:${page.contact_email}`} dir="ltr" className="inline-flex min-h-11 items-center font-medium underline">
                  {page.contact_email}
                </a>
              </li>
            ) : null}
            {page.contact_address ? (
              <li dir="auto" className="py-2">
                {page.contact_address}
              </li>
            ) : null}
          </ul>
        </Card>
      ) : null}

      <p>
        <Link href="/login" prefetch={false} className="inline-flex min-h-11 items-center text-sm font-medium underline">
          {t("website.public.login")}
        </Link>
      </p>
    </main>
  );
}
