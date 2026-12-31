import Link from "next/link";
import { BilingualText, PStatusPill } from "@/components/questionbank/bits";
import { ComposeEditor } from "@/components/questionbank/compose";
import { FinalizeForm, PaperForm } from "@/components/questionbank/forms";
import { SchoolLogo } from "@/components/branding/school-logo";
import { PrintButton } from "@/components/fee-desk/print-button";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/api";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import {
  canApproveQb,
  canManageQb,
  canOpenQb,
  canSeeAnswerKey,
  type QbPaperDetail,
} from "@/lib/questionbank/rules";
import { scall, signal } from "@/lib/school/api";
import { getCurrentTenant, type ShellTenant } from "@/lib/tenant";
import { cn } from "@/lib/utils";
import type { QbBase } from "@/components/questionbank/office";

const shell = "flex w-full flex-col gap-5 [overflow-wrap:anywhere]";
const get = () => ({ cache: "no-store" as const, signal: signal() });

/** One paper: details, composer (author, while drafting), finalize, print
 *  and staff answer-key links. Final papers are locked and read-only. */
export async function PaperPage({ base, paperId }: { base: QbBase; paperId: string }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const me = await requireUser(base);
  if (!canOpenQb(me.permissions)) return <NoAccess />;
  const result = await scall((c) =>
    c.GET("/api/v1/questionbank/papers/{paper_id}", { ...get(), params: { path: { paper_id: paperId } } }),
  );
  if (result.kind !== "ok") return <LoadProblem result={result} />;
  const paper = result.data;
  const manage = canManageQb(me.permissions);
  const approve = canApproveQb(me.permissions);
  const mine = paper.author_id === me.id;
  const draft = paper.status === "draft";
  const canCompose = manage && mine && draft;
  const canFinalize = draft && ((manage && mine) || approve);

  const approved = canCompose
    ? await scall((c) =>
        c.GET("/api/v1/questionbank/questions", {
          ...get(),
          params: {
            query: { class_id: paper.class_id, subject_id: paper.subject_id, status: "approved", limit: 500 },
          },
        }),
      )
    : null;

  return (
    <div className={shell}>
      <PageHeader
        title={paper.title}
        description={`${paper.class_name} · ${paper.subject_name}${paper.exam_label ? ` · ${paper.exam_label}` : ""}`}
        back={{ href: `${base}?view=papers`, label: t("qb.backToBank"), prefetch: false }}
      />
      <div className="flex flex-wrap items-center gap-2">
        <PStatusPill status={paper.status} locale={locale} />
        {/* While composing, the editor's live total is the one that counts. */}
        {!canCompose ? (
          <>
            <span className="text-sm font-semibold">{t("qb.totalMarks", { marks: String(paper.total_marks) })}</span>
            <span className="text-sm text-muted-foreground">
              {t("qb.questionCount", { count: String(paper.question_count) })}
            </span>
          </>
        ) : null}
        {paper.duration_minutes ? (
          <span className="text-sm text-muted-foreground">
            {t("qb.durationLine", { minutes: String(paper.duration_minutes) })}
          </span>
        ) : null}
      </div>
      <div className="flex flex-wrap gap-2">
        <Link prefetch={false} href={`${base}/papers/${paper.id}/print`} className={cn(buttonVariants(), "min-h-11 px-5")}>
          {t("qb.printPaper")}
        </Link>
        {canSeeAnswerKey(paper, me.id, me.permissions) ? (
          <Link prefetch={false}
            href={`${base}/papers/${paper.id}/answer-key`}
            className={cn(buttonVariants({ variant: "outline" }), "min-h-11 px-5")}
          >
            {t("qb.printKey")}
          </Link>
        ) : null}
      </div>

      {!draft ? (
        <p role="status" className="rounded-xl border border-s-4 border-s-primary bg-card p-4 text-sm shadow-sm">
          {t("qb.finalLocked")}
        </p>
      ) : null}

      {canCompose ? (
        <details className="rounded-xl border bg-card px-4 py-1">
          <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
            {t("qb.editPaper")}
          </summary>
          <div className="pt-2 pb-4">
            <PaperForm base={base} pickers={{ classes: [], subjects: [] }} paper={paper} />
          </div>
        </details>
      ) : null}

      <Card>
        <CardTitle>{t("qb.composeTitle")}</CardTitle>
        <CardDescription>{t("qb.composeDesc")}</CardDescription>
        <div className="mt-4">
          {canCompose ? (
            approved?.kind === "ok" ? (
              <ComposeEditor paper={paper} approved={approved.data} />
            ) : approved ? (
              <LoadProblem result={approved} />
            ) : null
          ) : (
            <ReadOnlyComposition paper={paper} />
          )}
        </div>
      </Card>

      {canFinalize ? (
        <Card>
          <FinalizeForm paperId={paper.id} />
        </Card>
      ) : null}
    </div>
  );
}

