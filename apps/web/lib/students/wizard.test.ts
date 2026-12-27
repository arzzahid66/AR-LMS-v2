import { describe, expect, it } from "vitest";
import { getT } from "@/lib/i18n";
import { studentSchema } from "@/lib/students/schemas";
import { initialWizardValues, wizardBackStep, wizardFirstInvalidStep, wizardNextStep, wizardStepErrors, type WizardValues } from "@/lib/students/wizard";

const t = getT();
const valid = (familyId = ""): WizardValues => ({
  ...initialWizardValues(familyId),
  first_name: "Ayesha", last_name: "Khan", gender: "female", dob: "2015-04-02",
  g1_name: "Imran Khan", g1_phone: "0300 1234567",
});

describe("wizard step validation", () => {
  it("step 1 needs a first name and a real date, and ignores later steps", () => {
    const bare = { ...initialWizardValues(""), dob: "2015-02-31" };
    expect(Object.keys(wizardStepErrors(t, bare, 0)).sort()).toEqual(["dob", "first_name"]);
    expect(wizardStepErrors(t, valid(), 0)).toEqual({});
    // A missing guardian is step 2's problem, not step 1's.
    expect(wizardStepErrors(t, { ...valid(), g1_name: "" }, 0)).toEqual({});
  });

  it("step 2 needs a guardian for a new family, not for a sibling", () => {
    const noGuardian = { ...valid(), g1_name: "" };
    expect(wizardStepErrors(t, noGuardian, 1).g1_name).toBe(t("acd.err.guardianNeeded"));
    expect(wizardStepErrors(t, { ...noGuardian, family_id: "fam" }, 1)).toEqual({});
    // Sibling mode: the one extra guardian is optional, but checked when typed.
    expect(wizardStepErrors(t, { ...valid("fam"), g1_name: "", g1_phone: "abc" }, 1).g1_phone).toBe(t("acd.err.phone"));
  });

  it("step 2 checks phone and CNIC of both guardians", () => {
    const bad = { ...valid(), g1_cnic: "123", g2_name: "Fatima", g2_phone: "abc" };
    expect(Object.keys(wizardStepErrors(t, bad, 1)).sort()).toEqual(["g1_cnic", "g2_phone"]);
    expect(wizardStepErrors(t, { ...valid(), g2_name: "Fatima", g2_cnic: "35202-1234567-1" }, 1)).toEqual({});
  });

  it("step 3 is all optional, but roll and admission numbers are checked", () => {
    expect(wizardStepErrors(t, valid(), 2)).toEqual({});
    expect(wizardStepErrors(t, { ...valid(), section_id: "s", roll_no: "12", admission_no: "A-1" }, 2)).toEqual({});
    expect(Object.keys(wizardStepErrors(t, { ...valid(), roll_no: "0", admission_no: "x".repeat(41) }, 2)).sort()).toEqual(["admission_no", "roll_no"]);
  });

  it("review step has no fields to validate", () => {
    expect(wizardStepErrors(t, initialWizardValues(""), 3)).toEqual({});
  });

  it("passing every step means the full schema passes (no weaker validation)", () => {
    for (const values of [valid(), valid("fam"), { ...valid("fam"), g1_name: "" }]) {
      expect(wizardFirstInvalidStep(t, values)).toBeNull();
      expect(studentSchema(t).safeParse(values).success).toBe(true);
    }
    expect(wizardFirstInvalidStep(t, initialWizardValues(""))).toBe(0);
    expect(wizardFirstInvalidStep(t, { ...valid(), g1_name: "" })).toBe(1);
    expect(wizardFirstInvalidStep(t, { ...valid(), roll_no: "10000" })).toBe(2);
  });
});

describe("wizard state", () => {
  it("starts like the long form: father/mother relations, empty second guardian for a sibling", () => {
    expect(initialWizardValues("")).toMatchObject({ family_id: "", g1_relation: "father", g2_relation: "mother", first_name: "" });
    expect(initialWizardValues("fam")).toMatchObject({ family_id: "fam", g1_relation: "father", g2_relation: "", g2_name: "" });
  });

  it("next/back stay inside the four steps", () => {
    expect([0, 1, 2, 3].map(wizardNextStep)).toEqual([1, 2, 3, 3]);
    expect([0, 1, 2, 3].map(wizardBackStep)).toEqual([0, 0, 1, 2]);
  });
});
