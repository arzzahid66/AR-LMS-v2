import Link from "next/link";
import { PrayerRow } from "@/components/namaz/forms";
import { childName, loadChild } from "@/components/parent/api-shared";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem } from "@/components/school/server-bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { formatDate, formatLongDate, formatMonth } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { childNamazLog, childNamazSummary } from "@/lib/namaz/data";
import {
  doneCount,
  isEditableDay,
  isFutureDay,
  mondayIndex,
  parsePeriod,
  parseSelectedDate,
  PRAYERS,
  schoolToday,
  shiftDate,
  shiftPeriod,
  statusOf,
  streakKey,
  WEEKDAY_SHORT_KEYS,
  type NamazDay,
  type NamazPeriod,
} from "@/lib/namaz/rules";
import { cn } from "@/lib/utils";
import { PARENT_SHELL } from "@/lib/parent/shell";

const shell = PARENT_SHELL;

const href = (childId: string, period: NamazPeriod, date: string) =>
  `/parent/namaz?child=${childId}&period=${period}&date=${date}`;

/** Gentle dots for a day: one filled dot per prayer marked prayed/qaza. */
function DayDots({ day }: { day: NamazDay | undefined }) {
  const done = doneCount(day);
  return (
    <span aria-hidden="true" className="flex items-center justify-center gap-0.5">
      {PRAYERS.map((prayer, index) => (
        <span
          key={prayer}
          // 360px: a grid cell is ~39px, so five 6px dots + gaps (38px) squished oval.
          className={cn("size-1 shrink-0 rounded-full", index < done ? "bg-primary" : "bg-muted-foreground/30")}
        />
      ))}
    </span>
  );
}

function NavLink({ to, label, disabled }: { to: string; label: string; disabled?: boolean }) {
  const className =
    "flex min-h-11 flex-1 items-center justify-center rounded-xl border px-3 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring";
  if (disabled)
    return (
      <span aria-disabled="true" className={cn(className, "text-muted-foreground/50")}>
        {label}
      </span>
    );
  return (
    <Link href={to} className={cn(className, "bg-background hover:bg-muted")}>
      {label}
    </Link>
  );
}

/**
 * Parent namaz tracker: child picker, gentle weekly summary, week/month grid
 * and the selected day's five prayers. Entries can be changed for today and
 * the past 7 days; older days are view-only (Clear always stays available).
 */
