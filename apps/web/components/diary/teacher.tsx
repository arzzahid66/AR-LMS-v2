import Link from "next/link";
import { DiaryCard } from "@/components/diary/bits";
import { DiaryEntryForm } from "@/components/diary/form";
import { PageHeader, Pill } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { requireUser } from "@/lib/auth/api";
import { loadDiaryPickers } from "@/lib/diary/pickers";
import {
  canWriteDiary,
  dateState,
  diaryDateParam,
  entryFor,
  schoolToday,
  shiftDate,
  teacherSlots,
} from "@/lib/diary/rules";
import { formatLongDate } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { cn } from "@/lib/utils";

/**
 * The teacher's diary day (`base` = the area this login came from): one card per
 * section + subject they may write, prefilled with the day's entry. Editable
 * today and yesterday; older days are locked, future days refused — the API
 * enforces the same window, this only shapes the screen.
 */
export async function TeacherDiaryPage({ base, date: dateParam }: { base: "/teacher/diary" | "/admin/my-diary"; date?: string }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const me = await requireUser(base);
  if (!can(me.permissions, "diary.view") && !canWriteDiary(me.permissions)) return <NoAccess />;
  const write = canWriteDiary(me.permissions);
  const today = schoolToday();
  const date = diaryDateParam(dateParam, today);
  const state = dateState(date, today);
  const get = { cache: "no-store" as const, signal: signal() };
  const [mine, entries, pickers] = await Promise.all([
    scall((c) => c.GET("/api/v1/students/teaching-assignments/me", get)),
    scall((c) =>
      c.GET("/api/v1/diary", { ...get, params: { query: { date_from: date, date_to: date, page: 1, page_size: 100 } } }),
    ),
    loadDiaryPickers(me),
  ]);
  const header = <PageHeader title={t("diary.title")} description={t("diary.teacher.desc")} />;
  const shell = "flex w-full flex-col gap-4 [overflow-wrap:anywhere]";
  const dayPicker = (
    <div className="flex flex-col gap-2">
      <form method="get" action={base} className="flex flex-wrap items-end gap-2">
        <div className="flex min-w-0 flex-1 flex-col gap-1 sm:max-w-56">
          <label htmlFor="diary-date" className="text-sm font-medium">
            {t("diary.date")}
          </label>
          <input id="diary-date" name="date" type="date" max={today} defaultValue={date} className={fieldClass} />
        </div>
        <Button type="submit" variant="outline">
          {t("diary.show")}
        </Button>
      </form>
      <nav aria-label={t("diary.date")} className="flex flex-wrap gap-2">
        {[
          { value: today, label: t("diary.today") },
          { value: shiftDate(today, -1), label: t("diary.yesterday") },
        ].map((day) => (
          <Link
            key={day.value}
            href={`${base}?date=${day.value}`}
            aria-current={date === day.value ? "true" : undefined}
            className={cn(buttonVariants({ variant: date === day.value ? "default" : "outline" }), "rounded-full")}
          >
            {day.label}
          </Link>
        ))}
        <span className="flex min-h-9 items-center text-sm font-medium text-muted-foreground">{formatLongDate(date, locale)}</span>
      </nav>
    </div>
  );

  if (mine.kind === "forbidden") {
    return (
      <div className={shell}>
        {header}
        <Card role="alert">
          <CardDescription>{t("diary.notLinked")}</CardDescription>
        </Card>
      </div>
    );
  }
  if (mine.kind !== "ok" || entries.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        {dayPicker}
        {mine.kind !== "ok" ? <LoadProblem result={mine} /> : entries.kind !== "ok" ? <LoadProblem result={entries} /> : null}
      </div>
    );
  }

  const slots = teacherSlots(mine.data.class_teacher_of, mine.data.teaching, pickers.classes, pickers.subjects);
  return (
    <div className={shell}>
      {header}
      {dayPicker}
      {state === "future" ? (
        <Card role="alert">
          <CardDescription>{t("diary.future")}</CardDescription>
        </Card>
      ) : null}
      {!write ? (
        <Card>
          <CardDescription>{t("diary.viewOnly")}</CardDescription>
        </Card>
      ) : null}
      {slots.length === 0 ? (
        <Card className="flex flex-col items-start gap-1">
          <CardTitle className="text-base">{t("diary.none")}</CardTitle>
          <CardDescription>
            {mine.data.class_teacher_of.length > 0 ? t("diary.noPickers") : t("diary.noSections")}
          </CardDescription>
        </Card>
      ) : (
        <ul className="flex flex-col gap-3">
          {slots.map((slot) => {
            const entry = entryFor(entries.data.items, slot.sectionId, slot.subjectId);
            const editable = write && state === "editable" && (entry?.editable ?? true);
            return (
              <li key={`${slot.sectionId}:${slot.subjectId}`}>
                <Card className="flex flex-col gap-3" data-testid="diary-slot">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <CardTitle className="min-w-0 text-base">
                      <bdi>{slot.subjectName}</bdi>
                      <span className="font-medium text-muted-foreground">
                        {" · "}
                        <bdi>
                          {slot.className} - {slot.sectionName}
                        </bdi>
                      </span>
                    </CardTitle>
                    <span className="flex flex-wrap items-center gap-1.5">
                      {slot.classTeacher ? <Pill>{t("diary.classTeacher")}</Pill> : null}
                      {state === "locked" || (entry && !entry.editable) ? <Pill tone="warn">{t("diary.locked")}</Pill> : null}
                    </span>
                  </div>
                  {editable ? (
                    <>
                      <DiaryEntryForm
                        idPrefix={`diary-${slot.sectionId}-${slot.subjectId}`}
                        today={today}
                        sectionId={slot.sectionId}
                        subjectId={slot.subjectId}
                        entryDate={date}
                        initial={entry}
                      />
                      <p className="text-xs text-muted-foreground">{t("diary.editableHint")}</p>
                    </>
                  ) : entry ? (
                    <>
                      <DiaryCard entry={entry} bare />
                      {state === "locked" ? <p className="text-xs text-muted-foreground">{t("diary.lockedHint")}</p> : null}
                    </>
                  ) : (
                    <p className="text-sm text-muted-foreground">{t("diary.noneDay")}</p>
                  )}
                </Card>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}
