import Link from "next/link";
import { QuizAttempt } from "@/components/onlineexams/attempt";
import { QuizBody, QuizMeta, QuizWindow } from "@/components/onlineexams/bits";
import { ChildSwitch, childName, loadChild } from "@/components/parent/api-shared";
import { ActionButton } from "@/components/school/action-button";
import { PageHeader, Pill } from "@/components/school/bits";
import { LoadProblem } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { getServerT } from "@/lib/i18n-server";
import { startAttempt } from "@/lib/onlineexams/actions";
import { uuidParam, type ChildQuiz } from "@/lib/onlineexams/rules";
import { getChildOnlineQuizzes, getChildQuizAttempt } from "@/lib/parent/data";
import { cn } from "@/lib/utils";
import { PARENT_SHELL } from "@/lib/parent/shell";

const shell = PARENT_SHELL;

/**
 * Parent quizzes for the selected child: published quizzes of the child's
 * class with window + attempt status; opening one shows the start warning
 * (one attempt, timer never pauses), the timed attempt itself, or the
 * score-only result. Drafts never reach this screen; no answer key ever
 * does either.
 */
export async function ParentQuizzesPage({
  childId,
  quizId,
}: {
  childId: string | undefined;
  quizId: string | undefined;
}) {
  const t = await getServerT();
  const { stop, child, items } = await loadChild("/parent/quizzes", childId);
  if (!child) return stop;
  const result = await getChildOnlineQuizzes(child.id);
  const header = (
    <PageHeader title={t("oe.title")} description={t("oe.parentDesc", { name: childName(child) })} />
  );
  if (result.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <ChildSwitch items={items} current={child.id} path="/parent/quizzes" />
        <LoadProblem result={result} />
      </div>
    );
  }

  const wanted = uuidParam(quizId);
  const quiz = wanted ? result.data.find((q) => q.id === wanted) : undefined;
  if (quiz) {
    return (
      <div className={shell}>
        <PageHeader
          title={quiz.title_en ?? quiz.title_ur ?? t("oe.title")}
          description={`${quiz.subject_name} · ${childName(child)}`}
          back={{ href: `/parent/quizzes?child=${child.id}`, label: t("oe.backToList"), prefetch: false }}
        />
        <QuizDetail childId={child.id} quiz={quiz} />
      </div>
    );
  }

  return (
    <div className={shell}>
      {header}
      <ChildSwitch items={items} current={child.id} path="/parent/quizzes" />
      {result.data.length === 0 ? (
        <Card>
          <CardDescription>{t("oe.parentNone")}</CardDescription>
        </Card>
      ) : (
        <ol className="flex flex-col gap-3">
          {result.data.map((row) => (
            <li key={row.id} className="rounded-xl border bg-background p-4" data-testid="parent-quiz">
              <div className="flex flex-wrap items-start gap-2">
                <div className="min-w-0 flex-1">
                  <QuizBody quiz={row} />
                </div>
                <Pill tone={row.window === "open" ? "good" : row.window === "upcoming" ? "warn" : "muted"}>
                  {t(`oe.window.${row.window}`)}
                </Pill>
              </div>
              <p className="mt-2 flex flex-wrap gap-x-3 text-sm text-muted-foreground">
                <span>{row.subject_name}</span>
                <QuizMeta quiz={row} />
              </p>
              <QuizWindow quiz={row} />
              <p className="mt-2 text-sm font-medium">
                {t(`oe.attempt.${row.attempt_status}`)}
                {row.score !== null
                  ? ` · ${t("oe.scoreLine", { score: String(row.score), total: String(row.total_marks) })}`
                  : ""}
              </p>
              <div className="mt-3">
                <Link
                  prefetch={false}
                  href={`/parent/quizzes?child=${child.id}&quiz=${row.id}`}
                  className={cn(buttonVariants({ variant: row.attempt_status === "not_started" && row.window === "open" ? "default" : "outline" }), "min-h-11 px-5")}
                >
                  {row.attempt_status === "in_progress"
                    ? t("oe.continueQuiz")
                    : row.attempt_status === "submitted" || row.attempt_status === "expired"
                      ? t("oe.seeResult")
                      : t("oe.startQuiz")}
                </Link>
              </div>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

async function QuizDetail({ childId, quiz }: { childId: string; quiz: ChildQuiz }) {
  const t = await getServerT();

  if (quiz.attempt_status === "submitted" || quiz.attempt_status === "expired") {
    return (
      <Card data-testid="oe-parent-result">
        <CardTitle>{t("oe.resultTitle")}</CardTitle>
        <p className="mt-3 text-3xl font-bold">
          {t("oe.resultScore", { score: String(quiz.score ?? 0), total: String(quiz.total_marks) })}
        </p>
        <p className="mt-2 text-sm text-muted-foreground">{t(`oe.attempt.${quiz.attempt_status}`)}</p>
        <CardDescription>{t("oe.resultNote")}</CardDescription>
      </Card>
    );
  }

  if (quiz.attempt_status === "in_progress") {
    const attempt = await getChildQuizAttempt(childId, quiz.id);
    if (attempt.kind !== "ok") return <LoadProblem result={attempt} />;
    if (attempt.data.status !== "in_progress") {
      // Time ran out between the list and here: the API auto-marked it.
      return (
        <Card data-testid="oe-parent-result">
          <CardTitle>{t("oe.resultTitle")}</CardTitle>
          <p className="mt-3 text-3xl font-bold">
            {t("oe.resultScore", {
              score: String(attempt.data.score ?? 0),
              total: String(attempt.data.total_marks),
            })}
          </p>
          <CardDescription>{t("oe.resultNote")}</CardDescription>
        </Card>
      );
    }
    return (
      <>
        <Card>
          <QuizBody quiz={quiz} />
          <p className="mt-2">
            <QuizMeta quiz={quiz} />
          </p>
          <QuizWindow quiz={quiz} />
        </Card>
        <QuizAttempt childId={childId} quiz={quiz} attempt={attempt.data} />
      </>
    );
  }

  // Not started: the start warning, or why it cannot start yet/anymore.
  return (
    <Card>
      <QuizBody quiz={quiz} />
      <p className="mt-2 flex flex-wrap gap-x-3">
        <QuizMeta quiz={quiz} />
        <Pill tone={quiz.window === "open" ? "good" : quiz.window === "upcoming" ? "warn" : "muted"}>
          {t(`oe.window.${quiz.window}`)}
        </Pill>
      </p>
      <QuizWindow quiz={quiz} />
      {quiz.window === "open" ? (
        <div className="mt-4 flex flex-col gap-3 border-t pt-4">
          <CardTitle>{t("oe.startTitle")}</CardTitle>
          <p role="alert" className="text-sm font-medium">
            {t("oe.startWarn", { minutes: String(quiz.duration_minutes) })}
          </p>
          <div className="flex">
            <ActionButton
              action={startAttempt}
              fields={{ child_id: childId, quiz_id: quiz.id }}
              label={t("oe.startConfirm")}
              variant="default"
              confirm
              lostMessage="oe.err.lost"
            />
          </div>
        </div>
      ) : (
        <p role="status" className="mt-4 text-sm text-muted-foreground">
          {t(`oe.window.${quiz.window}`)}
        </p>
      )}
    </Card>
  );
}
