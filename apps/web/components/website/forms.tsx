"use client";

import { useT } from "@/components/locale-provider";
import { useActionState } from "react";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { initialAuthState, type AuthFormState } from "@/lib/auth/form-state";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import { saveWebsiteSettings, submitInquiry, updateInquiry } from "@/lib/website/actions";
import { INQUIRY_STATUSES, STATUS_KEYS, formatPhone, type Inquiry, type WebsiteSettings } from "@/lib/website/rules";
import { cn } from "@/lib/utils";

// School website forms (client): every write is a server action; the API
// is the real check. Nothing is stored on the phone: a dropped connection
// keeps the typed words on this screen (keepOnFailure) and success only
// shows after the server replies. Tap targets are at least 44px.

function StateNote({ state, savedKey }: { state: AuthFormState; savedKey: "website.saved" | "website.updated" }) {
  const t = useT();
  if (state.error)
    return (
      <p role="alert" className="rounded-md bg-danger px-3 py-2 text-sm text-danger-foreground">
        {state.error}
      </p>
    );
  if (state.done)
    return (
      <p role="status" className="text-sm font-medium text-muted-foreground">
        {t(savedKey)}
      </p>
    );
  return null;
}

/** Office: public page text + admissions window, one save. */
export function WebsiteSettingsForm({ settings, canManage }: { settings: WebsiteSettings; canManage: boolean }) {
  const t = useT();
  const [state, formAction, pending] = useActionState(
    keepOnFailure(t, saveWebsiteSettings, "website.err.lost"),
    initialAuthState,
  );
  const v = state.values;
  const id = "website-settings";
  return (
    <form action={formAction} noValidate className="flex flex-col gap-3" data-testid="website-settings-form">
      <FormField id={`${id}-headline`} label={t("website.headline")} hint={t("website.headlineHint")}>
        <input
          name="headline"
          dir="auto"
          maxLength={160}
          defaultValue={v?.headline ?? settings.headline ?? ""}
          disabled={!canManage}
          className={fieldClass}
          {...fieldAria(`${id}-headline`)}
        />
      </FormField>
      <FormField id={`${id}-about`} label={t("website.about")}>
        <textarea
          name="about"
          dir="auto"
          rows={4}
          maxLength={4000}
          defaultValue={v?.about ?? settings.about ?? ""}
          disabled={!canManage}
          className={cn(fieldClass, "h-auto py-2 leading-relaxed")}
          {...fieldAria(`${id}-about`)}
        />
      </FormField>
      <label className="flex min-h-11 items-start gap-3 text-sm">
        <input
          type="checkbox"
          name="admissions_open"
          value="true"
          defaultChecked={v ? v.admissions_open === "true" : settings.admissions_open}
          disabled={!canManage}
          className="mt-0.5 h-5 w-5 shrink-0"
          data-testid="website-admissions-open"
        />
        <span>
          <span className="font-medium">{t("website.admissionsOpen")}</span>
          <span className="block text-xs text-muted-foreground">{t("website.admissionsOpenHint")}</span>
        </span>
      </label>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={`${id}-opens`} label={t("website.opensOn")}>
          <input
            type="date"
            name="admissions_opens_on"
            defaultValue={v?.admissions_opens_on ?? settings.admissions_opens_on ?? ""}
            disabled={!canManage}
            className={fieldClass}
            {...fieldAria(`${id}-opens`)}
          />
        </FormField>
        <FormField id={`${id}-closes`} label={t("website.closesOn")}>
          <input
            type="date"
            name="admissions_closes_on"
            defaultValue={v?.admissions_closes_on ?? settings.admissions_closes_on ?? ""}
            disabled={!canManage}
            className={fieldClass}
            {...fieldAria(`${id}-closes`)}
          />
        </FormField>
        <FormField id={`${id}-phone`} label={t("website.contactPhone")}>
          <input
            name="contact_phone"
            dir="ltr"
            inputMode="tel"
            autoComplete="tel"
            defaultValue={v?.contact_phone ?? (settings.contact_phone ? formatPhone(settings.contact_phone) : "")}
            disabled={!canManage}
            className={fieldClass}
            {...fieldAria(`${id}-phone`)}
          />
        </FormField>
        <FormField id={`${id}-email`} label={t("website.contactEmail")}>
          <input
            name="contact_email"
            dir="ltr"
            inputMode="email"
            autoComplete="email"
            defaultValue={v?.contact_email ?? settings.contact_email ?? ""}
            disabled={!canManage}
            className={fieldClass}
            {...fieldAria(`${id}-email`)}
          />
        </FormField>
      </div>
      <FormField id={`${id}-address`} label={t("website.contactAddress")}>
        <input
          name="contact_address"
          dir="auto"
          maxLength={500}
          defaultValue={v?.contact_address ?? settings.contact_address ?? ""}
          disabled={!canManage}
          className={fieldClass}
          {...fieldAria(`${id}-address`)}
        />
      </FormField>
      <StateNote state={state} savedKey="website.saved" />
      {canManage ? (
        <Button type="submit" disabled={pending} className="min-h-11 self-start" data-testid="website-save">
          {pending ? t("website.saving") : t("website.save")}
        </Button>
      ) : (
        <p className="text-sm text-muted-foreground">{t("website.viewOnly")}</p>
      )}
    </form>
  );
}

