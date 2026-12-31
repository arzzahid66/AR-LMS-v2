// Friendly text for the API's plain-English refusals (403 / 409 / 422 / 400). Unknown messages
// fall back through detailOrPlain (lib/i18n.ts): API wording in English mode only.
import type { MessageKey } from "@/messages/en";

const KNOWN: Record<string, MessageKey> = {
  "cannot grant permissions you do not have": "sch.err.escalation",
  "cannot grant access you do not have": "sch.err.escalation",
  "cannot revoke access you do not have": "sch.err.escalation",
  "cannot change a user with more access than you": "sch.err.escalation",
  "you cannot change your own access": "sch.err.self",
  "cannot disable the last active admin": "sch.err.lastAdmin",
  "cannot remove the last admin": "sch.err.lastAdmin",
  "system roles cannot be renamed": "sch.err.systemRole",
  "system roles cannot be deleted": "sch.err.systemRole",
  "the admin role always has every permission": "sch.err.systemRole",
  "role is assigned to users": "sch.err.roleInUse",
  "someone else changed this role's permissions; reload the page": "sch.err.roleChanged",
  "a role with this key already exists": "sch.err.roleExists",
  "username already taken": "sch.err.usernameTaken",
  "user already has this role here": "sch.err.hasRole",
  "a session with this name already exists": "sch.err.sessionExists",
  "ends_on must be after starts_on": "sch.err.dateOrder",
  "the main branch cannot be deactivated": "sch.err.mainBranch",
  "only an all-branches manager can (de)activate a branch": "sch.err.branchWide",
  // Uploads (logo + background photo share this table): the API sniffs the
  // real type/dimensions, so these refusals only exist server-side.
  "the file is empty": "brand.errEmpty",
  "the logo is too large: 512 kb at most": "brand.logoErrSize",
  "use a png, jpg, webp or svg logo": "brand.logoErrType",
  "that image could not be read: try another file": "brand.logoErrUnreadable",
  "that svg could not be read: try another file": "brand.logoErrUnreadable",
  "that svg is not allowed: remove scripts and external references": "brand.logoErrSvg",
  "the logo is too small: at least 16x16 px": "brand.logoErrTooSmall",
  "the logo is too big: at most 4096 px per side": "brand.logoErrTooBig",
  "the logo is too large after resizing: use a simpler image": "brand.logoErrComplex",
  "the photo is too large: 8 mb at most": "brand.bgErrSize",
  "use a jpg, png or webp photo": "brand.bgErrType",
  "that photo could not be read: try another file": "brand.bgErrUnreadable",
  "the photo is too small: at least 640x360 px": "brand.bgErrTooSmall",
  "the photo is too big: try a smaller hd photo": "brand.bgErrTooBig",
  "the photo is too large after compression: use a simpler photo": "brand.bgErrComplex",
  "the upload was cut off": "upload.errCutOff",
  "the upload took too long": "upload.errTooLong",
};

export function schoolErrorKey(detail: string): MessageKey | null {
  return KNOWN[detail.trim().toLowerCase()] ?? null;
}
