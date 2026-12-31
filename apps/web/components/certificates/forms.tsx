"use client";

import { useT } from "@/components/locale-provider";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { z } from "zod";
import { FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { CertificatePrint, type CertSchool } from "@/components/certificates/print";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import {
  issueCertificate,
  revokeCertificate,
  saveTemplate,
  searchStudents,
  setTemplateActive,
} from "@/lib/certificates/actions";
import {
  CERT_KINDS,
  issueSchema,
  kindKey,
  revokeSchema,
  templateSchema,
  type CertificateTemplate,
  type IssuedCertificate,
  type StudentPick,
} from "@/lib/certificates/rules";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import { cn } from "@/lib/utils";

/** Add a template, or edit the one passed in. */
export function TemplateForm({ template }: { template?: CertificateTemplate }) {
  const t = useT();
  const schema = useMemo(() => templateSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(
    keepOnFailure(t, saveTemplate, "cert.err.lost"),
    schema,
  );
  const id = template ? `cert-template-${template.id}` : "cert-template-new";
  return (
    <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3 print:hidden">
      <input type="hidden" name="template_id" value={template?.id ?? ""} />
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={`${id}-name`} label={t("cert.templateName")} hint={t("cert.templateNameHint")} error={errors.name}>
          <input
            name="name"
            dir="auto"
            defaultValue={template?.name ?? ""}
            className={fieldClass}
            {...fieldAria(`${id}-name`, errors.name)}
          />
        </FormField>
        <FormField id={`${id}-kind`} label={t("cert.kind")} error={errors.kind}>
          <select name="kind" defaultValue={template?.kind ?? "character"} className={fieldClass}>
            {CERT_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {t(kindKey(kind))}
              </option>
            ))}
          </select>
        </FormField>
        <FormField id={`${id}-title`} label={t("cert.certTitle")} error={errors.title}>
          <input
            name="title"
            dir="auto"
            defaultValue={template?.title ?? ""}
            className={fieldClass}
            {...fieldAria(`${id}-title`, errors.title)}
          />
        </FormField>
        <FormField id={`${id}-orientation`} label={t("cert.orientation")} error={errors.orientation}>
          <select name="orientation" defaultValue={template?.orientation ?? "landscape"} className={fieldClass}>
            <option value="landscape">{t("cert.landscape")}</option>
            <option value="portrait">{t("cert.portrait")}</option>
          </select>
        </FormField>
      </div>
      <FormField id={`${id}-body`} label={t("cert.body")} error={errors.body}>
        <textarea
          name="body"
          dir="auto"
          rows={4}
          defaultValue={template?.body ?? ""}
          className={cn(fieldClass, "h-auto py-2 leading-relaxed")}
          {...fieldAria(`${id}-body`, errors.body)}
        />
      </FormField>
      <FormAlert message={formError} />
      {state.done ? (
        <p role="status" className="text-sm font-medium text-primary">
          {t("cert.saved")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="min-h-11 self-start px-6">
        {pending ? t("cert.saving") : t("cert.saveTemplate")}
      </Button>
    </form>
  );
}

/** Switch one template on/off. */
export function TemplateActiveForm({ template }: { template: CertificateTemplate }) {
  const t = useT();
  const { formAction, pending, formError } = useAuthForm(keepOnFailure(t, setTemplateActive, "cert.err.lost"), z.object({}).passthrough());
  return (
    <form action={formAction} className="print:hidden">
      <input type="hidden" name="template_id" value={template.id} />
      <input type="hidden" name="active" value={template.is_active ? "false" : "true"} />
      <Button type="submit" variant="outline" disabled={pending} className="min-h-11">
        {template.is_active ? t("cert.switchOff") : t("cert.switchOn")}
      </Button>
      <FormAlert message={formError} />
    </form>
  );
}

/** Issue one certificate: template + student search; print sheet opens from the answer. */
export function IssueForm({ school, templates }: { school: CertSchool; templates: CertificateTemplate[] }) {
  const t = useT();
  const schema = useMemo(() => issueSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(
    keepOnFailure(t, issueCertificate, "cert.err.lost"),
    schema,
  );
  const [query, setQuery] = useState("");
  const [students, setStudents] = useState<StudentPick[]>([]);
  const [picked, setPicked] = useState<StudentPick | null>(null);
  const [searchError, setSearchError] = useState<string | undefined>();
  const [searching, startSearch] = useTransition();
  const [closedFor, setClosedFor] = useState<string | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const search = (value: string) => {
    if (timer.current) clearTimeout(timer.current);
    if (value.trim().length < 2) {
      setStudents([]);
      setSearchError(undefined);
      return;
    }
    timer.current = setTimeout(() => {
      startSearch(async () => {
        try {
          const answer = await searchStudents(value);
          setStudents(answer.students);
          setSearchError(answer.error);
        } catch {
          // Offline: say the search did not run, never "nobody matches".
          setStudents([]);
          setSearchError(t("cert.err.search"));
        }
      });
    }, 350);
  };

  const raw = state.done ? state.data?.issued : undefined;
  const issued = useMemo<IssuedCertificate | null>(() => {
    if (!raw || raw === closedFor) return null;
    try {
      return JSON.parse(raw) as IssuedCertificate;
    } catch {
      return null;
    }
  }, [raw, closedFor]);

  return (
    <div className="flex flex-col gap-3">
      <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3 print:hidden">
        <input type="hidden" name="student_id" value={picked?.id ?? ""} />
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id="cert-issue-template" label={t("cert.template")} error={errors.template_id}>
            <select name="template_id" defaultValue="" className={fieldClass} {...fieldAria("cert-issue-template", errors.template_id)}>
              <option value="">{t("cert.chooseTemplate")}</option>
              {templates.map((template) => (
                <option key={template.id} value={template.id}>
                  {template.name}
                </option>
              ))}
            </select>
          </FormField>
          <FormField id="cert-issue-search" label={t("cert.student")} error={errors.student_id}>
            <input
              type="search"
              dir="auto"
              autoComplete="off"
              placeholder={t("cert.studentSearch")}
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPicked(null);
                search(e.target.value);
              }}
              className={fieldClass}
              {...fieldAria("cert-issue-search", errors.student_id)}
            />
          </FormField>
        </div>
        {students.length > 0 ? (
          <ul className="flex flex-col gap-1" aria-label={t("cert.student")}>
            {students.map((student) => (
              <li key={student.id}>
                <button
                  type="button"
                  aria-pressed={picked?.id === student.id}
                  onClick={() => setPicked(student)}
                  className={cn(
                    "flex min-h-11 w-full flex-wrap items-center gap-x-2 rounded-md border px-3 py-2 text-start text-sm transition-colors",
                    picked?.id === student.id
                      ? "border-primary bg-primary/10 font-semibold"
                      : "bg-background hover:bg-muted",
                  )}
                >
                  <span>{student.name}</span>
                  <span className="text-muted-foreground">
                    {student.admission_no}
                    {student.class_label ? ` · ${student.class_label}` : ""} · {student.branch_name}
                  </span>
                </button>
              </li>
            ))}
          </ul>
        ) : null}
        {query.trim().length >= 2 && !searching && students.length === 0 ? (
          <p role="status" className="text-sm text-muted-foreground">
            {searchError ?? t("cert.noStudent")}
          </p>
        ) : null}
        {searching ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("cert.searching")}
          </p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id="cert-issue-reason" label={t("cert.reason")} hint={t("cert.reasonHint")} error={errors.reason}>
            <input name="reason" dir="auto" className={fieldClass} {...fieldAria("cert-issue-reason", errors.reason)} />
          </FormField>
          <FormField id="cert-issue-date" label={t("cert.issuedOn")} hint={t("cert.issuedOnHint")} error={errors.issued_on}>
            <input name="issued_on" type="date" className={fieldClass} {...fieldAria("cert-issue-date", errors.issued_on)} />
          </FormField>
        </div>
        <FormAlert message={formError} />
        <Button type="submit" disabled={pending} className="min-h-11 self-start px-6">
          {pending ? t("cert.issuing") : t("cert.issueBtn")}
        </Button>
      </form>
      {issued ? (
        <CertificatePrint school={school} cert={issued} onClose={() => setClosedFor(raw ?? null)} />
      ) : null}
    </div>
  );
}

/** Print button + revoke-with-reason for one issued certificate row. */
export function CertificateActions({
  school,
  cert,
  canManage,
}: {
  school: CertSchool;
  cert: IssuedCertificate;
  canManage: boolean;
}) {
  const t = useT();
  const [printing, setPrinting] = useState(false);
  const [revoking, setRevoking] = useState(false);
  const schema = useMemo(() => revokeSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(
    keepOnFailure(t, revokeCertificate, "cert.err.lost"),
    schema,
  );
  return (
    <div className="flex flex-col gap-3">
      <div className="flex flex-wrap gap-2 print:hidden">
        <Button type="button" variant="outline" className="min-h-11" onClick={() => setPrinting((v) => !v)}>
          {t("cert.print")}
        </Button>
        {canManage && cert.status === "issued" && !state.done ? (
          <Button type="button" variant="outline" className="min-h-11" onClick={() => setRevoking((v) => !v)}>
            {t("cert.revoke")}
          </Button>
        ) : null}
      </div>
      {revoking && !state.done ? (
        <form
          action={formAction}
          onSubmit={onSubmit}
          noValidate
          className="flex flex-col gap-3 rounded-xl border border-s-4 border-s-destructive bg-card p-4 print:hidden"
        >
          <input type="hidden" name="certificate_id" value={cert.id} />
          <div>
            <h4 className="text-sm font-semibold">{t("cert.revokeTitle")}</h4>
            <p className="mt-1 text-sm text-muted-foreground">{t("cert.revokeDesc")}</p>
          </div>
          <FormField id={`cert-revoke-${cert.id}`} label={t("cert.revokeReason")} error={errors.reason}>
            <input
              name="reason"
              dir="auto"
              className={fieldClass}
              {...fieldAria(`cert-revoke-${cert.id}`, errors.reason)}
            />
          </FormField>
          <FormAlert message={formError} />
          <div className="flex flex-wrap gap-2">
            <Button type="submit" variant="destructive" disabled={pending} className="min-h-11 px-6">
              {pending ? t("cert.saving") : t("cert.revokeBtn")}
            </Button>
            <Button type="button" variant="outline" className="min-h-11" onClick={() => setRevoking(false)}>
              {t("cert.cancel")}
            </Button>
          </div>
        </form>
      ) : null}
      {printing ? <CertificatePrint school={school} cert={cert} onClose={() => setPrinting(false)} /> : null}
    </div>
  );
}
