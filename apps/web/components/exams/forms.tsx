"use client";

import { useT } from "@/components/locale-provider";
import { useActionState, useMemo, useState } from "react";
import { FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { saveExam, saveMarks, savePaper } from "@/lib/exams/actions";
import { initialAuthState } from "@/lib/auth/form-state";
import type { ExamSessionChoice } from "@/lib/exams/pickers";
import {
  DEFAULT_BANDS,
  NAME_MAX,
  enteredCount,
  examSchema,
  formatMarks,
  loadedExamFields,
  loadedMarkEntries,
  loadedPaperFields,
  marksBody,
  paperSchema,
  parseBands,
  sortBands,
  type Exam,
  type MarkEntry,
  type MarkRow,
  type Paper,
} from "@/lib/exams/rules";
import type { TimetableSectionChoice, TimetableSubjectChoice } from "@/lib/timetable/pickers";
import { cn } from "@/lib/utils";

type BandRow = { min: string; label: string };

const bandRowsOf = (exam?: Exam): BandRow[] =>
  sortBands(exam?.grade_bands ?? DEFAULT_BANDS).map((b) => ({ min: formatMarks(b.min_percent), label: b.label }));

/**
 * Create or edit an exam: name (the term/type), session, class-position
 * toggle and the grade-bands editor. Bands travel as one JSON field; the
 * same plain-words check runs here and again in the server action.
 */
export function ExamForm({
  idPrefix,
  sessions,
  initial,
}: {
  idPrefix: string;
  sessions: ExamSessionChoice[];
  initial?: Exam;
}) {
  const t = useT();
  const schema = useMemo(() => examSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(saveExam, schema);
  const [name, setName] = useState(initial?.name ?? "");
  const [sessionId, setSessionId] = useState(initial?.session_id ?? sessions[0]?.id ?? "");
  const [position, setPosition] = useState(initial?.position_enabled ?? true);
  const [bands, setBands] = useState<BandRow[]>(() => bandRowsOf(initial));
  const id = (field: string) => `${idPrefix}-${field}`;
  const bandsError = "error" in parseBands(bands) ? t("ex.err.bands") : undefined;

  // A refused save returns what was submitted: put it back in the fields.
  const [seenState, setSeenState] = useState(state);
  const [formKey, setFormKey] = useState(0);
  if (state !== seenState) {
    setSeenState(state);
    const v = state.values;
    if (v && !state.done) {
      setFormKey((k) => k + 1);
      if (v.name !== undefined) setName(v.name);
      if (v.session_id) setSessionId(v.session_id);
      setPosition(v.position_enabled === "on");
      try {
        const rows = JSON.parse(v.grade_bands ?? "[]") as BandRow[];
        if (Array.isArray(rows) && rows.length > 0) setBands(rows);
      } catch {
        // keep the rows on screen
      }
    }
  }

  const setBand = (index: number, patch: Partial<BandRow>) =>
    setBands((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  return (
    <form key={formKey} action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <input type="hidden" name="exam_id" value={initial?.id ?? ""} />
      <input type="hidden" name="grade_bands" value={JSON.stringify(bands)} />
      {/* The session/name/position this page loaded, so a stale page cannot
          put back an old name or toggle: the API answers 409 if it changed. */}
      <input
        type="hidden"
        name="expected_exam"
        value={JSON.stringify(initial ? loadedExamFields(initial) : null)}
      />
      {/* The band list this page loaded, so a stale page cannot put back a
          removed band or an old minimum: the API answers 409 if it changed. */}
      <input
        type="hidden"
        name="expected_grade_bands"
        value={JSON.stringify(sortBands(initial?.grade_bands ?? []))}
      />

      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={id("name")} label={t("ex.name")} error={errors.name} hint={t("ex.nameHint")}>
          <input
            name="name"
            dir="auto"
            maxLength={NAME_MAX}
            value={name}
            onChange={(e) => setName(e.target.value)}
            className={fieldClass}
            {...fieldAria(id("name"), errors.name)}
          />
        </FormField>
        <FormField id={id("session")} label={t("ex.session")} error={errors.session_id}>
          <select
            name="session_id"
            value={sessionId}
            onChange={(e) => setSessionId(e.target.value)}
            className={fieldClass}
            {...fieldAria(id("session"), errors.session_id)}
          >
            <option value="">{t("ex.sessionPick")}</option>
            {sessions.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
            {initial && !sessions.some((s) => s.id === initial.session_id) ? (
              <option value={initial.session_id}>{initial.session_name}</option>
            ) : null}
          </select>
        </FormField>
      </div>

      <label className="flex min-h-11 cursor-pointer items-center gap-3 rounded-md border bg-muted/50 px-3 text-sm font-medium">
        <input
          type="checkbox"
          name="position_enabled"
          checked={position}
          onChange={(e) => setPosition(e.target.checked)}
          className="size-5 shrink-0 accent-[var(--primary)]"
        />
        <span>
          {t("ex.position")}
          <span className="block text-xs font-normal text-muted-foreground">{t("ex.positionHint")}</span>
        </span>
      </label>

      <fieldset className="flex flex-col gap-2 rounded-md border p-3">
        <legend className="px-1 text-sm font-semibold">{t("ex.bands")}</legend>
        <p className="text-xs text-muted-foreground">{t("ex.bandsHint")}</p>
        {bands.map((band, index) => (
          <div key={index} className="flex items-end gap-2">
            <div className="w-24 shrink-0">
              <label htmlFor={id(`band-min-${index}`)} className="text-xs font-medium text-muted-foreground">
                {t("ex.bandMin")}
              </label>
              <input
                id={id(`band-min-${index}`)}
                type="number"
                inputMode="decimal"
                min={0}
                max={100}
                step="any"
                value={band.min}
                onChange={(e) => setBand(index, { min: e.target.value })}
                className={fieldClass}
              />
            </div>
            <div className="min-w-0 flex-1">
              <label htmlFor={id(`band-label-${index}`)} className="text-xs font-medium text-muted-foreground">
                {t("ex.bandLabel")}
              </label>
              <input
                id={id(`band-label-${index}`)}
                dir="auto"
                maxLength={20}
                value={band.label}
                onChange={(e) => setBand(index, { label: e.target.value })}
                className={fieldClass}
              />
            </div>
            <Button
              type="button"
              variant="ghost"
              aria-label={t("ex.bandRemove", { label: band.label || String(index + 1) })}
              disabled={bands.length <= 1}
              onClick={() => setBands((rows) => rows.filter((_, i) => i !== index))}
              className="shrink-0 px-3"
            >
              ✕
            </Button>
          </div>
        ))}
        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            disabled={bands.length >= 20}
            onClick={() => setBands((rows) => [...rows, { min: "", label: "" }])}
          >
            {t("ex.bandAdd")}
          </Button>
          {bandsError ? (
            <p role="alert" className="text-sm font-medium text-danger-foreground">
              {bandsError}
            </p>
          ) : null}
        </div>
      </fieldset>

      <FormAlert message={formError} />
      {state.done ? (
        <p role="status" className="rounded-md bg-success px-3 py-2 text-sm font-medium text-success-foreground">
          {t("sch.saved")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="self-start px-6">
        {pending ? t("sch.saving") : initial ? t("ex.saveChanges") : t("ex.create")}
      </Button>
    </form>
  );
}

/** Add or edit one date-sheet paper (section, subject, date, time, marks). */
export function PaperForm({
  idPrefix,
  examId,
  sections,
  subjects,
  initial,
  defaultSectionId,
}: {
  idPrefix: string;
  examId: string;
  sections: TimetableSectionChoice[];
  subjects: TimetableSubjectChoice[];
  initial?: Paper;
  defaultSectionId?: string;
}) {
  const t = useT();
  const schema = useMemo(() => paperSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(savePaper, schema);
  const [sectionId, setSectionId] = useState(initial?.section_id ?? defaultSectionId ?? sections[0]?.id ?? "");
  const [subjectId, setSubjectId] = useState(initial?.subject_id ?? "");
  const [date, setDate] = useState(initial?.exam_date ?? "");
  const [start, setStart] = useState(initial ? initial.start_time.slice(0, 5) : "09:00");
  const [end, setEnd] = useState(initial ? initial.end_time.slice(0, 5) : "11:00");
  const [total, setTotal] = useState(initial ? formatMarks(initial.total_marks) : "100");
  const [pass, setPass] = useState(initial ? formatMarks(initial.pass_marks) : "33");
  const id = (field: string) => `${idPrefix}-${field}`;

  const section = sections.find((s) => s.id === sectionId);
  const classSubjects = section ? subjects.filter((s) => section.subjectIds.includes(s.id)) : subjects;
  const subjectChoices =
    initial && !classSubjects.some((s) => s.id === initial.subject_id)
      ? [...classSubjects, { id: initial.subject_id, name: initial.subject_name }]
      : classSubjects;

  const [seenState, setSeenState] = useState(state);
  const [formKey, setFormKey] = useState(0);
  if (state !== seenState) {
    setSeenState(state);
    const v = state.values;
    if (v && !state.done) {
      setFormKey((k) => k + 1);
      if (v.section_id) setSectionId(v.section_id);
      if (v.subject_id) setSubjectId(v.subject_id);
      if (v.exam_date) setDate(v.exam_date);
      if (v.start_time) setStart(v.start_time);
      if (v.end_time) setEnd(v.end_time);
      if (v.total_marks) setTotal(v.total_marks);
      if (v.pass_marks) setPass(v.pass_marks);
    }
  }

  return (
    <form key={formKey} action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <input type="hidden" name="exam_id" value={examId} />
      <input type="hidden" name="paper_id" value={initial?.id ?? ""} />
      {/* The paper this page loaded, so a stale page cannot put back an old
          total/pass mark (or section/subject/date): the API answers 409 if
          another admin changed it since. Create sends none. */}
      {initial ? (
        <input type="hidden" name="expected_paper" value={JSON.stringify(loadedPaperFields(initial))} />
      ) : null}
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={id("section")} label={t("ex.section")} error={errors.section_id}>
          <select
            name="section_id"
            value={sectionId}
            onChange={(e) => {
              setSectionId(e.target.value);
              setSubjectId("");
            }}
            className={fieldClass}
            {...fieldAria(id("section"), errors.section_id)}
          >
            <option value="">{t("ex.sectionPick")}</option>
            {sections.map((s) => (
              <option key={s.id} value={s.id}>
                {s.className} - {s.name}
              </option>
            ))}
            {initial && !sections.some((s) => s.id === initial.section_id) ? (
              <option value={initial.section_id}>
                {initial.class_name} - {initial.section_name}
              </option>
            ) : null}
          </select>
        </FormField>
        <FormField id={id("subject")} label={t("ex.subject")} error={errors.subject_id}>
          <select
            name="subject_id"
            value={subjectId}
            onChange={(e) => setSubjectId(e.target.value)}
            className={fieldClass}
            {...fieldAria(id("subject"), errors.subject_id)}
          >
            <option value="">{t("ex.subjectPick")}</option>
            {subjectChoices.map((s) => (
              <option key={s.id} value={s.id}>
                {s.name}
              </option>
            ))}
          </select>
        </FormField>
        <FormField id={id("date")} label={t("ex.date")} error={errors.exam_date}>
          <input
            name="exam_date"
            type="date"
            value={date}
            onChange={(e) => setDate(e.target.value)}
            className={fieldClass}
            {...fieldAria(id("date"), errors.exam_date)}
          />
        </FormField>
        <div className="grid grid-cols-2 gap-3">
          <FormField id={id("start")} label={t("ex.start")} error={errors.start_time}>
            <input
              name="start_time"
              type="time"
              value={start}
              onChange={(e) => setStart(e.target.value)}
              className={fieldClass}
              {...fieldAria(id("start"), errors.start_time)}
            />
          </FormField>
          <FormField id={id("end")} label={t("ex.end")} error={errors.end_time}>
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
        <div className="grid grid-cols-2 gap-3">
          <FormField id={id("total")} label={t("ex.totalMarks")} error={errors.total_marks}>
            <input
              name="total_marks"
              type="number"
              inputMode="decimal"
              min={0}
              step="any"
              value={total}
              onChange={(e) => setTotal(e.target.value)}
              className={fieldClass}
              {...fieldAria(id("total"), errors.total_marks)}
            />
          </FormField>
          <FormField id={id("pass")} label={t("ex.passMarks")} error={errors.pass_marks}>
            <input
              name="pass_marks"
              type="number"
              inputMode="decimal"
              min={0}
              step="any"
              value={pass}
              onChange={(e) => setPass(e.target.value)}
              className={fieldClass}
              {...fieldAria(id("pass"), errors.pass_marks)}
            />
          </FormField>
        </div>
      </div>
      <FormAlert message={formError} />
      {state.done ? (
        <p role="status" className="rounded-md bg-success px-3 py-2 text-sm font-medium text-success-foreground">
          {t("sch.saved")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="self-start px-6">
        {pending ? t("sch.saving") : initial ? t("ex.saveChanges") : t("ex.savePaper")}
      </Button>
    </form>
  );
}

/**
 * The marks-entry sheet: the whole roster, obtained marks or absent per
 * student, one bulk save. A mark outside 0–total refuses the whole save in
 * plain words (the API checks again); absent clears the mark.
 */
export function MarksForm({
  examId,
  paper,
  entries,
  locked,
}: {
  examId: string;
  paper: Paper;
  entries: MarkEntry[];
  locked: boolean;
}) {
  const t = useT();
  const [rows, setRows] = useState<MarkRow[]>(() =>
    entries.map((e) => ({
      enrollment_id: e.enrollment_id,
      obtained: e.obtained_marks === null ? "" : formatMarks(e.obtained_marks),
      absent: e.is_absent,
    })),
  );
  const [localError, setLocalError] = useState<string | undefined>(undefined);
  const [state, formAction, pending] = useActionState(saveMarks, initialAuthState);
  const done = enteredCount(rows);
  // The marks this page loaded (from the server entries, never the typed
  // rows): the save names them back so a stale sheet is refused instead of
  // putting old marks over someone else's newer ones.
  const loaded = loadedMarkEntries(entries);
  const invalid = marksBody(rows, paper.total_marks, loaded) === null;

  const setRow = (index: number, patch: Partial<MarkRow>) =>
    setRows((current) => current.map((row, i) => (i === index ? { ...row, ...patch } : row)));

  return (
    <form
      action={formAction}
      noValidate
      onSubmit={(event) => {
        if (invalid) {
          event.preventDefault();
          setLocalError(t("ex.err.marks", { total: formatMarks(paper.total_marks) }));
        } else {
          setLocalError(undefined);
        }
      }}
      className="flex flex-col gap-3"
    >
      <input type="hidden" name="exam_id" value={examId} />
      <input type="hidden" name="paper_id" value={paper.id} />
      <input type="hidden" name="total_marks" value={String(paper.total_marks)} />
      <input type="hidden" name="marks" value={JSON.stringify(rows)} />
      <input type="hidden" name="expected_marks" value={JSON.stringify(loaded)} />

      <p className="text-sm font-medium text-muted-foreground" role="status">
        {t("ex.enteredCount", { done: String(done), count: String(rows.length) })}
      </p>

      <ul className="flex flex-col gap-2">
        {entries.map((entry, index) => {
          const row = rows[index]!;
          const over =
            !row.absent && row.obtained.trim() !== "" && (Number(row.obtained) < 0 || Number(row.obtained) > paper.total_marks || !Number.isFinite(Number(row.obtained)));
          return (
            <li
              key={entry.enrollment_id}
              className="flex flex-wrap items-center gap-x-3 gap-y-2 rounded-xl border bg-card p-3 shadow-sm"
              data-testid="marks-row"
            >
              <span className="flex size-9 shrink-0 items-center justify-center rounded-full bg-muted text-sm font-bold tabular-nums">
                {entry.roll_no ?? "—"}
              </span>
              <span className="min-w-0 flex-1 basis-32">
                <span className="block break-words font-medium"><bdi>{entry.student_name}</bdi></span>
                <span className="block text-xs text-muted-foreground">{entry.admission_no}</span>
              </span>
              <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
                <input
                  type="checkbox"
                  checked={row.absent}
                  disabled={locked}
                  onChange={(e) => setRow(index, { absent: e.target.checked, obtained: e.target.checked ? "" : row.obtained })}
                  aria-label={t("ex.absentFor", { name: entry.student_name })}
                  className="size-5 shrink-0 accent-[var(--primary)]"
                />
                {t("ex.absent")}
              </label>
              <span className="flex items-center gap-1.5">
                <input
                  type="number"
                  inputMode="decimal"
                  min={0}
                  max={paper.total_marks}
                  step="any"
                  value={row.absent ? "" : row.obtained}
                  disabled={locked || row.absent}
                  onChange={(e) => setRow(index, { obtained: e.target.value })}
                  aria-label={t("ex.obtainedFor", { name: entry.student_name, total: formatMarks(paper.total_marks) })}
                  aria-invalid={over || undefined}
                  placeholder="—"
                  className={cn(fieldClass, "w-24 text-center tabular-nums", over && "border-danger-foreground")}
                />
                <span className="text-sm text-muted-foreground">/ {formatMarks(paper.total_marks)}</span>
              </span>
            </li>
          );
        })}
      </ul>

      <FormAlert message={localError ?? state.error} />
      {state.done ? (
        <p role="status" className="rounded-md bg-success px-3 py-2 text-sm font-medium text-success-foreground">
          {t("sch.saved")}
        </p>
      ) : null}
      {locked ? null : (
        <Button type="submit" disabled={pending} className="self-start px-6">
          {pending ? t("sch.saving") : t("ex.saveMarks")}
        </Button>
      )}
    </form>
  );
}
