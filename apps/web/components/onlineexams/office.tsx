import Link from "next/link";
import { QuizBody, QuizMeta, QuizQuestionBody, QuizStatusPill, QuizWindow } from "@/components/onlineexams/bits";
import { QuizForm, QuizTransitions } from "@/components/onlineexams/forms";
import { PageHeader, Pill } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { requireUser } from "@/lib/auth/api";
import { teacherSlots } from "@/lib/diary/rules";
import { formatDateTime } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import {
  approvedForQuiz,
  canChangeQuiz,
  canOpenQuizzes,
  canSeeResults,
  canWriteQuizzes,
  isTeacherScoped,
  statusParam,
  uuidParam,
  type ApprovedQuestion,
  type Quiz,
} from "@/lib/onlineexams/rules";
import { questionBankEnabled } from "@/lib/questionbank/flags";
import { scall, signal } from "@/lib/school/api";
import { loadSyllabusPickers } from "@/lib/syllabus/pickers";
import { scopePickers, type SyllabusPickers } from "@/lib/syllabus/rules";
import { getCurrentTenant } from "@/lib/tenant";
import { cn } from "@/lib/utils";

const shell = "flex w-full flex-col gap-5 [overflow-wrap:anywhere]";
const get = () => ({ cache: "no-store" as const, signal: signal() });

export type QuizzesBase = "/admin/quizzes" | "/teacher/quizzes";
export type QuizzesQuery = { classId?: string; subjectId?: string; status?: string; mine?: string };

/**
 * Approved MCQ/true-false questions for the builder, answer key stripped
 * server-side (approvedForQuiz). Null = the bank could not be read (module
 * or flag off, or no bank permission): the builder then says so plainly
 * instead of offering an empty picker that could never save.
 */
async function loadApproved(classId: string, subjectId: string): Promise<ApprovedQuestion[] | null> {
  const result = await scall((c) =>
    c.GET("/api/v1/questionbank/questions", {
      ...get(),
      params: { query: { class_id: classId, subject_id: subjectId, status: "approved", limit: 500 } },
    }),
  );
  return result.kind === "ok" ? approvedForQuiz(result.data) : null;
}

/**
 * Office/teacher quizzes (`base` = the area this login came from): filter by
 * class + subject + status (or all), build a draft from approved questions
 * for the picked class + subject, open a quiz to edit/publish/close it and
 * see results. Writes follow onlineexams.write (own assignments, own
 * quizzes) or onlineexams.manage (office); a teacher-scoped login only ever
 * picks from its own slots, and the API re-checks every scope.
 */
