import type { components } from "@fss/api-client";
import type { MessageKey } from "@/messages/en";

// Pure online-fees rules (no Next.js imports): types, labels and refusal
// wording. The API re-checks everything (flag, permissions, branch scope,
// duplicate reference, balance).

export type OnlineAccount = components["schemas"]["AccountOut"];
export type OnlineSubmission = components["schemas"]["SubmissionOut"];
export type OnlineMethod = OnlineAccount["method"];
export type OnlineStatus = OnlineSubmission["status"];

export const ONLINE_METHODS: OnlineMethod[] = ["jazzcash", "easypaisa", "bank"];
export const ONLINE_STATUSES: OnlineStatus[] = ["pending", "verified", "rejected", "reversed"];

export const methodKey = (method: OnlineMethod): MessageKey => `of.method.${method}` as MessageKey;
export const statusKey = (status: OnlineStatus): MessageKey => `of.status.${status}` as MessageKey;

export const statusTone = (status: OnlineStatus): "good" | "warn" | "muted" =>
  status === "verified" ? "good" : status === "pending" ? "warn" : "muted";

/** Plain words for an API refusal, by status + the API's own detail. */
export function onlineErrorKey(status: number, detail: string): MessageKey {
  if (status === 403) return "of.err.noAccess";
  if (detail.includes("already submitted")) return "of.err.duplicate";
  if (detail.includes("more than")) return "of.err.overpay";
  if (detail.includes("upload was cut off")) return "upload.errCutOff";
  if (detail.includes("upload took too long")) return "upload.errTooLong";
  if (detail.includes("proof file is too large")) return "of.err.proofTooLarge";
  if (detail.includes("attach the payment proof")) return "of.err.proofPick";
  if (detail.includes("PDF is not allowed")) return "of.err.proofPdfNotAllowed";
  if (detail.includes("image is too small or too large")) return "of.err.proofImageSize";
  if (detail.includes("could not be read")) return "of.err.proofUnreadable";
  if (detail.includes("proof") || detail.includes("image") || detail.includes("PDF")) return "of.err.proof";
  if (detail.includes("not available right now")) return "of.err.methodOff";
  if (detail.includes("still checking")) return "of.err.tooMany";
  if (detail.includes("bank name")) return "of.err.account";
  if (detail.includes("date you actually paid")) return "of.err.paidDate";
  if (status === 429 || detail.includes("too many submissions")) return "of.err.submissionsWait";
  return "of.err.generic";
}

export const MAX_PROOF_BYTES = 2 * 1024 * 1024;
export const PROOF_ACCEPT = "image/png,image/jpeg,image/webp,application/pdf";

/** Client-side proof check before reading the file; the API sniffs magic bytes. */
export function proofFileProblem(file: { size: number; type: string }): "size" | "type" | null {
  if (file.size > MAX_PROOF_BYTES) return "size";
  if (!PROOF_ACCEPT.split(",").includes(file.type)) return "type";
  return null;
}