/** Sections and questions without answers (final paper, or another author's). */
async function ReadOnlyComposition({ paper }: { paper: QbPaperDetail }) {
  const t = await getServerT();
  if (paper.sections.length === 0) {
    return (
      <p role="status" className="text-sm text-muted-foreground">
        {t("qb.papersNone")}
      </p>
    );
  }
  return (
    <div className="flex flex-col gap-5">
      {paper.sections.map((section) => (
        <section key={section.id} data-testid="qb-section" className="flex flex-col gap-3">
          <div className="flex flex-wrap items-baseline gap-2 border-b-2 border-primary pb-1">
            <h2 className="min-w-0 flex-1 text-base font-bold">
              <BilingualText en={section.title_en} ur={section.title_ur} />
            </h2>
            <span className="text-xs text-muted-foreground">
              {t("qb.sectionMarks", { marks: String(section.section_marks) })}
            </span>
          </div>
          <BilingualText
            en={section.instructions_en}
            ur={section.instructions_ur}
            className="text-sm text-muted-foreground"
          />
          <ol className="flex flex-col gap-3">
            {section.questions.map((q) => (
              <li key={q.question_id} data-testid="qb-paper-question" className="flex gap-2 text-sm">
                <span className="shrink-0 font-bold">{t("qb.questionNo", { number: String(q.number) })}</span>
                <span className="min-w-0 flex-1">
                  <BilingualText en={q.text_en} ur={q.text_ur} />
                  {q.options.length > 0 ? (
                    <span className="mt-1 grid gap-1 sm:grid-cols-2">
                      {q.options.map((option) => (
                        <span key={option.key} className="flex gap-1.5">
                          <span className="font-semibold">{option.key}.</span>
                          <span className="min-w-0">
                            <BilingualText en={option.text_en} ur={option.text_ur} />
                          </span>
                        </span>
                      ))}
                    </span>
                  ) : null}
                </span>
                <span className="shrink-0 text-xs font-semibold">{t("qb.marksLine", { marks: String(q.marks) })}</span>
              </li>
            ))}
          </ol>
        </section>
      ))}
    </div>
  );
}

async function SheetHeader({ school, paper }: { school: ShellTenant; paper: QbPaperDetail }) {
  const t = await getServerT();
  return (
    <header className="flex flex-col gap-2 border-b-2 border-primary pb-3">
      <div className="flex items-center gap-3">
        <SchoolLogo name={school.branding.short_name} logoUrl={school.branding.logo_url} size={52} className="print:size-11" />
        <div className="min-w-0 flex-1 text-center">
          <p className="break-words text-xl font-bold leading-tight text-primary print:text-lg">{school.tenant.name}</p>
          {paper.exam_label ? <p className="text-sm font-medium">{paper.exam_label}</p> : null}
          <p className="break-words text-base font-semibold">{paper.title}</p>
        </div>
        <span className="w-[52px] shrink-0 print:w-11" aria-hidden="true" />
      </div>
      <div className="h-1 rounded-full bg-[image:var(--primary-gradient)]" aria-hidden="true" />
      <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm font-medium">
        <span>{t("qb.classLine", { className: paper.class_name })}</span>
        <span>{t("qb.subjectLine", { subjectName: paper.subject_name })}</span>
        {paper.duration_minutes ? <span>{t("qb.durationLine", { minutes: String(paper.duration_minutes) })}</span> : null}
        <span className="ms-auto font-bold">{t("qb.totalMarks", { marks: String(paper.total_marks) })}</span>
      </div>
    </header>
  );
}

/**
 * Student paper print view: A4 portrait in the school's logo and colours,
 * built only from the answer-free `/print` endpoint — correct options and
 * model answers are never in this page's data.
 */