export async function QuizzesPage({ base, query }: { base: QuizzesBase; query: QuizzesQuery }) {
  const t = await getServerT();
  const me = await requireUser(base);
  if (!canOpenQuizzes(me.permissions)) return <NoAccess />;
  const write = canWriteQuizzes(me.permissions);
  const teacherScoped = isTeacherScoped(me.permissions);
  const header = <PageHeader title={t("oe.title")} description={t("oe.desc")} />;

  const [allPickers, mine] = await Promise.all([
    loadSyllabusPickers(me),
    teacherScoped ? scall((c) => c.GET("/api/v1/students/teaching-assignments/me", get())) : null,
  ]);

  let pickers: SyllabusPickers = allPickers;
  if (teacherScoped) {
    if (mine?.kind === "forbidden") {
      return (
        <div className={shell}>
          {header}
          <Card role="alert">
            <CardDescription>{t("oe.notLinked")}</CardDescription>
          </Card>
        </div>
      );
    }
    if (mine?.kind !== "ok") {
      return (
        <div className={shell}>
          {header}
          {mine ? <LoadProblem result={mine} /> : null}
        </div>
      );
    }
    const slots = teacherSlots(
      mine.data.class_teacher_of,
      mine.data.teaching,
      allPickers.classes.map((c) => ({ id: c.id, subject_ids: c.subjectIds })),
      allPickers.subjects,
    );
    pickers = scopePickers(allPickers, slots);
    if (pickers.classes.length === 0) {
      return (
        <div className={shell}>
          {header}
          <Card>
            <CardDescription>{t("oe.noSections")}</CardDescription>
          </Card>
        </div>
      );
    }
  }

  const askedClass = query.classId === "all" ? "all" : uuidParam(query.classId);
  const cls =
    askedClass === "all" ? undefined : (pickers.classes.find((c) => c.id === askedClass) ?? pickers.classes[0]);
  const subjectsOfClass = cls ? pickers.subjects.filter((subject) => cls.subjectIds.includes(subject.id)) : pickers.subjects;
  const askedSubject = query.subjectId === "all" ? "all" : uuidParam(query.subjectId);
  const subjectId =
    askedSubject === "all"
      ? undefined
      : subjectsOfClass.some((s) => s.id === askedSubject)
        ? askedSubject
        : cls
          ? subjectsOfClass[0]?.id
          : undefined;
  const status = statusParam(query.status);
  const onlyMine = query.mine === "1";

  const pickerForm = (
    <Card>
      <form method="get" action={base} aria-label={t("oe.title")} className="grid gap-3 sm:grid-cols-2">
        <div className="flex flex-col gap-1">
          <label htmlFor="oe-class" className="text-sm font-medium">
            {t("oe.class")}
          </label>
          <select id="oe-class" name="class" defaultValue={cls?.id ?? "all"} className={fieldClass}>
            <option value="all">{t("oe.allClasses")}</option>
            {pickers.classes.map((c) => (
              <option key={c.id} value={c.id}>
                {c.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="oe-subject" className="text-sm font-medium">
            {t("oe.subject")}
          </label>
          <select id="oe-subject" name="subject" defaultValue={subjectId ?? "all"} className={fieldClass}>
            <option value="all">{t("oe.allSubjects")}</option>
            {subjectsOfClass.map((subject) => (
              <option key={subject.id} value={subject.id}>
                {subject.name}
              </option>
            ))}
          </select>
        </div>
        <div className="flex flex-col gap-1">
          <label htmlFor="oe-status" className="text-sm font-medium">
            {t("oe.status")}
          </label>
          <select id="oe-status" name="status" defaultValue={status ?? "all"} className={fieldClass}>
            <option value="all">{t("oe.status.all")}</option>
            <option value="draft">{t("oe.status.draft")}</option>
            <option value="published">{t("oe.status.published")}</option>
            <option value="closed">{t("oe.status.closed")}</option>
          </select>
        </div>
        <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
          <input type="checkbox" name="mine" value="1" defaultChecked={onlyMine} className="size-5" />
          {t("oe.mine")}
        </label>
        <div className="flex items-center">
          <Button type="submit" variant="outline" className="min-h-11 px-6">
            {t("oe.show")}
          </Button>
        </div>
      </form>
    </Card>
  );

  if (pickers.classes.length === 0) {
    return (
      <div className={shell}>
        {header}
        <Card>
          <CardDescription>{t("oe.noPickers")}</CardDescription>
        </Card>
      </div>
    );
  }

  const quizzes = await scall((c) =>
    c.GET("/api/v1/onlineexams/quizzes", {
      ...get(),
      params: { query: { class_id: cls?.id, subject_id: subjectId, status, mine: onlyMine } },
    }),
  );
  if (quizzes.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        {pickerForm}
        <LoadProblem result={quizzes} />
      </div>
    );
  }

  const canAdd = write && cls !== undefined && subjectId !== undefined;
  const approved = canAdd ? await loadApproved(cls.id, subjectId) : null;
  const bankOn = questionBankEnabled(await getCurrentTenant());

  return (
    <div className={shell}>
      {header}
      {!write ? (
        <p role="status" className="rounded-xl border border-s-4 border-s-primary bg-card p-4 text-sm shadow-sm">
          {t("oe.viewOnly")}
        </p>
      ) : null}
      {pickerForm}
      {cls && subjectsOfClass.length === 0 ? (
        <Card>
          <CardDescription>{t("oe.noSubjects")}</CardDescription>
        </Card>
      ) : null}

      <Card>
        <CardTitle>{t("oe.count", { count: String(quizzes.data.length) })}</CardTitle>
        <div className="mt-4 flex flex-col gap-3">
          {quizzes.data.length === 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("oe.none")}
            </p>
          ) : (
            <ol className="flex flex-col gap-3">
              {quizzes.data.map((quiz) => (
                <QuizRow key={quiz.id} base={base} quiz={quiz} />
              ))}
            </ol>
          )}
          {write && !canAdd && subjectsOfClass.length > 0 ? (
            <p role="status" className="text-sm text-muted-foreground">
              {t("oe.pickTargetHint")}
            </p>
          ) : null}
          {canAdd ? (
            <details className="rounded-xl border bg-background p-4" open={quizzes.data.length === 0}>
              <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
                {t("oe.addQuiz")}
              </summary>
              <div className="mt-2 flex flex-col gap-4">
                <p className="text-sm text-muted-foreground">{t("oe.addHint")}</p>
                {approved === null ? (
                  <p role="status" className="rounded-xl border border-s-4 border-s-primary bg-card p-4 text-sm shadow-sm">
                    {bankOn ? t("oe.noApproved") : t("oe.bankOff")}
                  </p>
                ) : (
                  <QuizForm classId={cls.id} subjectId={subjectId} approved={approved} />
                )}
              </div>
            </details>
          ) : null}
        </div>
      </Card>
    </div>
  );
}

async function QuizRow({ base, quiz }: { base: QuizzesBase; quiz: Quiz }) {
  const t = await getServerT();
  return (
    <li className="rounded-xl border bg-background p-4" data-testid="oe-quiz">
      <div className="flex flex-wrap items-start gap-2">
        <div className="min-w-0 flex-1">
          <QuizBody quiz={quiz} />
        </div>
        <QuizStatusPill status={quiz.status} />
      </div>
      <p className="mt-2 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
        <span>
          {quiz.class_name} · {quiz.subject_name}
        </span>
        {quiz.author_name ? <span>{t("oe.byAuthor", { name: quiz.author_name })}</span> : null}
      </p>
      <p className="mt-1 flex flex-wrap gap-x-3">
        <QuizMeta quiz={quiz} />
        <span className="text-sm text-muted-foreground">
          {t("oe.attemptsLine", { count: String(quiz.attempt_count) })}
        </span>
      </p>
      <QuizWindow quiz={quiz} />
      <div className="mt-3">
        <Link
          prefetch={false}
          href={`${base}/${quiz.id}`}
          className={cn(buttonVariants({ variant: "outline" }), "min-h-11 px-5")}
        >
          {t("oe.openQuiz")}
        </Link>
      </div>
    </li>
  );
}

/**
 * One quiz: questions (answer-free), publish/unpublish/close, draft edit
 * builder, and results for the author/office. Published is frozen.
 */
export async function QuizPage({ base, quizId }: { base: QuizzesBase; quizId: string }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const me = await requireUser(base);
  if (!canOpenQuizzes(me.permissions)) return <NoAccess />;
  const result = await scall((c) =>
    c.GET("/api/v1/onlineexams/quizzes/{quiz_id}", { ...get(), params: { path: { quiz_id: quizId } } }),
  );
  if (result.kind !== "ok") {
    return (
      <div className={shell}>
        <PageHeader title={t("oe.title")} back={{ href: base, label: t("oe.backToQuizzes"), prefetch: false }} />
        <LoadProblem result={result} />
      </div>
    );
  }
  const quiz = result.data;
  const change = canChangeQuiz(me.permissions, quiz, me.id);
  const results = canSeeResults(me.permissions, quiz, me.id)
    ? await scall((c) =>
        c.GET("/api/v1/onlineexams/quizzes/{quiz_id}/attempts", {
          ...get(),
          params: { path: { quiz_id: quiz.id } },
        }),
      )
    : null;

  let approved: ApprovedQuestion[] | null = null;
  if (change && quiz.status === "draft") {
    approved = await loadApproved(quiz.class_id, quiz.subject_id);
    if (approved !== null) {
      // Keep the snapshot's own questions pickable (in snapshot order, first)
      // even if one was un-approved in the bank after the draft was built;
      // saving then answers plainly from the API instead of silently
      // dropping the question.
      const known = new Set(approved.map((q) => q.id));
      const current: ApprovedQuestion[] = quiz.questions
        .filter((q) => !known.has(q.question_id))
        .map((q) => ({
          id: q.question_id,
          qtype: q.qtype,
          text_en: q.text_en,
          text_ur: q.text_ur,
          options: q.options.map((o) => ({ key: o.key, text_en: o.text_en ?? null, text_ur: o.text_ur ?? null })),
          marks: q.marks,
          topic: "",
        }));
      approved = [...current, ...approved];
    }
  }
  const bankOn = questionBankEnabled(await getCurrentTenant());

  return (
    <div className={shell}>
      <PageHeader
        title={quiz.title_en ?? quiz.title_ur ?? t("oe.title")}
        description={`${quiz.class_name} · ${quiz.subject_name}`}
        back={{ href: base, label: t("oe.backToQuizzes"), prefetch: false }}
      />
      <Card>
        <div className="flex flex-wrap items-start gap-2">
          <div className="min-w-0 flex-1">
            <QuizBody quiz={quiz} />
          </div>
          <QuizStatusPill status={quiz.status} />
        </div>
        <p className="mt-2 flex flex-wrap gap-x-3">
          <QuizMeta quiz={quiz} />
          <span className="text-sm text-muted-foreground">
            {t("oe.attemptsLine", { count: String(quiz.attempt_count) })}
          </span>
          {quiz.author_name ? (
            <span className="text-sm text-muted-foreground">{t("oe.byAuthor", { name: quiz.author_name })}</span>
          ) : null}
        </p>
        <QuizWindow quiz={quiz} />
        {quiz.status === "published" ? (
          <p role="status" className="mt-3 text-sm text-muted-foreground">
            {t("oe.frozenNote")}
          </p>
        ) : null}
        {change ? (
          <div className="mt-4 border-t pt-4">
            <QuizTransitions quiz={quiz} />
          </div>
        ) : quiz.status === "closed" ? (
          <p className="mt-3 text-sm text-muted-foreground">{t("oe.closedNote")}</p>
        ) : null}
        {change && quiz.status === "draft" ? (
          <details className="mt-4 rounded-xl border bg-background px-4 py-1">
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
              {t("oe.editQuiz")}
            </summary>
            <div className="flex flex-col gap-4 pt-2 pb-4">
              <p className="text-sm text-muted-foreground">{t("oe.editHint")}</p>
              {approved === null ? (
                <p role="status" className="rounded-xl border border-s-4 border-s-primary bg-card p-4 text-sm shadow-sm">
                  {bankOn ? t("oe.noApproved") : t("oe.bankOff")}
                </p>
              ) : (
                <QuizForm classId={quiz.class_id} subjectId={quiz.subject_id} approved={approved} quiz={quiz} />
              )}
            </div>
          </details>
        ) : null}
      </Card>

      <Card>
        <CardTitle>{t("oe.questionsTitle")}</CardTitle>
        <CardDescription>{t("oe.noKeyNote")}</CardDescription>
        <ol className="mt-4 flex flex-col gap-3">
          {quiz.questions.map((question, index) => (
            <li key={question.id} className="rounded-xl border bg-background p-4" data-testid="oe-question">
              <QuizQuestionBody question={question} number={index + 1} />
            </li>
          ))}
        </ol>
      </Card>

      {results !== null ? (
        <Card>
          <CardTitle>{t("oe.resultsTitle")}</CardTitle>
          {results.kind !== "ok" ? (
            <div className="mt-4">
              <LoadProblem result={results} />
            </div>
          ) : results.data.length === 0 ? (
            <CardDescription>{t("oe.resultsNone")}</CardDescription>
          ) : (
            <ol className="mt-4 flex flex-col gap-2">
              {results.data.map((row) => (
                <li
                  key={row.id}
                  className="flex flex-wrap items-center gap-2 rounded-xl border bg-background p-3"
                  data-testid="oe-result"
                >
                  <span className="min-w-0 flex-1">
                    <span className="block break-words text-sm font-semibold">{row.student_name}</span>
                    <span className="block text-xs text-muted-foreground">
                      {t("oe.startedLine", { date: formatDateTime(row.started_at, locale) })}
                    </span>
                  </span>
                  <Pill tone={row.status === "submitted" ? "good" : row.status === "expired" ? "warn" : "muted"}>
                    {t(
                      row.status === "submitted"
                        ? "oe.resultSubmitted"
                        : row.status === "expired"
                          ? "oe.resultExpired"
                          : "oe.resultInProgress",
                    )}
                  </Pill>
                  {row.score !== null ? (
                    <span className="text-sm font-bold">
                      {t("oe.scoreLine", { score: String(row.score), total: String(row.total_marks) })}
                    </span>
                  ) : null}
                </li>
              ))}
            </ol>
          )}
        </Card>
      ) : null}
    </div>
  );
}
