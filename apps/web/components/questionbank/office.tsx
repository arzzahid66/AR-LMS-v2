import Link from "next/link";
import { AiQuizView } from "@/components/questionbank/ai";
import { PStatusPill, QStatusPill, QuestionBody, QuestionMeta } from "@/components/questionbank/bits";
import { PaperForm, QuestionForm, ReviewForm, TransitionForm } from "@/components/questionbank/forms";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { requireUser } from "@/lib/auth/api";
import { teacherSlots } from "@/lib/diary/rules";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import {
  QDIFFICULTIES,
  QSTATUSES,
  QTYPES,
  canApproveQb,
  canManageQb,
  canOpenQb,
  isTeacherScopedQb,
  parseFilters,
  questionActions,
  type QbFilters,
  type QbPaper,
  type QbQuestion,
} from "@/lib/questionbank/rules";
import { scall, signal } from "@/lib/school/api";
import { loadSyllabusPickers } from "@/lib/syllabus/pickers";
import { scopePickers, type SyllabusPickers } from "@/lib/syllabus/rules";
import { cn } from "@/lib/utils";

const shell = "flex w-full flex-col gap-5 [overflow-wrap:anywhere]";
const get = () => ({ cache: "no-store" as const, signal: signal() });
export type QbBase = "/admin/questionbank" | "/teacher/questionbank";
type View = "questions" | "review" | "papers" | "ai";

/**
 * Office/teacher question bank (`base` = the area this login came from):
 * questions with filters, the approver's review queue, and papers. A
 * manage-without-approve login (a teacher) writes only for taught
 * class+subjects; the API re-checks every scope. No parent/student route
 * exists — correct answers are staff-only.
 */
