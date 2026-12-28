// ID cards + QR gate: the pure rules (no Next.js imports) — form shapes and
// their translation into API bodies, scan-result wording, and which actions a
// permission set may see. The card token/manual code are shown once by the
// API (hash only stored), so the print sheet is built from the issue answer
// and a reprint is always a regenerate.
import { z } from "zod";
import type { components } from "@fss/api-client";
import type { Translate } from "@/lib/i18n";
import type { MessageKey } from "@/messages/en";

type S = components["schemas"];
export type IdCard = S["CardOut"];
export type IssuedCard = S["IssuedCard"];
export type ScanOut = S["ScanOut"];
export type ScanLogItem = S["ScanLogItem"];
export type PersonType = "student" | "staff";
export type Direction = "entry" | "exit";
export type ScanResult = ScanOut["result"];

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export const uuidParam = (value: string | undefined): string | undefined =>
  value && UUID_RE.test(value) ? value : undefined;

const dateField = (t: Translate) =>
  z
    .string()
    .refine(
      (v) => v === "" || (/^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(`${v}T00:00:00Z`))),
      t("id.err.date"),
    );

/** Issue one card for the picked person. */
export function issueSchema(t: Translate) {
  return z.object({
    person_type: z.enum(["student", "staff"], { message: t("id.err.personType") }),
    person_id: z.string().refine((v) => UUID_RE.test(v), t("id.err.person")),
    expires_on: dateField(t),
  });
}
export type IssueForm = z.infer<ReturnType<typeof issueSchema>>;
export function issueBody(v: IssueForm): S["IssueIn"] {
  return { person_type: v.person_type, person_id: v.person_id, expires_on: v.expires_on || null };
}

export const BULK_TARGETS = ["section", "class", "staff"] as const;
export type BulkTarget = (typeof BULK_TARGETS)[number];

/** Bulk issue: one section, one class (students), or one branch's staff. */
export function bulkSchema(t: Translate) {
  return z
    .object({
      target: z.enum(BULK_TARGETS, { message: t("id.err.bulkTarget") }),
      section_id: z.string().refine((v) => v === "" || UUID_RE.test(v), t("id.err.bulkTarget")),
      class_id: z.string().refine((v) => v === "" || UUID_RE.test(v), t("id.err.bulkTarget")),
      branch_id: z.string().refine((v) => v === "" || UUID_RE.test(v), t("id.err.bulkTarget")),
      expires_on: dateField(t),
    })
    .superRefine((v, ctx) => {
      const picked =
        v.target === "section" ? v.section_id : v.target === "class" ? v.class_id : v.branch_id;
      if (!picked) ctx.addIssue({ code: "custom", path: [`${v.target}_id`], message: t("id.err.bulkTarget") });
    });
}
export type BulkForm = z.infer<ReturnType<typeof bulkSchema>>;
export function bulkBody(v: BulkForm): S["BulkIn"] {
  return {
    person_type: v.target === "staff" ? "staff" : "student",
    section_id: v.target === "section" ? v.section_id : null,
    class_id: v.target === "class" ? v.class_id : null,
    branch_id: v.target === "staff" ? v.branch_id : null,
    expires_on: v.expires_on || null,
  };
}

/** Regenerate one card (new token + code; the old printed card dies). */
export function regenerateSchema(t: Translate) {
  return z.object({
    card_id: z.string().refine((v) => UUID_RE.test(v), t("id.err.gone")),
    expires_on: dateField(t),
  });
}
export type RegenerateForm = z.infer<ReturnType<typeof regenerateSchema>>;

/** Revoke one card (idempotent on the API). */
export function revokeSchema(t: Translate) {
  return z.object({ card_id: z.string().refine((v) => UUID_RE.test(v), t("id.err.gone")) });
}
export type RevokeForm = z.infer<ReturnType<typeof revokeSchema>>;

/** A gate code as typed: dashes/spaces optional, case does not matter. */
export function normalizeManualCode(value: string): string {
  return value.toUpperCase().replace(/[^A-Z0-9]/g, "");
}

/** The manual-code scan form (camera scans send the token instead). */
export function manualScanSchema(t: Translate) {
  return z.object({
    branch_id: z.string().refine((v) => UUID_RE.test(v), t("id.err.branch")),
    direction: z.enum(["entry", "exit"], { message: t("id.err.invalid") }),
    manual_code: z
      .string()
      .refine((v) => normalizeManualCode(v).length >= 6, t("id.err.code")),
  });
}
export type ManualScanForm = z.infer<ReturnType<typeof manualScanSchema>>;

/** Results that let the person through (or harmlessly repeat a scan). */
export const scanAccepted = (result: ScanResult): boolean =>
  result === "marked_present" || result === "already_present" || result === "exit_recorded" || result === "duplicate";

/** Big plain-words headline for one scan result. */
export function scanHeadlineKey(result: ScanResult): MessageKey {
  switch (result) {
    case "marked_present":
      return "id.scanOk.marked_present";
    case "already_present":
      return "id.scanOk.already_present";
    case "exit_recorded":
      return "id.scanOk.exit_recorded";
    case "duplicate":
      return "id.scanOk.duplicate";
    case "revoked":
      return "id.scanBad.revoked";
    case "expired":
      return "id.scanBad.expired";
    case "branch_mismatch":
      return "id.scanBad.branch_mismatch";
    case "inactive_person":
      return "id.scanBad.inactive_person";
    case "no_enrollment":
      return "id.scanBad.no_enrollment";
  }
}

export const scanResultKey = (result: ScanResult): MessageKey => `id.result.${result}` as MessageKey;

/** The API's refusal in plain words. */
export function idcardsErrorKey(status: number, detail: string): MessageKey {
  if (status === 429) return "id.err.scanRateLimited";
  if (status === 409 && detail.includes("active card already exists")) return "id.err.exists";
  if (status === 409 && detail.includes("another active card")) return "id.err.exists";
  if (status === 422 && detail.includes("not active")) return "id.err.inactive";
  if (status === 422 && detail.includes("split the batch")) return "id.err.bulkTooMany";
  if (status === 422 && detail.includes("invalid card")) return "id.scanInvalid";
  if (status === 403) return "id.err.off";
  if (status === 404) return "id.err.gone";
  return "id.err.invalid";
}

export const canViewCards = (permissions: readonly string[]) => permissions.includes("idcards.view");
export const canManageCards = (permissions: readonly string[]) => permissions.includes("idcards.manage");
export const canScanCards = (permissions: readonly string[]) => permissions.includes("idcards.scan");

/** Where the ID cards menu entry leads in the office area: the office list
 *  with view/manage, else the gate screen for a scan-only login. */
export function idcardsHref(permissions: readonly string[]): string | null {
  if (canViewCards(permissions) || canManageCards(permissions)) return "/admin/idcards";
  return canScanCards(permissions) ? "/admin/idcards/scan" : null;
}

/** A card's class line: "Class 5 · A" for students, the staff label otherwise. */
export function cardClassLine(card: Pick<IdCard, "person_type" | "class_name" | "section_name">, t: Translate): string {
  if (card.person_type === "staff") return t("id.staffRole");
  if (!card.class_name) return t("id.noClass");
  return card.section_name
    ? t("id.classSection", { className: card.class_name, sectionName: card.section_name })
    : card.class_name;
}

export const personNoKey = (personType: PersonType): MessageKey =>
  personType === "student" ? "id.admissionNo" : "id.employeeNo";
