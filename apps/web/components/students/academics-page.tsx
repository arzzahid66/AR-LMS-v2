import { LoadProblem, NoAccess, PageHeader, Pill } from "@/components/school/bits";
import { ActionButton } from "@/components/school/action-button";
import { ClassForm, ClassSubjectsForm, ClassTeacherForm, SectionForm, SubjectForm } from "@/components/students/forms";
import { SubjectTeachers } from "@/components/students/subject-teachers";
import { Card, CardTitle } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import { settingsUser } from "@/lib/school/access";
import { scall, signal } from "@/lib/school/api";
import { branchChoices, can } from "@/lib/school/permissions";
import { deleteClass, deleteSection, deleteSubject } from "@/lib/students/actions";
import { teachingAssignmentsEnabled } from "@/lib/students/flags";
import { sectionSubjectRows } from "@/lib/students/teaching";
import { getCurrentTenant } from "@/lib/tenant";

/** Classes with their sections, class teachers and subjects (API mode). */
export async function ApiAcademicsPage() {
  const t = getT();
  const me = await settingsUser("/admin/academics");
  if (!can(me.permissions, "academics.view")) return <NoAccess />;
  const manage = can(me.permissions, "academics.manage");
  const teaching = teachingAssignmentsEnabled(await getCurrentTenant());
  const [classes, subjects, staff, branches, assignments] = await Promise.all([
    scall((c) => c.GET("/api/v1/students/classes", { cache: "no-store", signal: signal() })),
    scall((c) => c.GET("/api/v1/students/subjects", { cache: "no-store", signal: signal() })),
    manage && can(me.permissions, "staff.view")
      ? scall((c) => c.GET("/api/v1/students/staff", { params: { query: { status: "active", page_size: 200 } }, cache: "no-store", signal: signal() }))
      : null,
    manage && can(me.permissions, "branches.view") ? scall((c) => c.GET("/api/v1/branches", { cache: "no-store", signal: signal() })) : null,
    teaching ? scall((c) => c.GET("/api/v1/students/teaching-assignments", { cache: "no-store", signal: signal() })) : null,
  ]);
  if (classes.kind !== "ok") return <LoadProblem result={classes} />;
  if (subjects.kind !== "ok") return <LoadProblem result={subjects} />;
  if (assignments && assignments.kind !== "ok") return <LoadProblem result={assignments} />;
  const staffList = staff?.kind === "ok" ? staff.data.items : [];
  // Subject-teacher picker: active staff of the section's own branch only, fetched per
  // branch so a big school never truncates one branch behind another's 200 rows.
  const pickerByBranch = new Map<string, { id: string; name: string }[]>();
  if (teaching && manage && can(me.permissions, "staff.view")) {
    const branchIds = [...new Set(classes.data.map((c) => c.branch_id))];
    const lists = await Promise.all(
      branchIds.map((branch_id) =>
        scall((c) =>
          c.GET("/api/v1/students/staff", { params: { query: { branch_id, status: "active", page_size: 200 } }, cache: "no-store", signal: signal() }),
        ),
      ),
    );
    branchIds.forEach((branchId, i) => {
      const list = lists[i];
      pickerByBranch.set(
        branchId,
        list.kind === "ok" ? list.data.items.map((x) => ({ id: x.id, name: x.designation ? `${x.name} · ${x.designation}` : x.name })) : [],
      );
    });
  }
  const subjectName = new Map(subjects.data.map((s) => [s.id, s.name]));
  const branchList = branches?.kind === "ok" ? branchChoices(me.allowed_branch_ids, branches.data.filter((b) => b.is_active)).map((b) => ({ id: b.id, name: b.name })) : [];
  const branchName = new Map(branches?.kind === "ok" ? branches.data.map((b) => [b.id, b.name]) : []);
  const subjectOptions = subjects.data.map((s) => ({ id: s.id, name: s.name }));

  return (
    <div className="flex max-w-3xl flex-col gap-4">
      <PageHeader title={t("acd.setup.title")} description={t("acd.setup.desc")} />

      <h2 className="text-lg font-semibold">{t("acd.setup.classes")}</h2>
      {classes.data.length === 0 ? <p className="text-sm">{t("acd.setup.noClasses")}</p> : null}
      {classes.data.map((c) => (
        <Card key={c.id} className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle>{c.name}</CardTitle>
            <span className="flex gap-1">
              {branchName.size > 1 && branchName.get(c.branch_id) ? <Pill>{branchName.get(c.branch_id)}</Pill> : null}
              <Pill>{t(c.sections.length === 1 ? "acd.setup.sectionsCountOne" : "acd.setup.sectionsCount", { count: String(c.sections.length) })}</Pill>
            </span>
          </div>
          {c.sections.length === 0 ? <p className="text-sm text-muted-foreground">{t("acd.setup.noSections")}</p> : null}
          <ul className="flex flex-col gap-2">
            {c.sections.map((s) => (
              <li key={s.id} className="flex flex-col gap-2 rounded-lg border p-3">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <p className="font-semibold">
                    {c.name} - {s.name}
                  </p>
                  <Pill tone="good">{s.capacity ? t("acd.setup.of", { count: String(s.student_count), cap: String(s.capacity) }) : t(s.student_count === 1 ? "acd.setup.studentsOne" : "acd.setup.students", { count: String(s.student_count) })}</Pill>
                </div>
                {manage && staffList.length > 0 ? (
                  <ClassTeacherForm sectionId={s.id} teachers={staffList.filter((x) => x.branch_id === c.branch_id).map((x) => ({ id: x.id, name: x.name }))} current={s.class_teacher_id} currentName={s.class_teacher_name} />
                ) : (
                  <p className="text-sm text-muted-foreground">
                    {t("acd.setup.classTeacher")}: {s.class_teacher_name ?? t("acd.setup.noTeacher")}
                  </p>
                )}
                {teaching ? (
                  <SubjectTeachers
                    sectionId={s.id}
                    rows={sectionSubjectRows(
                      c.subject_ids.flatMap((id) => (subjectName.has(id) ? [{ id, name: subjectName.get(id)! }] : [])),
                      (assignments?.kind === "ok" ? assignments.data : []).filter((a) => a.section_id === s.id),
                    )}
                    teachers={pickerByBranch.get(c.branch_id) ?? []}
                    manage={manage}
                    pickerUnavailable={manage && !can(me.permissions, "staff.view")}
                  />
                ) : null}
                {manage && s.student_count === 0 ? (
                  <ActionButton action={deleteSection} fields={{ section_id: s.id }} label={t("acd.setup.deleteSection")} variant="ghost" size="sm" confirm />
                ) : null}
              </li>
            ))}
          </ul>
          {manage ? (
            <details className="group">
              <summary className="inline-flex min-h-11 cursor-pointer items-center text-sm font-medium underline">{t("acd.setup.addSection")}</summary>
              <div className="mt-2">
                <SectionForm classId={c.id} className={c.name} />
              </div>
            </details>
          ) : null}
          {manage && subjectOptions.length > 0 ? <ClassSubjectsForm classId={c.id} subjects={subjectOptions} chosen={c.subject_ids} /> : null}
          {manage && c.sections.length === 0 ? <ActionButton action={deleteClass} fields={{ class_id: c.id }} label={t("acd.setup.deleteClass")} variant="ghost" size="sm" confirm /> : null}
        </Card>
      ))}
      {manage && branchList.length > 0 ? <ClassForm branches={branchList} /> : null}

      <h2 className="mt-2 text-lg font-semibold">{t("acd.setup.subjectsTitle")}</h2>
      <Card className="flex flex-col gap-4">
        {subjects.data.length === 0 ? <p className="text-sm">{t("acd.setup.noSubjects")}</p> : null}
        <ul className="flex flex-wrap gap-2">
          {subjects.data.map((s) => (
            <li key={s.id} className="flex items-center gap-1 rounded-full border bg-muted/50 ps-3 text-sm">
              <span>
                {s.name}
                {s.code ? <span className="ms-1.5 text-xs text-muted-foreground">({s.code})</span> : null}
              </span>
              {manage ? <DeleteChip id={s.id} /> : null}
            </li>
          ))}
        </ul>
        {manage ? <SubjectForm /> : null}
      </Card>
    </div>
  );
}

function DeleteChip({ id }: { id: string }) {
  const t = getT();
  return <ActionButton action={deleteSubject} fields={{ subject_id: id }} label={t("acd.setup.deleteSubject")} variant="ghost" size="sm" confirm />;
}
