"use client";

import { useT } from "@/components/locale-provider";
import { useActionState, useEffect, useRef, useState, type FormEvent, type ReactNode } from "react";
import { AuthInput, FormAlert } from "@/components/auth/form-bits";
import { GuardianFields, Select, type Option } from "@/components/students/forms";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { initialAuthState, type AuthFormState } from "@/lib/auth/form-state";
import { type Translate } from "@/lib/i18n";
import { createStudent } from "@/lib/students/actions";
import { RELATIONS } from "@/lib/students/schemas";
import { WIZARD_FIELDS, WIZARD_STEP_COUNT, initialWizardValues, wizardBackStep, wizardFirstInvalidStep, wizardNextStep, wizardStepErrors, type WizardValues } from "@/lib/students/wizard";

const STEP_KEYS = ["reg.step1", "reg.step2", "reg.step3", "reg.step4"] as const;

// Same control ids as the long form, so focus can land on the first field with an error.
const FIELD_IDS: Record<string, string> = {
  first_name: "st-first", last_name: "st-last", gender: "st-gender", dob: "st-dob",
  family_address: "st-addr", admission_no: "st-adm", section_id: "st-section", roll_no: "st-roll",
  g1_name: "g1-name", g1_relation: "g1-rel", g1_phone: "g1-phone", g1_cnic: "g1-cnic",
  g2_name: "g2-name", g2_relation: "g2-rel", g2_phone: "g2-phone", g2_cnic: "g2-cnic",
};

/**
 * Four-step registration (flag `registration_wizard`): student → family → class → review.
 * Values live in state and are only sent on Save, as ONE existing createStudent call.
 * Each step renders the long form's own fields; Back/Next keep everything typed.
 */
