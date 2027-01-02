// Photo rules (student + staff), shared by the picker (client), the server actions and
// the tests. The API re-checks everything: raw JPG/PNG/WebP, 5 MB at most,
// stored compressed in R2; without R2 set up it answers 503 (no DB fallback).
import type { MessageKey } from "@/messages/en";

export const PHOTO_MAX_BYTES = 5 * 1024 * 1024;
export const PHOTO_TYPES = ["image/jpeg", "image/png", "image/webp"] as const;

/** Same-origin proxy route that streams the authorised photo bytes (no-store). */
export const studentPhotoUrl = (studentId: string) => `/admin/students/${studentId}/photo`;
/** Staff bytes proxy (top-level so teacher my-profile can load it too). */
export const staffPhotoUrl = (staffId: string) => `/staff-photo/${staffId}`;

/** Plain-words refusal for a picked file, or null when it looks fine. */
export function photoFileError(file: { size: number; type: string } | null | undefined): MessageKey | null {
  if (!file || file.size === 0) return file ? "acd.photo.errEmpty" : "acd.photo.errPick";
  if (file.size > PHOTO_MAX_BYTES) return "acd.photo.errSize";
  if (!(PHOTO_TYPES as readonly string[]).includes(file.type)) return "acd.photo.errType";
  return null;
}

/**
 * Plain-words key for an API refusal. 503 is "photo storage is not set up
 * yet" (R2 env absent) — nothing was saved, so say so; it must never read
 * as the generic "may have saved" write problem. 502/other 5xx: try again.
 */
export function photoErrorKey(status: number, detail: string): MessageKey {
  const d = detail.trim().toLowerCase();
  if (status === 503 || d === "photo storage is not set up yet") return "acd.photo.errNotSetUp";
  if (status >= 500 || status === 0) return "acd.photo.errUnavailable";
  if (status === 403) return "sch.err.forbidden";
  if (status === 404) return "sch.err.notFound";
  if (d === "the file is empty") return "acd.photo.errEmpty";
  if (d === "the photo is too large: 5 mb at most") return "acd.photo.errSize";
  if (d === "use a jpg, png or webp photo") return "acd.photo.errType";
  if (d === "that photo could not be read: try another file") return "acd.photo.errUnreadable";
  if (d.startsWith("the photo is too small:")) return "acd.photo.errTooSmall";
  if (d === "the photo is too big: try a smaller photo") return "acd.photo.errTooBig";
  if (d === "the photo is too large after compression: use a simpler photo") return "acd.photo.errComplex";
  if (d === "the upload was cut off" || d === "the upload took too long") return "acd.photo.errUnavailable";
  return "sch.err.rejectedPlain";
}

export const studentPhotoErrorKey = photoErrorKey;
