import { TutorSwitch } from "@/components/aitutor/forms";
import { PageHeader, Pill } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/api";
import { getServerT } from "@/lib/i18n-server";
import { tutorUsage } from "@/lib/aitutor/data";
import { canManageTutor, canViewTutor } from "@/lib/aitutor/rules";

const shell = "flex w-full flex-col gap-4 [overflow-wrap:anywhere]";

/**
 * Staff AI tutor screen (admin + teacher): aggregate usage only — counts
 * by outcome and subject, never a child's question (the text is not
 * stored) and no student names — plus the school's off/on switch for
 * logins with aitutor.manage (teachers hold it by default).
 */
export async function StaffTutorPage({ base }: { base: "/admin/tutor" | "/teacher/tutor" }) {
  const t = await getServerT();
  const me = await requireUser(base);
  const header = <PageHeader title={t("tutor.title")} description={t("tutor.staffDesc")} />;
  if (!canViewTutor(me.permissions) && !canManageTutor(me.permissions))
    return (
      <div className={shell}>
        {header}
        <NoAccess />
      </div>
    );
  const result = await tutorUsage();
  if (result.kind !== "ok")
    return (
      <div className={shell}>
        {header}
        <LoadProblem result={result} />
      </div>
    );
  const usage = result.data;
  const manage = canManageTutor(me.permissions);
  const stats: [string, number][] = [
    [t("tutor.stat.today"), usage.today_total],
    [t("tutor.stat.answered"), usage.today_answered],
    [t("tutor.stat.notFound"), usage.today_not_found],
    [t("tutor.stat.blocked"), usage.today_blocked],
  ];
  return (
    <div className={shell}>
      {header}
      <Card data-testid="tutor-settings">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>{t("tutor.settings.title")}</CardTitle>
          <Pill tone={usage.enabled ? "good" : "muted"}>
            {t(usage.enabled ? "tutor.settings.on" : "tutor.settings.off")}
          </Pill>
        </div>
        <CardDescription>{t("tutor.settings.body")}</CardDescription>
        <div className="mt-4">
          {manage ? (
            <TutorSwitch enabled={usage.enabled} />
          ) : (
            <p className="text-sm text-muted-foreground">{t("tutor.settings.viewOnly")}</p>
          )}
        </div>
      </Card>
      <Card data-testid="tutor-usage">
        <CardTitle>{t("tutor.usageTitle")}</CardTitle>
        <CardDescription>{t("tutor.usageBody")}</CardDescription>
        <div className="mt-4 grid grid-cols-2 gap-2 text-center sm:grid-cols-4">
          {stats.map(([label, value]) => (
            <div key={label} className="rounded-xl bg-muted px-2 py-3">
              <p className="text-xl font-bold text-primary">{value}</p>
              <p className="mt-0.5 text-xs font-medium text-muted-foreground">{label}</p>
            </div>
          ))}
        </div>
        <p className="mt-3 text-sm text-muted-foreground">
          {t("tutor.usageLine", {
            week: String(usage.last_7_days_total),
            studentLimit: String(usage.student_daily_limit),
            schoolLimit: String(usage.school_daily_limit),
          })}
        </p>
        <p className="mt-1 text-sm text-muted-foreground">{t("tutor.costLine")}</p>
        {usage.by_subject.length > 0 ? (
          <>
            <p className="mt-4 text-xs font-semibold tracking-wide text-muted-foreground uppercase">
              {t("tutor.bySubject")}
            </p>
            <ul className="mt-1 flex flex-col gap-1 text-sm" data-testid="tutor-by-subject">
            {usage.by_subject.map((row) => (
              <li key={row.subject_name ?? "none"} className="flex items-center justify-between gap-2">
                <span>{row.subject_name ?? t("tutor.noSubject")}</span>
                <span className="font-medium">{row.total}</span>
              </li>
            ))}
            </ul>
          </>
        ) : (
          <p className="mt-3 text-sm text-muted-foreground">{t("tutor.usageNone")}</p>
        )}
      </Card>
    </div>
  );
}
