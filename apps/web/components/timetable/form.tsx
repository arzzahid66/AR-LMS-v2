"use client";

import { useT } from "@/components/locale-provider";
import { useMemo, useState } from "react";
import { FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { saveTimetableEntry } from "@/lib/timetable/actions";
import type { TimetableSubjectChoice, TimetableTeacherChoice } from "@/lib/timetable/pickers";
import {
  LABEL_MAX,
  MAX_PERIOD,
  ROOM_MAX,
  WEEKDAYS,
  timetableSchema,
  type TimetableEntry,
  type Weekday,
} from "@/lib/timetable/rules";
import { cn } from "@/lib/utils";

type Props = {
  /** Unique per form on the page, so field ids never clash between cells. */
  idPrefix: string;
  sectionId: string;
  /** Subjects taught in this section's class only (the API refuses others). */
  subjects: TimetableSubjectChoice[];
  /** Active teachers of this section's branch only. */
  teachers: TimetableTeacherChoice[];
  /** Edit this entry; omit to add a new period at the defaults. */
  initial?: TimetableEntry;
  defaultWeekday: Weekday;
  defaultPeriod: number;
  defaultStart: string;
  defaultEnd: string;
};

/**
 * Add or edit one weekly period. A clash (section/teacher overlap, period
 * number taken) comes back from the API as a plain-words alert above the
 * save button; nothing is saved until it fits.
 */
export function TimetableEntryForm({
  idPrefix,
  sectionId,
  subjects,
  teachers,
  initial,
  defaultWeekday,
  defaultPeriod,
  defaultStart,
  defaultEnd,
}: Props) {
  const t = useT();
  const schema = useMemo(() => timetableSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(saveTimetableEntry, schema);
  const hhmm = (value: string | undefined, fallback: string) => (value ? value.slice(0, 5) : fallback);
  const [isBreak, setIsBreak] = useState(initial?.is_break ?? false);
  const [start, setStart] = useState(hhmm(initial?.start_time, defaultStart));
  const [end, setEnd] = useState(hhmm(initial?.end_time, defaultEnd));
  const [subject, setSubject] = useState(initial?.subject_id ?? "");
  const [teacher, setTeacher] = useState(initial?.staff_id ?? "");
  // Controlled, so a clash refusal (server re-render) keeps what was typed.
  const [weekday, setWeekday] = useState(String(initial?.weekday ?? defaultWeekday));
  const [period, setPeriod] = useState(String(initial?.period_no ?? defaultPeriod));
  const [room, setRoom] = useState(initial?.room ?? "");
  const [label, setLabel] = useState(initial?.label ?? "");
  const id = (name: string) => `${idPrefix}-${name}`;
  // A refused save (clash, validation) returns what was submitted: put it back
  // in the fields so the office only changes the one thing that clashed.
  const [seenState, setSeenState] = useState(state);
  const [formKey, setFormKey] = useState(0);
  if (state !== seenState) {
    setSeenState(state);
    const v = state.values;
    if (v && !state.done) {
      // React resets the form after an action; remounting puts the values back.
      setFormKey((k) => k + 1);
      setIsBreak(v.is_break === "on");
      setSubject(v.subject_id ?? "");
      setTeacher(v.staff_id ?? "");
      if (v.weekday) setWeekday(v.weekday);
      if (v.period_no) setPeriod(v.period_no);
      if (v.start_time) setStart(v.start_time);
      if (v.end_time) setEnd(v.end_time);
      setRoom(v.room ?? "");
      setLabel(v.label ?? "");
    }
  }

  return (
    <form key={formKey} action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <input type="hidden" name="entry_id" value={initial?.id ?? ""} />
      <input type="hidden" name="section_id" value={sectionId} />

      <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border bg-muted/50 px-3 text-sm font-medium">
        <input
          type="checkbox"
          name="is_break"
          checked={isBreak}
          onChange={(e) => {
            setIsBreak(e.target.checked);
            if (e.target.checked) {
              setSubject("");
              setTeacher("");
            }
          }}
          className="size-5 shrink-0 accent-[var(--primary)]"
        />
        <span>
          {t("tt.break")}
          <span className="block text-xs font-normal text-muted-foreground">{t("tt.breakHint")}</span>
        </span>
      </label>

      <div className={cn("grid gap-3 sm:grid-cols-2", isBreak && "hidden")}>
        <FormField id={id("subject")} label={t("tt.subject")} error={errors.subject_id}>
          <select
            name="subject_id"
            value={subject}
            onChange={(e) => setSubject(e.target.value)}
            className={fieldClass}
            {...fieldAria(id("subject"), errors.subject_id)}
          >
            <option value="">{t("tt.subjectPick")}</option>
            {subjects.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </FormField>
        <FormField id={id("teacher")} label={t("tt.teacher")} error={errors.staff_id}>
          <select
            name="staff_id"
            value={teacher}
            onChange={(e) => setTeacher(e.target.value)}
            className={fieldClass}
            {...fieldAria(id("teacher"), errors.staff_id)}
          >
            <option value="">{t("tt.teacherPick")}</option>
            {teachers.map((teacherOption) => (
              <option key={teacherOption.id} value={teacherOption.id}>
                {teacherOption.name}
              </option>
            ))}
          </select>
        </FormField>
      </div>

      <div className="grid grid-cols-2 gap-3">
        <FormField id={id("weekday")} label={t("tt.weekday")} error={errors.weekday}>
          <select
            name="weekday"
            value={weekday}
            onChange={(e) => setWeekday(e.target.value)}
            className={fieldClass}
            {...fieldAria(id("weekday"), errors.weekday)}
          >
            {WEEKDAYS.map((day) => (
              <option key={day} value={day}>
                {t(`tt.day.${day}`)}
              </option>
            ))}
          </select>
        </FormField>
        <FormField id={id("period")} label={t("tt.periodNo")} error={errors.period_no}>
          <input
            name="period_no"
            type="number"
            inputMode="numeric"
            min={1}
            max={MAX_PERIOD}
            value={period}
            onChange={(e) => setPeriod(e.target.value)}
            className={fieldClass}
            {...fieldAria(id("period"), errors.period_no)}
          />
        </FormField>
        <FormField id={id("start")} label={t("tt.start")} error={errors.start_time}>
          <input
            name="start_time"
            type="time"
            value={start}
            onChange={(e) => setStart(e.target.value)}
            className={fieldClass}
            {...fieldAria(id("start"), errors.start_time)}
          />
        </FormField>
        <FormField id={id("end")} label={t("tt.end")} error={errors.end_time}>
          <input
            name="end_time"
            type="time"
            value={end}
            onChange={(e) => setEnd(e.target.value)}
            className={fieldClass}
            {...fieldAria(id("end"), errors.end_time)}
          />
        </FormField>
      </div>

      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={id("room")} label={t("tt.room")} error={errors.room}>
          <input
            name="room"
            dir="auto"
            maxLength={ROOM_MAX}
            value={room}
            onChange={(e) => setRoom(e.target.value)}
            className={fieldClass}
            {...fieldAria(id("room"), errors.room)}
          />
        </FormField>
        {isBreak ? (
          <FormField id={id("label")} label={t("tt.breakLabel")} error={errors.label}>
            <input
              name="label"
              dir="auto"
              maxLength={LABEL_MAX}
              value={label}
              onChange={(e) => setLabel(e.target.value)}
              className={fieldClass}
              {...fieldAria(id("label"), errors.label)}
            />
          </FormField>
        ) : (
          <input type="hidden" name="label" value={initial?.is_break ? "" : label} />
        )}
      </div>

      <FormAlert message={formError} />
      {state.done ? (
        <p role="status" className="rounded-md bg-success px-3 py-2 text-sm font-medium text-success-foreground">
          {t("sch.saved")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="self-start px-6">
        {pending ? t("sch.saving") : initial ? t("tt.saveChanges") : t("tt.save")}
      </Button>
    </form>
  );
}