/** Office: one inquiry's status + note. Converted records the outcome only. */
export function InquiryUpdateForm({ inquiry, canManage }: { inquiry: Inquiry; canManage: boolean }) {
  const t = useT();
  const [state, formAction, pending] = useActionState(
    keepOnFailure(t, updateInquiry, "website.err.lost"),
    initialAuthState,
  );
  const id = `inquiry-${inquiry.id}`;
  // Uncontrolled, keyed by updated_at: after a save the row's new
  // updated_at remounts these two fields with the saved values. Without
  // the key, React's post-action form reset snapped the select back to
  // "New", so a second save silently sent "new" (visual QA, spec 67).
  if (!canManage) return null;
  return (
    <form action={formAction} noValidate className="flex flex-col gap-2" data-testid="inquiry-update-form">
      <input type="hidden" name="inquiry_id" value={inquiry.id} />
      <div className="grid gap-2 sm:grid-cols-[auto_1fr_auto] sm:items-end">
        <FormField id={`${id}-status`} label={t("website.statusLabel")}>
          <select
            key={inquiry.updated_at}
            name="status"
            defaultValue={inquiry.status}
            className={fieldClass}
            data-testid="inquiry-status"
            {...fieldAria(`${id}-status`)}
          >
            {INQUIRY_STATUSES.map((s) => (
              <option key={s} value={s}>
                {t(STATUS_KEYS[s])}
              </option>
            ))}
          </select>
        </FormField>
        <FormField id={`${id}-note`} label={t("website.officeNote")}>
          <input
            key={inquiry.updated_at}
            name="office_note"
            dir="auto"
            maxLength={2000}
            defaultValue={inquiry.office_note ?? ""}
            className={fieldClass}
            {...fieldAria(`${id}-note`)}
          />
        </FormField>
        <Button type="submit" variant="outline" disabled={pending} className="min-h-11" data-testid="inquiry-save">
          {pending ? t("website.updating") : t("website.update")}
        </Button>
      </div>
      <StateNote state={state} savedKey="website.updated" />
    </form>
  );
}

/**
 * Public admission inquiry form: no account. The honeypot field is hidden
 * from people (and assistive tech) and left empty by them; bots fill it
 * and get a fake success with no row written. Consent is a required tick.
 */
export function InquiryForm({ school }: { school?: string }) {
  const t = useT();
  const [state, formAction, pending] = useActionState(
    keepOnFailure(t, submitInquiry, "website.err.lost"),
    initialAuthState,
  );
  const v = state.values;
  const id = "admission-inquiry";
  if (state.done) {
    return (
      <div role="status" data-testid="inquiry-sent" className="flex flex-col gap-1">
        <p className="text-base font-semibold">{t("website.public.sentTitle")}</p>
        <p className="text-sm text-muted-foreground">{t("website.public.sentBody")}</p>
      </div>
    );
  }
  return (
    <form action={formAction} noValidate className="flex flex-col gap-3" data-testid="inquiry-form">
      {school ? <input type="hidden" name="school" value={school} /> : null}
      {/* Honeypot: never shown, never tabbed to, never autofilled by people. */}
      <div aria-hidden="true" className="absolute -left-[9999px] h-px w-px overflow-hidden">
        <label htmlFor={`${id}-website-url`}>Website</label>
        <input id={`${id}-website-url`} name="website_url" type="text" tabIndex={-1} autoComplete="off" />
      </div>
      <FormField id={`${id}-parent`} label={t("website.public.parentName")} error={state.fields?.parent_name}>
        <input
          name="parent_name"
          dir="auto"
          autoComplete="name"
          maxLength={120}
          defaultValue={v?.parent_name ?? ""}
          className={fieldClass}
          {...fieldAria(`${id}-parent`, state.fields?.parent_name)}
        />
      </FormField>
      <FormField
        id={`${id}-phone`}
        label={t("website.public.phone")}
        hint={t("website.public.phoneHint")}
        error={state.fields?.phone}
      >
        <input
          name="phone"
          dir="ltr"
          inputMode="tel"
          autoComplete="tel"
          defaultValue={v?.phone ?? ""}
          className={fieldClass}
          {...fieldAria(`${id}-phone`, state.fields?.phone)}
        />
      </FormField>
      <FormField
        id={`${id}-class`}
        label={t("website.public.childClass")}
        hint={t("website.public.childClassHint")}
        error={state.fields?.child_class}
      >
        <input
          name="child_class"
          dir="auto"
          maxLength={80}
          defaultValue={v?.child_class ?? ""}
          className={fieldClass}
          {...fieldAria(`${id}-class`, state.fields?.child_class)}
        />
      </FormField>
      <FormField id={`${id}-message`} label={t("website.public.message")}>
        <textarea
          name="message"
          dir="auto"
          rows={3}
          maxLength={2000}
          defaultValue={v?.message ?? ""}
          className={cn(fieldClass, "h-auto py-2 leading-relaxed")}
          {...fieldAria(`${id}-message`)}
        />
      </FormField>
      <div className="flex flex-col gap-1">
        <label className="flex min-h-11 items-start gap-3 text-sm">
          <input
            type="checkbox"
            name="consent"
            value="true"
            defaultChecked={v?.consent === "true"}
            className="mt-0.5 h-5 w-5 shrink-0"
            data-testid="inquiry-consent"
            {...fieldAria(`${id}-consent`, state.fields?.consent)}
          />
          <span>{t("website.public.consent")}</span>
        </label>
        {state.fields?.consent ? (
          <p id={`${id}-consent-error`} className="text-sm text-danger-foreground">
            {state.fields.consent}
          </p>
        ) : null}
      </div>
      {state.error ? (
        <p role="alert" className="rounded-md bg-danger px-3 py-2 text-sm text-danger-foreground">
          {state.error}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="min-h-11 self-start px-6" data-testid="inquiry-send">
        {pending ? t("website.public.sending") : t("website.public.send")}
      </Button>
    </form>
  );
}