export function RegistrationWizard({ sections, family, familyNote, familyNo }: { sections: Option[]; family?: { id: string }; familyNote?: ReactNode; familyNo?: string }) {
  const t = useT();
  const [state, formAction, pending] = useActionState(createStudent, initialAuthState);
  const [step, setStep] = useState(0);
  const [values, setValues] = useState<WizardValues>(() => initialWizardValues(family?.id ?? ""));
  const [localErrors, setLocalErrors] = useState<Record<string, string> | null>(null);
  // Server errors the user has already seen and gone Back to fix; a new Save makes a new state.
  const [dismissed, setDismissed] = useState<AuthFormState | null>(null);
  const formRef = useRef<HTMLFormElement>(null);
  const headingRef = useRef<HTMLHeadingElement>(null);
  const focusField = useRef<string | null>(null);
  const firstRender = useRef(true);

  // Sibling mode arrives by soft navigation (?family=) without remounting, so the
  // family id captured at first mount goes stale; keep it synced with the prop or
  // Save creates a new family instead of joining the chosen one.
  const familyId = family?.id ?? "";
  const [prevFamilyId, setPrevFamilyId] = useState(familyId);
  if (prevFamilyId !== familyId) {
    setPrevFamilyId(familyId);
    setValues((v) => ({ ...v, family_id: familyId }));
  }

  const serverSeen = dismissed === state;
  const errors = localErrors ?? (serverSeen ? {} : (state.fields ?? {}));
  const formError = serverSeen ? undefined : state.error;
  const serverFieldErrors = !serverSeen && state.fields ? Object.values(state.fields) : [];

  // Focus the step heading on step change (or the first bad field after a failed Save).
  useEffect(() => {
    if (firstRender.current) {
      firstRender.current = false;
      return;
    }
    const id = focusField.current;
    focusField.current = null;
    const target = (id && document.getElementById(id)) || headingRef.current;
    target?.focus();
  }, [step]);

  /** Typed values of the visible step merged over the kept snapshot. */
  const readValues = (): WizardValues => {
    const next = { ...values };
    if (formRef.current) {
      for (const [name, value] of new FormData(formRef.current).entries()) {
        if (typeof value === "string" && WIZARD_FIELDS.includes(name)) next[name] = value;
      }
    }
    return next;
  };

  const focusFirstError = (errs: Record<string, string>) => {
    const field = Object.keys(errs)[0];
    if (field && FIELD_IDS[field]) document.getElementById(FIELD_IDS[field])?.focus();
  };

  const goNext = () => {
    const next = readValues();
    setValues(next);
    const errs = wizardStepErrors(t, next, step);
    if (Object.keys(errs).length > 0) {
      setLocalErrors(errs);
      focusFirstError(errs);
      return;
    }
    setLocalErrors(null);
    setStep(wizardNextStep(step));
  };

  const goBack = () => {
    setValues(readValues());
    setLocalErrors(null);
    if (step === WIZARD_STEP_COUNT - 1) setDismissed(state);
    setStep(wizardBackStep(step));
  };

  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    // Enter inside a step means Next, never an early save.
    if (step < WIZARD_STEP_COUNT - 1) {
      event.preventDefault();
      goNext();
      return;
    }
    const bad = wizardFirstInvalidStep(t, values);
    if (bad !== null) {
      event.preventDefault();
      const errs = wizardStepErrors(t, values, bad);
      setLocalErrors(errs);
      setDismissed(state);
      focusField.current = FIELD_IDS[Object.keys(errs)[0]] ?? null;
      setStep(bad);
      return;
    }
    setLocalErrors(null);
  };

  const v = values;
  return (
    <form ref={formRef} action={formAction} onSubmit={onSubmit} noValidate className="flex w-full flex-col gap-4">
      <div className="flex flex-col gap-2">
        <p className="text-sm font-medium">{t("reg.stepOf", { step: String(step + 1), total: String(WIZARD_STEP_COUNT), name: t(STEP_KEYS[step]) })}</p>
        <ol className="flex flex-wrap gap-2">
          {STEP_KEYS.map((key, i) => (
            <li key={key} aria-current={i === step ? "step" : undefined} className={`rounded-full border px-3 py-2 text-sm ${i === step ? "border-primary font-semibold" : "text-muted-foreground"}`}>
              {t(key)}
            </li>
          ))}
        </ol>
      </div>
      <h2 ref={headingRef} tabIndex={-1} className="text-lg font-semibold leading-tight outline-none">
        {t(STEP_KEYS[step])}
      </h2>
      <input type="hidden" name="family_id" value={v.family_id} />

      {step === 0 ? (
        <Card className="flex flex-col gap-3">
          <CardTitle>{t("acd.new.student")}</CardTitle>
          <div className="grid gap-3 md:grid-cols-2">
            <AuthInput name="first_name" id="st-first" label={t("acd.new.firstName")} defaultValue={v.first_name} error={errors.first_name} autoComplete="off" />
            <AuthInput name="last_name" id="st-last" label={t("acd.new.lastName")} defaultValue={v.last_name} error={errors.last_name} autoComplete="off" />
            <Select id="st-gender" name="gender" label={t("acd.new.gender")} value={v.gender} error={errors.gender} blank={t("acd.new.notSaid")} options={[{ id: "male", name: t("acd.new.male") }, { id: "female", name: t("acd.new.female") }, { id: "other", name: t("acd.new.other") }]} />
            <AuthInput name="dob" id="st-dob" type="date" label={t("acd.new.dob")} defaultValue={v.dob} error={errors.dob} />
          </div>
        </Card>
      ) : null}

      {step === 1 ? (
        <>
          <Card className="flex flex-col gap-2">
            <CardTitle>{t("acd.new.family")}</CardTitle>
            {familyNote ?? <p className="text-sm text-muted-foreground">{t("acd.new.familyNew")}</p>}
          </Card>
          <GuardianFields n="g1" title={family ? t("acd.detail.addGuardian") : t("acd.new.guardian")} values={v} errors={errors} required={!family} />
          {family ? null : <GuardianFields n="g2" title={t("acd.new.guardian2")} values={v} errors={errors} />}
          {family ? null : (
            <Card>
              <AuthInput name="family_address" id="st-addr" label={t("acd.new.address")} defaultValue={v.family_address} error={errors.family_address} autoComplete="off" />
            </Card>
          )}
        </>
      ) : null}

      {step === 2 ? (
        <Card className="flex flex-col gap-3">
          <CardTitle>{t("acd.new.classTitle")}</CardTitle>
          <div className="grid gap-3 md:grid-cols-2">
            <Select id="st-section" name="section_id" label={t("acd.new.sectionPick")} value={v.section_id} error={errors.section_id} blank={t("acd.new.noSection")} options={sections} />
            <AuthInput name="roll_no" id="st-roll" inputMode="numeric" label={t("acd.new.rollNo")} defaultValue={v.roll_no} error={errors.roll_no} hint={t("acd.new.rollHint")} autoComplete="off" />
          </div>
          <AuthInput name="admission_no" id="st-adm" label={t("acd.new.admissionNo")} defaultValue={v.admission_no} error={errors.admission_no} hint={t("acd.new.admissionHint")} autoComplete="off" />
        </Card>
      ) : null}

      {step === 3 ? (
        <>
          {/* Nothing was saved on the way here; Save sends every kept value in one createStudent call. */}
          {WIZARD_FIELDS.filter((f) => f !== "family_id").map((f) => (
            <input key={f} type="hidden" name={f} value={v[f]} />
          ))}
          <FormAlert message={formError} />
          {serverFieldErrors.length > 0 ? (
            <div role="alert" className="rounded-md border border-danger-foreground/30 bg-danger px-3 py-2 text-sm text-danger-foreground">
              {serverFieldErrors.map((message) => (
                <p key={message}>{message}</p>
              ))}
            </div>
          ) : null}
          <Card className="flex flex-col gap-3">
            <CardTitle>{t("reg.step4")}</CardTitle>
            <dl className="flex flex-col gap-2 text-sm">
              {reviewRows(t, v, sections, Boolean(family), familyNo).map(([label, value]) => (
                <div key={label} className="flex flex-col gap-y-1 border-b pb-2 last:border-b-0 last:pb-0 sm:flex-row sm:flex-wrap sm:justify-between sm:gap-x-4">
                  <dt className="min-w-0 break-words font-medium text-muted-foreground">{label}</dt>
                  <dd className="min-w-0 break-words [overflow-wrap:anywhere] sm:text-right">{value}</dd>
                </div>
              ))}
            </dl>
          </Card>
        </>
      ) : null}

      <div className="flex flex-wrap gap-2">
        {step > 0 ? (
          <Button type="button" variant="outline" onClick={goBack} disabled={pending} className="flex-1 sm:flex-none">
            {t("common.back")}
          </Button>
        ) : null}
        {step < WIZARD_STEP_COUNT - 1 ? (
          // Distinct keys: without them React reuses this DOM node for Save and mutates
          // type button->submit mid-click, so Next on step 3 auto-submits on review.
          <Button key="next" type="button" onClick={goNext} className="flex-1 sm:flex-none">
            {t("common.next")}
          </Button>
        ) : (
          <Button key="save" type="submit" disabled={pending} className="flex-1 sm:flex-none">
            {pending ? t("acd.new.submitting") : t("acd.new.submit")}
          </Button>
        )}
      </div>
    </form>
  );
}

