"use client";

import { useT } from "@/components/locale-provider";
import { useActionState, useState } from "react";
import Link from "next/link";
import { FormAlert } from "@/components/auth/form-bits";
import { ActionButton, SavedNote } from "@/components/school/action-button";
import { Pill } from "@/components/school/bits";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { initialAuthState } from "@/lib/auth/form-state";
import { assignSubjectTeacher, removeSubjectTeacher, setClassTeacher } from "@/lib/students/actions";

export type AssignedSection = { id: string; label: string; subjectIds: string[] };

/**
 * Assigned classes inside a staff profile (owner feedback: staff edit had no
 * class option). Class-teacher assignment always; subject assignments use the
 * existing teaching_assignments API and only when its flag is on (plain note
 * when off). Edit controls need academics.manage — the API re-checks.
 */
export function AssignedClasses({
  staffId,
  classTeacherOf,
  teaching,
  sections,
  subjects,
  teachingEnabled,
  canManage,
}: {
  staffId: string;
  classTeacherOf: { section_id: string; class_name: string; section_name: string }[];
  teaching: { assignment_id: string; subject_name: string; class_name: string; section_name: string }[];
  /** Sections in this staff member's branch (empty when the viewer may not list classes). */
  sections: AssignedSection[];
  subjects: { id: string; name: string }[];
  teachingEnabled: boolean;
  canManage: boolean;
}) {
  const t = useT();
  const [ctState, ctAction, ctPending] = useActionState(setClassTeacher, initialAuthState);
  const [subState, subAction, subPending] = useActionState(assignSubjectTeacher, initialAuthState);
  const [sectionId, setSectionId] = useState(sections[0]?.id ?? "");
  const section = sections.find((s) => s.id === sectionId);
  const sectionSubjects = subjects.filter((s) => section?.subjectIds.includes(s.id));
  const alreadyClassTeacher = new Set(classTeacherOf.map((r) => r.section_id));

  return (
    <Card className="flex flex-col gap-4" >
      <div className="flex flex-wrap items-start justify-between gap-2">
        <div>
          <CardTitle className="text-base">{t("acd.assigned.title")}</CardTitle>
          <p className="mt-1 text-sm text-muted-foreground">{t("acd.assigned.desc")}</p>
        </div>
        <Link href="/admin/academics?tab=teaching" className={buttonVariants({ variant: "outline" })}>
          {t("acd.assigned.editInAcademics")}
        </Link>
      </div>

      <div className="flex flex-col gap-2">
        <h3 className="text-sm font-semibold">{t("acd.assigned.classTeacher")}</h3>
        {classTeacherOf.length === 0 ? (
          <p className="text-sm text-muted-foreground">
            <Pill tone="warn">{t("acd.setup.noTeacher")}</Pill>{" "}
            {t("acd.assigned.noneClass")}
          </p>
        ) : (
          <ul className="flex flex-col gap-1.5">
            {classTeacherOf.map((row) => (
              <li key={row.section_id} className="flex flex-wrap items-center gap-2">
                <Pill className="min-w-0 shrink whitespace-normal break-words">
                  <bdi>
                    {row.class_name} - {row.section_name}
                  </bdi>
                </Pill>
                {canManage ? (
                  <ActionButton
                    action={setClassTeacher}
                    fields={{ section_id: row.section_id, staff_id: "" }}
                    label={t("acd.assigned.remove")}
                    variant="ghost"
                    confirm
                    danger
                  />
                ) : null}
              </li>
            ))}
          </ul>
        )}
        {canManage ? (
          sections.length === 0 ? (
            <p className="text-sm text-muted-foreground">{t("acd.assigned.noSections")}</p>
          ) : (
            <form action={ctAction} className="flex flex-wrap items-end gap-2">
              <input type="hidden" name="staff_id" value={staffId} />
              <div className="min-w-52 flex-1">
                <FormField id="ac-ct-section" label={t("acd.assigned.addClassTeacher")}>
                  <select name="section_id" className={fieldClass} {...fieldAria("ac-ct-section")} defaultValue="">
                    <option value="" disabled>
                      {t("acd.assigned.section")}
                    </option>
                    {sections
                      .filter((s) => !alreadyClassTeacher.has(s.id))
                      .map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.label}
                        </option>
                      ))}
                  </select>
                </FormField>
              </div>
              <Button type="submit" disabled={ctPending} className="min-h-11">
                {t("acd.assigned.assignClass")}
              </Button>
              <FormAlert message={ctState.error} />
              <SavedNote done={ctState.done} />
            </form>
          )
        ) : null}
      </div>

      <div className="flex flex-col gap-2 border-t pt-3">
        <h3 className="text-sm font-semibold">{t("acd.assigned.subjects")}</h3>
        {!teachingEnabled ? (
          <p className="text-sm text-muted-foreground">{t("acd.assigned.teachingOff")}</p>
        ) : (
          <>
            {teaching.length === 0 ? (
              <p className="text-sm text-muted-foreground">
                <Pill tone="warn">{t("acd.setup.noTeacher")}</Pill> {t("acd.assigned.noneSubject")}
              </p>
            ) : (
              <ul className="flex flex-col gap-1.5">
                {teaching.map((row) => (
                  <li key={row.assignment_id} className="flex flex-wrap items-center gap-2">
                    <Pill className="min-w-0 shrink whitespace-normal break-words">
                      <bdi>
                        {row.subject_name} · {row.class_name} - {row.section_name}
                      </bdi>
                    </Pill>
                    {canManage ? (
                      <ActionButton
                        action={removeSubjectTeacher}
                        fields={{ assignment_id: row.assignment_id }}
                        label={t("acd.assigned.remove")}
                        variant="ghost"
                        confirm
                        danger
                      />
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
            {canManage && sections.length > 0 ? (
              <form action={subAction} className="flex flex-wrap items-end gap-2">
                <input type="hidden" name="staff_id" value={staffId} />
                <div className="min-w-44 flex-1">
                  <FormField id="ac-sub-section" label={t("acd.assigned.section")}>
                    <select
                      name="section_id"
                      className={fieldClass}
                      {...fieldAria("ac-sub-section")}
                      value={sectionId}
                      onChange={(e) => setSectionId(e.target.value)}
                    >
                      {sections.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.label}
                        </option>
                      ))}
                    </select>
                  </FormField>
                </div>
                <div className="min-w-44 flex-1">
                  <FormField id="ac-sub-subject" label={t("acd.assigned.subject")}>
                    <select name="subject_id" className={fieldClass} {...fieldAria("ac-sub-subject")} defaultValue="">
                      <option value="" disabled>
                        {t("acd.assigned.subject")}
                      </option>
                      {sectionSubjects.map((s) => (
                        <option key={s.id} value={s.id}>
                          {s.name}
                        </option>
                      ))}
                    </select>
                  </FormField>
                </div>
                <Button type="submit" disabled={subPending || sectionSubjects.length === 0} className="min-h-11">
                  {t("acd.assigned.assignSubject")}
                </Button>
                <FormAlert message={subState.error} />
                <SavedNote done={subState.done} />
              </form>
            ) : null}
          </>
        )}
      </div>
    </Card>
  );
}
