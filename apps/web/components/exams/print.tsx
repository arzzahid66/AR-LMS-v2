import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { BandsLine, ResultPill, ResultSummary } from "@/components/exams/bits";
import { PrintButton } from "@/components/fee-desk/print-button";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { requireUser } from "@/lib/auth/api";
import { formatDate } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { SchoolLogo } from "@/components/branding/school-logo";
import {
  formatMarks,
  ordinal,
  sortPapers,
  uuidParam,
  type ResultCard,
  type RollSlip,
} from "@/lib/exams/rules";
import { getChildResultCard, getChildRollSlip } from "@/lib/parent/data";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";
import type { ShellTenant } from "@/lib/tenant-map";
import { getCurrentTenant } from "@/lib/tenant";
import { formatTime } from "@/lib/timetable/rules";
import { cn } from "@/lib/utils";

/**
 * Browser-print result card / roll slip: one A4 portrait sheet in the
 * school's colours (theme tokens + exact colour printing, see `.exam-sheet`
 * in globals.css). On screen it is the same sheet; at 360px the tables
 * scroll inside the sheet, never the page.
 */

function SheetHeader({ school, title, subtitle }: { school: ShellTenant; title: string; subtitle: string }) {
  return (
    <header className="flex items-center gap-3 border-b-2 border-primary pb-3 print:pb-2">
      <SchoolLogo name={school.branding.short_name} logoUrl={school.branding.logo_url} size={48} className="print:size-10" />
      <div className="min-w-0 flex-1">
        <p className="break-words text-lg font-bold leading-tight print:text-base">{school.tenant.name}</p>
        <p className="text-sm font-medium text-muted-foreground">
          {title} · {subtitle}
        </p>
      </div>
    </header>
  );
}

async function StudentLine({
  name,
  admissionNo,
  rollNo,
  className,
  sectionName,
}: {
  name: string;
  admissionNo: string;
  rollNo: number | null;
  className: string;
  sectionName: string;
}) {
  const t = await getServerT();
  const cells: { label: string; value: string }[] = [
    { label: t("ex.student"), value: name },
    { label: t("ex.class"), value: `${className} - ${sectionName}` },
    { label: t("ex.rollNo"), value: rollNo === null ? "—" : String(rollNo) },
    { label: t("ex.admissionNo"), value: admissionNo },
  ];
  return (
    <dl className="grid grid-cols-2 gap-3 sm:grid-cols-4">
      {cells.map((cell) => (
        <div key={cell.label}>
          <dt className="text-xs font-medium text-muted-foreground">{cell.label}</dt>
          <dd className="break-words font-semibold"><bdi>{cell.value}</bdi></dd>
        </div>
      ))}
    </dl>
  );
}

// Whole words at 360px too ("OBTAINED", "Mathematics"): the sheet table
// scrolls inside its wrapper on a phone; print drops the min-width below.
const head = "whitespace-nowrap px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground";
const cell = "whitespace-nowrap px-3 py-2 align-top";

