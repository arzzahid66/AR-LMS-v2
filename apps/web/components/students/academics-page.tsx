import type { ReactNode } from "react";
import Link from "next/link";
import { PageHeader, Pill } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { ActionButton } from "@/components/school/action-button";
import { ClassForm, ClassSubjectsForm, ClassTeacherForm, SectionForm, SubjectForm } from "@/components/students/forms";
import { SubjectTeachers } from "@/components/students/subject-teachers";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { getServerT } from "@/lib/i18n-server";
import { settingsUser } from "@/lib/school/access";
import { scall, signal } from "@/lib/school/api";
import { branchChoices, can } from "@/lib/school/permissions";
import { deleteClass, deleteSection, deleteSubject } from "@/lib/students/actions";
import { staffProfileEnabled, teachingAssignmentsEnabled } from "@/lib/students/flags";
import { sectionSubjectRows } from "@/lib/students/teaching";
import { getCurrentTenant } from "@/lib/tenant";
import { cn } from "@/lib/utils";

type Tab = "classes" | "sections" | "subjects" | "teaching";
const TABS: Tab[] = ["classes", "sections", "subjects", "teaching"];

/**
 * Classes & subjects setup, one job per tab (owner feedback: the old single
 * page of stacked blocks was confusing). Presentation only — same routes,
 * permissions, flags and APIs. Guided order on top: Session → Class →
 * Section → Subject → Teacher.
 */
