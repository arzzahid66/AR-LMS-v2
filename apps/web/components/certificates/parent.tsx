import { CertificateActions } from "@/components/certificates/forms";
import type { CertSchool } from "@/components/certificates/print";
import { ChildSwitch, childName, loadChild } from "@/components/parent/api-shared";
import { PageHeader, Pill } from "@/components/school/bits";
import { LoadProblem } from "@/components/school/server-bits";
import { Card, CardDescription } from "@/components/ui/card";
import { kindKey } from "@/lib/certificates/rules";
import { formatDate } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { getChildCertificates } from "@/lib/parent/data";
import { getCurrentTenant } from "@/lib/tenant";
import { PARENT_SHELL } from "@/lib/parent/shell";

const shell = PARENT_SHELL;

/** Parent certificates: issued certificates of the selected child, with print. */
export async function ParentCertificatesPage({ childId }: { childId: string | undefined }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const { stop, child, items } = await loadChild("/parent/certificates", childId);
  if (!child) return stop;
  const [result, school] = await Promise.all([getChildCertificates(child.id), getCurrentTenant()]);
  const header = (
    <PageHeader title={t("cert.title")} description={t("cert.parentDesc", { name: childName(child) })} />
  );
  if (result.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <ChildSwitch items={items} current={child.id} path="/parent/certificates" />
        <LoadProblem result={result} />
      </div>
    );
  }
  const certSchool: CertSchool = {
    name: school.tenant.name,
    shortName: school.branding.short_name,
    logoUrl: school.branding.logo_url,
    slug: school.tenant.slug,
  };
  return (
    <div className={shell}>
      {header}
      <ChildSwitch items={items} current={child.id} path="/parent/certificates" />
      {result.data.length === 0 ? (
        <Card>
          <CardDescription>{t("cert.parentNone")}</CardDescription>
        </Card>
      ) : (
        <ul className="flex flex-col gap-3">
          {result.data.map((cert) => (
            <li key={cert.id} className="rounded-xl border bg-card p-4 shadow-sm" data-testid="parent-certificate">
              <div className="flex flex-wrap items-center gap-2">
                <span className="min-w-0 flex-1 break-words text-base font-semibold">{cert.title}</span>
                <Pill>{t(kindKey(cert.kind))}</Pill>
              </div>
              <p className="mt-1 text-sm text-muted-foreground">
                {cert.student_name} · {cert.serial_no} · {formatDate(cert.issued_on, locale)}
              </p>
              <div className="mt-3">
                <CertificateActions school={certSchool} cert={cert} canManage={false} />
              </div>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
