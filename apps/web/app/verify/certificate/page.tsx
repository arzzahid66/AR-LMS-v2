import { SchoolLogo } from "@/components/branding/school-logo";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { kindKey } from "@/lib/certificates/rules";
import { verifyCertificate } from "@/lib/certificates/verify-server";
import { formatDate } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { one } from "@/lib/parent/views";
import { getCurrentTenant } from "@/lib/tenant";
import { cn } from "@/lib/utils";

export const dynamic = "force-dynamic";

/**
 * Public certificate verification (no login): the QR code on a printed
 * certificate lands here with ?code=… on the school's own host. The answer
 * shows only what is printed on the paper.
 */
export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const q = await searchParams;
  const code = (one(q.code) ?? "").trim().slice(0, 200);
  const schoolParam = one(q.school);
  const school = await getCurrentTenant().catch(() => null);
  const answer = code ? await verifyCertificate(code, schoolParam) : null;

  return (
    <main className="mx-auto flex w-full max-w-xl flex-col gap-4 p-4 [overflow-wrap:anywhere]">
      <div className="flex items-center gap-3">
        {school ? (
          <SchoolLogo
            name={school.branding.short_name || school.tenant.name}
            logoUrl={school.branding.logo_url}
            size={48}
          />
        ) : null}
        <div className="min-w-0">
          {school ? <p className="break-words text-lg font-bold leading-tight">{school.tenant.name}</p> : null}
          <h1 className="text-base font-semibold">{t("cert.verifyTitle")}</h1>
        </div>
      </div>
      <Card>
        <CardDescription>{t("cert.verifyDesc")}</CardDescription>
        <form method="get" className="mt-4 flex flex-col gap-3">
          {schoolParam ? <input type="hidden" name="school" value={schoolParam} /> : null}
          <label htmlFor="cert-verify-code" className="text-sm font-medium">
            {t("cert.verifyCode")}
          </label>
          <input
            id="cert-verify-code"
            name="code"
            dir="ltr"
            autoComplete="off"
            defaultValue={code}
            className={fieldClass}
          />
          <button type="submit" className={cn(buttonVariants(), "min-h-11 self-start px-6")}>
            {t("cert.verifyBtn")}
          </button>
        </form>
      </Card>
      {answer ? (
        answer.kind === "unavailable" ? (
          <Card role="alert">
            <CardDescription>{t("cert.verifyUnavailable")}</CardDescription>
          </Card>
        ) : answer.result.status === "not_found" ? (
          <Card role="alert" data-testid="verify-result">
            <CardTitle>{t("cert.verifyNotFound")}</CardTitle>
          </Card>
        ) : (
          <Card role="status" data-testid="verify-result">
            <CardTitle className={answer.result.valid ? "text-green-800" : "text-red-800"}>
              {answer.result.valid ? t("cert.verifyValid") : t("cert.verifyRevoked")}
            </CardTitle>
            <dl className="mt-3 grid grid-cols-[auto_1fr] gap-x-4 gap-y-1 text-sm">
              <dt className="text-muted-foreground">{t("cert.title")}</dt>
              <dd className="font-medium">
                {answer.result.title}
                {answer.result.kind ? ` · ${t(kindKey(answer.result.kind))}` : ""}
              </dd>
              <dt className="text-muted-foreground">{t("cert.student")}</dt>
              <dd className="font-medium">{answer.result.student_name}</dd>
              <dt className="text-muted-foreground">{t("cert.serial")}</dt>
              <dd className="font-medium">{answer.result.serial_no}</dd>
              <dt className="text-muted-foreground">{t("cert.date")}</dt>
              <dd className="font-medium">
                {answer.result.issued_on ? formatDate(answer.result.issued_on, locale) : ""}
              </dd>
            </dl>
          </Card>
        )
      ) : null}
    </main>
  );
}
