"use client";

import { useLocale, useT } from "@/components/locale-provider";
import { useEffect, useState } from "react";
import { Pill } from "@/components/school/bits";
import { formatDateTime } from "@/lib/format";
import { countdownText, type LiveClass } from "@/lib/lms/live-rules";
import { isHttpsLink } from "@/lib/lms/rules";
import type { MessageKey } from "@/messages/en";

/** Scheduled / live now / completed / cancelled, at a glance. */
export function LiveStatusPill({ session }: { session: Pick<LiveClass, "status"> }) {
  const t = useT();
  const tone =
    session.status === "live"
      ? "good"
      : session.status === "scheduled"
        ? "warn"
          : "muted";
  return (
    <Pill tone={tone}>
      {session.status === "live" ? (
        <span aria-hidden="true" className="me-1 inline-block size-2 animate-pulse rounded-full bg-current" />
      ) : null}
      {t(`live.status.${session.status}` as MessageKey)}
    </Pill>
  );
}

/** When it runs, in Pakistan time like every other screen. */
export function LiveWhen({ session }: { session: Pick<LiveClass, "starts_at" | "ends_at"> }) {
  const locale = useLocale() ?? "en";
  return (
    <p className="mt-1 text-sm font-medium">
      {formatDateTime(session.starts_at, locale)} – {formatDateTime(session.ends_at, locale)}
    </p>
  );
}

/**
 * Starts-in countdown that ticks on the phone (30s), so a parent
 * watching the page sees the join window approach. Renders the
 * server-computed text first, then takes over after mount.
 */
export function LiveCountdown({ session }: { session: Pick<LiveClass, "starts_at" | "status"> }) {
  const t = useT();
  const [now, setNow] = useState(() => Date.now());
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 30000);
    return () => clearInterval(timer);
  }, []);
  if (session.status === "live") return <p className="mt-1 text-sm font-semibold text-primary">{t("live.liveNow")}</p>;
  if (session.status === "cancelled") return <p className="mt-1 text-sm text-muted-foreground">{t("live.cancelledNote")}</p>;
  if (session.status === "completed") return <p className="mt-1 text-sm text-muted-foreground">{t("live.ended")}</p>;
  const text = countdownText(session.starts_at, now);
  return (
    <p suppressHydrationWarning className="mt-1 text-sm text-muted-foreground">
      {t("live.startsIn", { time: text })}
    </p>
  );
}

/**
 * The join/open button. Rendered only when the API gave this caller
 * the meeting link (host/office any time, families inside the join
 * window); a stored value that is not a plain https link is never
 * rendered as an href. Outside the window families get the plain
 * "opens 15 minutes before" note instead — no link in the page.
 */
export function LiveJoin({
  session,
  family = false,
}: {
  session: Pick<LiveClass, "meeting_url" | "joinable" | "status">;
  family?: boolean;
}) {
  const t = useT();
  if (session.meeting_url && isHttpsLink(session.meeting_url)) {
    return (
      <div className="mt-3">
        <a
          href={session.meeting_url}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center rounded-xl bg-primary px-5 text-sm font-semibold text-primary-foreground shadow-sm hover:opacity-90"
        >
          {session.joinable || family ? t("live.join") : t("live.openMeeting")}
        </a>
      </div>
    );
  }
  if (family && session.status === "scheduled") {
    return <p className="mt-2 text-sm text-muted-foreground">{t("live.joinOpens")}</p>;
  }
  return null;
}
