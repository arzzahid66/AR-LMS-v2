// The school code a parent/staff member types on the bare link (no school chosen
// yet): the school's permanent code (FSS01, FSS02, ...; the slug also works),
// the same value ?school=<code> carries. Pure, so the entry form and its tests
// share one definition of a valid code.

const CODE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/;

/**
 * Clean what the person typed into a school code, or null when it cannot be one.
 * Forgiving about how people actually type it: capitals, spaces or underscores
 * instead of hyphens, and a whole pasted school link (its ?school= is read out).
 */
export function normalizeSchoolCode(raw: string): string | null {
  let value = raw.trim();
  const fromLink = /[?&]school=([^&#\s]+)/i.exec(value);
  if (fromLink) {
    try {
      value = decodeURIComponent(fromLink[1]);
    } catch {
      value = fromLink[1];
    }
  }
  // "FSS 01" / "FSS-01" / "fss_01" are how people copy the printed code: the
  // separator is not part of it, so it opens the same school as FSS01.
  const fss = /^fss[\s_-]*(\d+)$/i.exec(value);
  if (fss) return `fss${fss[1]}`;
  const code = value
    .toLowerCase()
    .replace(/[\s_]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return CODE.test(code) ? code : null;
}

/** Where a valid code goes: a full page load, so proxy.ts saves the school cookie. */
export function schoolCodeHref(code: string): string {
  return `/login?school=${encodeURIComponent(code)}`;
}
