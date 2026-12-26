// Step logic for the 4-step student registration wizard (M2, flag `registration_wizard`).
// Pure: the component holds the values, this file only splits validation per step.
// Validation reuses studentSchema unchanged — a step is checked by parsing the full schema
// with the other steps' fields replaced by known-valid samples, then keeping only this
// step's errors. Save still runs the full schema, so nothing is weaker than the long form.
import { fieldErrors } from "@/lib/auth/schemas";
import type { Translate } from "@/lib/i18n";
import { studentSchema } from "@/lib/students/schemas";

export type WizardValues = Record<string, string>;

export const WIZARD_STEP_COUNT = 4;

/** Fields each step owns. Step 4 (review) owns none; `family_id` is fixed by the page. */
export const WIZARD_STEP_FIELDS: readonly (readonly string[])[] = [
  ["first_name", "last_name", "gender", "dob"],
  ["family_address", "g1_name", "g1_relation", "g1_phone", "g1_cnic", "g2_name", "g2_relation", "g2_phone", "g2_cnic"],
  ["section_id", "roll_no", "admission_no"],
  [],
];

export const WIZARD_FIELDS: readonly string[] = [
  "first_name", "last_name", "gender", "dob", "admission_no", "section_id", "roll_no", "family_id", "family_address",
  "g1_name", "g1_relation", "g1_phone", "g1_cnic", "g2_name", "g2_relation", "g2_phone", "g2_cnic",
];

/** Starting values, matching the long form's defaults (relation selects start on father/mother). */
export function initialWizardValues(familyId: string): WizardValues {
  const values: WizardValues = Object.fromEntries(WIZARD_FIELDS.map((f) => [f, ""]));
  values.family_id = familyId;
  values.g1_relation = "father";
  // A sibling form has no second guardian; leave its fields empty like the long form does.
  values.g2_relation = familyId ? "" : "mother";
  return values;
}

// Known-valid stand-ins for the fields a step does not own, so cross-field rules
// (a new family needs a guardian) judge only the step being checked.
const SAMPLE: WizardValues = {
  first_name: "A", last_name: "", gender: "", dob: "", admission_no: "", section_id: "", roll_no: "",
  family_address: "", g1_name: "G", g1_relation: "father", g1_phone: "", g1_cnic: "",
  g2_name: "", g2_relation: "mother", g2_phone: "", g2_cnic: "",
};

/** Errors for one step only, using the full studentSchema rules. Empty object = step is valid. */
export function wizardStepErrors(t: Translate, values: WizardValues, step: number): Record<string, string> {
  const fields = WIZARD_STEP_FIELDS[step] ?? [];
  if (fields.length === 0) return {};
  const probe: WizardValues = { ...SAMPLE, family_id: values.family_id ?? "" };
  for (const f of fields) probe[f] = values[f] ?? "";
  const result = studentSchema(t).safeParse(probe);
  if (result.success) return {};
  const all = fieldErrors(result.error);
  return Object.fromEntries(fields.filter((f) => all[f]).map((f) => [f, all[f]]));
}

/** First step (0-2) whose fields fail the full rules, or null when everything is valid. */
export function wizardFirstInvalidStep(t: Translate, values: WizardValues): number | null {
  for (let step = 0; step < WIZARD_STEP_COUNT - 1; step++) {
    if (Object.keys(wizardStepErrors(t, values, step)).length > 0) return step;
  }
  return null;
}

export const wizardNextStep = (step: number) => Math.min(step + 1, WIZARD_STEP_COUNT - 1);
export const wizardBackStep = (step: number) => Math.max(step - 1, 0);
