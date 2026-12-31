import Link from "next/link";
import { DayChips, PeriodText, TimetableEmpty, WeekGrid, type DisplayEntry } from "@/components/timetable/bits";
import { TimetableEntryForm } from "@/components/timetable/form";
import { ActionButton } from "@/components/school/action-button";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { requireUser } from "@/lib/auth/api";
import { schoolToday } from "@/lib/diary/rules";
import { getServerT } from "@/lib/i18n-server";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { deleteTimetableEntry } from "@/lib/timetable/actions";
import { loadTimetablePickers, loadTimetableTeachers } from "@/lib/timetable/pickers";
import {
  addParam,
  dayParam,
  officeTimetableHref,
  suggestedTimes,
  uuidParam,
  visibleDays,
  weekdayOf,
  type TimetableEntry,
  type Weekday,
} from "@/lib/timetable/rules";
import { cn } from "@/lib/utils";

const PATH = "/admin/timetable";

/**
 * Office timetable: pick a section, see its whole week as a grid (day list on
 * phones), and with `timetable.manage` add/edit/delete periods. Add/edit open
 * a form panel above the grid (`?add=day-period` / `?edit=id` links in the
 * cells); a clash comes back as a plain-words alert in that panel.
 */
export async function OfficeTimetablePage({
  section: sectionParam,
  day: dayParamValue,
  edit: editParam,
  add: addParamValue,
}: {
  section?: string;
  day?: string;
  edit?: string;
  add?: string;
}) {
  const t = await getServerT();
  const me = await requireUser(PATH);
  if (!can(me.permissions, "timetable.view") && !can(me.permissions, "timetable.manage")) return <NoAccess />;
  const manage = can(me.permissions, "timetable.manage");
  const pickers = await loadTimetablePickers(me);
  const chosenId = uuidParam(sectionParam) ?? pickers.sections[0]?.id;
  const chosen = pickers.sections.find((s) => s.id === chosenId);
  const todayWeekday = weekdayOf(schoolToday());
  const day = dayParam(dayParamValue) ?? todayWeekday;
  const header = <PageHeader title={t("tt.title")} description={t("tt.office.desc")} />;
  const shell = "flex max-w-6xl flex-col gap-4 [overflow-wrap:anywhere]";

  const sectionPicker =
    pickers.sections.length > 0 ? (
      <form method="get" action={PATH} className="flex flex-col gap-2 sm:flex-row sm:flex-wrap sm:items-end">
        <div className="flex min-w-0 flex-col gap-1 sm:w-80">
          <label htmlFor="tt-section" className="text-sm font-medium">
            {t("tt.section")}
          </label>
          <select id="tt-section" name="section" defaultValue={chosenId ?? ""} className={fieldClass}>
            {pickers.sections.map((s) => (
              <option key={s.id} value={s.id}>
                {s.className} - {s.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="submit" variant="outline">
            {t("tt.show")}
          </Button>
          {chosenId ? (
            <Link href={`/admin/timetable/print?section=${chosenId}`} className={buttonVariants({ variant: "outline" })}>
              {t("tt.print")}
            </Link>
          ) : null}
        </div>
      </form>
    ) : null;

  if (!chosenId) {
    return (
      <div className={shell}>
        {header}
        <Card role="alert">
          <CardDescription>{t(can(me.permissions, "academics.view") ? "tt.noSections" : "tt.noPickers")}</CardDescription>
        </Card>
      </div>
    );
  }

  const [week, teachers] = await Promise.all([
    scall((c) =>
      c.GET("/api/v1/timetable/section/{section_id}", {
        params: { path: { section_id: chosenId } },
        cache: "no-store",
        signal: signal(),
      }),
    ),
    manage && chosen ? loadTimetableTeachers(me, chosen.branchId) : Promise.resolve([]),
  ]);
  if (week.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        {sectionPicker}
        <LoadProblem result={week} />
      </div>
    );
  }

  const entries: TimetableEntry[] = week.data.entries;
  const display: DisplayEntry[] = entries.map((e) => ({ ...e, person: e.staff_name }));
  const classSubjects = chosen
    ? pickers.subjects.filter((s) => chosen.subjectIds.includes(s.id))
    : pickers.subjects;
  const subjectsFor = (entry?: TimetableEntry) =>
    entry?.subject_id && entry.subject_name && !classSubjects.some((s) => s.id === entry.subject_id)
      ? [...classSubjects, { id: entry.subject_id, name: entry.subject_name }]
      : classSubjects;
  const teachersFor = (entry?: TimetableEntry) =>
    entry?.staff_id && entry.staff_name && !teachers.some((x) => x.id === entry.staff_id)
      ? [...teachers, { id: entry.staff_id, name: entry.staff_name }]
      : teachers;

  const editing = manage ? entries.find((e) => e.id === uuidParam(editParam)) : undefined;
  const adding = manage && !editing ? addParam(addParamValue) : undefined;
  const formPanel =
    manage && (editing || adding) ? (
      <Card className="flex flex-col gap-3 border-s-4 border-s-primary">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <CardTitle className="text-base">
            {editing
              ? t("tt.editFor", { no: String(editing.period_no), day: t(`tt.day.${editing.weekday as Weekday}`) })
              : t("tt.addFor", { no: String(adding!.period), day: t(`tt.day.${adding!.weekday}`) })}
            <span className="font-medium text-muted-foreground">
              {" · "}
              {week.data.class_name} - {week.data.section_name}
            </span>
          </CardTitle>
          <Link href={officeTimetableHref(chosenId, day)} className={buttonVariants({ variant: "ghost" })}>
            {t("tt.back")}
          </Link>
        </div>
        {teachers.length === 0 ? <p className="text-sm text-muted-foreground">{t("tt.noTeachers")}</p> : null}
        <TimetableEntryForm
          idPrefix={editing ? `tt-edit-${editing.id}` : `tt-add-${adding!.weekday}-${adding!.period}`}
          sectionId={chosenId}
          subjects={subjectsFor(editing)}
          teachers={teachersFor(editing)}
          initial={editing}
          defaultWeekday={editing ? (editing.weekday as Weekday) : adding!.weekday}
          defaultPeriod={editing ? editing.period_no : adding!.period}
          defaultStart={suggestedTimes(entries, adding?.weekday ?? day, adding?.period ?? 1).start}
          defaultEnd={suggestedTimes(entries, adding?.weekday ?? day, adding?.period ?? 1).end}
        />
        {editing ? (
          <div className="border-t pt-3">
            <ActionButton
              action={deleteTimetableEntry}
              fields={{ entry_id: editing.id }}
              label={t("tt.delete")}
              variant="ghost"
              confirm
              danger
              lostMessage="tt.err.lost"
            />
          </div>
        ) : null}
      </Card>
    ) : null;

  const cellLink = (href: string, label: string, aria: string) => (
    <Link
      href={href}
      aria-label={aria}
      className="mt-1 flex min-h-11 items-center text-[13px] font-medium text-primary underline-offset-2 hover:underline print:hidden"
    >
      {label}
    </Link>
  );
  const dayEntries = display.filter((e) => e.weekday === day);
  const nextPeriod = Math.min(20, dayEntries.reduce((max, e) => Math.max(max, e.period_no), 0) + 1);

  return (
    <div className={shell}>
      {header}
      {sectionPicker}
      {!manage ? (
        <Card>
          <CardDescription>{t("tt.viewOnly")}</CardDescription>
        </Card>
      ) : null}
      {manage && !chosen ? (
        <Card role="alert">
          <CardDescription>{t("tt.noPickers")}</CardDescription>
        </Card>
      ) : null}
      {formPanel}

      {/* Phones: day chips + that day's periods (no side-scrolling grid). */}
      <div className="flex flex-col gap-3 md:hidden">
        <DayChips
          days={visibleDays(entries)}
          current={day}
          todayWeekday={todayWeekday}
          href={(d) => officeTimetableHref(chosenId, d)}
          label={t("tt.weekday")}
        />
        <h2 className="text-sm font-semibold">
          {t(`tt.day.${day}`)}
          <span className="font-medium text-muted-foreground">
            {" · "}
            {week.data.class_name} - {week.data.section_name}
          </span>
        </h2>
        {dayEntries.length === 0 ? (
          <p className="rounded-xl border border-dashed bg-card px-4 py-3 text-sm text-muted-foreground">{t("tt.noneDay")}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {dayEntries.map((entry) => (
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
                <span className="min-w-0 flex-1">
                  <PeriodText entry={entry} />
                  {manage
                    ? cellLink(
                        `${officeTimetableHref(chosenId, day)}&edit=${entry.id}`,
                        t("tt.edit"),
                        t("tt.editFor", { no: String(entry.period_no), day: t(`tt.day.${day}`) }),
                      )
                    : null}
                </span>
              </li>
            ))}
          </ul>
        )}
        {manage ? (
          <Link
            href={`${officeTimetableHref(chosenId, day)}&add=${day}-${nextPeriod}`}
            className={buttonVariants({ variant: "outline" })}
          >
            {t("tt.add")}
          </Link>
        ) : null}
      </div>

      {/* Desktop + print: the whole week at a glance. */}
      <div className="hidden md:block">
        {entries.length === 0 && !manage ? (
          <TimetableEmpty hint={t("tt.noneHint")} />
        ) : (
          <WeekGrid
            entries={display}
            todayWeekday={todayWeekday}
            minRows={manage ? 8 : 0}
            caption={`${t("tt.title")}: ${week.data.class_name} - ${week.data.section_name}`}
            cellExtra={
              manage
                ? (entry, weekday, period) =>
                    entry?.id
                      ? cellLink(
                          `${officeTimetableHref(chosenId, day)}&edit=${entry.id}`,
                          t("tt.edit"),
                          t("tt.editFor", { no: String(period), day: t(`tt.day.${weekday}`) }),
                        )
                      : cellLink(
                          `${officeTimetableHref(chosenId, day)}&add=${weekday}-${period}`,
                          `+ ${t("tt.add")}`,
                          t("tt.addFor", { no: String(period), day: t(`tt.day.${weekday}`) }),
                        )
                : undefined
            }
          />
        )}
      </div>
    </div>
  );
}
