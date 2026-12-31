import Link from "next/link";
import { notFound } from "next/navigation";
import { BandsLine, ExamCard, ExamStatus, ExamsEmpty, SectionResultsTable, paperWhen } from "@/components/exams/bits";
import { ExamForm, PaperForm } from "@/components/exams/forms";
import { ActionButton } from "@/components/school/action-button";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { requireUser } from "@/lib/auth/api";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { deleteExam, deletePaper, setExamPublished } from "@/lib/exams/actions";
import { loadExamPickers, loadExamSessions } from "@/lib/exams/pickers";
import {
  canSetupExams,
  formatMarks,
  paperSections,
  sortPapers,
  uuidParam,
  type Exam,
} from "@/lib/exams/rules";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import { cn } from "@/lib/utils";

const shell = "flex w-full flex-col gap-4 [overflow-wrap:anywhere]";
const get = () => ({ cache: "no-store" as const, signal: signal() });

const canRead = (permissions: readonly string[]) =>
  can(permissions, "exams.view") || can(permissions, "exams.manage") || can(permissions, "exams.marks");

/** Office exams list; school-wide manage also gets the create form. */
export async function OfficeExamsPage({ create }: { create?: string }) {
  const t = await getServerT();
  const me = await requireUser("/admin/exams");
  if (!canRead(me.permissions)) return <NoAccess />;
  const setup = canSetupExams(me.permissions, me.allowed_branch_ids);
  const manage = can(me.permissions, "exams.manage");
  const [exams, sessions] = await Promise.all([
    scall((c) => c.GET("/api/v1/exams", get())),
    setup && create === "1" ? loadExamSessions(me) : Promise.resolve([]),
  ]);
  const header = <PageHeader title={t("ex.title")} description={t("ex.office.desc")} />;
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
      {!manage ? (
        <Card>
          <CardDescription>{t("ex.viewOnly")}</CardDescription>
        </Card>
      ) : !setup ? (
        <Card>
          <CardDescription>{t("ex.branchManage")}</CardDescription>
        </Card>
      ) : null}

      {setup && create === "1" ? (
        <Card className="flex flex-col gap-3 border-s-4 border-s-primary">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">{t("ex.new")}</CardTitle>
            <Link href="/admin/exams" className={buttonVariants({ variant: "ghost" })}>
              {t("ex.back")}
            </Link>
          </div>
          {sessions.length === 0 ? (
            <p role="alert" className="text-sm text-muted-foreground">{t("ex.noSessions")}</p>
          ) : null}
          <ExamForm idPrefix="ex-new" sessions={sessions} />
        </Card>
      ) : setup ? (
        <Link href="/admin/exams?new=1" className={cn(buttonVariants(), "self-start px-6")}>
          {t("ex.new")}
        </Link>
      ) : null}

      {exams.data.length === 0 ? (
        <ExamsEmpty title={t("ex.none")} hint={setup ? t("ex.noneHint") : undefined} />
      ) : (
        <ul className="flex flex-col gap-2">
          {exams.data.map((exam) => (
            <li key={exam.id}>
              <ExamCard exam={exam} href={`/admin/exams/${exam.id}`} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/**
 * One exam in the office: status + publish lock, date sheet (papers CRUD),
 * marks links, and the section results table with print links. `base` is
 * `/admin/exams` here; the teacher screen has its own narrower page.
 */
export async function OfficeExamPage({
  examId: examIdParam,
  edit,
  add,
  editPaper,
  section: sectionParam,
}: {
  examId: string;
  edit?: string;
  add?: string;
  editPaper?: string;
  section?: string;
}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const examId = uuidParam(examIdParam);
  if (!examId) notFound();
  const me = await requireUser(`/admin/exams/${examId}`);
  if (!canRead(me.permissions)) return <NoAccess />;
  const setup = canSetupExams(me.permissions, me.allowed_branch_ids);
  const manage = can(me.permissions, "exams.manage");
  const base = `/admin/exams/${examId}`;

  const [examResult, papersResult, pickers, sessions] = await Promise.all([
    scall((c) => c.GET("/api/v1/exams/{exam_id}", { ...get(), params: { path: { exam_id: examId } } })),
    scall((c) => c.GET("/api/v1/exams/{exam_id}/papers", { ...get(), params: { path: { exam_id: examId } } })),
    manage ? loadExamPickers(me) : Promise.resolve({ sections: [], subjects: [] }),
    setup && edit === "1" ? loadExamSessions(me) : Promise.resolve([]),
  ]);
  if (examResult.kind !== "ok") {
    return (
      <div className={shell}>
        <PageHeader title={t("ex.title")} back={{ href: "/admin/exams", label: t("ex.back") }} />
        <LoadProblem result={examResult} />
      </div>
    );
  }
  const exam: Exam = examResult.data;
  const papers = papersResult.kind === "ok" ? sortPapers(papersResult.data) : [];
  const locked = exam.is_published;
  const editingPaper = manage && !locked ? papers.find((p) => p.id === uuidParam(editPaper)) : undefined;
  const addingPaper = manage && !locked && !editingPaper && add === "1";
  const sections = paperSections(papers);
  const chosenSection = sections.find((s) => s.sectionId === uuidParam(sectionParam)) ?? sections[0];
  const results = chosenSection
    ? await scall((c) =>
        c.GET("/api/v1/exams/{exam_id}/sections/{section_id}/results", {
          ...get,
          params: { path: { exam_id: examId, section_id: chosenSection.sectionId } },
        }),
      )
    : null;

  return (
    <div className={shell}>
      <PageHeader
        title={exam.name}
        description={exam.session_name}
        back={{ href: "/admin/exams", label: t("ex.back") }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <ExamStatus exam={exam} />
        <BandsLine bands={exam.grade_bands} />
      </div>

      {locked ? (
        <Card role="alert" className="border-s-4 border-s-[var(--warning-color)]">
          <CardDescription>{t("ex.locked")}</CardDescription>
        </Card>
      ) : !manage ? (
        <Card>
          <CardDescription>{t("ex.viewOnly")}</CardDescription>
        </Card>
      ) : !setup ? (
        <Card>
          <CardDescription>{t("ex.branchManage")}</CardDescription>
        </Card>
      ) : null}

      {setup ? (
        <div className="flex flex-wrap items-start gap-2">
          <div className="flex flex-col gap-1">
            <ActionButton
              action={setExamPublished}
              fields={{ exam_id: exam.id, publish: locked ? "0" : "1" }}
              label={t(locked ? "ex.unpublish" : "ex.publish")}
              variant={locked ? "outline" : "default"}
              confirm
              lostMessage="ex.err.lost"
            />
            <p className="max-w-xs text-xs text-muted-foreground">{t(locked ? "ex.unpublishHint" : "ex.publishHint")}</p>
          </div>
          {!locked ? (
            <Link href={`${base}?edit=1`} className={buttonVariants({ variant: "outline" })}>
              {t("ex.edit")}
            </Link>
          ) : null}
        </div>
      ) : null}

      {setup && !locked && edit === "1" ? (
        <Card className="flex flex-col gap-3 border-s-4 border-s-primary">
          <div className="flex flex-wrap items-center justify-between gap-2">
            <CardTitle className="text-base">{t("ex.edit")}</CardTitle>
            <Link href={base} className={buttonVariants({ variant: "ghost" })}>
              {t("ex.backToExam")}
            </Link>
          </div>
          <ExamForm idPrefix="ex-edit" sessions={sessions} initial={exam} />
          <div className="border-t pt-3">
            <p className="mb-2 text-sm text-muted-foreground">{t("ex.deleteHint")}</p>
            <ActionButton
              action={deleteExam}
              fields={{ exam_id: exam.id }}
              label={t("ex.delete")}
              variant="ghost"
              confirm
              danger
              lostMessage="ex.err.lost"
            />
          </div>
        </Card>
      ) : null}

      <section aria-label={t("ex.dateSheet")} className="flex flex-col gap-3">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <div>
            <h2 className="text-base font-semibold">{t("ex.dateSheet")}</h2>
            <p className="text-sm text-muted-foreground">{t("ex.dateSheetHint")}</p>
          </div>
          {manage && !locked && !addingPaper && !editingPaper ? (
            <Link href={`${base}?add=1`} className={buttonVariants({ variant: "outline" })}>
              {t("ex.addPaper")}
            </Link>
          ) : null}
        </div>

        {addingPaper || editingPaper ? (
          <Card className="flex flex-col gap-3 border-s-4 border-s-primary">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <CardTitle className="text-base">{t(editingPaper ? "ex.editPaper" : "ex.addPaper")}</CardTitle>
              <Link href={base} className={buttonVariants({ variant: "ghost" })}>
                {t("ex.backToExam")}
              </Link>
            </div>
            {pickers.sections.length === 0 ? (
              <p role="alert" className="text-sm text-muted-foreground">
                {t(can(me.permissions, "academics.view") ? "ex.noSections" : "ex.noPickers")}
              </p>
            ) : null}
            <PaperForm
              idPrefix={editingPaper ? `ex-paper-${editingPaper.id}` : "ex-paper-new"}
              examId={exam.id}
              sections={pickers.sections}
              subjects={pickers.subjects}
              initial={editingPaper}
              defaultSectionId={chosenSection?.sectionId}
            />
            {editingPaper ? (
              <div className="border-t pt-3">
                <ActionButton
                  action={deletePaper}
                  fields={{ exam_id: exam.id, paper_id: editingPaper.id }}
                  label={t("ex.deletePaper")}
                  variant="ghost"
                  confirm
                  danger
                  lostMessage="ex.err.lost"
                />
              </div>
            ) : null}
          </Card>
        ) : null}

        {papersResult.kind !== "ok" ? (
          <LoadProblem result={papersResult} />
        ) : papers.length === 0 ? (
          <ExamsEmpty title={t("ex.noPapers")} hint={manage && !locked ? t("ex.noPapersHint") : undefined} />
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
                <span className="flex flex-wrap gap-1">
                  {manage ? (
                    <Link href={`${base}/marks/${paper.id}`} className={buttonVariants({ variant: "outline" })}>
                      {t(locked ? "ex.viewMarks" : "ex.enterMarks")}
                    </Link>
                  ) : null}
                  {manage && !locked ? (
                    <Link
                      href={`${base}?editPaper=${paper.id}`}
                      aria-label={`${t("ex.editPaper")}: ${paper.subject_name} ${paper.class_name} - ${paper.section_name}`}
                      className={buttonVariants({ variant: "ghost" })}
                    >
                      {t("ex.editPaper")}
                    </Link>
                  ) : null}
                </span>
              </li>
            ))}
          </ul>
        )}
      </section>

      <section aria-label={t("ex.results")} className="flex flex-col gap-3">
        <div>
          <h2 className="text-base font-semibold">{t("ex.results")}</h2>
          <p className="text-sm text-muted-foreground">{t("ex.resultsHint")}</p>
        </div>
        {sections.length === 0 ? (
          <ExamsEmpty title={t("ex.noPapers")} />
        ) : (
          <>
            <form method="get" action={base} className="flex flex-col gap-2 sm:flex-row sm:items-end">
              <div className="flex min-w-0 flex-col gap-1 sm:w-80">
                <label htmlFor="ex-results-section" className="text-sm font-medium">
                  {t("ex.section")}
                </label>
                <select id="ex-results-section" name="section" defaultValue={chosenSection?.sectionId} className={fieldClass}>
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
              <SectionResultsTable
                students={results.data.students}
                positionEnabled={results.data.position_enabled}
                printBase={`${base}/print`}
              />
            )}
          </>
        )}
      </section>
    </div>
  );
}
