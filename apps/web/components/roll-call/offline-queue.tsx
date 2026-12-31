"use client";

import { useLocale, useT } from "@/components/locale-provider";
import { useCallback, useEffect, useMemo, useRef, useSyncExternalStore } from "react";
import { unstable_rethrow, useRouter } from "next/navigation";
import { StatusChips } from "@/components/roll-call/bits";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { saveSheet } from "@/lib/roll-call/actions";
import {
  clearQueueEntry,
  countsByStatus,
  listQueueEntries,
  markQueueFailed,
  parseQueueSnapshot,
  purgeOldQueueEntries,
  readQueueSnapshot,
  recordQueueAttempt,
  requeueEntry,
  subscribeQueue,
  type QueueEntry,
} from "@/lib/roll-call/offline";
import { en } from "@/messages/en";

/** At least 15s between tries of one sheet, backing off to a minute while the server stays unreachable. */
const spacingMs = (attempts: number) => Math.min(60_000, 15_000 * 2 ** Math.min(attempts, 2));

/**
 * Banner + sender for the offline attendance queue (flag attendance_offline), mounted in the teacher layout.
 * Sends this owner's waiting sheets on mount, when the connection returns, when the app is seen again, and
 * on Retry. A refusal marks the sheet failed and stops auto-retry; no answer keeps it waiting.
 */
export function OfflineQueue({ owner }: { owner: string }) {
  const t = useT();
  const locale = useLocale() ?? "en";
  const router = useRouter();
  const snapshot = useSyncExternalStore(subscribeQueue, () => readQueueSnapshot(owner), () => "[]");
  const entries = useMemo(() => parseQueueSnapshot(snapshot), [snapshot]);
  const inFlight = useRef(false);
  const lastAttempt = useRef(new Map<string, number>());
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  const flush = useCallback(
    async (forceQueueId?: string) => {
      if (inFlight.current) return;
      if (!forceQueueId && !navigator.onLine) return; // the online event will call again
      inFlight.current = true;
      try {
        for (const entry of listQueueEntries(owner)) {
          if (entry.state !== "waiting") continue;
          const forced = entry.queue_id === forceQueueId;
          // The first try was Save itself, at queued_at; later tries are remembered here.
          const last = lastAttempt.current.get(entry.queue_id) ?? (entry.attempts === 0 ? Date.parse(entry.queued_at) : 0);
          if (!forced && Date.now() - last < spacingMs(entry.attempts)) continue;
          const counted = recordQueueAttempt(owner, entry);
          if (!counted) continue; // cleared or replaced since the list was read
          lastAttempt.current.set(entry.queue_id, Date.now());
          try {
            const result = await saveSheet({
              section_id: entry.section_id,
              date: entry.date,
              records: entry.records,
              base_records: entry.base_records,
            });
            if (result.ok) {
              clearQueueEntry(owner, entry.section_id, entry.date, entry.queue_id);
              router.refresh();
            } else if (result.kind === "refused") {
              markQueueFailed(owner, entry, result.error_key);
            }
            // No answer: stays waiting for the next trigger or the retry timer below.
          } catch (e) {
            unstable_rethrow(e); // redirect to login
          }
        }
      } finally {
        inFlight.current = false;
        // Wake up when the next waiting sheet may be tried again, even without another trigger.
        if (timer.current) clearTimeout(timer.current);
        const waits = listQueueEntries(owner)
          .filter((e) => e.state === "waiting")
          .map((e) => {
            const last = lastAttempt.current.get(e.queue_id) ?? (e.attempts === 0 ? Date.parse(e.queued_at) : 0);
            return last + spacingMs(e.attempts) - Date.now();
          })
          .filter((ms) => ms > 0);
        if (waits.length > 0 && navigator.onLine) {
          timer.current = setTimeout(() => void flush(), Math.min(...waits) + 250);
        }
      }
    },
    [owner, router],
  );

  useEffect(() => {
    purgeOldQueueEntries(owner);
    void flush();
    const onOnline = () => void flush();
    const onVisible = () => {
      if (document.visibilityState === "visible") void flush();
    };
    window.addEventListener("online", onOnline);
    document.addEventListener("visibilitychange", onVisible);
    return () => {
      window.removeEventListener("online", onOnline);
      document.removeEventListener("visibilitychange", onVisible);
      if (timer.current) clearTimeout(timer.current);
    };
  }, [owner, flush]);

  // A sheet queued on this screen (Save with no answer) is picked up here too; spacing keeps it polite.
  useEffect(() => {
    if (entries.some((e) => e.state === "waiting")) void flush();
  }, [entries, flush]);

  if (entries.length === 0) return null;

  const retry = (entry: QueueEntry) => {
    if (entry.state === "failed" && !requeueEntry(owner, entry)) return;
    void flush(entry.queue_id);
  };
  const discard = (entry: QueueEntry) => {
    if (window.confirm(t("rc.offline.discardConfirm"))) clearQueueEntry(owner, entry.section_id, entry.date, entry.queue_id);
  };

  return (
    <section aria-live="polite" className="mb-3 flex flex-col gap-2 rounded-xl bg-warning px-3 py-2 text-warning-foreground">
      <p className="text-sm font-semibold">{t("rc.offline.title")}</p>
      {entries.map((entry) => (
        <div key={entry.queue_id} className="flex flex-col gap-1.5">
          <p className="break-words text-sm font-medium">
            {entry.section_label} · {formatDate(entry.date, locale)}
          </p>
          <StatusChips counts={countsByStatus(entry)} hideZero />
          {entry.state === "waiting" ? (
            <p className="text-sm">{t("rc.offline.waiting")}</p>
          ) : (
            <p role="alert" className="text-sm font-medium">
              {t("rc.offline.failed")} {entry.error_key && entry.error_key in en ? t(entry.error_key) : null}
            </p>
          )}
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" className="min-h-11" onClick={() => retry(entry)}>
              {t("app.retry")}
            </Button>
            {entry.state === "failed" ? (
              <Button type="button" variant="outline" className="min-h-11" onClick={() => discard(entry)}>
                {t("rc.offline.discard")}
              </Button>
            ) : null}
          </div>
        </div>
      ))}
    </section>
  );
}
