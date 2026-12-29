"use client";

import { useMemo } from "react";
import { FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { ActionButton } from "@/components/school/action-button";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import { getT } from "@/lib/i18n";
import { cancelLiveClass, saveLiveClass } from "@/lib/lms/live-actions";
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
  const t = getT();
  const schema = useMemo(() => liveClassSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(
    keepOnFailure(saveLiveClass, "live.err.lost"),
    schema,
  );
  const id = session ? `live-class-${session.id}` : "live-class-new";
  const office = !session && !slots;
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
            <select name="section_id" className={fieldClass} defaultValue={sections?.[0]?.id ?? ""}>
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
  const t = getT();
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
          lostMessage="live.err.lost"
        />
      </div>
      <p className="text-xs text-muted-foreground">{t("live.cancelHint")}</p>
    </div>
  );
}
