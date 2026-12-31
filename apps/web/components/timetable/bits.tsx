import type { ReactNode } from "react";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import {
  entryAt,
  groupByDay,
  periodRows,
  timeRange,
  visibleDays,
  type GridEntry,
  type Weekday,
} from "@/lib/timetable/rules";
import { type Translate } from "@/lib/i18n";
import { cn } from "@/lib/utils";
import { getServerLocale, getServerT } from "@/lib/i18n-server";

/**
 * One period as every reader sees it. Callers normalise their payload:
 * `person` is the teacher's name (office/parent), `place` the class-section
 * (teacher's own week). Theme tokens only — the school's five colours.
 */
export type DisplayEntry = GridEntry & {
  id?: string;
  person?: string | null;
  place?: string | null;
};

const dayName = (t: Translate, weekday: Weekday) => t(`tt.day.${weekday}`);
const dayShort = (t: Translate, weekday: Weekday) => t(`tt.dayShort.${weekday}`);

/** Subject/break title + who/where + time/room, shared by grid cells and day rows. */
export async function PeriodText({ entry, compact = false }: { entry: DisplayEntry; compact?: boolean }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const title = entry.is_break ? (entry.label ?? t("tt.break")) : (entry.subject_name ?? "");
  const sub = [entry.person, entry.place].filter(Boolean).join(" · ");
  return (
    <span className="flex min-w-0 flex-col gap-0.5">
      <span className={cn("font-semibold leading-snug", compact ? "text-[13px] print:text-[11px] print:leading-tight" : "text-sm")}>
        <bdi>{title}</bdi>
        {entry.is_break && entry.label ? (
          <span className="font-medium text-muted-foreground"> · {t("tt.break")}</span>
        ) : null}
      </span>
      {sub ? (
        <span className={cn("leading-snug text-muted-foreground", compact ? "text-xs print:text-[10px] print:leading-tight" : "text-[13px]")}>
          <bdi>{sub}</bdi>
        </span>
      ) : null}
      <span className={cn("tabular-nums text-muted-foreground", compact ? "text-[11px] print:text-[9px] print:leading-tight" : "text-xs")}>
        {timeRange(entry, locale)}
        {entry.room ? <> · {t("tt.roomLabel", { room: entry.room })}</> : null}
      </span>
    </span>
  );
}

/**
 * The weekly grid: periods down, days across (Mon–Sat, Sunday when used).
 * Desktop + print shape; phones get `DayGroups` instead (no side scroll).
 * `cellExtra` lets the office put add/edit controls inside a cell.
 */
