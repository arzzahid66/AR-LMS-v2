import Link from "next/link";
import { notFound } from "next/navigation";
import { WeekGrid } from "@/components/timetable/bits";
import { PrintButton } from "@/components/fee-desk/print-button";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { requireUser } from "@/lib/auth/api";
import { getServerT } from "@/lib/i18n-server";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { officeTimetableHref, uuidParam } from "@/lib/timetable/rules";
import { getCurrentTenant } from "@/lib/tenant";
import { SchoolLogo } from "@/components/branding/school-logo";

/**
 * Browser-print view of one section's week: A4 landscape, school colours
 * (theme tokens + exact colour printing, see `.timetable-sheet` in
 * globals.css). On screen it is the same sheet, scrollable at 360px.
 */
export async function TimetablePrintPage({ section: sectionParam }: { section?: string }) {
  const t = await getServerT();
  const me = await requireUser("/admin/timetable");
  if (!can(me.permissions, "timetable.view")) return <NoAccess />;
  const sectionId = uuidParam(sectionParam);
  if (!sectionId) notFound();
  const [week, school] = await Promise.all([
    scall((c) =>
      c.GET("/api/v1/timetable/section/{section_id}", {
        params: { path: { section_id: sectionId } },
        cache: "no-store",
        signal: signal(),
      }),
    ),
    getCurrentTenant(),
  ]);
  if (week.kind !== "ok") return <LoadProblem result={week} />;
  const entries = week.data.entries.map((e) => ({ ...e, person: e.staff_name }));
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 print:hidden">
        <PageHeader
          title={t("tt.print")}
          description={t("tt.printHint")}
          back={{ href: officeTimetableHref(sectionId), label: t("tt.back") }}
        />
        <div className="flex flex-wrap gap-2">
          <PrintButton label={t("tt.print")} />
          <Link href={officeTimetableHref(sectionId)} className={buttonVariants({ variant: "outline" })}>
            {t("tt.back")}
          </Link>
        </div>
      </div>

      <div className="overflow-x-auto print:overflow-visible">
        <article aria-label={t("tt.printTitle")} className="timetable-sheet flex min-w-[720px] flex-col gap-3 bg-card p-4 print:min-w-0 print:gap-2 print:p-0">
          <header className="flex items-center gap-3 border-b-2 border-primary pb-3 print:pb-2">
            <SchoolLogo name={school.branding.short_name} logoUrl={school.branding.logo_url} size={48} className="print:size-9" />
            <div className="min-w-0">
              <p className="truncate text-lg font-bold leading-tight print:text-base">{school.tenant.name}</p>
              <p className="text-sm font-medium text-muted-foreground">
                {t("tt.printTitle")} · {week.data.class_name} - {week.data.section_name}
              </p>
            </div>
          </header>
          <WeekGrid
            entries={entries}
            minRows={0}
            caption={`${t("tt.printTitle")}: ${week.data.class_name} - ${week.data.section_name}`}
          />
        </article>
      </div>
    </div>
  );
}
