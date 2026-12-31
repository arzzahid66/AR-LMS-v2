import { DayGroups, PeriodText, TimetableEmpty, WeekGrid, type DisplayEntry } from "@/components/timetable/bits";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { Card, CardDescription } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/api";
import { formatLongDate } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import type { TimetableEntry, Weekday } from "@/lib/timetable/rules";
import { cn } from "@/lib/utils";

const display = (entries: readonly TimetableEntry[]): DisplayEntry[] =>
  entries.map((e) => ({ ...e, place: `${e.class_name} - ${e.section_name}` }));

/**
 * The teacher's own timetable (`base` = the area this login came from):
 * today's periods first (school clock, from the API), then the whole week —
 * grid on desktop, day groups on phones. Read-only; the office builds it.
 */
export async function TeacherTimetablePage({ base }: { base: "/teacher/timetable" | "/admin/my-timetable" }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const me = await requireUser(base);
  if (!can(me.permissions, "timetable.view")) return <NoAccess />;
  const get = { cache: "no-store" as const, signal: signal() };
  const [today, week] = await Promise.all([
    scall((c) => c.GET("/api/v1/timetable/me/today", get)),
    scall((c) => c.GET("/api/v1/timetable/me", get)),
  ]);
  const header = <PageHeader title={t("tt.myTitle")} description={t("tt.teacher.desc")} />;
  const shell = "flex max-w-6xl flex-col gap-4 [overflow-wrap:anywhere]";

  if (today.kind === "forbidden" || week.kind === "forbidden") {
    return (
      <div className={shell}>
        {header}
        <Card role="alert">
          <CardDescription>{t("tt.notLinked")}</CardDescription>
        </Card>
      </div>
    );
  }
  if (today.kind !== "ok" || week.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        {today.kind !== "ok" ? <LoadProblem result={today} /> : week.kind !== "ok" ? <LoadProblem result={week} /> : null}
      </div>
    );
  }

  const todayWeekday = today.data.weekday as Weekday;
  const weekDisplay = display(week.data);
  return (
    <div className={shell}>
      {header}

      <section aria-label={t("tt.today")} className="flex w-full flex-col gap-2">
        <h2 className="flex flex-wrap items-center gap-2 text-base font-semibold">
          {t("tt.today")}
          <span className="text-sm font-medium text-muted-foreground">{formatLongDate(today.data.date, locale)}</span>
        </h2>
        {today.data.entries.length === 0 ? (
          <Card>
            <CardDescription>{t("tt.noneToday")}</CardDescription>
          </Card>
        ) : (
          <ul className="flex flex-col gap-2">
            {display(today.data.entries).map((entry) => (
              <li
                key={entry.id}
                className={cn(
                  "flex items-start gap-3 rounded-xl border bg-card p-3 shadow-sm",
                  entry.is_break ? "border-s-4 border-s-[var(--warning-color)]" : "border-s-4 border-s-primary",
                )}
                data-testid="timetable-entry"
              >
                <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-bold tabular-nums">
                  {entry.period_no}
                </span>
                <PeriodText entry={entry} />
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label={t("tt.week")} className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">{t("tt.week")}</h2>
        {weekDisplay.length === 0 ? (
          <div className="max-w-2xl">
            <TimetableEmpty />
          </div>
        ) : (
          <>
            <div className="max-w-2xl md:hidden">
              <DayGroups entries={weekDisplay} todayWeekday={todayWeekday} />
            </div>
            <div className="hidden md:block">
              <WeekGrid entries={weekDisplay} todayWeekday={todayWeekday} caption={t("tt.myTitle")} />
            </div>
          </>
        )}
      </section>
    </div>
  );
}