export async function PaperPrintPage({ base, paperId }: { base: QbBase; paperId: string }) {
  const t = await getServerT();
  const me = await requireUser(base);
  if (!canOpenQb(me.permissions)) return <NoAccess />;
  const [result, school] = await Promise.all([
    scall((c) =>
      c.GET("/api/v1/questionbank/papers/{paper_id}/print", { ...get(), params: { path: { paper_id: paperId } } }),
    ),
    getCurrentTenant(),
  ]);
  if (result.kind !== "ok") return <LoadProblem result={result} />;
  const paper = result.data;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 print:hidden">
        <PageHeader
          title={t("qb.printTitle")}
          description={t("qb.printHint")}
          back={{ href: `${base}/papers/${paper.id}`, label: t("qb.backToBank"), prefetch: false }}
        />
        <div className="flex flex-wrap gap-2">
          <PrintButton label={t("qb.printBtn")} />
          <Link prefetch={false} href={`${base}/papers/${paper.id}`} className={buttonVariants({ variant: "outline" })}>
            {t("qb.openPaper")}
          </Link>
        </div>
      </div>

      <article
        aria-label={paper.title}
        data-testid="qb-print-sheet"
        className="qb-sheet mx-auto flex w-full max-w-[210mm] flex-col gap-4 bg-white p-4 text-neutral-900 shadow-sm print:max-w-none print:p-0 print:shadow-none sm:p-6"
      >
        <SheetHeader school={school} paper={paper} />
        <div className="flex flex-wrap gap-x-8 gap-y-2 text-sm font-medium">
          <span>{t("qb.nameLine")}</span>
          <span>{t("qb.rollLine")}</span>
        </div>
        {paper.instructions_en || paper.instructions_ur ? (
          <div className="rounded-md border border-primary/40 bg-muted px-3 py-2 text-sm">
            <BilingualText en={paper.instructions_en} ur={paper.instructions_ur} />
          </div>
        ) : null}
        {paper.sections.map((section) => (
          <section key={section.id} className="qb-print-section flex flex-col gap-3">
            <div className="flex flex-wrap items-baseline gap-2 rounded-md bg-primary px-3 py-1.5 text-primary-foreground">
              <h2 className="min-w-0 flex-1 text-base font-bold">
                <BilingualText en={section.title_en} ur={section.title_ur} urClassName="text-base font-bold" />
              </h2>
              <span className="text-xs font-semibold">
                {t("qb.sectionMarks", { marks: String(section.section_marks) })}
              </span>
            </div>
            <BilingualText en={section.instructions_en} ur={section.instructions_ur} className="text-sm italic" />
            <ol className="flex flex-col gap-4">
              {section.questions.map((q) => (
                <li key={q.question_id} className="qb-print-question flex gap-2">
                  <span className="shrink-0 font-bold">{t("qb.questionNo", { number: String(q.number) })}</span>
                  <div className="min-w-0 flex-1">
                    <BilingualText en={q.text_en} ur={q.text_ur} className="font-medium" />
                    {q.qtype === "mcq" ? (
                      <ol className="mt-2 grid gap-x-6 gap-y-1.5 sm:grid-cols-2">
                        {q.options.map((option) => (
                          <li key={option.key} className="flex items-start gap-2 text-sm">
                            <span
                              aria-hidden="true"
                              className="mt-0.5 flex size-5 shrink-0 items-center justify-center rounded-full border border-neutral-500 text-[11px] font-bold"
                            >
                              {option.key}
                            </span>
                            <span className="min-w-0">
                              <BilingualText en={option.text_en} ur={option.text_ur} />
                            </span>
                          </li>
                        ))}
                      </ol>
                    ) : null}
                    {q.qtype === "true_false" ? (
                      <p className="mt-2 flex gap-8 text-sm font-medium">
                        <span>○ {t("qb.true")}</span>
                        <span>○ {t("qb.false")}</span>
                      </p>
                    ) : null}
                    {q.qtype === "short" || q.qtype === "long" ? (
                      <div aria-hidden="true" className="mt-2 flex flex-col gap-6">
                        {Array.from({ length: q.qtype === "short" ? 3 : 8 }, (_, i) => (
                          <span key={i} className="border-b border-neutral-300" />
                        ))}
                      </div>
                    ) : null}
                  </div>
                  <span className="shrink-0 text-sm font-bold">[{q.marks}]</span>
                </li>
              ))}
            </ol>
          </section>
        ))}
      </article>
    </div>
  );
}

/**
 * Staff answer key: a separate sheet from the separate manage/approve
 * endpoint, bannered staff-only. Never rendered with the student paper.
 */
