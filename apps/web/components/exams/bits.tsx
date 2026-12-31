import Link from "next/link";
import type { ReactNode } from "react";
import { Pill } from "@/components/school/bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { formatDate } from "@/lib/format";
import type { Locale } from "@/lib/i18n";
import { getServerT } from "@/lib/i18n-server";
import { formatMarks, ordinal, sortBands, type Exam, type GradeBand, type Paper, type StudentResult } from "@/lib/exams/rules";
import { formatTime } from "@/lib/timetable/rules";
import { cn } from "@/lib/utils";

/** Published = green pill, draft = amber pill (plain words, never colour alone). */
export async function ExamStatus({ exam }: { exam: Pick<Exam, "is_published"> }) {
  const t = await getServerT();
  return <Pill tone={exam.is_published ? "good" : "warn"}>{t(exam.is_published ? "ex.published" : "ex.draft")}</Pill>;
}

/** One exam as a tappable card (office + teacher lists). */
export async function ExamCard({ exam, href }: { exam: Exam; href: string }) {
  const t = await getServerT();
  return (
    <Link
      href={href}
      className="flex min-h-11 flex-col gap-1.5 rounded-xl border bg-card p-4 text-card-foreground shadow-sm transition-colors hover:bg-muted"
      data-testid="exam-card"
    >
      <span className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 break-words text-base font-semibold">{exam.name}</span>
        <ExamStatus exam={exam} />
      </span>
      <span className="text-sm text-muted-foreground">
        {exam.session_name}
        {" · "}
        {exam.paper_count === 1 ? t("ex.paperCountOne") : t("ex.papersCount", { count: String(exam.paper_count) })}
        {exam.position_enabled ? ` · ${t("ex.position")}` : ""}
      </span>
    </Link>
  );
}

/** Grade bands as a quiet line of chips: `A+ ≥90% · A ≥80% …`. */
export async function BandsLine({ bands }: { bands: readonly GradeBand[] }) {
  const t = await getServerT();
  return (
    <p className="flex flex-wrap items-center gap-1.5 text-sm text-muted-foreground">
      <span className="font-medium text-foreground">{t("ex.bands")}:</span>
      {sortBands(bands).map((band) => (
        <span key={band.label} className="rounded-full bg-muted px-2 py-0.5 text-xs font-medium text-foreground">
          {band.label} ≥{formatMarks(band.min_percent)}%
        </span>
      ))}
    </p>
  );
}

/** `5 Jan 2027 · 9:00 AM – 11:00 AM` for one paper (date in the reader language + time range). */
export function paperWhen(paper: Pick<Paper, "exam_date" | "start_time" | "end_time">, locale: Locale): string {
  return `${formatDate(paper.exam_date, locale)} · ${formatTime(paper.start_time)} – ${formatTime(paper.end_time)}`;
}

/** Pass / fail / absent / incomplete pill for a subject or a whole result. */
export async function ResultPill({ passed, absent, complete }: { passed: boolean | null; absent?: boolean; complete?: boolean }) {
  const t = await getServerT();
  if (absent) return <Pill tone="warn">{t("ex.absent")}</Pill>;
  if (complete === false || passed === null) return <Pill tone="warn">{t("ex.incomplete")}</Pill>;
  return <Pill tone={passed ? "good" : "warn"}>{t(passed ? "ex.pass" : "ex.fail")}</Pill>;
}

