import type { components } from "@fss/api-client";
import type { MessageKey } from "@/messages/en";

// AI tutor pure rules: permissions, refusal wording, citation labels.
// Answers come only from the child's class school material on the
// school's server — no outside AI service, no answer keys.

export type TutorStatus = components["schemas"]["TutorStatusOut"];
export type TutorUsage = components["schemas"]["UsageOut"];
export type TutorCitation = components["schemas"]["CitationOut"];

export const canViewTutor = (permissions: readonly string[]) => permissions.includes("aitutor.view");
export const canManageTutor = (permissions: readonly string[]) => permissions.includes("aitutor.manage");

/** Plain words for an API refusal (status + detail from the server). */
export function tutorErrorKey(status: number, detail: string): MessageKey {
  if (status === 429) return "tutor.err.limit";
  if (status === 403 && detail.includes("switched off")) return "tutor.err.off";
  if (status === 403) return "tutor.err.noAccess";
  if (status === 404) return "tutor.err.notFound";
  if (status === 422) return "tutor.err.question";
  return "tutor.err.generic";
}

export const CITATION_KIND_KEYS: Record<string, MessageKey> = {
  lesson: "tutor.citation.lesson",
  syllabus: "tutor.citation.syllabus",
  questionbank: "tutor.citation.questionbank",
};

/** Citations handed back by the ask action as JSON; anything odd = none. */
export function parseCitations(raw: string | undefined): TutorCitation[] {
  if (!raw) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed.filter(
      (c): c is TutorCitation =>
        typeof c === "object" && c !== null &&
        typeof (c as TutorCitation).title === "string" &&
        typeof (c as TutorCitation).subject_name === "string" &&
        typeof (c as TutorCitation).kind === "string",
    );
  } catch {
    return [];
  }
}