export async function WeekGrid({
  entries,
  todayWeekday,
  minRows = 0,
  cellExtra,
  caption,
}: {
  entries: readonly DisplayEntry[];
  todayWeekday?: Weekday;
  minRows?: number;
  cellExtra?: (entry: DisplayEntry | undefined, weekday: Weekday, period: number) => ReactNode;
  caption: string;
}) {
  const t = await getServerT();
  const days = visibleDays(entries);
  const rows = periodRows(entries, minRows);
  return (
    <div className="overflow-x-auto rounded-xl border bg-card shadow-sm print:overflow-visible print:rounded-none print:shadow-none">
      <table className="w-full min-w-[720px] border-separate border-spacing-0 text-start print:min-w-0 print:border-collapse">
        <caption className="sr-only">{caption}</caption>
        <thead>
          <tr>
            <th
              scope="col"
              className="w-14 bg-primary bg-[image:var(--primary-gradient)] px-2 py-2.5 text-center text-xs font-semibold text-primary-foreground print:border print:border-border"
            >
              <span className="sr-only">{t("tt.periodNo")}</span>
              <span aria-hidden="true">#</span>
            </th>
            {days.map((day) => (
              <th
                key={day}
                scope="col"
                aria-current={day === todayWeekday ? "date" : undefined}
                className={cn(
                  "bg-primary bg-[image:var(--primary-gradient)] px-3 py-2.5 text-start text-sm font-semibold text-primary-foreground print:border print:border-border print:px-2 print:py-1.5 print:text-xs",
                  day === todayWeekday && "shadow-[inset_0_-3px_0_var(--warning-color)]",
                )}
              >
                {dayName(t, day)}
                {day === todayWeekday ? (
                  <span className="ms-2 rounded-full bg-warning px-2 py-0.5 align-middle text-[11px] font-semibold text-warning-foreground">
                    {t("tt.today")}
                  </span>
                ) : null}
              </th>
            ))}
          </tr>
        </thead>
        <tbody>
          {rows.map((period) => (
            <tr key={period}>
              <th
                scope="row"
                className="border-t bg-muted px-2 py-2 text-center align-top text-sm font-bold tabular-nums print:border print:border-border print:py-1 print:text-xs"
              >
                {period}
              </th>
              {days.map((day) => {
                const entry = entryAt(entries, day, period);
                return (
                  <td
                    key={day}
                    className={cn(
                      "min-w-28 border-s border-t px-3 py-2 align-top print:min-w-0 print:border print:border-border print:px-1.5 print:py-1",
                      entry?.is_break && "bg-warning/60",
                      !entry && day === todayWeekday && "bg-muted/50",
                      entry && !entry.is_break && day === todayWeekday && "bg-muted/40",
                    )}
                  >
                    {entry ? <PeriodText entry={entry} compact /> : null}
                    {cellExtra ? cellExtra(entry, day, period) : null}
                  </td>
                );
              })}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

/** The phone shape: one section per day, periods as rows. `rowExtra` is the office edit/delete. */
export async function DayGroups({
  entries,
  todayWeekday,
  rowExtra,
  emptyDay = false,
}: {
  entries: readonly DisplayEntry[];
  todayWeekday?: Weekday;
  rowExtra?: (entry: DisplayEntry) => ReactNode;
  /** Show empty days too (office building a week); readers skip them. */
  emptyDay?: boolean;
}) {
  const t = await getServerT();
  const groups = groupByDay(entries).filter((g) => emptyDay || g.entries.length > 0);
  return (
    <div className="flex flex-col gap-4">
      {groups.map((group) => (
        <section key={group.weekday} aria-label={dayName(t, group.weekday)} className="flex flex-col gap-2">
          <h2 className="flex items-center gap-2 text-sm font-semibold">
            {dayName(t, group.weekday)}
            {group.weekday === todayWeekday ? (
              <span className="rounded-full bg-warning px-2 py-0.5 text-[11px] font-semibold text-warning-foreground">
                {t("tt.today")}
              </span>
            ) : null}
          </h2>
          {group.entries.length === 0 ? (
            <p className="rounded-xl border border-dashed bg-card px-4 py-3 text-sm text-muted-foreground">{t("tt.noneDay")}</p>
          ) : (
            <ul className="flex flex-col gap-2">
              {group.entries.map((entry) => (
                <li
                  key={entry.id ?? `${entry.weekday}-${entry.period_no}`}
                  className={cn(
                    "flex flex-col gap-2 rounded-xl border bg-card p-3 shadow-sm",
                    entry.is_break ? "border-s-4 border-s-[var(--warning-color)]" : "border-s-4 border-s-primary",
                  )}
                  data-testid="timetable-entry"
                >
                  <div className="flex items-start gap-3">
                    <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-bold tabular-nums">
                      {entry.period_no}
                    </span>
                    <PeriodText entry={entry} />
                  </div>
                  {rowExtra ? rowExtra(entry) : null}
                </li>
              ))}
            </ul>
          )}
        </section>
      ))}
    </div>
  );
}

/** Day chips for the phone office view (links, 44px, today marked). */
export async function DayChips({
  days,
  current,
  todayWeekday,
  href,
  label,
}: {
  days: readonly Weekday[];
  current: Weekday;
  todayWeekday?: Weekday;
  href: (day: Weekday) => string;
  label: string;
}) {
  const t = await getServerT();
  return (
    // Seven 44px chips cannot share one 360px row (7×44 + gaps > 328px content):
    // a 4+3 grid keeps every chip ≥44px instead of one lone wrapped chip.
    <nav aria-label={label} className={days.length > 6 ? "grid grid-cols-4 gap-1.5" : "flex flex-wrap gap-1.5"}>
      {days.map((day) => (
        <a
          key={day}
          href={href(day)}
          aria-current={day === current ? "true" : undefined}
          aria-label={`${dayName(t, day)}${day === todayWeekday ? ` (${t("tt.today")})` : ""}`}
          className={cn(
            "flex min-h-11 min-w-11 items-center justify-center rounded-full border px-2 text-sm font-medium",
            day === current
              ? "border-primary bg-primary bg-[image:var(--primary-gradient)] text-primary-foreground"
              : "bg-card hover:bg-muted",
          )}
        >
          {dayShort(t, day)}
          {day === todayWeekday && day !== current ? <span className="ms-1 size-1.5 rounded-full bg-[var(--warning-color)]" aria-hidden="true" /> : null}
        </a>
      ))}
    </nav>
  );
}

export async function TimetableEmpty({ hint }: { hint?: string }) {
  const t = await getServerT();
  return (
    <Card className="flex flex-col items-start gap-1">
      <CardTitle className="text-base">{t("tt.none")}</CardTitle>
      {hint ? <CardDescription>{hint}</CardDescription> : null}
    </Card>
  );
}

/** Loading placeholder shaped like the grid, so the page does not jump. */
export async function TimetableSkeleton() {
  const t = await getServerT();
  return (
    <div className="flex w-full flex-col gap-3" role="status" aria-label={t("app.loading")}>
      <div className="h-7 w-48 animate-pulse rounded-md bg-muted" />
      <div className="h-11 w-full max-w-sm animate-pulse rounded-md bg-muted" />
      <div className="grid grid-cols-3 gap-2 md:grid-cols-7">
        {Array.from({ length: 21 }, (_, i) => (
          <div key={i} className="h-16 animate-pulse rounded-xl border bg-card" />
        ))}
      </div>
    </div>
  );
}