/** A student's headline numbers: total, %, grade, position. */
export async function ResultSummary({
  obtained,
  total,
  percentage,
  grade,
  position,
}: {
  obtained: number;
  total: number;
  percentage: number;
  grade: string | null;
  position: number | null;
}) {
  const t = await getServerT();
  const cells: { label: string; value: string }[] = [
    { label: t("ex.total"), value: t("ex.marksOf", { obtained: formatMarks(obtained), total: formatMarks(total) }) },
    { label: t("ex.percent"), value: `${formatMarks(percentage)}%` },
    { label: t("ex.grade"), value: grade ?? "—" },
    ...(position !== null ? [{ label: t("ex.positionCol"), value: ordinal(position) }] : []),
  ];
  return (
    <dl className={cn("grid gap-3", cells.length > 3 ? "grid-cols-2 sm:grid-cols-4" : "grid-cols-3")}>
      {cells.map((cell) => (
        <div key={cell.label} className="rounded-lg bg-muted/60 px-3 py-2">
          <dt className="text-xs font-medium text-muted-foreground">{cell.label}</dt>
          <dd className="text-lg font-bold tabular-nums">{cell.value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Empty state card (plain words + what to do next). */
export function ExamsEmpty({ title, hint }: { title: string; hint?: string }) {
  return (
    <Card>
      <CardTitle>{title}</CardTitle>
      {hint ? <CardDescription>{hint}</CardDescription> : null}
    </Card>
  );
}

/** Loading skeleton for exam screens (route `loading.tsx`). */
export function ExamsSkeleton() {
  return (
    <div className="flex w-full flex-col gap-4" aria-busy="true">
      <div className="h-7 w-56 animate-pulse rounded-md bg-muted" />
      <div className="h-4 w-80 max-w-full animate-pulse rounded-md bg-muted" />
      {[0, 1, 2].map((i) => (
        <div key={i} className="h-24 animate-pulse rounded-xl border bg-card" />
      ))}
    </div>
  );
}

/** Section results table; scrolls inside its own box on phones, never the page. */
export async function SectionResultsTable({
  students,
  positionEnabled,
  printBase,
}: {
  students: readonly StudentResult[];
  positionEnabled: boolean;
  /** e.g. `/admin/exams/{id}/print` — adds result-card / roll-slip links per student. */
  printBase?: string;
}) {
  const t = await getServerT();
  // Headers/numbers never break mid-word at 360px ("POSITI ON", "83.5 %"): the
  // table scrolls sideways inside its box with whole words instead.
  const head = "whitespace-nowrap px-3 py-2 text-left text-xs font-semibold uppercase tracking-wide text-muted-foreground";
  const cell = "whitespace-nowrap px-3 py-2 align-top";
  return (
    <div className="overflow-x-auto rounded-xl border bg-card shadow-sm">
      <table className="w-full min-w-[560px] border-collapse text-sm">
        <caption className="sr-only">{t("ex.results")}</caption>
        <thead>
          <tr className="border-b bg-muted/50">
            {positionEnabled ? <th scope="col" className={head}>{t("ex.positionCol")}</th> : null}
            <th scope="col" className={head}>{t("ex.roll")}</th>
            <th scope="col" className={head}>{t("ex.student")}</th>
            <th scope="col" className={head}>{t("ex.total")}</th>
            <th scope="col" className={head}>{t("ex.percent")}</th>
            <th scope="col" className={head}>{t("ex.grade")}</th>
            <th scope="col" className={head}>{t("ex.status")}</th>
            {printBase ? <th scope="col" className={head}>{t("ex.print")}</th> : null}
          </tr>
        </thead>
        <tbody>
          {students.map((s) => (
            <tr key={s.enrollment_id} className="border-b last:border-0" data-testid="result-row">
              {positionEnabled ? (
                <td className={cn(cell, "font-bold tabular-nums")}>{s.position !== null ? ordinal(s.position) : "—"}</td>
              ) : null}
              <td className={cn(cell, "tabular-nums text-muted-foreground")}>{s.roll_no ?? "—"}</td>
              <td className={cn(cell, "min-w-36 whitespace-normal")}>
                <span className="font-medium"><bdi>{s.student_name}</bdi></span>
                <span className="block text-xs text-muted-foreground">{s.admission_no}</span>
              </td>
              <td className={cn(cell, "tabular-nums")}>
                {t("ex.marksOf", { obtained: formatMarks(s.obtained_marks), total: formatMarks(s.total_marks) })}
              </td>
              <td className={cn(cell, "tabular-nums")}>{formatMarks(s.percentage)}%</td>
              <td className={cn(cell, "font-semibold")}>{s.grade ?? "—"}</td>
              <td className={cell}>
                <ResultPill passed={s.all_passed} complete={s.marks_complete} />
              </td>
              {printBase ? (
                <td className={cell}>
                  <span className="flex flex-col">
                    <PrintLink href={`${printBase}/result-card?student=${s.student_id}`}>{t("ex.resultCard")}</PrintLink>
                    <PrintLink href={`${printBase}/roll-slip?student=${s.student_id}`}>{t("ex.rollSlip")}</PrintLink>
                  </span>
                </td>
              ) : null}
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function PrintLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="flex min-h-11 items-center whitespace-nowrap text-sm font-medium text-primary underline-offset-2 hover:underline">
      {children}
    </Link>
  );
}
