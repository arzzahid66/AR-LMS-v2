import Link from "next/link";
import { AiDraftDecide, AiDraftEditForm, AiGenerateForm, type AiLessonChoice } from "@/components/questionbank/ai-forms";
import { BilingualText } from "@/components/questionbank/bits";
import { Pill } from "@/components/school/bits";
import { LoadProblem } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { getServerT } from "@/lib/i18n-server";
import {
  aiStatusParam,
  aiUsage,
  aiUsagePct,
  type AiDraft,
} from "@/lib/questionbank/ai-rules";
import { scall, signal } from "@/lib/school/api";
import type { SyllabusPickers } from "@/lib/syllabus/rules";
import { cn } from "@/lib/utils";

const get = () => ({ cache: "no-store" as const, signal: signal() });

/**
 * AI quiz drafts tab (module + both flags on, teacher pen only — the caller
 * gates, the API re-checks): usage meter with plain daily limits, the
 * generate form (paste text or pick a lesson), and the teacher's own draft
 * cards with the source sentence, edit, accept into the bank / reject.
 * Drafts carry correct/model answers: staff-only, no-store page, never
 * cached or stored on the phone (see next.config + sw.js).
 */
export async function AiQuizView({
  base,
  pickers,
  writePickers,
  query,
}: {
  base: "/admin/questionbank" | "/teacher/questionbank";
  pickers: SyllabusPickers;
  writePickers: SyllabusPickers;
  query: Record<string, string | undefined>;
}) {
  const t = await getServerT();
  const status = aiStatusParam(query.astatus) ?? "draft";
  const showAll = query.astatus === "all";

  const [usageResult, draftsResult, lessonsResult] = await Promise.all([
    scall((c) => c.GET("/api/v1/questionbank/ai-drafts/usage", get())),
    scall((c) =>
      c.GET("/api/v1/questionbank/ai-drafts", {
        ...get(),
        params: { query: { status: showAll ? undefined : status, limit: 200 } },
      }),
    ),
    // Lesson picker only: if lessons are off for this school the API refuses
    // and the form says so plainly; pasting text still works.
    scall((c) => c.GET("/api/v1/lms/lessons", { ...get(), params: { query: {} } })),
  ]);

  if (usageResult.kind !== "ok") return <LoadProblem result={usageResult} />;
  if (draftsResult.kind !== "ok") return <LoadProblem result={draftsResult} />;
  const usage = aiUsage(usageResult.data);
  const lessons: AiLessonChoice[] | null =
    lessonsResult.kind === "ok"
      ? lessonsResult.data.map((lesson) => ({
          id: lesson.id,
          class_id: lesson.class_id,
          subject_id: lesson.subject_id,
          title_en: lesson.title_en,
          title_ur: lesson.title_ur,
          status: lesson.status,
        }))
      : null;
  const className = (id: string) => pickers.classes.find((c) => c.id === id)?.name ?? "";
  const subjectName = (id: string) => pickers.subjects.find((s) => s.id === id)?.name ?? "";

  const filters: { value: string; label: string }[] = [
    { value: "draft", label: t("qb.ai.status.draft") },
    { value: "accepted", label: t("qb.ai.status.accepted") },
    { value: "rejected", label: t("qb.ai.status.rejected") },
    { value: "all", label: t("qb.ai.filterAll") },
  ];
  const activeFilter = showAll ? "all" : status;

  return (
    <>
      <Card>
        <CardTitle>{t("qb.ai.title")}</CardTitle>
        <CardDescription>{t("qb.ai.desc")}</CardDescription>
        <p className="mt-3 text-sm font-medium">
          {t("qb.ai.limits", {
            userLimit: String(usage.userLimit),
            schoolLimit: String(usage.schoolLimit),
            draftLimit: String(usage.draftsLimit),
          })}
        </p>
        <div className="mt-3 flex flex-col gap-2" aria-label={t("qb.ai.usageTitle")}>
          <p className="text-sm font-semibold">{t("qb.ai.usageTitle")}</p>
          <UsageBar label={t("qb.ai.usageYou", { used: String(usage.userUsed), limit: String(usage.userLimit) })} pct={aiUsagePct(usage.userUsed, usage.userLimit)} />
          <UsageBar label={t("qb.ai.usageSchool", { used: String(usage.schoolUsed), limit: String(usage.schoolLimit) })} pct={aiUsagePct(usage.schoolUsed, usage.schoolLimit)} />
          <UsageBar label={t("qb.ai.usageDrafts", { used: String(usage.draftsUsed), limit: String(usage.draftsLimit) })} pct={aiUsagePct(usage.draftsUsed, usage.draftsLimit)} />
          {usage.full ? (
            <p role="status" className="rounded-lg bg-warning px-3 py-2 text-sm text-warning-foreground">
              {t("qb.ai.usageFull")}
            </p>
          ) : null}
        </div>
        <div className="mt-4">
          {writePickers.classes.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("qb.noAssignments")}
            </p>
          ) : (
            <AiGenerateForm pickers={writePickers} lessons={lessons} />
          )}
        </div>
      </Card>

      <Card>
        <CardTitle>{t("qb.ai.draftsTitle")}</CardTitle>
        <CardDescription>{t("qb.ai.draftsDesc")}</CardDescription>
        <nav aria-label={t("qb.ai.draftsTitle")} className="mt-3 flex flex-wrap gap-2">
          {filters.map((filter) => (
            <Link
              prefetch={false}
              key={filter.value}
              href={`${base}?view=ai&astatus=${filter.value}`}
              aria-current={activeFilter === filter.value ? "page" : undefined}
              className={cn(
                buttonVariants({ variant: activeFilter === filter.value ? "default" : "outline" }),
                "min-h-11 px-4",
              )}
            >
              {filter.label}
            </Link>
          ))}
        </nav>
        <div className="mt-4 flex flex-col gap-4">
          {draftsResult.data.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("qb.ai.draftsNone")}
            </p>
          ) : (
            draftsResult.data.map((draft) => (
              <AiDraftCard
                key={draft.id}
                draft={draft}
                className={className(draft.class_id)}
                subjectName={subjectName(draft.subject_id)}
              />
            ))
          )}
        </div>
      </Card>
    </>
  );
}

