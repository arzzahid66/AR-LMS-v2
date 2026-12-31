"use client";

import { useT } from "@/components/locale-provider";
import { useActionState, useEffect, useState } from "react";
import Link from "next/link";
import { FormAlert } from "@/components/auth/form-bits";
import { Pill } from "@/components/school/bits";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { initialAuthState } from "@/lib/auth/form-state";
import { assignSubjectTeacher, removeSubjectTeacher, replaceSubjectTeacher } from "@/lib/students/actions";
import { unassignedCount, type SubjectRow } from "@/lib/students/teaching";
import { cn } from "@/lib/utils";

export type TeacherOption = { id: string; name: string };

/**
 * Subject teachers inside one section card (flag `teaching_assignments`).
 * Viewers see subject · teacher (or a muted "Not assigned"); `academics.manage`
 * also gets assign/change/remove with a branch staff picker. Remove and replace
 * ask first (inline confirm, no browser dialog); a refusal keeps the picked
 * teacher and is announced with role="alert" (FormAlert).
 */
export function SubjectTeachers({
  sectionId,
  rows,
  teachers,
  manage,
  pickerUnavailable = false,
}: {
  sectionId: string;
  rows: SubjectRow[];
  teachers: TeacherOption[];
  manage: boolean;
  pickerUnavailable?: boolean;
}) {
  const t = useT();
  const missing = unassignedCount(rows);
  return (
    <div className="flex flex-col gap-2 border-t border-border/60 pt-3">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <h3 className="text-sm font-semibold">{t("acd.teach.title")}</h3>
        {rows.length > 0 ? (
          <Pill tone={missing > 0 ? "warn" : "good"}>{missing > 0 ? t("acd.teach.unassignedCount", { count: String(missing) }) : t("acd.teach.allAssigned")}</Pill>
        ) : null}
      </div>
      {rows.length === 0 ? (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {t("acd.teach.noSubjects")}
          <Link href="/admin/academics?tab=subjects" className="inline-flex min-h-11 items-center font-medium underline underline-offset-4">
            {t("acd.setup.goSubjects")} →
          </Link>
        </p>
      ) : (
        <ul className="flex flex-col gap-1.5">
          {rows.map((row) => (
            <SubjectTeacherRow key={row.subjectId} sectionId={sectionId} row={row} teachers={teachers} manage={manage} pickerUnavailable={pickerUnavailable} />
          ))}
        </ul>
      )}
      {manage && rows.length > 0 && pickerUnavailable ? <p className="text-sm text-muted-foreground">{t("acd.teach.noPicker")}</p> : null}
      {manage && rows.length > 0 && !pickerUnavailable && teachers.length === 0 ? (
        <p className="flex flex-wrap items-center gap-2 text-sm text-muted-foreground">
          {t("acd.teach.noStaff")}
          <Link href="/admin/staff/new" className="inline-flex min-h-11 items-center font-medium underline underline-offset-4">
            {t("acd.staff.add")} →
          </Link>
        </p>
      ) : null}
    </div>
  );
}

function SubjectTeacherRow({
  sectionId,
  row,
  teachers,
  manage,
  pickerUnavailable,
}: {
  sectionId: string;
  row: SubjectRow;
  teachers: TeacherOption[];
  manage: boolean;
  pickerUnavailable: boolean;
}) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const assignment = row.assignment;
  const canEdit = manage && !pickerUnavailable && teachers.length > 0;
  return (
    <li data-testid={`subject-teacher-${row.subjectId}`} className={cn("flex flex-col gap-2 rounded-lg px-3 py-2", assignment ? "bg-muted/40" : "border border-dashed border-border bg-background")}>
      <div className="flex min-w-0 flex-wrap items-center gap-x-3 gap-y-1">
        <span className="min-w-0 break-words font-medium">
          <bdi>{row.subjectName}</bdi>
        </span>
        <span className={cn("min-w-0 break-words text-sm", assignment ? "text-muted-foreground" : "font-medium text-muted-foreground")}>
          {assignment ? (
            <>
              <bdi>{assignment.staff_name}</bdi>
              {assignment.staff_designation ? (
                <>
                  {" · "}
                  <bdi>{assignment.staff_designation}</bdi>
                </>
              ) : null}
            </>
          ) : (
            t("acd.teach.notAssigned")
          )}
        </span>
        {canEdit && !editing ? (
          <span className="ms-auto flex shrink-0 flex-wrap gap-1">
            <Button type="button" variant="outline" className="px-3" onClick={() => setEditing(true)}>
              {assignment ? t("acd.teach.change") : t("acd.teach.assign")}
            </Button>
            {assignment ? <RemoveTeacher assignmentId={assignment.id} subjectName={row.subjectName} teacherName={assignment.staff_name} /> : null}
          </span>
        ) : null}
      </div>
      {canEdit && editing ? (
        <TeacherPickerForm
          sectionId={sectionId}
          row={row}
          teachers={teachers}
          onClose={() => setEditing(false)}
        />
      ) : null}
    </li>
  );
}