export async function QuestionBankPage({
  base,
  query,
  aiEnabled = false,
}: {
  base: QbBase;
  query: Record<string, string | undefined>;
  /** Module + both flags on (page checks); the tab also needs the pen. */
  aiEnabled?: boolean;
}) {
  const t = await getServerT();
  const me = await requireUser(base);
  if (!canOpenQb(me.permissions)) return <NoAccess />;
  const manage = canManageQb(me.permissions);
  const approve = canApproveQb(me.permissions);
  const scoped = isTeacherScopedQb(me.permissions);
  const ai = aiEnabled && manage;
  const view: View =
    query.view === "papers"
      ? "papers"
      : query.view === "ai" && ai
        ? "ai"
        : query.view === "review" && approve
          ? "review"
          : "questions";
  const filters = parseFilters(query);
  const header = <PageHeader title={t("qb.title")} description={t("qb.desc")} />;

  const [allPickers, mine] = await Promise.all([
    loadSyllabusPickers(me),
    scoped ? scall((c) => c.GET("/api/v1/students/teaching-assignments/me", get())) : null,
  ]);

  let writePickers: SyllabusPickers = allPickers;
  if (scoped) {
    if (mine?.kind === "forbidden") {
      return (
        <div className={shell}>
          {header}
          <Card role="alert">
            <CardDescription>{t("qb.notLinked")}</CardDescription>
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
    writePickers = scopePickers(allPickers, slots);
  }

  const tabs: { view: View; label: string }[] = [
    { view: "questions", label: t("qb.tab.questions") },
    ...(approve ? [{ view: "review" as View, label: t("qb.tab.review") }] : []),
    { view: "papers", label: t("qb.tab.papers") },
    ...(ai ? [{ view: "ai" as View, label: t("qb.tab.ai") }] : []),
  ];

  return (
    <div className={shell}>
      {header}
      {!manage && !approve ? (
        <p role="status" className="rounded-xl border border-s-4 border-s-primary bg-card p-4 text-sm shadow-sm">
          {t("qb.viewOnly")}
        </p>
      ) : null}
      <nav aria-label={t("qb.title")} className="flex flex-wrap gap-2">
        {tabs.map((tab) => (
          <Link prefetch={false}
            key={tab.view}
            href={tab.view === "questions" ? base : `${base}?view=${tab.view}`}
            aria-current={view === tab.view ? "page" : undefined}
            className={cn(
              buttonVariants({ variant: view === tab.view ? "default" : "outline" }),
              "min-h-11 px-5",
            )}
          >
            {tab.label}
          </Link>
        ))}
      </nav>

      {allPickers.classes.length === 0 ? (
        <Card>
          <CardDescription>{t("qb.noPickers")}</CardDescription>
        </Card>
      ) : view === "ai" ? (
        <AiQuizView base={base} pickers={allPickers} writePickers={writePickers} query={query} />
      ) : view === "papers" ? (
        <PapersView base={base} pickers={allPickers} writePickers={writePickers} manage={manage} query={query} filters={filters} />
      ) : (
        <QuestionsView
          base={base}
          view={view === "review" ? "review" : "questions"}
          pickers={allPickers}
          writePickers={writePickers}
          manage={manage}
          meId={me.id}
          permissions={me.permissions}
          filters={filters}
        />
      )}
    </div>
  );
}

function FilterSelect({
  id,
  name,
  label,
  value,
  children,
}: {
  id: string;
  name: string;
  label: string;
  value: string;
  children: React.ReactNode;
}) {
  return (
    <div className="flex flex-col gap-1">
      <label htmlFor={id} className="text-sm font-medium">
        {label}
      </label>
      <select id={id} name={name} defaultValue={value} className={fieldClass}>
        {children}
      </select>
    </div>
  );
}

async function ClassSubjectFilters({
  pickers,
  filters,
  prefix,
}: {
  pickers: SyllabusPickers;
  filters: QbFilters;
  prefix: string;
}) {
  const t = await getServerT();
  const cls = pickers.classes.find((c) => c.id === filters.classId);
  const subjects = cls ? pickers.subjects.filter((s) => cls.subjectIds.includes(s.id)) : pickers.subjects;
  return (
    <>
      <FilterSelect id={`${prefix}-class`} name="class" label={t("qb.class")} value={filters.classId ?? ""}>
        <option value="">{t("qb.allClasses")}</option>
        {pickers.classes.map((c) => (
          <option key={c.id} value={c.id}>
            {c.name}
          </option>
        ))}
      </FilterSelect>
      <FilterSelect id={`${prefix}-subject`} name="subject" label={t("qb.subject")} value={filters.subjectId ?? ""}>
        <option value="">{t("qb.allSubjects")}</option>
        {subjects.map((s) => (
          <option key={s.id} value={s.id}>
            {s.name}
          </option>
        ))}
      </FilterSelect>
    </>
  );
}

async function QuestionsView({
  base,
  view,
  pickers,
  writePickers,
  manage,
  meId,
  permissions,
  filters,
}: {
  base: QbBase;
  view: "questions" | "review";
  pickers: SyllabusPickers;
  writePickers: SyllabusPickers;
  manage: boolean;
  meId: string;
  permissions: readonly string[];
  filters: QbFilters;
}) {
  const t = await getServerT();
  const review = view === "review";
  const result = await scall((c) =>
    c.GET("/api/v1/questionbank/questions", {
      ...get(),
      params: {
        query: {
          class_id: filters.classId,
          subject_id: filters.subjectId,
          status: review ? "pending" : filters.status,
          topic: filters.topic,
          qtype: filters.qtype,
          difficulty: filters.difficulty,
          mine: filters.mine,
          search: filters.search,
          limit: 200,
        },
      },
    }),
  );

  return (
    <>
      <Card>
        <form method="get" action={base} aria-label={t(review ? "qb.reviewTitle" : "qb.questionsTitle")} className="grid gap-3 sm:grid-cols-3">
          {review ? <input type="hidden" name="view" value="review" /> : null}
          <ClassSubjectFilters pickers={pickers} filters={filters} prefix="qb-f" />
          {!review ? (
            <FilterSelect id="qb-f-status" name="status" label={t("qb.status")} value={filters.status ?? ""}>
              <option value="">{t("qb.allStatuses")}</option>
              {QSTATUSES.map((s) => (
                <option key={s} value={s}>
                  {t(`qb.qstatus.${s}`)}
                </option>
              ))}
            </FilterSelect>
          ) : null}
          <FilterSelect id="qb-f-difficulty" name="difficulty" label={t("qb.difficulty")} value={filters.difficulty ?? ""}>
            <option value="">{t("qb.allDifficulties")}</option>
            {QDIFFICULTIES.map((d) => (
              <option key={d} value={d}>
                {t(`qb.difficulty.${d}`)}
              </option>
            ))}
          </FilterSelect>
          <FilterSelect id="qb-f-type" name="type" label={t("qb.type")} value={filters.qtype ?? ""}>
            <option value="">{t("qb.allTypes")}</option>
            {QTYPES.map((type) => (
              <option key={type} value={type}>
                {t(`qb.qtype.${type}`)}
              </option>
            ))}
          </FilterSelect>
          <div className="flex flex-col gap-1">
            <label htmlFor="qb-f-topic" className="text-sm font-medium">
              {t("qb.topic")}
            </label>
            <input id="qb-f-topic" name="topic" dir="auto" defaultValue={filters.topic ?? ""} className={fieldClass} />
          </div>
          <div className="flex flex-col gap-1">
            <label htmlFor="qb-f-search" className="text-sm font-medium">
              {t("qb.search")}
            </label>
            <input id="qb-f-search" name="q" dir="auto" defaultValue={filters.search ?? ""} className={fieldClass} />
          </div>
          <div className="flex flex-wrap items-end gap-3 sm:col-span-3">
            <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
              <input type="checkbox" name="mine" value="1" defaultChecked={filters.mine} className="size-5 accent-[var(--primary)]" />
              {t("qb.mineOnly")}
            </label>
            <Button type="submit" variant="outline" className="min-h-11 px-6">
              {t("qb.show")}
            </Button>
            <Link prefetch={false} href={review ? `${base}?view=review` : base} className={cn(buttonVariants({ variant: "ghost" }), "min-h-11")}>
              {t("qb.clearFilters")}
            </Link>
          </div>
        </form>
      </Card>

      {result.kind !== "ok" ? (
        <LoadProblem result={result} />
      ) : (
        <Card>
          <CardTitle>{t(review ? "qb.reviewTitle" : "qb.questionsTitle")}</CardTitle>
          <CardDescription>{t(review ? "qb.reviewDesc" : "qb.questionsDesc")}</CardDescription>
          <div className="mt-4 flex flex-col gap-4">
            {result.data.length === 0 ? (
              <p role="status" className="text-sm text-muted-foreground">
                {t(review ? "qb.reviewNone" : "qb.questionsNone")}
              </p>
            ) : (
              result.data.map((question) => (
                <QuestionRow
                  key={question.id}
                  question={question}
                  writePickers={writePickers}
                  meId={meId}
                  permissions={permissions}
                />
              ))
            )}
            {!review && manage ? (
              writePickers.classes.length === 0 ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {t("qb.noAssignments")}
                </p>
              ) : (
                <details className="rounded-xl border bg-background p-4" open={result.data.length === 0}>
                  <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
                    {t("qb.addQuestion")}
                  </summary>
                  <div className="mt-4">
                    <QuestionForm
                      pickers={writePickers}
                      defaultClassId={filters.classId}
                      defaultSubjectId={filters.subjectId}
                    />
                  </div>
                </details>
              )
            ) : null}
          </div>
        </Card>
      )}
    </>
  );
}

async function QuestionRow({
  question,
  writePickers,
  meId,
  permissions,
}: {
  question: QbQuestion;
  writePickers: SyllabusPickers;
  meId: string;
  permissions: readonly string[];
}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const actions = questionActions(question, meId, permissions);
  return (
    <article data-testid="qb-question" className="flex flex-col gap-3 rounded-xl border bg-background p-4">
      <div className="flex flex-wrap items-center gap-2">
        <QStatusPill status={question.status} locale={locale} />
        <QuestionMeta question={question} locale={locale} />
      </div>
      <QuestionBody question={question} locale={locale} />
      {question.status === "rejected" && question.review_note ? (
        <p role="status" className="rounded-lg bg-warning px-3 py-2 text-sm text-warning-foreground">
          {t("qb.reviewNote", { note: question.review_note })}
        </p>
      ) : null}
      {actions.ownPending ? (
        <p role="status" className="text-sm text-muted-foreground">
          {t("qb.ownPending")}
        </p>
      ) : null}
      {question.status === "approved" && canManageQb(permissions) ? (
        <p className="text-xs text-muted-foreground">{t("qb.immutable")}</p>
      ) : null}
      {actions.decide ? (
        <div className="rounded-xl border bg-card p-4">
          <ReviewForm question={question} />
        </div>
      ) : null}
      {actions.edit || actions.submit || actions.withdraw ? (
        <div className="flex flex-col gap-3">
          {actions.edit ? (
            <details className="rounded-xl border bg-card px-4 py-1">
              <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
                {t("qb.editQuestion")}
              </summary>
              <div className="pt-2 pb-4">
                <QuestionForm pickers={writePickers} question={question} />
              </div>
            </details>
          ) : null}
          <div className="flex flex-wrap gap-2">
            {actions.submit ? <TransitionForm question={question} move="submit" /> : null}
            {actions.withdraw ? <TransitionForm question={question} move="withdraw" /> : null}
          </div>
        </div>
      ) : null}
    </article>
  );
}

async function PapersView({
  base,
  pickers,
  writePickers,
  manage,
  query,
  filters,
}: {
  base: QbBase;
  pickers: SyllabusPickers;
  writePickers: SyllabusPickers;
  manage: boolean;
  query: Record<string, string | undefined>;
  filters: QbFilters;
}) {
  const t = await getServerT();
  const status = query.pstatus === "draft" || query.pstatus === "final" ? query.pstatus : undefined;
  const result = await scall((c) =>
    c.GET("/api/v1/questionbank/papers", {
      ...get(),
      params: {
        query: { class_id: filters.classId, subject_id: filters.subjectId, status, mine: filters.mine, limit: 200 },
      },
    }),
  );
  return (
    <>
      <Card>
        <form method="get" action={base} aria-label={t("qb.papersTitle")} className="grid gap-3 sm:grid-cols-3">
          <input type="hidden" name="view" value="papers" />
          <ClassSubjectFilters pickers={pickers} filters={filters} prefix="qb-p" />
          <FilterSelect id="qb-p-status" name="pstatus" label={t("qb.status")} value={status ?? ""}>
            <option value="">{t("qb.allStatuses")}</option>
            <option value="draft">{t("qb.pstatus.draft")}</option>
            <option value="final">{t("qb.pstatus.final")}</option>
          </FilterSelect>
          <div className="flex flex-wrap items-end gap-3 sm:col-span-3">
            <label className="flex min-h-11 cursor-pointer items-center gap-2 text-sm font-medium">
              <input type="checkbox" name="mine" value="1" defaultChecked={filters.mine} className="size-5 accent-[var(--primary)]" />
              {t("qb.mineOnly")}
            </label>
            <Button type="submit" variant="outline" className="min-h-11 px-6">
              {t("qb.show")}
            </Button>
            <Link prefetch={false} href={`${base}?view=papers`} className={cn(buttonVariants({ variant: "ghost" }), "min-h-11")}>
              {t("qb.clearFilters")}
            </Link>
          </div>
        </form>
      </Card>

      {result.kind !== "ok" ? (
        <LoadProblem result={result} />
      ) : (
        <Card>
          <CardTitle>{t("qb.papersTitle")}</CardTitle>
          <CardDescription>{t("qb.papersDesc")}</CardDescription>
          <div className="mt-4 flex flex-col gap-3">
            {result.data.length === 0 ? (
              <p role="status" className="text-sm text-muted-foreground">
                {t("qb.papersNone")}
              </p>
            ) : (
              result.data.map((paper) => <PaperRow key={paper.id} base={base} paper={paper} />)
            )}
            {manage ? (
              writePickers.classes.length === 0 ? (
                <p role="status" className="text-sm text-muted-foreground">
                  {t("qb.noAssignments")}
                </p>
              ) : (
                <details className="rounded-xl border bg-background p-4" open={result.data.length === 0}>
                  <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">
                    {t("qb.addPaper")}
                  </summary>
                  <div className="mt-4">
                    <PaperForm
                      base={base}
                      pickers={writePickers}
                      defaultClassId={filters.classId}
                      defaultSubjectId={filters.subjectId}
                    />
                  </div>
                </details>
              )
            ) : null}
          </div>
        </Card>
      )}
    </>
  );
}

async function PaperRow({ base, paper }: { base: QbBase; paper: QbPaper }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  return (
    <Link prefetch={false}
      href={`${base}/papers/${paper.id}`}
      data-testid="qb-paper"
      className="flex min-h-11 flex-col gap-1.5 rounded-xl border bg-background p-4 hover:bg-muted"
    >
      <span className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 break-words text-base font-semibold">{paper.title}</span>
        <PStatusPill status={paper.status} locale={locale} />
      </span>
      <span className="flex flex-wrap gap-x-2 text-xs text-muted-foreground">
        <span>
          {paper.class_name} · {paper.subject_name}
        </span>
        {paper.exam_label ? <span>{paper.exam_label}</span> : null}
        <span>{t("qb.questionCount", { count: String(paper.question_count) })}</span>
        <span className="font-semibold text-foreground">{t("qb.totalMarks", { marks: String(paper.total_marks) })}</span>
        {paper.author_name ? <span>{t("qb.byAuthor", { name: paper.author_name })}</span> : null}
      </span>
      <span className="text-sm font-medium text-primary">{t("qb.openPaper")}</span>
    </Link>
  );
}
