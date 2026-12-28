// Namaz tracker: the pure rules (no Next.js imports) — prayers/statuses, the
// edit window, period/date navigation, gentle summary wording and who sees
// which screen. The API checks everything again; these only shape the screens.
// Copy rule for this module: encouraging and plain, never shaming, ranking or
// comparing children, and no religious rulings.
import type { components } from "@fss/api-client";
import { isDiaryDate, schoolToday, shiftDate } from "@/lib/diary/rules";
import type { MessageKey } from "@/messages/en";

type S = components["schemas"];
export type NamazDay = S["NamazDayOut"];
export type NamazLog = S["NamazLogOut"];
export type NamazSummary = S["NamazSummaryOut"];
export type NamazSettings = S["NamazSettingsOut"];
export type NamazClassSummary = S["NamazClassSummaryOut"];
export type NamazSectionSummary = S["NamazSectionSummary"];
export type Prayer = S["NamazEntryOut"]["prayer"];
export type PrayerStatus = S["NamazEntryOut"]["status"];
export type NamazPeriod = NamazLog["period"];

export { isDiaryDate as isNamazDate, schoolToday, shiftDate };

export const PRAYERS: readonly Prayer[] = ["fajr", "zuhr", "asr", "maghrib", "isha"];
export const STATUSES: readonly PrayerStatus[] = ["prayed", "missed", "qaza"];

export const PRAYER_KEYS: Record<Prayer, MessageKey> = {
  fajr: "namaz.prayer.fajr",
  zuhr: "namaz.prayer.zuhr",
  asr: "namaz.prayer.asr",
  maghrib: "namaz.prayer.maghrib",
  isha: "namaz.prayer.isha",
};

export const STATUS_KEYS: Record<PrayerStatus, MessageKey> = {
  prayed: "namaz.status.prayed",
  missed: "namaz.status.missed",
  qaza: "namaz.status.qaza",
};

export const isPrayer = (value: string): value is Prayer => (PRAYERS as readonly string[]).includes(value);
export const isStatus = (value: string): value is PrayerStatus => (STATUSES as readonly string[]).includes(value);

/** Parents may add/change entries for today and the past 7 days (API 422s beyond). */
export const EDIT_WINDOW_DAYS = 7;

const dayNumber = (date: string) => Math.round(Date.parse(`${date}T00:00:00Z`) / 86_400_000);

/** Whole days from `from` to `to` (positive when `to` is later). */
export const daysBetween = (from: string, to: string) => dayNumber(to) - dayNumber(from);

/** Editable = today or within the past 7 days, never the future. */
export function isEditableDay(date: string, today: string): boolean {
  const age = daysBetween(date, today);
  return age >= 0 && age <= EDIT_WINDOW_DAYS;
}

export const isFutureDay = (date: string, today: string) => daysBetween(today, date) > 0;

/** The `?period=` value, defaulting to the week view. */
export const parsePeriod = (value: string | undefined): NamazPeriod => (value === "month" ? "month" : "week");

/** The `?date=` value: a real date, never in the future; anything else is today. */
export function parseSelectedDate(value: string | undefined, today: string): string {
  return value && isDiaryDate(value) && !isFutureDay(value, today) ? value : today;
}

/** Anchor for the previous/next week or month, from the selected day. */
export function shiftPeriod(date: string, period: NamazPeriod, step: 1 | -1): string {
  if (period === "week") return shiftDate(date, step * 7);
  const d = new Date(`${date}T00:00:00Z`);
  d.setUTCDate(1);
  d.setUTCMonth(d.getUTCMonth() + step);
  return d.toISOString().slice(0, 10);
}

/** Status recorded for one prayer on one day, or null when nothing is marked. */
export function statusOf(day: NamazDay | undefined, prayer: Prayer): PrayerStatus | null {
  return day?.entries.find((entry) => entry.prayer === prayer)?.status ?? null;
}

/** Prayers marked prayed or qaza that day (the gentle grid dots; missed is never counted up). */
export const doneCount = (day: NamazDay | undefined): number =>
  day?.entries.filter((entry) => entry.status === "prayed" || entry.status === "qaza").length ?? 0;

/** Encouraging line under the streak, whatever the number is. */
export function streakKey(streak: number): MessageKey {
  if (streak >= 2) return "namaz.summary.streakKeep";
  if (streak === 1) return "namaz.summary.streakStart";
  return "namaz.summary.streakFresh";
}

/** Monday-first weekday of a date: 0 = Monday … 6 = Sunday (matches the API week). */
export function mondayIndex(date: string): number {
  return (new Date(`${date}T00:00:00Z`).getUTCDay() + 6) % 7;
}

export const WEEKDAY_KEYS: readonly MessageKey[] = [
  "namaz.day.mon",
  "namaz.day.tue",
  "namaz.day.wed",
  "namaz.day.thu",
  "namaz.day.fri",
  "namaz.day.sat",
  "namaz.day.sun",
];

export const WEEKDAY_SHORT_KEYS: readonly MessageKey[] = [
  "namaz.day.short.mon",
  "namaz.day.short.tue",
  "namaz.day.short.wed",
  "namaz.day.short.thu",
  "namaz.day.short.fri",
  "namaz.day.short.sat",
  "namaz.day.short.sun",
];

// Permissions: teachers hold namaz.view (own-section aggregate), the office
// holds namaz.manage (the teacher-summary switch). Parents use guardian links.
export const canViewNamaz = (permissions: readonly string[]) => permissions.includes("namaz.view");
export const canManageNamaz = (permissions: readonly string[]) => permissions.includes("namaz.manage");

/** Where "Namaz tracker" leads in the admin area; null = no menu entry (e.g. accountant). */
export function namazHref(permissions: readonly string[]): string | null {
  return canViewNamaz(permissions) || canManageNamaz(permissions) ? "/admin/namaz" : null;
}

/** A refusal from the API -> the plain message to show. */
export function namazErrorKey(status: number): MessageKey {
  if (status === 429) return "namaz.err.tooMany";
  if (status === 422) return "namaz.err.window";
  if (status === 404) return "namaz.err.gone";
  if (status === 403) return "namaz.err.noAccess";
  return "namaz.err.generic";
}