export async function AnswerKeyPage({ base, paperId }: { base: QbBase; paperId: string }) {
  const t = await getServerT();
  const me = await requireUser(base);
  if (!canOpenQb(me.permissions)) return <NoAccess />;
  const [result, school] = await Promise.all([
    scall((c) =>
      c.GET("/api/v1/questionbank/papers/{paper_id}/answer-key", {
        ...get(),
        params: { path: { paper_id: paperId } },
      }),
    ),
    getCurrentTenant(),
  ]);
  if (result.kind === "forbidden") {
    return (
      <div className={shell}>
        <PageHeader title={t("qb.keyTitle")} back={{ href: `${base}/papers/${paperId}`, label: t("qb.backToBank"), prefetch: false }} />
        <Card role="alert">
          <CardDescription>{t("qb.keyNoAccess")}</CardDescription>
        </Card>
      </div>
    );
  }
  if (result.kind !== "ok") return <LoadProblem result={result} />;
  const key = result.data;
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-3 print:hidden">
        <PageHeader
          title={t("qb.keyTitle")}
          description={t("qb.keyHint")}
          back={{ href: `${base}/papers/${paperId}`, label: t("qb.backToBank"), prefetch: false }}
        />
        <div className="flex flex-wrap gap-2">
          <PrintButton label={t("qb.printBtn")} />
          <Link prefetch={false} href={`${base}/papers/${paperId}/print`} className={buttonVariants({ variant: "outline" })}>
            {t("qb.printPaper")}
          </Link>
        </div>
      </div>

      <article
        aria-label={t("qb.keyTitle")}
        data-testid="qb-answer-key"
        className="qb-sheet mx-auto flex w-full max-w-[210mm] flex-col gap-4 bg-white p-4 text-neutral-900 shadow-sm print:max-w-none print:p-0 print:shadow-none sm:p-6"
      >
        <header className="flex flex-col gap-2 border-b-2 border-primary pb-3">
          <div className="flex items-center gap-3">
            <SchoolLogo name={school.branding.short_name} logoUrl={school.branding.logo_url} size={52} className="print:size-11" />
            <div className="min-w-0 flex-1 text-center">
              <p className="break-words text-xl font-bold leading-tight text-primary print:text-lg">{school.tenant.name}</p>
              <p className="break-words text-base font-semibold">{key.title}</p>
            </div>
            <span className="w-[52px] shrink-0 print:w-11" aria-hidden="true" />
          </div>
          <p className="rounded-md bg-warning px-3 py-1.5 text-center text-sm font-bold tracking-wide text-warning-foreground">
            {t("qb.keyStaffOnly")}
          </p>
          <p className="text-sm font-medium">
            {t("qb.totalMarks", { marks: String(key.total_marks) })} ·{" "}
            {t("qb.questionCount", { count: String(key.items.length) })}
          </p>
        </header>
        <div className="overflow-x-auto print:overflow-visible">
          <table className="w-full min-w-[260px] border-collapse text-sm print:min-w-0">
            <thead>
              <tr className="bg-primary text-left text-primary-foreground">
                <th scope="col" className="w-24 px-3 py-2 font-semibold">
                  {t("qb.questionNo", { number: "" }).trim()}
                </th>
                <th scope="col" className="px-3 py-2 font-semibold">
                  {t("qb.answer")}
                </th>
                <th scope="col" className="px-3 py-2 text-right font-semibold whitespace-nowrap">
                  {t("qb.marks")}
                </th>
              </tr>
            </thead>
            <tbody>
              {key.items.map((item) => (
                <tr key={item.question_id} className="qb-print-question border-b border-neutral-200 align-top">
                  <td className="px-3 py-2 font-bold whitespace-nowrap">
                    {t("qb.questionNo", { number: String(item.number) })}
                    {item.section_title_en || item.section_title_ur ? (
                      <span className="block text-xs font-normal text-neutral-600 [overflow-wrap:normal]">
                        <BilingualText en={item.section_title_en} ur={item.section_title_ur} />
                      </span>
                    ) : null}
                  </td>
                  <td className="px-3 py-2">
                    {item.qtype === "mcq" ? (
                      <span className="font-bold">{item.correct_option}</span>
                    ) : item.qtype === "true_false" ? (
                      <span className="font-bold">{t(item.correct_option === "true" ? "qb.true" : "qb.false")}</span>
                    ) : (
                      <BilingualText en={item.model_answer_en} ur={item.model_answer_ur} />
                    )}
                  </td>
                  <td className="px-3 py-2 text-right font-semibold">{item.marks}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </article>
    </div>
  );
}
