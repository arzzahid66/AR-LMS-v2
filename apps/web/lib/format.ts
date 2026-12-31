import type { Locale } from "./i18n";

// Shared display formatters (money is in lib/money.ts). Fixed time zone so server and browser render
// the same text (no hydration mismatch). Planned: the school's own `tenants.timezone`.
//
// Dates speak the reader's language: every caller passes the request locale
// (the user's chosen language, else the school's default_locale — resolved
// once by getServerLocale()/useLocale(), the same source as useT()). The
// locale is a required argument so a new screen cannot silently show
// "31 Dec 2026" inside an Urdu/Roman page; lib/format.test.ts guards it.
// Digits stay Latin in every language (the messages/ur.ts rule: amounts,
// dates and challan numbers read the same in both languages), and the
// date-time clock stays 24-hour like English — only the month/weekday
// words change. A bare wall-clock time (timetable/exam paper) keeps its
// 12-hour shape, but the AM/PM marker speaks the reader's language too.

const count = new Intl.NumberFormat("en-PK");
export const formatCount = (n: number) => count.format(n);

// English: exactly the shapes shown before locales existed — do not change.
const enDateTime = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeStyle: "short", timeZone: "Asia/Karachi" });
const enDate = new Intl.DateTimeFormat("en-GB", { dateStyle: "medium", timeZone: "Asia/Karachi" });
const enLongDate = new Intl.DateTimeFormat("en-GB", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Karachi" });
const enMonth = new Intl.DateTimeFormat("en-GB", { month: "long", year: "numeric", timeZone: "Asia/Karachi" });

// Urdu: Nastaleeq month/weekday names from the platform, Latin digits pinned
// (nu-latn) so no browser swaps in Arabic-Indic digits.
const urDateTime = new Intl.DateTimeFormat("ur-PK-u-nu-latn", { dateStyle: "medium", timeStyle: "short", hourCycle: "h23", timeZone: "Asia/Karachi" });
const urDate = new Intl.DateTimeFormat("ur-PK-u-nu-latn", { dateStyle: "medium", timeZone: "Asia/Karachi" });
const urLongDate = new Intl.DateTimeFormat("ur-PK-u-nu-latn", { weekday: "long", day: "numeric", month: "long", year: "numeric", timeZone: "Asia/Karachi" });
const urMonth = new Intl.DateTimeFormat("ur-PK-u-nu-latn", { month: "long", year: "numeric", timeZone: "Asia/Karachi" });

// Roman: Intl has no Roman-Urdu month names (ur-Latn falls back to Urdu
// script), so the words are spelled out. Month names are the plain ones
// Roman-Urdu readers already use; weekday spellings match messages/roman.ts
// (tt.day.* / chat.day.*).
const ROMAN_MONTHS = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];
const ROMAN_MONTHS_SHORT = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"];
const ROMAN_WEEKDAYS = ["Itwar", "Peer", "Mangal", "Budh", "Jumeraat", "Jumma", "Hafta"]; // Sunday first

/** Karachi wall-clock parts of an instant, for the Roman shapes. */
const karachiParts = new Intl.DateTimeFormat("en-GB", {
  timeZone: "Asia/Karachi", weekday: "short", day: "numeric", month: "numeric", year: "numeric",
  hour: "2-digit", minute: "2-digit", hourCycle: "h23",
});
function romanParts(instant: Date) {
  const parts = Object.fromEntries(karachiParts.formatToParts(instant).map((p) => [p.type, p.value]));
  const weekday = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(parts.weekday!);
  return { day: Number(parts.day), month: Number(parts.month), year: Number(parts.year), hour: parts.hour!, minute: parts.minute!, weekday };
}

const dateInstant = (isoDate: string) => new Date(`${isoDate}T00:00:00+05:00`);

/** "2026-12-31T10:30:00+05:00" -> "31 Dec 2026, 10:30" / "31 دسمبر، 2026، 10:30" */
export function formatDateTime(iso: string, locale: Locale): string {
  const instant = new Date(iso);
  if (locale === "ur") return urDateTime.format(instant);
  if (locale === "roman") {
    const p = romanParts(instant);
    return `${p.day} ${ROMAN_MONTHS_SHORT[p.month - 1]} ${p.year}, ${p.hour}:${p.minute}`;
  }
  return enDateTime.format(instant);
}

/** "2026-12-31" -> "31 Dec 2026" / "31 دسمبر، 2026" */
export function formatDate(isoDate: string, locale: Locale): string {
  if (locale === "ur") return urDate.format(dateInstant(isoDate));
  if (locale === "roman") {
    const p = romanParts(dateInstant(isoDate));
    return `${p.day} ${ROMAN_MONTHS_SHORT[p.month - 1]} ${p.year}`;
  }
  return enDate.format(dateInstant(isoDate));
}

/** "2026-12-31" -> "Thursday, 31 December 2026" / "Jumeraat, 31 December 2026" */
export function formatLongDate(isoDate: string, locale: Locale): string {
  if (locale === "ur") return urLongDate.format(dateInstant(isoDate));
  if (locale === "roman") {
    const p = romanParts(dateInstant(isoDate));
    return `${ROMAN_WEEKDAYS[p.weekday]}, ${p.day} ${ROMAN_MONTHS[p.month - 1]} ${p.year}`;
  }
  return enLongDate.format(dateInstant(isoDate));
}

/** "2026-12" -> "December 2026" / "دسمبر 2026" */
export function formatMonth(period: string, locale: Locale): string {
  const instant = new Date(`${period}-15T12:00:00+05:00`);
  if (locale === "ur") return urMonth.format(instant);
  if (locale === "roman") {
    const p = romanParts(instant);
    return `${ROMAN_MONTHS[p.month - 1]} ${p.year}`;
  }
  return enMonth.format(instant);
}

const TIME_RE = /^([01]\d|2[0-3]):([0-5]\d)(?::[0-5]\d)?$/;

// Urdu/Roman have no AM/PM letters; people name the part of the day.
// Boundaries follow plain school-day speech: subah to noon, dopahar
// through the afternoon, shaam in the evening, raat at night.
const DAYPARTS = {
  ur: ["رات", "صبح", "دوپہر", "شام", "رات"],
  roman: ["raat", "subah", "dopahar", "shaam", "raat"],
} as const;
const daypart = (hour: number) => (hour < 4 ? 0 : hour < 12 ? 1 : hour < 17 ? 2 : hour < 20 ? 3 : 4);

/** `08:05:00` (API wall clock) -> `8:05 AM` / `8:05 صبح` / `8:05 subah`; anything odd passes through. */
export function formatTime(value: string, locale: Locale): string {
  const match = TIME_RE.exec(value);
  if (!match) return value;
  const hour = Number(match[1]);
  const clock = `${hour % 12 === 0 ? 12 : hour % 12}:${match[2]}`;
  if (locale === "ur") return `${clock} ${DAYPARTS.ur[daypart(hour)]}`;
  if (locale === "roman") return `${clock} ${DAYPARTS.roman[daypart(hour)]}`;
  return `${clock} ${hour < 12 ? "AM" : "PM"}`;
}