function UsageBar({ label, pct }: { label: string; pct: number }) {
  return (
    <div className="flex flex-col gap-1">
      <p className="text-sm">{label}</p>
      <div className="h-2.5 overflow-hidden rounded-full bg-muted" role="presentation">
        <div className="h-full rounded-full bg-primary" style={{ width: `${pct}%` }} />
      </div>
    </div>
  );
}

async function AiDraftCard({
  draft,
  className,
  subjectName,
}: {
  draft: AiDraft;
  className: string;
  subjectName: string;
}) {
  const t = await getServerT();
  const tone = draft.status === "accepted" ? "good" : draft.status === "draft" ? "warn" : "muted";
  return (
    <article data-testid="qb-ai-draft" className="flex flex-col gap-3 rounded-xl border bg-background p-4">
      <div className="flex flex-wrap items-center gap-2">
        <Pill tone={tone}>{t(`qb.ai.status.${draft.status}`)}</Pill>
        <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
          <span>
            {className} · {subjectName}
          </span>
          <Pill>{draft.topic}</Pill>
          <span>{t(`qb.qtype.${draft.qtype as "mcq" | "short" | "long" | "true_false"}`)}</span>
          <span>{t(`qb.difficulty.${draft.difficulty as "easy" | "medium" | "hard"}`)}</span>
          <span className="font-semibold text-foreground">{t("qb.marksLine", { marks: String(draft.marks) })}</span>
        </p>
      </div>
      <div className="flex flex-col gap-2">
        <BilingualText en={draft.text_en} ur={draft.text_ur} className="text-base font-medium" />
        {draft.qtype === "mcq" ? (
          <ol className="grid gap-1.5 sm:grid-cols-2">
            {draft.options.map((option) => {
              const correct = option.key === draft.correct_option;
              return (
                <li
                  key={option.key}
                  className={cn(
                    "flex items-start gap-2 rounded-lg border px-3 py-2 text-sm",
                    correct && "border-s-4 border-s-primary bg-muted font-medium",
                  )}
                >
                  <span className="font-semibold">{option.key}.</span>
                  <span className="min-w-0 flex-1">
                    <BilingualText en={option.text_en} ur={option.text_ur} />
                  </span>
                  {correct ? <Pill tone="good">✓ {t("qb.correctMark")}</Pill> : null}
                </li>
              );
            })}
          </ol>
        ) : null}
        {draft.qtype === "true_false" ? (
          <p className="text-sm">
            <span className="font-medium">{t("qb.correctAnswer")}: </span>
            {t(draft.correct_option === "true" ? "qb.true" : "qb.false")}
          </p>
        ) : null}
        {draft.qtype === "short" ? (
          <div className="rounded-lg border border-s-4 border-s-primary bg-muted px-3 py-2 text-sm">
            <p className="mb-1 text-xs font-semibold tracking-wide uppercase">{t("qb.answer")}</p>
            <BilingualText en={draft.model_answer_en} ur={draft.model_answer_ur} />
          </div>
        ) : null}
      </div>
      <p className="rounded-lg bg-muted px-3 py-2 text-xs text-muted-foreground [overflow-wrap:anywhere]">
        {t("qb.ai.sourceSentence", { sentence: draft.source_sentence })}
      </p>
      {draft.status === "accepted" ? (
        <p role="status" className="text-sm font-medium text-primary">
          {t("qb.ai.acceptedNote")}
        </p>
      ) : draft.status === "rejected" ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("qb.ai.rejectedNote")}
        </p>
      ) : (
        <>
          <details className="rounded-xl border bg-card px-4 py-1">
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
              {t("qb.ai.edit")}
            </summary>
            <div className="pt-2 pb-4">
              <AiDraftEditForm draft={draft} className={className} subjectName={subjectName} />
            </div>
          </details>
          <AiDraftDecide draft={draft} />
        </>
      )}
    </article>
  );
}