/** Pick a teacher, then (for a replace) confirm before anything is sent. The picked
 *  value survives a refusal: it lives in state and in the action's returned values. */
function TeacherPickerForm({ sectionId, row, teachers, onClose }: { sectionId: string; row: SubjectRow; teachers: TeacherOption[]; onClose: () => void }) {
  const t = useT();
  const assignment = row.assignment;
  const action = assignment ? replaceSubjectTeacher : assignSubjectTeacher;
  const [state, formAction, pending] = useActionState(action, initialAuthState);
  const [picked, setPicked] = useState(state.values?.staff_id ?? assignment?.staff_id ?? "");
  const [confirming, setConfirming] = useState(false);
  useEffect(() => {
    if (state.done) onClose();
    // eslint-disable-next-line react-hooks/exhaustive-deps -- close once, when the save lands
  }, [state.done]);
  const selectId = `st-${sectionId}-${row.subjectId}`;
  const needsConfirm = Boolean(assignment && picked && picked !== assignment.staff_id);

  return (
    <form
      action={formAction}
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        if (needsConfirm && !confirming) {
          event.preventDefault();
          setConfirming(true);
        }
      }}
    >
      <FormAlert message={state.error} />
      <input type="hidden" name="section_id" value={sectionId} />
      <input type="hidden" name="subject_id" value={row.subjectId} />
      {assignment ? <input type="hidden" name="assignment_id" value={assignment.id} /> : null}
      <FormField id={selectId} label={t("acd.teach.pickTeacher", { subject: row.subjectName })}>
        <select
          name="staff_id"
          value={picked}
          onChange={(event) => {
            setPicked(event.target.value);
            setConfirming(false);
          }}
          className={fieldClass}
          {...fieldAria(selectId, undefined)}
        >
          <option value="">{t("acd.teach.pick")}</option>
          {teachers.map((teacher) => (
            <option key={teacher.id} value={teacher.id}>
              {teacher.name}
            </option>
          ))}
        </select>
      </FormField>
      {confirming && assignment ? (
        <p role="alert" className="rounded-md border bg-muted/50 px-3 py-2 text-sm">
          {t("acd.teach.confirmReplace", { current: assignment.staff_name })}
        </p>
      ) : null}
      <span className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending || !picked}>
          {pending ? t("sch.saving") : confirming ? t("acd.teach.confirmYes") : t("acd.teach.save")}
        </Button>
        <Button type="button" variant="ghost" disabled={pending} onClick={onClose}>
          {t("acd.teach.cancel")}
        </Button>
      </span>
    </form>
  );
}

/** Remove asks first, naming the teacher and subject; the refusal (if any) stays visible. */
function RemoveTeacher({ assignmentId, subjectName, teacherName }: { assignmentId: string; subjectName: string; teacherName: string }) {
  const t = useT();
  const [state, formAction, pending] = useActionState(removeSubjectTeacher, initialAuthState);
  const [confirming, setConfirming] = useState(false);
  return (
    <form
      action={formAction}
      className="flex flex-col gap-2"
      onSubmit={(event) => {
        if (!confirming) {
          event.preventDefault();
          setConfirming(true);
        }
      }}
    >
      <input type="hidden" name="assignment_id" value={assignmentId} />
      <Button type="submit" variant={confirming ? "default" : "ghost"} className="px-3" disabled={pending} onBlur={() => setConfirming(false)}>
        {pending ? t("sch.saving") : confirming ? t("acd.teach.confirmYes") : t("acd.teach.remove")}
      </Button>
      {confirming ? (
        <span role="alert" className="text-sm text-muted-foreground">
          {t("acd.teach.confirmRemove", { name: teacherName, subject: subjectName })}
        </span>
      ) : null}
      <FormAlert message={state.error} />
    </form>
  );
}