/** Read-only summary rows for the review step; empty optional values say so plainly. */
function reviewRows(t: Translate, v: WizardValues, sections: Option[], sibling: boolean, familyNo?: string): [string, string][] {
  const none = t("common.none");
  const gender = v.gender === "male" || v.gender === "female" || v.gender === "other" ? t(`acd.new.${v.gender}`) : t("acd.new.notSaid");
  const relation = (value: string) => ((RELATIONS as readonly string[]).includes(value) ? t(`acd.rel.${value as (typeof RELATIONS)[number]}`) : value);
  const guardian = (n: "g1" | "g2", title: string): [string, string][] =>
    v[`${n}_name`]
      ? [[title, [v[`${n}_name`], relation(v[`${n}_relation`]), v[`${n}_phone`], v[`${n}_cnic`]].filter(Boolean).join(" · ")]]
      : [];
  return [
    [t("acd.new.student"), [v.first_name, v.last_name].filter(Boolean).join(" ") || none],
    [t("acd.new.gender"), gender],
    [t("acd.new.dob"), v.dob || none],
    [t("acd.new.family"), sibling ? t("acd.new.familyUsing", { no: familyNo ?? "" }) : t("acd.new.familyNew")],
    ...guardian("g1", sibling ? t("acd.detail.addGuardian") : t("acd.new.guardian")),
    ...(sibling ? [] : guardian("g2", t("acd.new.guardian2"))),
    ...(sibling ? [] : [[t("acd.new.address"), v.family_address || none] as [string, string]]),
    [t("acd.new.sectionPick"), sections.find((s) => s.id === v.section_id)?.name ?? t("acd.new.noSection")],
    [t("acd.new.rollNo"), v.roll_no || none],
    [t("acd.new.admissionNo"), v.admission_no || t("acd.new.autoAdmission")],
  ];
}
