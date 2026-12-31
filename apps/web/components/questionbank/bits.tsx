import { Pill } from "@/components/school/bits";
import { getT, type Locale } from "@/lib/i18n";
import type { QbQuestion } from "@/lib/questionbank/rules";
import { cn } from "@/lib/utils";

/** English line, then the Urdu line right-to-left when present. */
export function BilingualText({
  en,
  ur,
  className,
  urClassName,
}: {
  en: string | null;
  ur: string | null;
  className?: string;
  urClassName?: string;
}) {
  return (
    <>
      {en ? (
        <span dir="auto" className={cn("block whitespace-pre-wrap", className)}>
          {en}
        </span>
      ) : null}
      {ur ? (
        <span dir="rtl" lang="ur" className={cn("block whitespace-pre-wrap text-right", urClassName ?? className)}>
          {ur}
        </span>
      ) : null}
    </>
  );
}

export function QStatusPill({ status, locale }: { status: QbQuestion["status"]; locale?: Locale }) {
  const t = getT(locale);
  const tone = status === "approved" ? "good" : status === "pending" ? "warn" : "muted";
  return <Pill tone={tone}>{t(`qb.qstatus.${status}`)}</Pill>;
}

export function PStatusPill({ status, locale }: { status: "draft" | "final"; locale?: Locale }) {
  const t = getT(locale);
  return <Pill tone={status === "final" ? "good" : "warn"}>{t(`qb.pstatus.${status}`)}</Pill>;
}

/**
 * One question as staff see it: text in both languages, options with the
 * correct one ticked, or the model answer. Staff screens only — the student
 * print view is built from the answer-free print endpoint instead.
 */
export function QuestionBody({ question, showAnswer = true, locale }: { question: QbQuestion; showAnswer?: boolean; locale?: Locale }) {
  const t = getT(locale);
  return (
    <div className="flex flex-col gap-2">
      <BilingualText en={question.text_en} ur={question.text_ur} className="text-base font-medium" />
      {question.qtype === "mcq" ? (
        <ol className="grid gap-1.5 sm:grid-cols-2">
          {question.options.map((option) => {
            const correct = showAnswer && option.key === question.correct_option;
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
      {question.qtype === "true_false" && showAnswer ? (
        <p className="text-sm">
          <span className="font-medium">{t("qb.correctAnswer")}: </span>
          {t(question.correct_option === "true" ? "qb.true" : "qb.false")}
        </p>
      ) : null}
      {(question.qtype === "short" || question.qtype === "long") && showAnswer ? (
        <div className="rounded-lg border border-s-4 border-s-primary bg-muted px-3 py-2 text-sm">
          <p className="mb-1 text-xs font-semibold tracking-wide uppercase">{t("qb.answer")}</p>
          <BilingualText en={question.model_answer_en} ur={question.model_answer_ur} />
        </div>
      ) : null}
    </div>
  );
}

/** Meta line: class · subject · topic · type · difficulty · marks · author. */
export function QuestionMeta({ question, locale }: { question: QbQuestion; locale?: Locale }) {
  const t = getT(locale);
  return (
    <p className="flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
      <span>
        {question.class_name} · {question.subject_name}
      </span>
      <Pill>{question.topic}</Pill>
      <span>{t(`qb.qtype.${question.qtype}`)}</span>
      <span>{t(`qb.difficulty.${question.difficulty}`)}</span>
      <span className="font-semibold text-foreground">{t("qb.marksLine", { marks: String(question.marks) })}</span>
      {question.author_name ? <span>{t("qb.byAuthor", { name: question.author_name })}</span> : null}
    </p>
  );
}
