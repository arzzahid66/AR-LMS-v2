import Link from "next/link";
import { notFound } from "next/navigation";
import { ExamsEmpty, ResultPill, ResultSummary } from "@/components/exams/bits";
import { ParentExamsAlertsHint } from "@/components/parent/api-alerts";
import { ChildSwitch, PartFailed, childName, loadChild } from "@/components/parent/api-shared";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { getServerT } from "@/lib/i18n-server";
import { formatMarks, ordinal, uuidParam, type ParentExamSummary } from "@/lib/exams/rules";
import { getChildExams, getChildResultCard } from "@/lib/parent/data";
import { cn } from "@/lib/utils";
import { PARENT_SHELL } from "@/lib/parent/shell";

const shell = PARENT_SHELL;

/** One published exam as a tappable card with the headline result. */
function ParentExamCard({ exam, childId }: { exam: ParentExamSummary; childId: string }) {
  return (
    <Link
      href={`/parent/exams/${exam.exam_id}?child=${childId}`}
      className="flex min-h-11 flex-col gap-2 rounded-xl border bg-card p-4 text-card-foreground shadow-sm transition-colors hover:bg-muted"
      data-testid="parent-exam-card"
    >
      <span className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 break-words text-base font-semibold">{exam.exam_name}</span>
        {exam.marks_complete ? null : <ResultPill passed={null} complete={false} />}
      </span>
      <span className="text-sm text-muted-foreground">
        {exam.session_name} · {exam.class_name} - {exam.section_name}
      </span>
      <ResultSummary
        obtained={exam.obtained_marks}
        total={exam.total_marks}
        percentage={exam.percentage}
        grade={exam.grade}
        position={exam.position}
      />
    </Link>
  );
}

/** Parent exams: published results only for the selected child. */
export async function ParentExamsPage({ childId }: { childId: string | undefined }) {
  const t = await getServerT();
  const { stop, child, items } = await loadChild("/parent/exams", childId);
  if (!child) return stop;
  const result = await getChildExams(child.id);
  const header = <PageHeader title={t("ex.title")} description={t("ex.parent.desc", { name: childName(child) })} />;
  if (result.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <ChildSwitch items={items} current={child.id} path="/parent/exams" />
        <LoadProblem result={result} />
      </div>
    );
  }
  return (
    <div className={shell}>
      {header}
      <ChildSwitch items={items} current={child.id} path="/parent/exams" />
      <ParentExamsAlertsHint />
      {result.data.length === 0 ? (
        <ExamsEmpty title={t("ex.parent.none")} />
      ) : (
        <ul className="flex flex-col gap-2">
          {result.data.map((exam) => (
            <li key={exam.exam_id}>
              <ParentExamCard exam={exam} childId={child.id} />
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}

/** One published exam for a parent: subject marks + print links. */
export async function ParentExamPage({ childId, examId: examIdParam }: { childId: string | undefined; examId: string }) {
  const t = await getServerT();
  const examId = uuidParam(examIdParam);
  if (!examId) notFound();
  const { stop, child, items } = await loadChild(`/parent/exams/${examId}`, childId);
  if (!child) return stop;
  const result = await getChildResultCard(child.id, examId);
  if (result.kind !== "ok") {
    return (
      <div className={shell}>
        <PageHeader title={t("ex.title")} back={{ href: `/parent/exams?child=${child.id}`, label: t("ex.back") }} />
        <ChildSwitch items={items} current={child.id} path="/parent/exams" />
        <LoadProblem result={result} />
      </div>
    );
  }
  const card = result.data;
  return (
    <div className={shell}>
      <PageHeader
        title={card.exam_name}
        description={`${card.session_name} · ${card.class_name} - ${card.section_name}`}
        back={{ href: `/parent/exams?child=${child.id}`, label: t("ex.back") }}
      />
      <ResultSummary
        obtained={card.obtained_marks}
        total={card.total_marks}
        percentage={card.percentage}
        grade={card.grade}
        position={card.position_enabled ? card.position : null}
      />
      <div className="flex flex-wrap items-center gap-2 text-sm">
        <ResultPill passed={card.all_passed} complete={card.marks_complete} />
        <span className="font-medium">
          {card.all_passed === null ? t("ex.incomplete") : t(card.all_passed ? "ex.allPassed" : "ex.someFailed")}
        </span>
        {card.position_enabled && card.position !== null ? (
          <span className="text-muted-foreground">
            {ordinal(card.position)} {t("ex.ofClass", { count: String(card.class_size) })}
          </span>
        ) : null}
      </div>

      <section aria-label={t("ex.subjects")} className="flex flex-col gap-2">
        <h2 className="text-base font-semibold">{t("ex.subjects")}</h2>
        <ul className="flex flex-col gap-2">
          {card.subjects.map((subject) => (
            <li
              key={subject.paper_id}
              className="flex flex-wrap items-center gap-x-3 gap-y-1 rounded-xl border border-s-4 border-s-primary bg-card p-3 shadow-sm"
              data-testid="parent-subject-row"
            >
              <span className="min-w-0 flex-1 basis-36 break-words font-semibold">{subject.subject_name}</span>
              <span className="tabular-nums text-sm">
                {subject.is_absent
                  ? t("ex.absent")
                  : subject.entered && subject.obtained_marks !== null
                    ? t("ex.marksOf", { obtained: formatMarks(subject.obtained_marks), total: formatMarks(subject.total_marks) })
                    : t("ex.notEntered")}
                {subject.grade ? <span className="font-semibold"> · {subject.grade}</span> : null}
              </span>
              <ResultPill passed={subject.passed} absent={subject.is_absent} complete={subject.entered} />
            </li>
          ))}
        </ul>
      </section>

      <Card className="flex flex-col gap-3">
        <CardTitle>{t("ex.print")}</CardTitle>
        <CardDescription>{t("ex.parent.cardHint")}</CardDescription>
        <div className="flex flex-wrap gap-2">
          <Link href={`/parent/exams/${examId}/print/result-card?child=${child.id}`} className={buttonVariants({ variant: "outline" })}>
            {t("ex.printCard")}
          </Link>
          <Link href={`/parent/exams/${examId}/print/roll-slip?child=${child.id}`} className={buttonVariants({ variant: "outline" })}>
            {t("ex.printSlip")}
          </Link>
        </div>
      </Card>
    </div>
  );
}

/** Parent home: the latest published result and the way to all of them. */
export async function ParentExamsCard({ childId }: { childId: string }) {
  const t = await getServerT();
  const result = await getChildExams(childId);
  if (result.kind === "forbidden") return null; // switched off between the flag check and here
  const latest = result.kind === "ok" ? result.data[0] : undefined;
  return (
    <Card className="flex flex-col gap-3" data-testid="exams-card">
      <CardTitle>{t("ex.title")}</CardTitle>
      {result.kind !== "ok" ? (
        <PartFailed />
      ) : !latest ? (
        <p className="text-sm text-muted-foreground">{t("ex.parent.none")}</p>
      ) : (
        <>
          <p className="text-sm font-medium text-muted-foreground">
            {t("ex.parent.latest")}: <span className="font-semibold text-foreground">{latest.exam_name}</span>
          </p>
          <ResultSummary
            obtained={latest.obtained_marks}
            total={latest.total_marks}
            percentage={latest.percentage}
            grade={latest.grade}
            position={latest.position}
          />
        </>
      )}
      <Link href={`/parent/exams?child=${childId}`} className={cn(buttonVariants({ variant: "outline" }), "mt-auto")}>
        {t("ex.parent.seeAll")}
      </Link>
    </Card>
  );
}
