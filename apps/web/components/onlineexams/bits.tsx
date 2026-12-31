import { BilingualText } from "@/components/questionbank/bits";
import { Pill } from "@/components/school/bits";
import { formatDateTime } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import type { ChildQuiz, Quiz, QuizQuestion } from "@/lib/onlineexams/rules";

/** Draft = staff only, published = parents can attempt, closed = history. */
export async function QuizStatusPill({ status }: { status: Quiz["status"] }) {
  const t = await getServerT();
  const tone = status === "published" ? "good" : status === "draft" ? "warn" : "muted";
  return <Pill tone={tone}>{t(`oe.status.${status}`)}</Pill>;
}

/** A quiz's words: EN title/instructions, then UR right-to-left. */
export function QuizBody({
  quiz,
  titleClassName,
}: {
  quiz: Pick<Quiz | ChildQuiz, "title_en" | "title_ur" | "instructions_en" | "instructions_ur">;
  titleClassName?: string;
}) {
  return (
    <div className="min-w-0">
      <BilingualText
        en={quiz.title_en}
        ur={quiz.title_ur}
        className={titleClassName ?? "break-words text-base font-semibold"}
      />
      {quiz.instructions_en || quiz.instructions_ur ? (
        <div className="mt-1 text-sm text-muted-foreground">
          <BilingualText en={quiz.instructions_en} ur={quiz.instructions_ur} />
        </div>
      ) : null}
    </div>
  );
}

/** Questions / marks / minutes line, shared by staff and parent screens. */
export async function QuizMeta({
  quiz,
}: {
  quiz: Pick<Quiz | ChildQuiz, "question_count" | "total_marks" | "duration_minutes">;
}) {
  const t = await getServerT();
  return (
    <span className="text-sm text-muted-foreground">
      {t("oe.metaLine", {
        questions: String(quiz.question_count),
        marks: String(quiz.total_marks),
        minutes: String(quiz.duration_minutes),
      })}
    </span>
  );
}

/** Open/close window in school time, when either end is set. */
export async function QuizWindow({
  quiz,
}: {
  quiz: Pick<Quiz | ChildQuiz, "opens_at" | "closes_at">;
}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  if (quiz.opens_at && quiz.closes_at) {
    return (
      <p className="mt-1 text-xs text-muted-foreground">
        {t("oe.windowLine", {
          opens: formatDateTime(quiz.opens_at, locale),
          closes: formatDateTime(quiz.closes_at, locale),
        })}
      </p>
    );
  }
  if (quiz.opens_at) {
    return (
      <p className="mt-1 text-xs text-muted-foreground">
        {t("oe.opensLine", { opens: formatDateTime(quiz.opens_at, locale) })}
      </p>
    );
  }
  if (quiz.closes_at) {
    return (
      <p className="mt-1 text-xs text-muted-foreground">
        {t("oe.closesLine", { closes: formatDateTime(quiz.closes_at, locale) })}
      </p>
    );
  }
  return null;
}

/**
 * One snapshot question with its options, answer-free: the API never sends
 * the correct option, so nothing here can mark or reveal it. Staff preview
 * only (the parent attempt screen has its own tappable options).
 */
export async function QuizQuestionBody({ question, number }: { question: QuizQuestion; number: number }) {
  const t = await getServerT();
  return (
    <div className="flex flex-col gap-2">
      <p className="text-xs font-medium text-muted-foreground">
        {t("oe.questionLine", { number: String(number), marks: String(question.marks) })}
      </p>
      <BilingualText en={question.text_en} ur={question.text_ur} className="break-words text-base font-medium" />
      {question.qtype === "mcq" ? (
        <ol className="grid gap-1.5 sm:grid-cols-2">
          {question.options.map((option) => (
            <li key={option.key} className="flex items-start gap-2 rounded-lg border px-3 py-2 text-sm">
              <span className="font-semibold">{option.key}.</span>
              <span className="min-w-0 flex-1">
                <BilingualText en={option.text_en ?? null} ur={option.text_ur ?? null} />
              </span>
            </li>
          ))}
        </ol>
      ) : (
        <p className="text-sm text-muted-foreground">
          {t("oe.true")} / {t("oe.false")}
        </p>
      )}
    </div>
  );
}
