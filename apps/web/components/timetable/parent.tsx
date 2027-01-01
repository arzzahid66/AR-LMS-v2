import Link from "next/link";
import { DayGroups, PeriodText, WeekGrid, type DisplayEntry } from "@/components/timetable/bits";
import { ChildSwitch, PartFailed, childName, loadChild } from "@/components/parent/api-shared";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { schoolToday } from "@/lib/diary/rules";
import { getServerT } from "@/lib/i18n-server";
import { getChildTimetable } from "@/lib/parent/data";
import { weekdayOf, type ParentTimetableEntry } from "@/lib/timetable/rules";
import { cn } from "@/lib/utils";

const display = (entries: readonly ParentTimetableEntry[]): DisplayEntry[] =>
  entries.map((e) => ({ ...e, person: e.teacher_name }));

/** Parent timetable for the selected child: their section's whole week, today marked. */
export async function ParentTimetablePage({ childId }: { childId: string | undefined }) {
  const t = await getServerT();
  const { stop, child, items } = await loadChild("/parent/timetable", childId);
  if (!child) return stop;
  const result = await getChildTimetable(child.id);
  const header = <PageHeader title={t("tt.title")} description={t("tt.parent.desc", { name: childName(child) })} />;
  const shell = "flex w-full flex-col gap-4 [overflow-wrap:anywhere]";
  if (result.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <ChildSwitch items={items} current={child.id} path="/parent/timetable" />
        <LoadProblem result={result} />
      </div>
    );
  }
  const data = result.data;
  const entries = display(data.entries);
  const todayWeekday = weekdayOf(schoolToday());
  return (
    <div className={shell}>
      {header}
      <ChildSwitch items={items} current={child.id} path="/parent/timetable" />
      {data.class_name && data.section_name ? (
        <p className="text-base font-medium">
          {data.class_name} - {data.section_name}
        </p>
      ) : null}
      {data.section_name === null ? (
        <Card role="alert">
          <CardDescription>{t("tt.noClass")}</CardDescription>
        </Card>
      ) : entries.length === 0 ? (
        <Card>
          <CardDescription>{t("tt.parent.none")}</CardDescription>
        </Card>
      ) : (
        <>
          <div className="md:hidden">
            <DayGroups entries={entries} todayWeekday={todayWeekday} />
          </div>
          <div className="hidden md:block">
            <WeekGrid
              entries={entries}
              todayWeekday={todayWeekday}
              caption={`${t("tt.title")}: ${data.class_name} - ${data.section_name}`}
            />
          </div>
        </>
      )}
    </div>
  );
}

/** Parent home: the selected child's periods today and the way to the whole week. */
export async function ParentTimetableCard({ childId }: { childId: string }) {
  const t = await getServerT();
  const result = await getChildTimetable(childId);
  if (result.kind === "forbidden") return null; // switched off between the flag check and here
  const todayWeekday = weekdayOf(schoolToday());
  const todays = result.kind === "ok" ? display(result.data.entries.filter((e) => e.weekday === todayWeekday)) : [];
  return (
    <Card className="flex flex-col gap-3" data-testid="timetable-card">
      <CardTitle>{t("tt.title")}</CardTitle>
      {result.kind !== "ok" ? (
        <PartFailed />
      ) : result.data.section_name === null ? (
        <p className="text-sm text-muted-foreground">{t("tt.noClass")}</p>
      ) : todays.length === 0 ? (
        <p className="text-sm text-muted-foreground">{t("tt.noneToday")}</p>
      ) : (
        <>
          <p className="text-sm font-medium text-muted-foreground">{t("tt.parent.today")}</p>
          <ul className="flex flex-col gap-2">
            {todays.map((entry) => (
              <li
                key={`${entry.weekday}-${entry.period_no}`}
                className={cn(
                  "flex items-start gap-3 rounded-lg border bg-card p-2.5",
                  entry.is_break ? "border-s-4 border-s-[var(--warning-color)]" : "border-s-4 border-s-primary",
                )}
              >
                <span className="flex size-8 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-bold tabular-nums">
                  {entry.period_no}
                </span>
                <PeriodText entry={entry} />
              </li>
            ))}
          </ul>
        </>
      )}
      <Link href={`/parent/timetable?child=${childId}`} className={cn(buttonVariants({ variant: "outline" }), "mt-auto")}>
        {t("tt.parent.seeAll")}
      </Link>
    </Card>
  );
}
