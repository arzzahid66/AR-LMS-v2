import Link from "next/link";
import { PageHeader } from "@/components/school/bits";
import { NoAccess } from "@/components/school/server-bits";
import { NewStudentForm } from "@/components/students/forms";
import { RegistrationWizard } from "@/components/students/registration-wizard";
import { PlanNotice } from "@/components/students/plan-notice";
import { buttonVariants } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { settingsUser } from "@/lib/school/access";
import { UUID_RE, scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { registrationWizardEnabled } from "@/lib/students/flags";
import { loadPlanUsage } from "@/lib/students/plan-usage";
import { getCurrentTenant } from "@/lib/tenant";

export async function ApiNewStudentPage({ params }: { params: { family?: string; fno?: string; fq?: string } }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const me = await settingsUser("/admin/students/new");
  if (!can(me.permissions, "students.manage")) return <NoAccess />;
  const familyId = params.family && UUID_RE.test(params.family) ? params.family : null;
  const fq = (params.fq ?? "").trim().slice(0, 100);
  const [classes, families, chosen, usage] = await Promise.all([
    can(me.permissions, "academics.view") ? scall((c) => c.GET("/api/v1/students/classes", { cache: "no-store", signal: signal() })) : null,
    !familyId && fq ? scall((c) => c.GET("/api/v1/students/families", { params: { query: { q: fq } }, cache: "no-store", signal: signal() })) : null,
    // The family number comes from the API by id; `fno` from the URL is only a search hint, never shown.
    familyId && params.fno
      ? scall((c) => c.GET("/api/v1/students/families", { params: { query: { q: params.fno!.slice(0, 40) } }, cache: "no-store", signal: signal() }))
      : null,
    loadPlanUsage(),
  ]);
  // Flag on (and module students on): 4-step wizard. Flag off: today's single long form, unchanged.
  const wizard = registrationWizardEnabled(await getCurrentTenant());
  const family = chosen?.kind === "ok" ? chosen.data.find((f) => f.id === familyId) : undefined;
  const chosenNo = family?.family_no ?? "";
  const sections = classes?.kind === "ok" ? classes.data.flatMap((c) => c.sections.map((s) => ({ id: s.id, name: `${c.name} - ${s.name}` }))) : [];

  const note = familyId ? (
    <div className="flex flex-wrap items-center justify-between gap-2">
      <p className="text-sm">{t("acd.new.familyUsing", { no: chosenNo })}</p>
      <Link href="/admin/students/new" className="inline-flex min-h-11 items-center text-sm font-medium underline">
        {t("acd.new.familyChange")}
      </Link>
    </div>
  ) : (
    <div className="flex flex-col gap-3">
      <form role="search" className="flex flex-col gap-2" aria-label={t("acd.new.familyFind")}>
        <label htmlFor="fam-q" className="text-sm font-medium">
          {t("acd.new.familyFind")}
        </label>
        <div className="flex gap-2">
          <input id="fam-q" name="fq" type="search" defaultValue={fq} placeholder={t("acd.new.familySearch")} className={fieldClass} />
          <button type="submit" className={buttonVariants({ variant: "outline" })}>
            {t("acd.new.familyBtn")}
          </button>
        </div>
      </form>
      {families ? (
        families.kind === "ok" && families.data.length > 0 ? (
          <ul className="flex flex-col gap-2">
            {families.data.map((f) => (
              <li key={f.id} className="flex flex-wrap items-center justify-between gap-2 rounded-lg border p-3 text-sm">
                <span className="min-w-0 break-words">
                  <span className="font-semibold">{f.family_no}</span>
                  {f.primary_phone ? ` · ${f.primary_phone}` : ""}
                  {f.address ? <span className="block text-xs text-muted-foreground">{f.address}</span> : null}
                </span>
                <Link href={`/admin/students/new?family=${f.id}&fno=${encodeURIComponent(f.family_no)}`} className={buttonVariants({ variant: "outline" })}>
                  {t("acd.new.familyUse")}
                </Link>
              </li>
            ))}
          </ul>
        ) : (
          <p className="text-sm">{t("acd.new.familyNone")}</p>
        )
      ) : null}
    </div>
  );

  return (
    <>
      <PageHeader title={t("acd.new.title")} description={wizard ? t("acd.new.wizardDesc") : t("acd.new.desc")} back={{ href: "/admin/students", label: t("acd.students.back") }} />
      {usage?.reached ? (
        <div className="mb-4 max-w-2xl">
          <PlanNotice usage={usage} locale={locale} />
        </div>
      ) : null}
      {wizard ? (
        // Sibling box collapsed by default so it does not sit above every wizard step;
        // it opens itself once a search ran or a family is chosen. (It holds its own
        // search form, so it cannot live inside the wizard's form.)
        <details open={Boolean(fq || familyId)} className="mb-4 max-w-2xl rounded-xl border bg-card px-4 py-2">
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-medium">
            {familyId ? t("acd.new.familyUsing", { no: chosenNo }) : t("acd.new.familyFind")}
          </summary>
          <div className="pb-3">{note}</div>
        </details>
      ) : (
        <Card className="mb-4 max-w-2xl">{note}</Card>
      )}
      {family?.has_parent_login ? (
        <p role="note" className="mb-4 max-w-2xl rounded-lg bg-warning p-3 text-sm font-medium text-warning-foreground">
          {t("pl.admission")}
        </p>
      ) : null}
      {wizard ? (
        <RegistrationWizard sections={sections} family={familyId ? { id: familyId } : undefined} familyNo={chosenNo} familyNote={<p className="text-sm text-muted-foreground">{familyId ? t("acd.new.guardiansOptional") : t("acd.new.familyNew")}</p>} />
      ) : (
        <NewStudentForm sections={sections} family={familyId ? { id: familyId } : undefined} familyNote={<p className="text-sm text-muted-foreground">{familyId ? t("acd.new.guardiansOptional") : t("acd.new.familyNew")}</p>} />
      )}
    </>
  );
}