export async function ParentNamazPage({
  childId,
  period: periodParam,
  date: dateParam,
}: {
  childId: string | undefined;
  period: string | undefined;
  date: string | undefined;
}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const { stop, child, items } = await loadChild("/parent/namaz", childId);
  if (!child) return stop;
  const period = parsePeriod(periodParam);
  const selected = parseSelectedDate(dateParam, schoolToday());
  const [logResult, summaryResult] = await Promise.all([
    childNamazLog(child.id, period, selected),
    childNamazSummary(child.id),
  ]);
  const header = (
    <PageHeader title={t("namaz.title")} description={t("namaz.parentDesc", { name: childName(child) })} />
  );
  const picker =
    items.length < 2 ? null : (
      <nav aria-label={t("parent.chooseChild")} className="flex flex-wrap gap-2">
        {items.map((c) => (
          <Link
            key={c.id}
            href={href(c.id, period, selected)}
            aria-current={c.id === child.id ? "true" : undefined}
            className={cn(
              "flex min-h-11 items-center rounded-xl border px-4 py-2 text-sm font-semibold",
              c.id === child.id ? "border-primary bg-primary text-primary-foreground" : "bg-background hover:bg-muted",
            )}
          >
            <bdi>{childName(c)}</bdi>
          </Link>
        ))}
      </nav>
    );
  if (logResult.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        {picker}
        <LoadProblem result={logResult} />
      </div>
    );
  }
  const log = logResult.data;
  const today = log.today;
  const day = log.days.find((d) => d.date === selected) ?? log.days.find((d) => d.date === today);
  const selectedDate = day?.date ?? selected;
  const editable = isEditableDay(selectedDate, today);
  const summary = summaryResult.kind === "ok" ? summaryResult.data : null;
  const prevAnchor = shiftPeriod(selectedDate, period, -1);
  const nextAnchor = shiftPeriod(selectedDate, period, 1);
  const nextDisabled = log.end_date >= today;
  const periodLabel =
    period === "month"
      ? formatMonth(log.start_date.slice(0, 7), locale)
      : t("namaz.range", { start: formatDate(log.start_date, locale), end: formatDate(log.end_date, locale) });

  return (
    <div className={shell}>
      {header}
      {picker}

      {summary ? (
        <Card data-testid="namaz-summary">
          <CardTitle>{t("namaz.summary.title")}</CardTitle>
          <div className="mt-3 grid grid-cols-3 gap-2 text-center">
            {[
              { value: summary.prayed_this_week, label: t("namaz.summary.prayed") },
              { value: summary.days_logged_this_week, label: t("namaz.summary.daysLogged") },
              { value: summary.current_streak_days, label: t("namaz.summary.streak") },
            ].map((stat) => (
              <div key={stat.label} className="rounded-xl bg-muted px-2 py-3">
                <p className="text-2xl font-bold text-primary">{stat.value}</p>
                <p className="mt-0.5 text-xs font-medium text-muted-foreground">{stat.label}</p>
              </div>
            ))}
          </div>
          <p className="mt-3 text-sm font-medium" data-testid="namaz-streak-line">
            {t(streakKey(summary.current_streak_days), { count: String(summary.current_streak_days) })}
          </p>
          {summary.qaza_this_week > 0 ? (
            <CardDescription>{t("namaz.summary.qaza", { count: String(summary.qaza_this_week) })}</CardDescription>
          ) : null}
        </Card>
      ) : null}

      <Card>
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>{periodLabel}</CardTitle>
          <div role="group" aria-label={t("namaz.title")} className="grid grid-cols-2 gap-1 rounded-xl bg-muted p-1">
            {(["week", "month"] as const).map((value) => (
              <Link
                key={value}
                href={href(child.id, value, selectedDate)}
                aria-current={period === value ? "true" : undefined}
                className={cn(
                  "flex min-h-11 items-center justify-center rounded-lg px-4 text-sm font-semibold outline-none focus-visible:ring-2 focus-visible:ring-ring",
                  period === value
                    ? "bg-primary bg-[image:var(--primary-gradient)] text-primary-foreground shadow-sm"
                    : "text-muted-foreground hover:bg-background hover:text-foreground",
                )}
              >
                {t(value === "week" ? "namaz.week" : "namaz.month")}
              </Link>
            ))}
          </div>
        </div>

        <div className="mt-3 grid grid-cols-7 gap-1" data-testid="namaz-grid">
          {WEEKDAY_SHORT_KEYS.map((key) => (
            <span key={key} className="flex min-h-6 items-center justify-center text-xs font-semibold text-muted-foreground">
              {t(key)}
            </span>
          ))}
          {period === "month"
            ? Array.from({ length: mondayIndex(log.start_date) }, (_, i) => <span key={`blank-${i}`} aria-hidden="true" />)
            : null}
          {log.days.map((d) => {
            const future = isFutureDay(d.date, today);
            const isSelected = d.date === selectedDate;
            const cell = (
              <>
                <span className={cn("text-sm font-semibold", d.date === today && !isSelected && "text-primary")}>
                  {Number(d.date.slice(8, 10))}
                </span>
                <DayDots day={d} />
              </>
            );
            const className = cn(
              "flex min-h-11 flex-col items-center justify-center gap-1 rounded-lg px-0.5 py-1 outline-none focus-visible:ring-2 focus-visible:ring-ring",
              isSelected
                ? "bg-primary text-primary-foreground [&_.bg-primary]:bg-primary-foreground"
                : "hover:bg-muted",
              future && "text-muted-foreground/40",
            );
            return future ? (
              <span key={d.date} aria-disabled="true" className={className}>
                {cell}
              </span>
            ) : (
              <Link
                key={d.date}
                href={href(child.id, period, d.date)}
                aria-current={isSelected ? "date" : undefined}
                aria-label={formatLongDate(d.date, locale)}
                className={className}
              >
                {cell}
              </Link>
            );
          })}
        </div>

        <div className="mt-3 flex gap-2">
          <NavLink
            to={href(child.id, period, prevAnchor)}
            label={t(period === "week" ? "namaz.prevWeek" : "namaz.prevMonth")}
          />
          <NavLink to={href(child.id, period, today)} label={t("namaz.today")} disabled={selectedDate === today} />
          <NavLink
            to={href(child.id, period, nextAnchor)}
            label={t(period === "week" ? "namaz.nextWeek" : "namaz.nextMonth")}
            disabled={nextDisabled}
          />
        </div>
      </Card>

      <Card data-testid="namaz-day-card">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle>{selectedDate === today ? t("namaz.today") : formatLongDate(selectedDate, locale)}</CardTitle>
          <div className="flex gap-1">
            <Link
              href={href(child.id, period, shiftDate(selectedDate, -1))}
              aria-label={t("namaz.prevDay")}
              className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border bg-background text-lg font-semibold outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
            >
              ‹
            </Link>
            {selectedDate < today ? (
              <Link
                href={href(child.id, period, shiftDate(selectedDate, 1))}
                aria-label={t("namaz.nextDay")}
                className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border bg-background text-lg font-semibold outline-none hover:bg-muted focus-visible:ring-2 focus-visible:ring-ring"
              >
                ›
              </Link>
            ) : (
              <span
                aria-disabled="true"
                aria-label={t("namaz.nextDay")}
                className="flex min-h-11 min-w-11 items-center justify-center rounded-xl border text-lg font-semibold text-muted-foreground/40"
              >
                ›
              </span>
            )}
          </div>
        </div>
        <CardDescription>{editable ? t("namaz.editHint") : t("namaz.readOnlyNote")}</CardDescription>
        <ul className="mt-3 flex flex-col gap-2">
          {PRAYERS.map((prayer) => (
            <PrayerRow
              key={`${child.id}-${selectedDate}-${prayer}`}
              studentId={child.id}
              date={selectedDate}
              prayer={prayer}
              status={statusOf(day, prayer)}
              editable={editable}
            />
          ))}
        </ul>
      </Card>
    </div>
  );
}
