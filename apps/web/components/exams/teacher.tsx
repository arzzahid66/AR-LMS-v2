import Link from "next/link";
import { notFound } from "next/navigation";
import { ExamCard, ExamStatus, ExamsEmpty, SectionResultsTable, paperWhen } from "@/components/exams/bits";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { requireUser } from "@/lib/auth/api";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { formatMarks, paperSections, sortPapers, uuidParam } from "@/lib/exams/rules";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";

const shell = "flex w-full flex-col gap-4 [overflow-wrap:anywhere]";
const get = () => ({ cache: "no-store" as const, signal: signal() });

/**
 * The subject teacher's exams (`base` = the area this login came from): the
 * exam list, then per exam only their own papers for marks entry plus the
 * results of sections they teach or lead as class teacher (the API narrows
 * every read; nothing here widens it).
 */
export async function TeacherExamsPage({ base }: { base: "/teacher/exams" | "/admin/my-exams" }) {
  const t = await getServerT();
  const me = await requireUser(base);
  if (!can(me.permissions, "exams.marks") && !can(me.permissions, "exams.view")) return <NoAccess />;
  const exams = await scall((c) => c.GET("/api/v1/exams", get()));
  const header = <PageHeader title={t("ex.title")} description={t("ex.teacher.desc")} />;
  if (exams.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <LoadProblem result={exams} />
      </div>
    );
  }
  return (
    <div className={shell}>
      {header}
      {exams.data.length === 0 ? (
        <ExamsEmpty title={t("ex.none")} hint={t("ex.noneTeacher")} />
      ) : (
        <ul className="flex flex-col gap-2">
          {exams.data.map((exam) => (
            <li key={exam.id}>
              <ExamCard exam={exam} href={`${base}/${exam.id}`} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

export async function TeacherExamPage({
  base,
  examId: examIdParam,
  section: sectionParam,
}: {
  base: "/teacher/exams" | "/admin/my-exams";
  examId: string;
  section?: string;
}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const examId = uuidParam(examIdParam);
  if (!examId) notFound();
  const me = await requireUser(`${base}/${examId}`);
  if (!can(me.permissions, "exams.marks") && !can(me.permissions, "exams.view")) return <NoAccess />;
  const [examResult, papersResult, mine] = await Promise.all([
    scall((c) => c.GET("/api/v1/exams/{exam_id}", { ...get(), params: { path: { exam_id: examId } } })),
    scall((c) => c.GET("/api/v1/exams/{exam_id}/papers", { ...get(), params: { path: { exam_id: examId } } })),
    // Class-teacher sections have results even when no paper is theirs.
    scall((c) => c.GET("/api/v1/students/teaching-assignments/me", get())),
  ]);
  if (examResult.kind !== "ok") {
    return (
      <div className={shell}>
        <PageHeader title={t("ex.title")} back={{ href: base, label: t("ex.back") }} />
        <LoadProblem result={examResult} />
      </div>
    );
  }
  const exam = examResult.data;
  const papers = papersResult.kind === "ok" ? sortPapers(papersResult.data) : [];
  const mySections =
    mine.kind === "ok"
      ? [
          ...mine.data.class_teacher_of.map((s) => ({ sectionId: s.section_id, className: s.class_name, sectionName: s.section_name })),
          ...mine.data.teaching.map((s) => ({ sectionId: s.section_id, className: s.class_name, sectionName: s.section_name })),
        ]
      : [];
  const sections = [...paperSections(papers), ...mySections.filter((s) => !papers.some((p) => p.section_id === s.sectionId))]
    .filter((s, i, all) => all.findIndex((x) => x.sectionId === s.sectionId) === i)
    .sort((a, b) => a.className.localeCompare(b.className) || a.sectionName.localeCompare(b.sectionName));
  const chosenSection = sections.find((s) => s.sectionId === uuidParam(sectionParam)) ?? sections[0];
  const results = chosenSection
    ? await scall((c) =>
        c.GET("/api/v1/exams/{exam_id}/sections/{section_id}/results", {
          ...get,
          params: { path: { exam_id: examId, section_id: chosenSection.sectionId } },
        }),
      )
    : null;
  const locked = exam.is_published;

  return (
    <div className={shell}>
      <PageHeader title={exam.name} description={exam.session_name} back={{ href: base, label: t("ex.back") }} />
      <div>
        <ExamStatus exam={exam} />
      </div>
      {locked ? (
        <Card role="alert" className="border-s-4 border-s-[var(--warning-color)]">
          <CardDescription>{t("ex.marksLocked")}</CardDescription>
        </Card>
      ) : null}

      <section aria-label={t("ex.dateSheet")} className="flex flex-col gap-3">
        <h2 className="text-base font-semibold">{t("ex.dateSheet")}</h2>
        {papersResult.kind !== "ok" ? (
          <LoadProblem result={papersResult} />
        ) : papers.length === 0 ? (
          <ExamsEmpty title={t("ex.noPapersTeacher")} />
        ) : (
          <ul className="flex flex-col gap-2">
            {papers.map((paper) => (
              <li
                key={paper.id}
                className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-s-4 border-s-primary bg-card p-3 shadow-sm"
                data-testid="paper-row"
              >
                <span className="min-w-0 flex-1 basis-48">
                  <span className="block break-words font-semibold">
                    {paper.subject_name}
                    <span className="font-medium text-muted-foreground">
                      {" · "}
                      {paper.class_name} - {paper.section_name}
                    </span>
                  </span>
                  <span className="block text-sm text-muted-foreground">
                    {paperWhen(paper, locale)}
                    {" · "}
                    {t("ex.totalMarks")} {formatMarks(paper.total_marks)}
                    {" · "}
                    {t("ex.passMarks")} {formatMarks(paper.pass_marks)}
                  </span>
                </span>
                <Link href={`${base}/${examId}/marks/${paper.id}`} className={buttonVariants({ variant: "outline" })}>
                  {t(locked ? "ex.viewMarks" : "ex.enterMarks")}
                </Link>
              </li>
            ))}
          </ul>
        )}
      </section>

      {sections.length > 0 ? (
        <section aria-label={t("ex.results")} className="flex flex-col gap-3">
          <h2 className="text-base font-semibold">{t("ex.results")}</h2>
          <form method="get" action={`${base}/${examId}`} className="flex flex-col gap-2 sm:flex-row sm:items-end">
            <div className="flex min-w-0 flex-col gap-1 sm:w-80">
              <label htmlFor="ex-teacher-results-section" className="text-sm font-medium">
                {t("ex.section")}
              </label>
              <select id="ex-teacher-results-section" name="section" defaultValue={chosenSection?.sectionId} className={fieldClass}>
                {sections.map((s) => (
                  <option key={s.sectionId} value={s.sectionId}>
                    {s.className} - {s.sectionName}
                  </option>
                ))}
              </select>
            </div>
            <button type="submit" className={buttonVariants({ variant: "outline" })}>
              {t("ex.show")}
            </button>
          </form>
          {results === null ? null : results.kind !== "ok" ? (
            <LoadProblem result={results} />
          ) : results.data.students.length === 0 ? (
            <ExamsEmpty title={t("ex.noResults")} />
          ) : (
            <SectionResultsTable students={results.data.students} positionEnabled={results.data.position_enabled} />
          )}
        </section>
      ) : null}
    </div>
  );
}
