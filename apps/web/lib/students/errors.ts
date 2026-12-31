// Friendly text for the students module's plain-English refusals (409 / 422). Unknown messages fall back
// to the school settings list, then to detailOrPlain (API wording in English mode only).
import type { MessageKey } from "@/messages/en";

const KNOWN: Record<string, MessageKey> = {
  "class is in use": "acd.err.inUse",
  "class still has sections": "acd.err.inUse",
  "section is in use": "acd.err.inUse",
  "subject is in use": "acd.err.inUse",
  "a class with this name already exists in this branch": "acd.err.exists",
  "a section with this name already exists in this class": "acd.err.exists",
  "a subject with this name already exists": "acd.err.exists",
  "a subject with this code already exists": "acd.err.exists",
  "admission number already exists": "acd.err.admissionNo",
  "employee number already exists": "acd.err.staffNo",
  "roll number is already taken in this section": "acd.err.full",
  "section is full": "acd.err.full",
  "no current academic session is set": "acd.err.noSession",
  "only active students can be enrolled": "acd.err.inactive",
  "class teacher must be active staff of the class's branch": "acd.err.teacher",
  "this login is already linked to another staff member": "acd.err.exists",
  "teacher must belong to the section's branch": "acd.err.teachBranch",
  "teacher must be active staff": "acd.err.teachActive",
  "subject is not taught in this class": "acd.err.teachSubject",
  "this subject already has a teacher in this section": "acd.err.teachDuplicate",
  "section has subject teachers assigned": "acd.err.teachInUse",
  "subject has teachers assigned": "acd.err.teachInUse",
  "someone else changed this class's subjects; reload the page": "acd.err.classSubjectsChanged",
};

export function studentsErrorKey(detail: string): MessageKey | null {
  const d = detail.trim().toLowerCase();
  // "<name> already teaches this subject in this section" — the name is the API's to
  // give (view-gated there); the friendly text stays generic either way.
  if (d.endsWith("already teaches this subject in this section")) return "acd.err.teachDuplicate";
  if (d.startsWith("teachers are assigned to ")) return "acd.err.teachInUse";
  // "<field> looks masked; enter the full value" — the field name is the API's.
  if (d.includes("looks masked")) return "acd.err.maskedValue";
  if (d === "relation cannot be empty") return "acd.err.relation";
  return KNOWN[d] ?? null;
}