export async function ResultCardSheet({ school, card }: { school: ShellTenant; card: ResultCard }) {
  const t = await getServerT();
  return (
    <article aria-label={t("ex.resultCard")} className="exam-sheet flex flex-col gap-4 bg-card p-4 print:gap-3 print:p-0" data-testid="result-card-sheet">
      <SheetHeader school={school} title={t("ex.resultCard")} subtitle={`${card.exam_name} · ${card.session_name}`} />
      {!card.is_published ? (
        <p className="rounded-md bg-warning px-3 py-2 text-sm font-semibold text-warning-foreground print:hidden">{t("ex.preview")}</p>
      ) : null}
      <StudentLine
        name={card.student_name}
        admissionNo={card.admission_no}
        rollNo={card.roll_no}
        className={card.class_name}
        sectionName={card.section_name}
      />
      <div className="overflow-x-auto print:overflow-visible">
        <table className="w-full min-w-[520px] border-collapse text-sm print:min-w-0">
          <caption className="sr-only">{t("ex.subjects")}</caption>
          <thead>
            <tr className="border-b bg-muted/50">
              <th scope="col" className={head}>{t("ex.subject")}</th>
              <th scope="col" className={head}>{t("ex.obtainedCol")}</th>
              <th scope="col" className={head}>{t("ex.totalCol")}</th>
              <th scope="col" className={head}>{t("ex.passCol")}</th>
              <th scope="col" className={head}>{t("ex.percent")}</th>
              <th scope="col" className={head}>{t("ex.grade")}</th>
              <th scope="col" className={head}>{t("ex.status")}</th>
            </tr>
          </thead>
          <tbody>
            {card.subjects.map((subject) => (
              <tr key={subject.paper_id} className="border-b last:border-0">
                <th scope="row" className={cn(cell, "text-left font-medium")}>{subject.subject_name}</th>
                <td className={cn(cell, "tabular-nums")}>
                  {subject.is_absent
                    ? t("ex.absent")
                    : subject.entered && subject.obtained_marks !== null
                      ? formatMarks(subject.obtained_marks)
                      : t("ex.notEntered")}
                </td>
                <td className={cn(cell, "tabular-nums")}>{formatMarks(subject.total_marks)}</td>
                <td className={cn(cell, "tabular-nums")}>{formatMarks(subject.pass_marks)}</td>
                <td className={cn(cell, "tabular-nums")}>{subject.percentage === null ? "—" : `${formatMarks(subject.percentage)}%`}</td>
                <td className={cn(cell, "font-semibold")}>{subject.grade ?? "—"}</td>
                <td className={cell}>
                  <ResultPill passed={subject.passed} absent={subject.is_absent} complete={subject.entered} />
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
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
      <BandsLine bands={card.grade_bands} />
      <div className="mt-6 grid grid-cols-2 gap-8 text-sm print:mt-10">
        {[t("ex.signatureClass"), t("ex.signaturePrincipal")].map((label) => (
          <div key={label} className="border-t pt-2 font-medium">{label}</div>
        ))}
      </div>
    </article>
  );
}

export async function RollSlipSheet({ school, slip }: { school: ShellTenant; slip: RollSlip }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const papers = sortPapers(slip.papers);
  return (
    <article aria-label={t("ex.rollSlip")} className="exam-sheet flex flex-col gap-4 bg-card p-4 print:gap-3 print:p-0" data-testid="roll-slip-sheet">
      <SheetHeader school={school} title={t("ex.rollSlip")} subtitle={`${slip.exam_name} · ${slip.session_name}`} />
      {!slip.is_published ? (
        <p className="rounded-md bg-warning px-3 py-2 text-sm font-semibold text-warning-foreground print:hidden">{t("ex.preview")}</p>
      ) : null}
      <StudentLine
        name={slip.student_name}
        admissionNo={slip.admission_no}
        rollNo={slip.roll_no}
        className={slip.class_name}
        sectionName={slip.section_name}
      />
      <div className="overflow-x-auto print:overflow-visible">
        <table className="w-full min-w-[480px] border-collapse text-sm print:min-w-0">
          <caption className="sr-only">{t("ex.dateSheet")}</caption>
          <thead>
            <tr className="border-b bg-muted/50">
              <th scope="col" className={head}>{t("ex.subject")}</th>
              <th scope="col" className={head}>{t("ex.date")}</th>
              <th scope="col" className={head}>{t("ex.start")}</th>
              <th scope="col" className={head}>{t("ex.end")}</th>
              <th scope="col" className={head}>{t("ex.totalCol")}</th>
            </tr>
          </thead>
          <tbody>
            {papers.map((paper) => (
              <tr key={paper.id} className="border-b last:border-0">
                <th scope="row" className={cn(cell, "text-left font-medium")}>{paper.subject_name}</th>
                <td className={cell}>{formatDate(paper.exam_date, locale)}</td>
                <td className={cell}>{formatTime(paper.start_time)}</td>
                <td className={cell}>{formatTime(paper.end_time)}</td>
                <td className={cn(cell, "tabular-nums")}>{formatMarks(paper.total_marks)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </article>
  );
}

async function PrintShell({ title, backHref, backLabel, children }: { title: string; backHref: string; backLabel: string; children: ReactNode }) {
  const t = await getServerT();
  return (
    <div className="flex w-full flex-col gap-4 [overflow-wrap:anywhere]">
      <div className="flex flex-col gap-3 print:hidden">
        <PageHeader title={title} description={t("ex.printHint")} back={{ href: backHref, label: backLabel }} />
        <div className="flex flex-wrap gap-2">
          <PrintButton label={t("ex.print")} />
          <Link href={backHref} className={buttonVariants({ variant: "outline" })}>
            {backLabel}
          </Link>
        </div>
      </div>
      {children}
    </div>
  );
}

/** Office print page (preview allowed before publishing). */
export async function OfficePrintPage({
  kind,
  examId: examIdParam,
  student: studentParam,
}: {
  kind: "result-card" | "roll-slip";
  examId: string;
  student?: string;
}) {
  const t = await getServerT();
  const examId = uuidParam(examIdParam);
  const studentId = uuidParam(studentParam);
  if (!examId || !studentId) notFound();
  const me = await requireUser(`/admin/exams/${examId}`);
  if (!can(me.permissions, "exams.view") && !can(me.permissions, "exams.manage") && !can(me.permissions, "exams.marks")) {
    return <NoAccess />;
  }
  const get = { cache: "no-store" as const, signal: signal() };
  const [result, school] = await Promise.all([
    kind === "result-card"
      ? scall((c) =>
          c.GET("/api/v1/exams/{exam_id}/students/{student_id}/result-card", {
            ...get,
            params: { path: { exam_id: examId, student_id: studentId } },
          }),
        )
      : scall((c) =>
          c.GET("/api/v1/exams/{exam_id}/students/{student_id}/roll-slip", {
            ...get,
            params: { path: { exam_id: examId, student_id: studentId } },
          }),
        ),
    getCurrentTenant(),
  ]);
  if (result.kind !== "ok") return <LoadProblem result={result} />;
  return (
    <PrintShell
      title={t(kind === "result-card" ? "ex.printCard" : "ex.printSlip")}
      backHref={`/admin/exams/${examId}`}
      backLabel={t("ex.backToExam")}
    >
      {kind === "result-card" ? (
        <ResultCardSheet school={school} card={result.data as ResultCard} />
      ) : (
        <RollSlipSheet school={school} slip={result.data as RollSlip} />
      )}
    </PrintShell>
  );
}

/** Parent print page (published only — the API 404s an unpublished exam). */
export async function ParentPrintPage({
  kind,
  childId,
  examId: examIdParam,
}: {
  kind: "result-card" | "roll-slip";
  childId: string;
  examId: string;
}) {
  const t = await getServerT();
  const examId = uuidParam(examIdParam);
  if (!examId) notFound();
  const [result, school] = await Promise.all([
    kind === "result-card" ? getChildResultCard(childId, examId) : getChildRollSlip(childId, examId),
    getCurrentTenant(),
  ]);
  if (result.kind !== "ok") return <LoadProblem result={result} />;
  return (
    <PrintShell
      title={t(kind === "result-card" ? "ex.printCard" : "ex.printSlip")}
      backHref={`/parent/exams/${examId}?child=${childId}`}
      backLabel={t("ex.backToExam")}
    >
      {kind === "result-card" ? (
        <ResultCardSheet school={school} card={result.data as ResultCard} />
      ) : (
        <RollSlipSheet school={school} slip={result.data as RollSlip} />
      )}
    </PrintShell>
  );
}
