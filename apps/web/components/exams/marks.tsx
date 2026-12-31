import { notFound } from "next/navigation";
import { ExamsEmpty, paperWhen } from "@/components/exams/bits";
import { MarksForm } from "@/components/exams/forms";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { Card, CardDescription } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/api";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { formatMarks, uuidParam } from "@/lib/exams/rules";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";

/**
 * One paper's marks-entry sheet (office manage or the assigned subject
 * teacher; the API narrows and refuses everyone else). Published = locked,
 * read-only. `base` is the area the login came from.
 */
export async function MarksPage({
  base,
  examId: examIdParam,
  paperId: paperIdParam,
}: {
  base: "/admin/exams" | "/admin/my-exams" | "/teacher/exams";
  examId: string;
  paperId: string;
}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const examId = uuidParam(examIdParam);
  const paperId = uuidParam(paperIdParam);
  if (!examId || !paperId) notFound();
  const me = await requireUser(`${base}/${examId}/marks/${paperId}`);
  if (!can(me.permissions, "exams.manage") && !can(me.permissions, "exams.marks")) return <NoAccess />;
  const get = { cache: "no-store" as const, signal: signal() };
  const [exam, marks] = await Promise.all([
    scall((c) => c.GET("/api/v1/exams/{exam_id}", { ...get, params: { path: { exam_id: examId } } })),
    scall((c) =>
      c.GET("/api/v1/exams/{exam_id}/papers/{paper_id}/marks", {
        ...get,
        params: { path: { exam_id: examId, paper_id: paperId } },
      }),
    ),
  ]);
  const back = { href: `${base}/${examId}`, label: t("ex.backToExam") };
  if (exam.kind !== "ok" || marks.kind !== "ok") {
    return (
      <div className="flex w-full flex-col gap-4 [overflow-wrap:anywhere]">
        <PageHeader title={t("ex.marksTitle")} back={back} />
        {exam.kind !== "ok" ? <LoadProblem result={exam} /> : marks.kind !== "ok" ? <LoadProblem result={marks} /> : null}
      </div>
    );
  }
  const paper = marks.data.paper;
  const locked = exam.data.is_published;
  return (
    <div className="flex w-full flex-col gap-4 [overflow-wrap:anywhere]">
      <PageHeader
        title={`${t("ex.marksTitle")}: ${paper.subject_name}`}
        description={`${exam.data.name} · ${paper.class_name} - ${paper.section_name} · ${paperWhen(paper, locale)} · ${t("ex.totalMarks")} ${formatMarks(paper.total_marks)} · ${t("ex.passMarks")} ${formatMarks(paper.pass_marks)}`}
        back={back}
      />
      {locked ? (
        <Card role="alert" className="border-s-4 border-s-[var(--warning-color)]">
          <CardDescription>{t("ex.marksLocked")}</CardDescription>
        </Card>
      ) : (
        <p className="text-sm text-muted-foreground">{t("ex.marksHint")}</p>
      )}
      {marks.data.entries.length === 0 ? (
        <ExamsEmpty title={t("ex.noStudents")} />
      ) : (
        <MarksForm examId={examId} paper={paper} entries={marks.data.entries} locked={locked} />
      )}
    </div>
  );
}