export async function ApiAcademicsPage({ tab: tabParam, classId }: { tab?: string; classId?: string }) {
  const t = await getServerT();
  const tab: Tab = TABS.includes(tabParam as Tab) ? (tabParam as Tab) : "classes";
  const me = await settingsUser("/admin/academics");
  if (!can(me.permissions, "academics.view")) return <NoAccess />;
  const manage = can(me.permissions, "academics.manage");
  const tenant = await getCurrentTenant();
  const teaching = teachingAssignmentsEnabled(tenant);
  const staffProfile = staffProfileEnabled(tenant);
  const [classes, subjects, branches, assignments, sessions] = await Promise.all([
    scall((c) => c.GET("/api/v1/students/classes", { cache: "no-store", signal: signal() })),
    scall((c) => c.GET("/api/v1/students/subjects", { cache: "no-store", signal: signal() })),
    manage && can(me.permissions, "branches.view") ? scall((c) => c.GET("/api/v1/branches", { cache: "no-store", signal: signal() })) : null,
    teaching ? scall((c) => c.GET("/api/v1/students/teaching-assignments", { cache: "no-store", signal: signal() })) : null,
    can(me.permissions, "sessions.view") ? scall((c) => c.GET("/api/v1/academic-sessions", { cache: "no-store", signal: signal() })) : null,
  ]);
  if (classes.kind !== "ok") return <LoadProblem result={classes} />;
  if (subjects.kind !== "ok") return <LoadProblem result={subjects} />;
  if (assignments && assignments.kind !== "ok") return <LoadProblem result={assignments} />;
  // Teacher picker (class + subject): active staff of the section's own branch only, fetched per
  // branch so a big school never truncates one branch behind another's 200 rows.
  const pickerByBranch = new Map<string, { id: string; name: string }[]>();
  if (manage && can(me.permissions, "staff.view")) {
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
  const allSections = classes.data.flatMap((c) => c.sections.map((s) => ({ klass: c, section: s })));
  const assignmentRows = assignments?.kind === "ok" ? assignments.data : [];
  const teachersDone =
    allSections.length > 0 &&
    allSections.every(({ section }) => section.class_teacher_id) &&
    (!teaching || assignmentRows.length > 0);
  const steps: { key: string; label: string; help: string; href: string | null; done: boolean | null }[] = [
    {
      key: "session",
      label: t("acd.setup.step.session"),
      help: t("acd.setup.step.sessionHelp"),
      href: can(me.permissions, "sessions.view") ? "/admin/settings/sessions" : null,
      done: sessions?.kind === "ok" ? sessions.data.some((s) => s.is_current) : null,
    },
    { key: "class", label: t("acd.setup.step.class"), help: t("acd.setup.step.classHelp"), href: "/admin/academics?tab=classes", done: classes.data.length > 0 },
    { key: "section", label: t("acd.setup.step.section"), help: t("acd.setup.step.sectionHelp"), href: "/admin/academics?tab=sections", done: allSections.length > 0 },
    { key: "subject", label: t("acd.setup.step.subject"), help: t("acd.setup.step.subjectHelp"), href: "/admin/academics?tab=subjects", done: subjects.data.length > 0 },
    { key: "teacher", label: t("acd.setup.step.teacher"), help: t("acd.setup.step.teacherHelp"), href: "/admin/academics?tab=teaching", done: teachersDone },
  ];
  const filtered = classId ? classes.data.filter((c) => c.id === classId) : classes.data;
  const shownClasses = filtered.length > 0 ? filtered : classes.data;

  return (
    <div className="flex w-full min-w-0 flex-col gap-4">
      <PageHeader title={t("acd.setup.title")} description={t("acd.setup.desc")} />
      <p className="rounded-2xl border bg-[linear-gradient(135deg,color-mix(in_srgb,var(--gradient)_14%,var(--card)),var(--card)_65%)] px-4 py-3 text-sm font-medium shadow-[var(--shadow-card)]">{t("acd.setup.gradeHelp")}</p>

      {/* Guided setup order: each step links to where it is done. */}
      <nav aria-label={t("acd.setup.stepsTitle")} className="min-w-0 rounded-2xl border bg-card p-3 shadow-[var(--shadow-card)]">
        <p className="px-1 text-xs font-semibold uppercase tracking-wide text-muted-foreground">{t("acd.setup.stepsTitle")}</p>
        <ol className="mt-2 grid grid-cols-2 items-stretch gap-1.5 lg:grid-cols-5">
          {steps.map((step, i) => {
            const body = (
              <>
                <span
                  aria-hidden="true"
                  className={cn(
                    "flex size-7 shrink-0 items-center justify-center rounded-full text-xs font-bold",
                    step.done ? "bg-primary bg-[image:var(--primary-gradient)] text-primary-foreground shadow-[0_6px_14px_-6px_var(--primary)]" : "bg-card text-muted-foreground ring-1 ring-inset ring-border",
                  )}
                >
                  {step.done ? "✓" : i + 1}
                </span>
                <span className="min-w-0">
                  <span className="block text-sm font-semibold leading-tight">
                    {step.label}
                    <span className="sr-only"> — {step.done ? t("acd.setup.step.done") : t("acd.setup.step.todo")}</span>
                  </span>
                  <span className="block text-xs leading-tight text-muted-foreground">{step.help}</span>
                </span>
              </>
            );
            const className = "flex h-full min-h-11 w-full items-center gap-2 rounded-xl border bg-muted/40 px-2.5 py-2";
            return (
              <li key={step.key} className={cn("flex min-w-0 items-center gap-1.5", i === steps.length - 1 && "col-span-2 lg:col-span-1")}>
                {step.href ? (
                  <Link href={step.href} className={cn(className, "card-hover cursor-pointer outline-none hover:bg-muted/70 focus-visible:ring-2 focus-visible:ring-ring")}>
                    {body}
                  </Link>
                ) : (
                  <span className={className}>{body}</span>
                )}
              </li>
            );
          })}
        </ol>
      </nav>

      {/* One job per tab. Links (deep-linkable, ?tab=) styled as tabs. */}
      <nav aria-label={t("acd.setup.tabsLabel")} className="flex flex-wrap gap-1 rounded-2xl border bg-card p-1.5 shadow-[var(--shadow-card)]">
        {TABS.map((key) => (
          <Link
            key={key}
            href={`/admin/academics?tab=${key}`}
            aria-current={tab === key ? "page" : undefined}
            className={cn(
              "flex min-h-11 flex-1 basis-[42%] cursor-pointer items-center justify-center whitespace-nowrap rounded-xl px-3 text-sm font-semibold outline-none transition-[background-color,color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring sm:basis-auto",
              tab === key ? "bg-primary bg-[image:var(--primary-gradient)] text-primary-foreground shadow-[0_8px_18px_-8px_var(--primary)]" : "text-muted-foreground hover:bg-muted hover:text-foreground",
            )}
          >
            {t(`acd.setup.tab.${key}`)}
          </Link>
        ))}
      </nav>

      {tab === "classes" ? (
        <section aria-label={t("acd.setup.tab.classes")} className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">{t("acd.setup.classesIntro")}</p>
            {manage && branchList.length > 0 ? (
              <AddDetails label={t("acd.setup.addClass")} open={classes.data.length === 0}>
                <ClassForm branches={branchList} />
              </AddDetails>
            ) : null}
          </div>
          {classes.data.length === 0 ? <EmptyState text={t("acd.setup.noClassesNext")} /> : null}
          <ul className="grid gap-3 sm:grid-cols-2">
            {classes.data.map((c) => {
              const students = c.sections.reduce((sum, s) => sum + s.student_count, 0);
              return (
                <li key={c.id}>
                  <Card
                    className={cn(
                      "card-hover relative flex h-full flex-col gap-2 overflow-hidden",
                      c.sections.length === 0 && students === 0 && "gap-1.5 p-4 md:p-4",
                    )}
                  >
                    <span aria-hidden="true" className="absolute inset-x-0 top-0 h-1 bg-primary bg-[image:var(--primary-gradient)]" />
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <CardTitle>{c.name}</CardTitle>
                      {branchName.size > 1 && branchName.get(c.branch_id) ? <Pill>{branchName.get(c.branch_id)}</Pill> : null}
                    </div>
                    <p className="flex flex-wrap gap-1.5 text-sm text-muted-foreground">
                      <Pill>{t(c.sections.length === 1 ? "acd.setup.sectionsCountOne" : "acd.setup.sectionsCount", { count: String(c.sections.length) })}</Pill>
                      <Pill>{t(students === 1 ? "acd.setup.studentsOne" : "acd.setup.students", { count: String(students) })}</Pill>
                      <Pill>
                        {t(c.subject_ids.length === 1 ? "acd.setup.subjectsCountOne" : "acd.setup.subjectsCount", { count: String(c.subject_ids.length) })}
                      </Pill>
                    </p>
                    {c.sections.length === 0 ? (
                      <p className="text-sm text-muted-foreground">{t("acd.setup.noSectionsNext")}</p>
                    ) : null}
                    {c.sections.length > 0 ? (
                      <ul className="flex flex-wrap gap-1.5" aria-label={t("acd.setup.classTeacher")}>
                        {c.sections.map((s) => (
                          <li key={s.id}>
                            <Pill tone={s.class_teacher_name ? "good" : "warn"} className="min-w-0 shrink whitespace-normal break-words">
                              <bdi>
                                {t("acd.setup.sectionTeacherChip", {
                                  section: `${c.name} - ${s.name}`,
                                  name: s.class_teacher_name ?? t("acd.setup.noTeacher"),
                                })}
                              </bdi>
                            </Pill>
                          </li>
                        ))}
                      </ul>
                    ) : null}
                    <div className="mt-auto flex flex-wrap items-center gap-2 pt-1">
                      <Link href={`/admin/academics?tab=sections&class=${c.id}`} className={buttonVariants()}>
                        {t("acd.setup.openSections")} →
                      </Link>
                      {c.sections.length > 0 ? (
                        <Link href={`/admin/academics?tab=teaching&class=${c.id}`} className={buttonVariants({ variant: "outline" })}>
                          {t("acd.setup.assignTeachers")} →
                        </Link>
                      ) : null}
                      {manage && c.sections.length === 0 ? (
                        <ActionButton action={deleteClass} fields={{ class_id: c.id }} label={t("acd.setup.deleteClass")} variant="ghost" confirm danger />
                      ) : null}
                    </div>
                  </Card>
                </li>
              );
            })}
          </ul>
        </section>
      ) : null}

      {tab === "sections" ? (
        <section aria-label={t("acd.setup.tab.sections")} className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">{t("acd.setup.sectionsIntro")}</p>
            {manage && classes.data.length > 0 ? (
              <AddDetails label={t("acd.setup.addSection")} open={allSections.length === 0}>
                <SectionForm
                  classId={shownClasses[0]?.id ?? classes.data[0].id}
                  className={shownClasses[0]?.name ?? classes.data[0].name}
                  classes={classes.data.map((c) => ({ id: c.id, name: c.name }))}
                />
              </AddDetails>
            ) : null}
          </div>
          {classes.data.length === 0 ? (
            <EmptyState text={t("acd.setup.needClassFirst")} href="/admin/academics?tab=classes" linkLabel={t("acd.setup.goClasses")} />
          ) : (
            <>
              <div className="flex flex-wrap gap-1.5" aria-label={t("acd.setup.allClasses")}>
                <FilterChip href="/admin/academics?tab=sections" active={!classId} label={t("acd.setup.allClasses")} />
                {classes.data.map((c) => (
                  <FilterChip key={c.id} href={`/admin/academics?tab=sections&class=${c.id}`} active={classId === c.id} label={c.name} />
                ))}
              </div>
              {allSections.length === 0 ? <EmptyState text={t("acd.setup.noSectionsNext")} /> : null}
              {shownClasses.map((c) => (
                <Card key={c.id} className="flex flex-col gap-3">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <CardTitle>{c.name}</CardTitle>
                    <Pill>{t(c.sections.length === 1 ? "acd.setup.sectionsCountOne" : "acd.setup.sectionsCount", { count: String(c.sections.length) })}</Pill>
                  </div>
                  {c.sections.length === 0 ? <p className="text-sm text-muted-foreground">{t("acd.setup.noSections")}</p> : null}
                  <ul className="flex flex-col gap-2">
                    {c.sections.map((s) => (
                      <li key={s.id} className="flex flex-col gap-2 rounded-2xl border bg-muted/25 p-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <p className="font-semibold">
                            {c.name} - {s.name}
                          </p>
                          <Pill tone="good">
                            {s.capacity
                              ? t("acd.setup.of", { count: String(s.student_count), cap: String(s.capacity) })
                              : t(s.student_count === 1 ? "acd.setup.studentsOne" : "acd.setup.students", { count: String(s.student_count) })}
                          </Pill>
                        </div>
                        <ClassTeacherForm
                          sectionId={s.id}
                          sectionLabel={`${c.name} - ${s.name}`}
                          teachers={pickerByBranch.get(c.branch_id) ?? []}
                          current={s.class_teacher_id}
                          currentName={s.class_teacher_name}
                          manage={manage && can(me.permissions, "staff.view")}
                        />
                        {manage && !can(me.permissions, "staff.view") ? (
                          <p className="text-sm text-muted-foreground">{t("acd.teach.noPicker")}</p>
                        ) : null}
                        <p className="flex flex-wrap gap-2">
                          <Link href={`/admin/academics?tab=teaching&class=${c.id}`} className={buttonVariants({ variant: "outline" })}>
                            {t("acd.setup.assignTeachers")} →
                          </Link>
                          {s.class_teacher_id && staffProfile && can(me.permissions, "staff.view") ? (
                            <Link href={`/admin/staff/${s.class_teacher_id}`} className={buttonVariants({ variant: "ghost" })}>
                              {t("acd.assigned.title")} →
                            </Link>
                          ) : null}
                        </p>
                        {manage && s.student_count === 0 ? (
                          <ActionButton action={deleteSection} fields={{ section_id: s.id }} label={t("acd.setup.deleteSection")} variant="ghost" confirm danger />
                        ) : null}
                      </li>
                    ))}
                  </ul>
                </Card>
              ))}
            </>
          )}
        </section>
      ) : null}

      {tab === "subjects" ? (
        <section aria-label={t("acd.setup.tab.subjects")} className="flex flex-col gap-3">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <p className="text-sm text-muted-foreground">{t("acd.setup.subjectsIntro")}</p>
            {manage ? (
              <AddDetails label={t("acd.setup.addSubjectBtn")} open={subjects.data.length === 0}>
                <Card>
                  <SubjectForm />
                </Card>
              </AddDetails>
            ) : null}
          </div>
          {subjects.data.length === 0 ? <EmptyState text={t("acd.setup.noSubjectsNext")} /> : null}
          <Card className="flex flex-col gap-3">
            <ul className="flex flex-wrap gap-2">
              {subjects.data.map((s) => (
                <li key={s.id} className="flex items-center gap-1 rounded-full border bg-muted/50 ps-3 text-sm font-medium shadow-sm">
                  <span>
                    {s.name}
                    {s.code ? <span className="ms-1.5 text-xs text-muted-foreground">({s.code})</span> : null}
                  </span>
                  {manage ? <DeleteChip id={s.id} /> : null}
                </li>
              ))}
            </ul>
          </Card>
          {classes.data.length > 0 ? (
            <>
              <h2 className="text-base font-semibold">{t("acd.setup.subjectsByClass")}</h2>
              {classes.data.map((c) => (
                <Card key={c.id} className="flex flex-col gap-2">
                  <CardTitle>{c.name}</CardTitle>
                  {manage && subjectOptions.length > 0 ? (
                    <ClassSubjectsForm classId={c.id} subjects={subjectOptions} chosen={c.subject_ids} />
                  ) : (
                    <p className="text-sm text-muted-foreground">
                      {c.subject_ids.map((id) => subjectName.get(id)).filter(Boolean).join(", ") || t("acd.setup.noSubjects")}
                    </p>
                  )}
                </Card>
              ))}
            </>
          ) : null}
        </section>
      ) : null}

      {tab === "teaching" ? (
        <section aria-label={t("acd.setup.tab.teaching")} className="flex flex-col gap-3">
          <p className="text-sm text-muted-foreground">{t("acd.setup.teachingIntro")}</p>
          {classes.data.length > 0 ? (
            <div className="flex flex-wrap gap-1.5" aria-label={t("acd.setup.allClasses")}>
              <FilterChip href="/admin/academics?tab=teaching" active={!classId} label={t("acd.setup.allClasses")} />
              {classes.data.map((c) => (
                <FilterChip key={c.id} href={`/admin/academics?tab=teaching&class=${c.id}`} active={classId === c.id} label={c.name} />
              ))}
            </div>
          ) : null}
          {!teaching ? (
            <p className="rounded-lg border border-dashed bg-card px-4 py-3 text-sm text-muted-foreground">{t("acd.setup.teachingOff")}</p>
          ) : null}
          {allSections.length === 0 ? (
            <EmptyState text={t("acd.setup.noSectionsNext")} href="/admin/academics?tab=sections" linkLabel={t("acd.setup.goSections")} />
          ) : (
            shownClasses.map((c) => (
              <Card key={c.id} className="flex flex-col gap-3">
                <CardTitle>{c.name}</CardTitle>
                {c.sections.length === 0 ? <p className="text-sm text-muted-foreground">{t("acd.setup.noSections")}</p> : null}
                <ul className="flex flex-col gap-2">
                  {c.sections.map((s) => (
                    <li key={s.id} className="flex flex-col gap-2 rounded-2xl border bg-muted/25 p-3">
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <p className="font-semibold">
                          {c.name} - {s.name}
                        </p>
                        <Pill tone="good">
                          {t(s.student_count === 1 ? "acd.setup.studentsOne" : "acd.setup.students", { count: String(s.student_count) })}
                        </Pill>
                      </div>
                      <ClassTeacherForm
                        sectionId={s.id}
                        sectionLabel={`${c.name} - ${s.name}`}
                        teachers={pickerByBranch.get(c.branch_id) ?? []}
                        current={s.class_teacher_id}
                        currentName={s.class_teacher_name}
                        manage={manage && can(me.permissions, "staff.view")}
                      />
                      {manage && !can(me.permissions, "staff.view") ? (
                        <p className="text-sm text-muted-foreground">{t("acd.teach.noPicker")}</p>
                      ) : null}
                      {s.class_teacher_id && staffProfile && can(me.permissions, "staff.view") ? (
                        <p>
                          <Link href={`/admin/staff/${s.class_teacher_id}`} className="inline-flex min-h-11 items-center text-sm font-medium underline underline-offset-4">
                            {t("acd.assigned.title")} →
                          </Link>
                        </p>
                      ) : null}
                      {teaching ? (
                        <SubjectTeachers
                          sectionId={s.id}
                          rows={sectionSubjectRows(
                            c.subject_ids.flatMap((id) => (subjectName.has(id) ? [{ id, name: subjectName.get(id)! }] : [])),
                            assignmentRows.filter((a) => a.section_id === s.id),
                          )}
                          teachers={pickerByBranch.get(c.branch_id) ?? []}
                          manage={manage}
                          pickerUnavailable={manage && !can(me.permissions, "staff.view")}
                        />
                      ) : null}
                    </li>
                  ))}
                </ul>
              </Card>
            ))
          )}
        </section>
      ) : null}
    </div>
  );
}

/** The one clear Add button per tab: expands the existing form in place. */
function AddDetails({ label, open, children }: { label: string; open?: boolean; children: ReactNode }) {
  return (
    <details open={open} className="w-full sm:w-auto [&[open]]:w-full">
      <summary
        className={cn(buttonVariants(), "cursor-pointer list-none [&::-webkit-details-marker]:hidden")}
        aria-label={label}
      >
        + {label}
      </summary>
      <div className="mt-3">{children}</div>
    </details>
  );
}

function EmptyState({ text, href, linkLabel }: { text: string; href?: string; linkLabel?: string }) {
  return (
    <Card className="flex flex-col items-start gap-2.5 border-dashed bg-muted/30 p-4 shadow-none md:p-4">
      <p className="text-sm font-medium">{text}</p>
      {href && linkLabel ? (
        <Link href={href} className={buttonVariants({ variant: "outline" })}>
          {linkLabel} →
        </Link>
      ) : null}
    </Card>
  );
}

function FilterChip({ href, active, label }: { href: string; active: boolean; label: string }) {
  return (
    <Link
      href={href}
      aria-current={active ? "page" : undefined}
      className={cn(
        "flex min-h-11 cursor-pointer items-center rounded-full border px-3.5 text-sm font-semibold shadow-sm outline-none transition-[background-color,color,box-shadow] duration-150 focus-visible:ring-2 focus-visible:ring-ring",
        active ? "border-primary bg-primary bg-[image:var(--primary-gradient)] text-primary-foreground shadow-[0_8px_18px_-8px_var(--primary)]" : "bg-card hover:border-primary/40 hover:bg-muted",
      )}
    >
      {label}
    </Link>
  );
}

async function DeleteChip({ id }: { id: string }) {
  const t = await getServerT();
  return <ActionButton action={deleteSubject} fields={{ subject_id: id }} label={t("acd.setup.deleteSubject")} variant="ghost" confirm danger />;
}
