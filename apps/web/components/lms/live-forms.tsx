"use client";

import { useT } from "@/components/locale-provider";
import { useEffect, useMemo, useState } from "react";
import { FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { ActionButton } from "@/components/school/action-button";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import {
  cancelLiveClass,
  cancelLiveClassSeries,
  loadLiveRoster,
  saveLiveClass,
  type RosterStudent,
} from "@/lib/lms/live-actions";
import { liveClassSchema, pktLocalValue, type LiveClass } from "@/lib/lms/live-rules";
import { cn } from "@/lib/utils";

export type LiveSlot = { sectionId: string; subjectId: string; label: string };
export type LiveOption = { id: string; label: string };

/**
 * Schedule a live class, or edit the one passed in. Creating picks the
 * target first: a teacher picks one of their assigned section +
 * subject slots; the office picks section, subject and teacher. An
 * edit never moves section/subject/teacher (cancel + re-create).
 * Times are Pakistan wall time, like every other screen shows.
 */
export function LiveClassForm({
  session,
  slots,
  sections,
  subjects,
  teachers,
}: {
  session?: LiveClass;
  /** Teacher: own assigned slots. Office: leave empty and pass the pickers. */
  slots?: LiveSlot[];
  sections?: LiveOption[];
  subjects?: LiveOption[];
  teachers?: LiveOption[];
}) {
  const t = useT();
  const schema = useMemo(() => liveClassSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(
    keepOnFailure(t, saveLiveClass, "live.err.lost"),
    schema,
  );
  const id = session ? `live-class-${session.id}` : "live-class-new";
  const office = !session && !slots;
  const [sectionId, setSectionId] = useState(
    session?.section_id ?? slots?.[0]?.sectionId ?? sections?.[0]?.id ?? "",
  );
  const [repeat, setRepeat] = useState<"once" | "weekly">("once");
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
      <input type="hidden" name="session_id" value={session?.id ?? ""} />
      {session ? (
        <>
          <input type="hidden" name="section_id" value={session.section_id} />
          <input type="hidden" name="subject_id" value={session.subject_id} />
          <input type="hidden" name="teacher_id" value={session.teacher_id} />
        </>
      ) : null}
      {!session && slots ? (
        <FormField id={`${id}-slot`} label={`${t("live.section")} · ${t("live.subject")}`} error={errors.section_id}>
          <select
            name="slot"
            className={fieldClass}
            defaultValue={slots.length > 0 ? `${slots[0].sectionId}:${slots[0].subjectId}` : ""}
            onChange={(event) => {
              const [sectionId, subjectId] = event.target.value.split(":");
              const form = event.target.form;
              if (!form) return;
              (form.elements.namedItem("section_id") as HTMLInputElement).value = sectionId ?? "";
              setSectionId(sectionId ?? "");
              (form.elements.namedItem("subject_id") as HTMLInputElement).value = subjectId ?? "";
            }}
          >
            {slots.map((slot) => (
              <option key={`${slot.sectionId}:${slot.subjectId}`} value={`${slot.sectionId}:${slot.subjectId}`}>
                {slot.label}
              </option>
            ))}
          </select>
          <input type="hidden" name="section_id" defaultValue={slots[0]?.sectionId ?? ""} />
          <input type="hidden" name="subject_id" defaultValue={slots[0]?.subjectId ?? ""} />
          <input type="hidden" name="teacher_id" value="" />
        </FormField>
      ) : null}
      {office ? (
        <div className="grid gap-3 sm:grid-cols-3">
          <FormField id={`${id}-section`} label={t("live.section")} error={errors.section_id}>
            <select
              name="section_id"
              className={fieldClass}
              defaultValue={sections?.[0]?.id ?? ""}
              onChange={(event) => setSectionId(event.target.value)}
            >
              {(sections ?? []).map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </FormField>
          <FormField id={`${id}-subject`} label={t("live.subject")} error={errors.subject_id}>
            <select name="subject_id" className={fieldClass} defaultValue={subjects?.[0]?.id ?? ""}>
              {(subjects ?? []).map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </FormField>
          <FormField id={`${id}-teacher`} label={t("live.teacher")} hint={t("live.pickTeacher")} error={errors.teacher_id}>
            <select name="teacher_id" className={fieldClass} defaultValue={teachers?.[0]?.id ?? ""}>
              {(teachers ?? []).map((option) => (
                <option key={option.id} value={option.id}>
                  {option.label}
                </option>
              ))}
            </select>
          </FormField>
        </div>
      ) : null}
      <FormField id={`${id}-title`} label={t("live.titleField")} error={errors.title}>
        <input
          name="title"
          dir="auto"
          defaultValue={session?.title ?? ""}
          className={fieldClass}
          {...fieldAria(`${id}-title`, errors.title)}
        />
      </FormField>
      <FormField id={`${id}-url`} label={t("live.meetingUrl")} hint={t("live.meetingHint")} error={errors.meeting_url}>
        <input
          name="meeting_url"
          type="url"
          inputMode="url"
          dir="ltr"
          placeholder="https://meet.google.com/abc-defg-hij"
          defaultValue={session?.meeting_url ?? ""}
          className={fieldClass}
          {...fieldAria(`${id}-url`, errors.meeting_url)}
        />
      </FormField>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={`${id}-starts`} label={t("live.starts")} hint={t("live.timeHint")} error={errors.starts_at}>
          <input
            name="starts_at"
            type="datetime-local"
            dir="ltr"
            defaultValue={session ? pktLocalValue(session.starts_at) : ""}
            className={fieldClass}
            {...fieldAria(`${id}-starts`, errors.starts_at)}
          />
        </FormField>
        <FormField id={`${id}-ends`} label={t("live.ends")} error={errors.ends_at}>
          <input
            name="ends_at"
            type="datetime-local"
            dir="ltr"
            defaultValue={session ? pktLocalValue(session.ends_at) : ""}
            className={fieldClass}
            {...fieldAria(`${id}-ends`, errors.ends_at)}
          />
        </FormField>
      </div>
      {!session ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium">{t("live.repeat")}</legend>
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("live.repeat")}>
            {(
              [
                ["once", t("live.repeatOnce")],
                ["weekly", t("live.repeatWeekly")],
              ] as const
            ).map(([value, label]) => (
              <label
                key={value}
                className={cn(
                  "flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-3 text-sm font-medium transition",
                  repeat === value
                    ? "border-primary bg-primary/10 text-foreground"
                    : "bg-background text-muted-foreground hover:bg-muted",
                )}
              >
                <input
                  type="radio"
                  name="repeat"
                  value={value}
                  checked={repeat === value}
                  onChange={() => setRepeat(value)}
                  className="size-4 accent-primary"
                />
                {label}
              </label>
            ))}
          </div>
          {repeat === "weekly" ? (
            <FormField
              id={`${id}-occurrences`}
              label={t("live.occurrences")}
              hint={t("live.occurrencesHint")}
              error={errors.occurrences}
            >
              <input
                name="occurrences"
                type="number"
                inputMode="numeric"
                min={2}
                max={52}
                defaultValue={8}
                className={fieldClass}
                {...fieldAria(`${id}-occurrences`, errors.occurrences)}
              />
            </FormField>
          ) : (
            <input type="hidden" name="occurrences" value="8" />
          )}
        </fieldset>
      ) : session.series_id ? (
        <fieldset className="flex flex-col gap-2">
          <legend className="text-sm font-medium">{t("live.applyScope")}</legend>
          <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("live.applyScope")}>
            {(
              [
                ["single", t("live.applySingle")],
                ["future", t("live.applyFuture")],
              ] as const
            ).map(([value, label]) => (
              <label
                key={value}
                className="flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border bg-background px-3 text-sm font-medium text-muted-foreground transition has-checked:border-primary has-checked:bg-primary/10 has-checked:text-foreground"
              >
                <input
                  type="radio"
                  name="apply_scope"
                  value={value}
                  defaultChecked={value === "single"}
                  className="size-4 accent-primary"
                />
                {label}
              </label>
            ))}
          </div>
        </fieldset>
      ) : null}
      <AudiencePicker id={id} session={session} sectionId={sectionId} error={errors.student_ids} />
      <FormField id={`${id}-notes`} label={t("live.notes")} error={errors.notes}>
        <textarea
          name="notes"
          dir="auto"
          rows={2}
          defaultValue={session?.notes ?? ""}
          className={cn(fieldClass, "h-auto py-2 leading-relaxed")}
          {...fieldAria(`${id}-notes`, errors.notes)}
        />
      </FormField>
      <FormAlert message={formError} />
      {state.done ? (
        <p role="status" className="text-sm font-medium text-primary">
          {t("live.saved")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="min-h-11 self-start px-6">
        {pending ? t("live.saving") : t("live.save")}
      </Button>
    </form>
  );
}

/** Cancel one class, behind the two-tap confirm; the API guards the state. */
export function LiveCancel({ session }: { session: LiveClass }) {
  const t = useT();
  if (session.status === "cancelled" || session.status === "completed") return null;
  return (
    <div className="flex flex-col gap-1">
      <div className="flex">
        <ActionButton
          action={cancelLiveClass}
          fields={{ session_id: session.id }}
          label={t("live.cancelClass")}
          variant="outline"
          confirm
          danger
          lostMessage="live.err.lost"
        />
      </div>
      <p className="text-xs text-muted-foreground">{t("live.cancelHint")}</p>
      {session.series_id ? (
        <>
          <div className="mt-2 flex">
            <ActionButton
              action={cancelLiveClassSeries}
              fields={{ session_id: session.id }}
              label={t("live.cancelSeries")}
              variant="outline"
              confirm
              danger
              lostMessage="live.err.lost"
            />
          </div>
          <p className="text-xs text-muted-foreground">{t("live.cancelSeriesHint")}</p>
        </>
      ) : null}
    </div>
  );
}

/**
 * Who the class goes to: the whole section, or selected students
 * (only their parents see it on the parent app). The roster loads
 * for the section picked above; checkboxes submit as student_ids.
 */
function AudiencePicker({
  id,
  session,
  sectionId,
  error,
}: {
  id: string;
  session?: LiveClass;
  sectionId: string;
  error?: string;
}) {
  const t = useT();
  const [audience, setAudience] = useState<"section" | "selected">(
    session?.audience ?? "section",
  );
  const [selected, setSelected] = useState<Set<string>>(
    () => new Set(session?.recipient_ids ?? []),
  );
  const [loaded, setLoaded] = useState<{ section: string; rows: RosterStudent[] } | null>(null);
  const roster = loaded?.section === sectionId ? loaded.rows : null;
  const [query, setQuery] = useState("");

  useEffect(() => {
    if (audience !== "selected" || !sectionId) return;
    let live = true;
    loadLiveRoster(sectionId).then((rows) => {
      if (live) setLoaded({ section: sectionId, rows });
    });
    return () => {
      live = false;
    };
  }, [audience, sectionId]);

  const visible = (roster ?? []).filter((student) => {
    const q = query.trim().toLowerCase();
    return (
      !q ||
      student.name.toLowerCase().includes(q) ||
      student.admission_no.toLowerCase().includes(q)
    );
  });

  return (
    <fieldset className="flex flex-col gap-2">
      <legend className="text-sm font-medium">{t("live.audience")}</legend>
      <p className="text-xs text-muted-foreground">{t("live.audienceHint")}</p>
      <div className="grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("live.audience")}>
        {(
          [
            ["section", t("live.audienceSection")],
            ["selected", t("live.audienceSelected")],
          ] as const
        ).map(([value, label]) => (
          <label
            key={value}
            className={cn(
              "flex min-h-11 cursor-pointer items-center gap-2 rounded-xl border px-3 text-sm font-medium transition",
              audience === value
                ? "border-primary bg-primary/10 text-foreground"
                : "bg-background text-muted-foreground hover:bg-muted",
            )}
          >
            <input
              type="radio"
              name="audience"
              value={value}
              checked={audience === value}
              onChange={() => setAudience(value)}
              className="size-4 accent-primary"
            />
            {label}
          </label>
        ))}
      </div>
      {audience === "selected" ? (
        <div className="rounded-xl border bg-background p-3">
          <div className="flex flex-wrap items-center gap-2">
            <p className="text-sm font-semibold">
              {t("live.pickStudents")} ·{" "}
              {t("live.selectedCount", { count: String(selected.size) })}
            </p>
            <span className="ms-auto flex gap-2">
              <button
                type="button"
                className="min-h-11 rounded-lg border px-3 text-xs font-semibold"
                onClick={() =>
                  setSelected(new Set((roster ?? []).map((student) => student.student_id)))
                }
              >
                {t("live.selectAll")}
              </button>
              <button
                type="button"
                className="min-h-11 rounded-lg border px-3 text-xs font-semibold"
                onClick={() => setSelected(new Set())}
              >
                {t("live.clearSelection")}
              </button>
            </span>
          </div>
          <input
            type="search"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            placeholder={t("live.searchStudents")}
            aria-label={t("live.searchStudents")}
            className={cn(fieldClass, "mt-2")}
          />
          {roster === null ? (
            <p role="status" className="mt-3 text-sm text-muted-foreground">
              {t("live.loadingStudents")}
            </p>
          ) : roster.length === 0 ? (
            <p role="status" className="mt-3 text-sm text-muted-foreground">
              {t("live.noStudents")}
            </p>
          ) : (
            <ul className="mt-2 max-h-64 divide-y overflow-y-auto" data-testid="live-roster">
              {visible.map((student) => (
                <li key={student.student_id}>
                  <label className="flex min-h-11 cursor-pointer items-center gap-3 py-1 text-sm">
                    <input
                      type="checkbox"
                      name="student_ids"
                      value={student.student_id}
                      checked={selected.has(student.student_id)}
                      onChange={(event) =>
                        setSelected((prev) => {
                          const next = new Set(prev);
                          if (event.target.checked) next.add(student.student_id);
                          else next.delete(student.student_id);
                          return next;
                        })
                      }
                      className="size-5 shrink-0 accent-primary"
                    />
                    <span dir="auto" className="min-w-0 flex-1 break-words font-medium">
                      {student.name}
                    </span>
                    <span className="text-xs text-muted-foreground">{student.admission_no}</span>
                  </label>
                </li>
              ))}
            </ul>
          )}
          {error ? (
            <p role="alert" className="mt-2 text-sm font-medium text-destructive">
              {error}
            </p>
          ) : null}
          <span id={`${id}-audience`} className="sr-only">
            {t("live.audience")}
          </span>
        </div>
      ) : null}
    </fieldset>
  );
}
