// Monogram fallback: a school with no uploaded logo still shows its initials
// in its own colours (header, login, print sheets, PWA icon). Same rule as the
// API's icon generator (app/core/logo.py initials).

/** First letters of the first two words ("Al-Noor School" -> "AN"). */
export function monogramInitials(name: string): string {
  const words = name.trim().split(/[\s-]+/).filter(Boolean);
  const letters = words
    .slice(0, 2)
    .map((word) => [...word].find((c) => /[\p{L}\p{N}]/u.test(c)) ?? "")
    .filter(Boolean)
    .map((c) => c.toUpperCase());
  return letters.join("") || "S";
}

export const LOGO_ACCEPT = "image/png,image/jpeg,image/webp,image/svg+xml";
export const LOGO_MAX_BYTES = 512 * 1024;

/** Client-side pre-check; the API re-checks by magic bytes and is the real gate. */
export function logoFileProblem(file: { size: number; type: string }): "size" | "type" | null {
  if (file.size > LOGO_MAX_BYTES) return "size";
  if (file.type && !LOGO_ACCEPT.split(",").includes(file.type)) return "type";
  return null;
}
