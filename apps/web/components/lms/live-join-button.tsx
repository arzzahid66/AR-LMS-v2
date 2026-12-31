"use client";

import { useLocale, useT } from "@/components/locale-provider";
import { useState } from "react";
import { formatDateTime } from "@/lib/format";
import { joinLiveClass } from "@/lib/lms/live-actions";
import { showLiveReminder, type LiveClass } from "@/lib/lms/live-rules";
import { isHttpsLink } from "@/lib/lms/rules";

/**
 * Parent Join button. Tapping it records the join (join attendance:
 * the teacher sees who tapped Join) and then opens the meeting in a
 * new tab. The tab is opened on the tap itself so popup blockers
 * allow it; if the browser still blocks it, a plain link is shown.
 * Outside the join window there is no button and no link in the page.
 */
export function LiveJoinButton({
  childId,
  session,
}: {
  childId: string;
  session: Pick<
    LiveClass,
    "id" | "joinable" | "status" | "reminder_at" | "my_first_joined_at" | "my_join_count"
  >;
}) {
  const t = useT();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [fallbackUrl, setFallbackUrl] = useState<string | null>(null);
  const [joinedAt, setJoinedAt] = useState<string | null>(session.my_first_joined_at ?? null);
  const [joinCount, setJoinCount] = useState(session.my_join_count);

  if (!session.joinable) {
    return (
      <>
        {joinedAt ? <JoinedLine joinedAt={joinedAt} joinCount={joinCount} /> : null}
        {session.status === "scheduled" ? (
          <p className="mt-2 text-sm text-muted-foreground">{t("live.joinOpens")}</p>
        ) : null}
        {showLiveReminder(session) ? (
          <p className="mt-1 text-sm text-muted-foreground" data-testid="live-reminder-parent">
            {t("live.reminderParent")}
          </p>
        ) : null}
      </>
    );
  }

  async function onJoin() {
    if (busy) return;
    setBusy(true);
    setError(null);
    setFallbackUrl(null);
    const tab = window.open("about:blank", "_blank");
    if (tab) tab.opener = null;
    const result = await joinLiveClass(childId, session.id);
    setBusy(false);
    if (!result.ok) {
      tab?.close();
      setError(result.error);
      return;
    }
    setJoinedAt(result.firstJoinedAt);
    setJoinCount(result.joinCount);
    if (!isHttpsLink(result.url)) {
      tab?.close();
      setError(t("live.err.generic"));
      return;
    }
    if (tab) {
      tab.location.href = result.url;
    } else {
      setFallbackUrl(result.url);
    }
  }

  return (
    <div className="mt-3">
      <button
        type="button"
        onClick={onJoin}
        disabled={busy}
        data-testid="live-join"
        className="inline-flex min-h-11 cursor-pointer items-center rounded-xl bg-primary px-5 text-sm font-semibold text-primary-foreground shadow-sm transition hover:opacity-90 disabled:cursor-wait disabled:opacity-60"
      >
        {busy ? t("live.joining") : t("live.join")}
      </button>
      <p className="mt-2 text-xs text-muted-foreground">{t("live.joinNote")}</p>
      {joinedAt ? <JoinedLine joinedAt={joinedAt} joinCount={joinCount} /> : null}
      {fallbackUrl ? (
        <p className="mt-2 text-sm">
          <a
            href={fallbackUrl}
            target="_blank"
            rel="noopener noreferrer"
            className="font-semibold text-primary underline underline-offset-2"
          >
            {t("live.join")}
          </a>
        </p>
      ) : null}
      {error ? (
        <p role="alert" className="mt-2 text-sm font-medium text-destructive">
          {error}
        </p>
      ) : null}
    </div>
  );
}

function JoinedLine({ joinedAt, joinCount }: { joinedAt: string; joinCount: number }) {
  const t = useT();
  const locale = useLocale() ?? "en";
  return (
    <p className="mt-2 text-sm font-medium text-primary" data-testid="live-joined">
      ✓ {t("live.joinedAt", { time: formatDateTime(joinedAt, locale) })}
      {joinCount > 1 ? ` · ${t("live.joinTaps", { count: String(joinCount) })}` : null}
    </p>
  );
}
