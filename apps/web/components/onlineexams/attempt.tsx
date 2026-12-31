"use client";

import { useT } from "@/components/locale-provider";
import { useCallback, useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import { BilingualText } from "@/components/questionbank/bits";
import { Button } from "@/components/ui/button";
import { saveAnswers, submitAttempt } from "@/lib/onlineexams/actions";
import { countdownLabel, remainingMs, type Attempt, type ChildQuiz } from "@/lib/onlineexams/rules";
import { cn } from "@/lib/utils";

type SaveState = "idle" | "saving" | "saved" | "failed";

/**
 * The child's one attempt on the parent phone: countdown from the server
 * expiry (display only — the server marks expiry from its own clock),
 * answers saved to the API as they are tapped (debounced, never stored on
 * the phone), submit behind an inline confirm with the answered count.
 * Offline mid-attempt: taps stay on this screen, a plain retry is offered,
 * and the timer keeps running (said in the copy). At zero the attempt is
 * submitted once; the server auto-marks saved answers if time already ran
 * out there.
 */
export function QuizAttempt({
  childId,
  quiz,
  attempt,
}: {
  childId: string;
  quiz: ChildQuiz;
  attempt: Attempt;
}) {
  const t = useT();
  const router = useRouter();
  const [answers, setAnswers] = useState<Record<string, string>>(() =>
    Object.fromEntries(attempt.answers.map((a) => [a.quiz_question_id, a.selected_option])),
  );
  const [saveState, setSaveState] = useState<SaveState>("idle");
  const [saveError, setSaveError] = useState<string | undefined>(undefined);
  const [confirming, setConfirming] = useState(false);
  const [submitting, setSubmitting] = useState(false);
  const [left, setLeft] = useState(() => remainingMs(attempt.expires_at, Date.now()));
  const answersRef = useRef(answers);
  useEffect(() => {
    answersRef.current = answers;
  }, [answers]);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | null>(null);
  const finished = useRef(false);

  const answered = attempt.questions.filter((q) => answers[q.id]).length;
  const timeUp = left <= 0;

  const doSave = useCallback(async () => {
    setSaveState("saving");
    try {
      const result = await saveAnswers(childId, quiz.id, answersRef.current);
      if (result.ok) {
        setSaveState("saved");
        setSaveError(undefined);
      } else {
        setSaveState("failed");
        setSaveError(result.error);
      }
    } catch {
      // Connection dropped: keep the taps on screen, offer a plain retry.
      setSaveState("failed");
      setSaveError(t("oe.saveFailed"));
    }
  }, [childId, quiz.id, t]);

  const queueSave = useCallback(() => {
    if (saveTimer.current) clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void doSave(), 700);
  }, [doSave]);

  const doSubmit = useCallback(async () => {
    if (finished.current) return;
    finished.current = true;
    if (saveTimer.current) clearTimeout(saveTimer.current);
    setSubmitting(true);
    try {
      const result = await submitAttempt(childId, quiz.id, answersRef.current);
      if (result.ok) {
        router.refresh(); // result screen is re-read from the API (score only)
        return;
      }
      finished.current = false;
      setSubmitting(false);
      setSaveState("failed");
      setSaveError(result.error);
    } catch {
      finished.current = false;
      setSubmitting(false);
      setSaveState("failed");
      setSaveError(t("oe.saveFailed"));
    }
  }, [childId, quiz.id, router, t]);

  // Countdown tick; at zero, submit once (server decides submitted vs expired).
  useEffect(() => {
    const tick = () => {
      const ms = remainingMs(attempt.expires_at, Date.now());
      setLeft(ms);
      if (ms <= 0) void doSubmit();
    };
    const timer = setInterval(tick, 500);
    return () => clearInterval(timer);
  }, [attempt.expires_at, doSubmit]);

  // Leaving mid-attempt loses nothing already saved, but warn anyway:
  // the timer never pauses.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => {
      if (!finished.current) event.preventDefault();
    };
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  const pick = (questionId: string, option: string) => {
    if (timeUp || submitting) return;
    setAnswers((prev) => ({ ...prev, [questionId]: option }));
    setSaveState("idle");
    queueSave();
  };

  return (
    <div className="flex flex-col gap-4">
      <div className="sticky top-2 z-10 flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border bg-card p-3 shadow-sm">
        <span className={cn("text-base font-bold", left < 60_000 && "text-danger-foreground")} role="timer">
          {t("oe.timeLeft")}: {countdownLabel(left)}
        </span>
        <span className="text-sm text-muted-foreground">
          {t("oe.answeredLine", { answered: String(answered), total: String(attempt.questions.length) })}
        </span>
        <span role="status" className="text-sm text-muted-foreground">
          {saveState === "saving"
            ? t("oe.savingAnswers")
            : saveState === "saved"
              ? t("oe.savedAnswers")
              : null}
        </span>
      </div>

      {timeUp ? (
        <p role="alert" className="rounded-xl border border-s-4 border-s-primary bg-card p-4 text-sm shadow-sm">
          {t("oe.timeUp")}
        </p>
      ) : null}
      {saveState === "failed" ? (
        <div role="alert" className="flex flex-col gap-2 rounded-xl border border-s-4 border-s-primary bg-card p-4 text-sm shadow-sm">
          <p>{saveError ?? t("oe.saveFailed")}</p>
          <div>
            <Button type="button" variant="outline" className="min-h-11 px-5" onClick={() => void doSave()}>
              {t("oe.saveAgain")}
            </Button>
          </div>
        </div>
      ) : null}

      <ol className="flex flex-col gap-3">
        {attempt.questions.map((question, index) => {
          const options =
            question.qtype === "mcq"
              ? question.options
              : [
                  { key: "true", text_en: t("oe.true"), text_ur: null },
                  { key: "false", text_en: t("oe.false"), text_ur: null },
                ];
          return (
            <li key={question.id} className="rounded-xl border bg-background p-4" data-testid="oe-attempt-question">
              <p className="text-xs font-medium text-muted-foreground">
                {t("oe.questionLine", { number: String(index + 1), marks: String(question.marks) })}
              </p>
              <div className="mt-1">
                <BilingualText
                  en={question.text_en}
                  ur={question.text_ur}
                  className="break-words text-base font-medium"
                />
              </div>
              <div className="mt-3 grid gap-2 sm:grid-cols-2" role="radiogroup" aria-label={t("oe.questionLine", { number: String(index + 1), marks: String(question.marks) })}>
                {options.map((option) => {
                  const selected = answers[question.id] === option.key;
                  return (
                    <label
                      key={option.key}
                      className={cn(
                        "flex min-h-11 cursor-pointer items-start gap-3 rounded-xl border p-3 text-sm",
                        selected && "border-primary bg-muted font-medium",
                        (timeUp || submitting) && "cursor-not-allowed opacity-70",
                      )}
                    >
                      <input
                        type="radio"
                        name={`oe-q-${question.id}`}
                        value={option.key}
                        checked={selected}
                        disabled={timeUp || submitting}
                        onChange={() => pick(question.id, option.key)}
                        className="mt-0.5 size-5 shrink-0"
                      />
                      <span className="min-w-0 flex-1">
                        {question.qtype === "mcq" ? <span className="font-semibold">{option.key}. </span> : null}
                        <BilingualText en={option.text_en ?? null} ur={option.text_ur ?? null} className="inline" urClassName="block" />
                      </span>
                    </label>
                  );
                })}
              </div>
            </li>
          );
        })}
      </ol>

      {confirming && !timeUp ? (
        <div className="flex flex-col gap-3 rounded-xl border border-s-4 border-s-primary bg-card p-4 shadow-sm">
          <p role="alert" className="text-sm font-medium">
            {t("oe.submitWarn", { answered: String(answered), total: String(attempt.questions.length) })}
          </p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" className="min-h-11 px-6" disabled={submitting} onClick={() => void doSubmit()}>
              {submitting ? t("oe.saving") : t("oe.submitConfirm")}
            </Button>
            <Button
              type="button"
              variant="outline"
              className="min-h-11 px-6"
              disabled={submitting}
              onClick={() => setConfirming(false)}
            >
              {t("oe.keepAnswering")}
            </Button>
          </div>
        </div>
      ) : (
        <Button
          type="button"
          className="min-h-11 self-start px-6"
          disabled={timeUp || submitting}
          onClick={() => setConfirming(true)}
        >
          {t("oe.submitQuiz")}
        </Button>
      )}
    </div>
  );
}
