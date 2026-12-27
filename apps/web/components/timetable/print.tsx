import Link from "next/link";
import { notFound } from "next/navigation";
import { WeekGrid } from "@/components/timetable/bits";
import { PrintButton } from "@/components/fee-desk/print-button";
import { LoadProblem, NoAccess, PageHeader } from "@/components/school/bits";
import { buttonVariants } from "@/components/ui/button";
import { requireUser } from "@/lib/auth/api";
import { getT } from "@/lib/i18n";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { officeTimetableHref, uuidParam } from "@/lib/timetable/rules";
import { getCurrentTenant } from "@/lib/tenant";

/**
 * Browser-print view of one section's week: A4 landscape, school colours
 * (theme tokens + exact colour printing, see `.timetable-sheet` in
 * globals.css). On screen it is the same sheet, scrollable at 360px.
 */
export async function TimetablePrintPage({ section: sectionParam }: { section?: string }) {
  const t = getT();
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
            {school.branding.logo_url ? (
              // eslint-disable-next-line @next/next/no-img-element -- small school logo from branding
              <img src={school.branding.logo_url} alt="" width={48} height={48} className="size-12 shrink-0 rounded-md print:size-9" />
            ) : null}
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
