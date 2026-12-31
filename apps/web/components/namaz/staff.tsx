import { TeacherSummarySwitch } from "@/components/namaz/forms";
import { PageHeader, Pill } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/api";
import { formatDate } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { namazClassSummary, namazSettings } from "@/lib/namaz/data";
import {
  canManageNamaz,
  canViewNamaz,
  type NamazClassSummary,
} from "@/lib/namaz/rules";

const shell = "flex w-full flex-col gap-4 [overflow-wrap:anywhere]";

/** Aggregate cards only: section totals, never a per-student row or ranking.
 * A section with too few families taking part arrives suppressed (null
 * numbers) and shows one plain line instead of any total. */
async function AggregateCards({ summary }: { summary: NamazClassSummary }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  if (summary.sections.length === 0)
    return (
      <Card>
        <CardDescription>{t("namaz.teacherNone")}</CardDescription>
      </Card>
    );
  return (
    <>
      <p className="text-sm text-muted-foreground">
        {t("namaz.range", { start: formatDate(summary.week_start, locale), end: formatDate(summary.week_end, locale) })} ·{" "}
        {t("namaz.aggregateNote")}
      </p>
      {summary.sections.map((section) => (
        <Card key={section.section_id} data-testid="namaz-section-summary">
          <CardTitle>
            {t("namaz.sectionLine", { className: section.class_name, sectionName: section.section_name })}
          </CardTitle>
          {section.suppressed ||
          section.students_participating === null ||
          section.enrolled_students === null ||
          section.total_prayed_this_week === null ||
          section.average_prayed_per_participating_student === null ? (
            <CardDescription className="mt-2">{t("namaz.suppressed")}</CardDescription>
          ) : (
            <div className="mt-3 grid grid-cols-3 gap-2 text-center">
              <div className="rounded-xl bg-muted px-2 py-3">
                <p className="text-xl font-bold text-primary">
                  {t("namaz.stat.participatingOf", {
                    count: String(section.students_participating),
                    total: String(section.enrolled_students),
                  })}
                </p>
                <p className="mt-0.5 text-xs font-medium text-muted-foreground">{t("namaz.stat.participating")}</p>
              </div>
              <div className="rounded-xl bg-muted px-2 py-3">
                <p className="text-xl font-bold text-primary">{section.total_prayed_this_week}</p>
                <p className="mt-0.5 text-xs font-medium text-muted-foreground">{t("namaz.stat.totalPrayed")}</p>
              </div>
              <div className="rounded-xl bg-muted px-2 py-3">
                <p className="text-xl font-bold text-primary">
                  {section.average_prayed_per_participating_student.toFixed(1)}
                </p>
                <p className="mt-0.5 text-xs font-medium text-muted-foreground">{t("namaz.stat.average")}</p>
              </div>
            </div>
          )}
        </Card>
      ))}
    </>
  );
}

/**
 * Teacher namaz screen: weekly aggregate cards for their own sections, only
 * when the office has switched the summary on. When it is off, one plain
 * respectful message — never zeros, never individual children.
 */
export async function TeacherNamazPage() {
  const t = await getServerT();
  const me = await requireUser("/teacher/namaz");
  const header = <PageHeader title={t("namaz.title")} description={t("namaz.teacherDesc")} />;
  if (!canViewNamaz(me.permissions) && !canManageNamaz(me.permissions))
    return (
      <div className={shell}>
        {header}
        <NoAccess />
      </div>
    );
  const settings = await namazSettings();
  if (settings.kind !== "ok")
    return (
      <div className={shell}>
        {header}
        <LoadProblem result={settings} />
      </div>
    );
  if (!settings.data.teacher_summary_enabled)
    return (
      <div className={shell}>
        {header}
        <Card data-testid="namaz-teacher-disabled">
          <CardTitle>{t("namaz.teacherDisabledTitle")}</CardTitle>
          <CardDescription>{t("namaz.teacherDisabled")}</CardDescription>
        </Card>
      </div>
    );
  const summary = await namazClassSummary();
  return (
    <div className={shell}>
      {header}
      {summary.kind === "forbidden" ? (
        <Card data-testid="namaz-teacher-disabled">
          <CardTitle>{t("namaz.teacherDisabledTitle")}</CardTitle>
          <CardDescription>{t("namaz.teacherDisabled")}</CardDescription>
        </Card>
      ) : summary.kind !== "ok" ? (
        <LoadProblem result={summary} />
      ) : (
        <AggregateCards summary={summary.data} />
      )}
    </div>
  );
}

/**
 * Office namaz screen: the teacher-summary switch with a plain explanation.
 * Manage permission changes it; view-only logins see the current state.
 */
export async function OfficeNamazPage() {
  const t = await getServerT();
  const me = await requireUser("/admin/namaz");
  const header = <PageHeader title={t("namaz.title")} description={t("namaz.officeDesc")} />;
  if (!canViewNamaz(me.permissions) && !canManageNamaz(me.permissions))
    return (
      <div className={shell}>
        {header}
        <NoAccess />
      </div>
    );
  const settings = await namazSettings();
  if (settings.kind !== "ok")
    return (
      <div className={shell}>
        {header}
        <LoadProblem result={settings} />
      </div>
    );
  const enabled = settings.data.teacher_summary_enabled;
  const manage = canManageNamaz(me.permissions);
  return (
    <div className={shell}>
      {header}
      <Card data-testid="namaz-settings">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>{t("namaz.settings.title")}</CardTitle>
          <Pill tone={enabled ? "good" : "muted"}>{t(enabled ? "namaz.settings.on" : "namaz.settings.off")}</Pill>
        </div>
        <CardDescription>{t("namaz.settings.body")}</CardDescription>
        <div className="mt-4">
          {manage ? (
            <TeacherSummarySwitch enabled={enabled} />
          ) : (
            <p className="text-sm text-muted-foreground">{t("namaz.settings.viewOnly")}</p>
          )}
        </div>
      </Card>
    </div>
  );
}
