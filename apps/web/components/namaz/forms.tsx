"use client";

import { useLocale, useT } from "@/components/locale-provider";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { initialAuthState, type AuthFormState } from "@/lib/auth/form-state";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import { clearPrayer, saveNamazSettings, setPrayer } from "@/lib/namaz/actions";
import { PRAYER_KEYS, STATUSES, STATUS_KEYS, type Prayer, type PrayerStatus } from "@/lib/namaz/rules";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

// Namaz forms (client): every write is a server action; the API is the real
// check. All tap targets are at least 44px for phones at 360px. Offline, a
// tap fails plainly on the same screen (keepOnFailure): nothing is queued or
// stored on the phone, and the marked status never changes until the server
// answers, so a dropped connection cannot look saved.

function StateNote({ state, doneText }: { state: AuthFormState; doneText?: string }) {
  if (state.error)
    return (
      <p role="alert" className="rounded-md bg-danger px-3 py-2 text-sm text-danger-foreground">
        {state.error}
      </p>
    );
  if (state.done && doneText)
    return (
      <p role="status" className="text-xs font-medium text-muted-foreground">
        {doneText}
      </p>
    );
  return null;
}

/**
 * One prayer row: Prayed / Missed / Qaza as a segmented toggle, plus Clear
 * when something is marked. Read-only days (older than 7 days) show the
 * recorded status plainly; Clear stays available so a family can always
 * remove its own entry.
 */
export function PrayerRow({
  studentId,
  date,
  prayer,
  status,
  editable,
}: {
  studentId: string;
  date: string;
  prayer: Prayer;
  status: PrayerStatus | null;
  editable: boolean;
}) {
  const t = useT();
  const locale = useLocale() ?? "en";
  const [setState, setAction, setPending] = useActionState(keepOnFailure(t, setPrayer, "namaz.err.lost"), initialAuthState);
  const [clearState, clearAction, clearPending] = useActionState(keepOnFailure(t, clearPrayer, "namaz.err.lost"), initialAuthState);
  const pending = setPending || clearPending;
  // Only the latest action's note shows: clear then re-mark must not stack
  // two "Saved" lines (QA, spec 59 screenshot 03).
  const [lastAction, setLastAction] = useState<"set" | "clear" | null>(null);
  const prayerName = t(PRAYER_KEYS[prayer]);
  const hidden = (
    <>
      <input type="hidden" name="student_id" value={studentId} />
      <input type="hidden" name="log_date" value={date} />
      <input type="hidden" name="prayer" value={prayer} />
    </>
  );
  const clearButton = status ? (
    <form action={clearAction} onSubmit={() => setLastAction("clear")}>
      {hidden}
      <button
        type="submit"
        disabled={pending}
        aria-label={t("namaz.clearLabel", { prayer: prayerName, date: formatDate(date, locale) })}
        className="min-h-11 shrink-0 rounded-md px-3 text-sm font-medium text-muted-foreground underline-offset-4 outline-none hover:bg-muted hover:underline focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-50"
      >
        {t("namaz.clear")}
      </button>
    </form>
  ) : null;

  return (
    <li className="rounded-xl border bg-background p-3" data-testid="namaz-prayer-row" data-prayer={prayer}>
      <div className="flex items-center justify-between gap-2">
        <span className="text-base font-semibold">{prayerName}</span>
        {clearButton}
      </div>
      {editable ? (
        <form action={setAction} className="mt-1" onSubmit={() => setLastAction("set")}>
          {hidden}
          <div role="group" aria-label={prayerName} className="grid grid-cols-3 gap-1 rounded-xl bg-muted p-1">
            {STATUSES.map((value) => {
              const selected = status === value;
              return (
                <button
                  key={value}
                  type="submit"
                  name="status"
                  value={value}
                  disabled={pending}
                  aria-pressed={selected}
                  aria-label={t("namaz.statusLabel", { prayer: prayerName, status: t(STATUS_KEYS[value]) })}
                  className={cn(
                    "min-h-11 rounded-lg px-2 text-sm font-semibold outline-none transition-colors focus-visible:ring-2 focus-visible:ring-ring disabled:opacity-60",
                    selected
                      ? "bg-primary bg-[image:var(--primary-gradient)] text-primary-foreground shadow-sm"
                      : "text-muted-foreground hover:bg-background hover:text-foreground",
                  )}
                >
                  {t(STATUS_KEYS[value])}
                </button>
              );
            })}
          </div>
        </form>
      ) : (
        <p className="mt-1 flex min-h-11 items-center text-sm text-muted-foreground">
          {status ? t(STATUS_KEYS[status]) : t("namaz.notMarked")}
        </p>
      )}
      <div className="mt-1 flex min-h-5 flex-col gap-1" aria-busy={pending || undefined}>
        {pending ? (
          <p role="status" className="text-xs font-medium text-muted-foreground">
            {t("namaz.saving")}
          </p>
        ) : null}
        {lastAction === "set" ? <StateNote state={setState} doneText={t("namaz.saved")} /> : null}
        {lastAction === "clear" ? <StateNote state={clearState} doneText={t("namaz.saved")} /> : null}
      </div>
    </li>
  );
}

/** Office switch for the teacher class summary (manage only; API re-checks). */
export function TeacherSummarySwitch({ enabled }: { enabled: boolean }) {
  const t = useT();
  const [state, formAction, pending] = useActionState(keepOnFailure(t, saveNamazSettings, "namaz.err.lost"), initialAuthState);
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <input type="hidden" name="teacher_summary_enabled" value={enabled ? "false" : "true"} />
      <Button
        type="submit"
        variant={enabled ? "outline" : "default"}
        disabled={pending}
        aria-pressed={enabled}
        className="min-h-11 w-full sm:w-auto sm:self-start"
        data-testid="namaz-settings-switch"
      >
        {pending ? t("namaz.saving") : t(enabled ? "namaz.settings.turnOff" : "namaz.settings.turnOn")}
      </Button>
      <StateNote state={state} doneText={t(enabled ? "namaz.settings.savedOn" : "namaz.settings.savedOff")} />
    </form>
  );
}
