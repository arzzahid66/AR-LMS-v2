// Rate-limit UX (M6): turn a 429's Retry-After into a calm, generic wait
// message. The wording never says whether an account exists, is locked or
// which limit was hit — only "too many tries, wait about N". Pure + testable;
// callers pass the response headers and their i18n function.

/** Seconds from Retry-After (delta-seconds or HTTP-date), clamped 1..3600; null when absent/junk. */
export function retryAfterSeconds(
  headers: { get(name: string): string | null },
  now: number = Date.now(),
): number | null {
  const raw = headers.get("retry-after")?.trim();
  if (!raw) return null;
  let seconds: number;
  if (/^\d+$/.test(raw)) {
    seconds = Number(raw);
  } else {
    const at = Date.parse(raw);
    if (Number.isNaN(at)) return null;
    seconds = Math.ceil((at - now) / 1000);
  }
  return Math.min(3600, Math.max(1, seconds));
}

/** "about 30 seconds" / "about 1 minute" / "about 15 minutes" via i18n keys auth.wait.* */
export type WaitKey =
  | "auth.wait.moment"
  | "auth.wait.seconds"
  | "auth.wait.minute"
  | "auth.wait.minutes"
  | "auth.err.rateLimited";
type T = (key: WaitKey, vars?: Record<string, string>) => string;

export function waitText(seconds: number | null, t: T): string {
  if (seconds === null) return t("auth.wait.moment");
  if (seconds < 60) return t("auth.wait.seconds", { count: String(Math.max(5, Math.round(seconds / 5) * 5)) });
  const minutes = Math.max(1, Math.round(seconds / 60));
  return minutes === 1 ? t("auth.wait.minute") : t("auth.wait.minutes", { count: String(minutes) });
}

/** The one generic rate-limit message for login/forgot/TOTP screens. */
export function rateLimitMessage(headers: { get(name: string): string | null }, t: T): string {
  return t("auth.err.rateLimited", { wait: waitText(retryAfterSeconds(headers), t) });
}
