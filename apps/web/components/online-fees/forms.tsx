"use client";

import { useLocale, useT } from "@/components/locale-provider";
import { useState } from "react";
import { z } from "zod";
import { createPortal } from "react-dom";
import { FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { SchoolLogo } from "@/components/branding/school-logo";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField } from "@/components/ui/form-field";
import { formatDate } from "@/lib/format";
import { formatRupees } from "@/lib/money";
import {
  rejectOnlinePayment,
  reverseOnlinePayment,
  saveOnlineAccount,
  verifyOnlinePayment,
} from "@/lib/online-fees/actions";
import { methodKey, type OnlineAccount, type OnlineSubmission } from "@/lib/online-fees/rules";
import { cn } from "@/lib/utils";

export type ReceiptSchool = { name: string; shortName: string; logoUrl: string | null };

/** One destination account form (admin/principal; the API refuses others). */
export function AccountForm({ account }: { account: OnlineAccount }) {
  const t = useT();
  const { state, formAction, pending, formError } = useAuthForm(saveOnlineAccount, z.object({}).passthrough());
  const id = `of-account-${account.method}`;
  return (
    <form action={formAction} className="flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-sm">
      <input type="hidden" name="method" value={account.method} />
      <h3 className="text-base font-semibold">{t(methodKey(account.method))}</h3>
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={`${id}-title`} label={t("of.accountTitle")}>
          <input id={`${id}-title`} name="account_title" dir="auto" defaultValue={account.account_title} className={fieldClass} />
        </FormField>
        <FormField id={`${id}-number`} label={t("of.accountNumber")}>
          <input id={`${id}-number`} name="account_number" dir="ltr" defaultValue={account.account_number} className={fieldClass} />
        </FormField>
        {account.method === "bank" ? (
          <FormField id={`${id}-bank`} label={t("of.bankName")}>
            <input id={`${id}-bank`} name="bank_name" dir="auto" defaultValue={account.bank_name ?? ""} className={fieldClass} />
          </FormField>
        ) : null}
      </div>
      <FormField id={`${id}-instructions`} label={t("of.instructions")}>
        <textarea
          id={`${id}-instructions`}
          name="instructions"
          dir="auto"
          rows={2}
          defaultValue={account.instructions}
          className={cn(fieldClass, "h-auto py-2")}
        />
      </FormField>
      <label className="flex min-h-11 items-center gap-2 text-sm font-medium">
        <input
          type="checkbox"
          name="is_enabled"
          value="true"
          defaultChecked={account.is_enabled}
          className="h-5 w-5 accent-primary"
        />
        {t("of.enabled")}
      </label>
      <FormAlert message={formError} />
      {state.done ? (
        <p role="status" className="text-sm font-medium text-primary">
          {t("sch.saved")}
        </p>
      ) : null}
      <Button type="submit" disabled={pending} className="min-h-11 self-start">
        {t("of.saveAccount")}
      </Button>
    </form>
  );
}

/** Verify (one tap) for a pending claim the caller may decide. */
export function VerifyForm({ submissionId }: { submissionId: string }) {
  const t = useT();
  const { formAction, pending, formError } = useAuthForm(verifyOnlinePayment, z.object({}).passthrough());
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <input type="hidden" name="submission_id" value={submissionId} />
      <FormAlert message={formError} />
      <Button type="submit" disabled={pending} className="min-h-11">
        {t("of.verify")}
      </Button>
    </form>
  );
}

/** Reject / reverse with a reason the parent sees. */
export function ReasonForm({
  submissionId,
  kind,
}: {
  submissionId: string;
  kind: "reject" | "reverse";
}) {
  const t = useT();
  const { formAction, pending, formError } = useAuthForm(
    kind === "reject" ? rejectOnlinePayment : reverseOnlinePayment,
    z.object({}).passthrough(),
  );
  const id = `of-${kind}-${submissionId}`;
  return (
    <form action={formAction} className="flex flex-col gap-2">
      <input type="hidden" name="submission_id" value={submissionId} />
      <FormField id={id} label={t("of.reason")}>
        <input id={id} name="reason" dir="auto" maxLength={500} className={fieldClass} />
      </FormField>
      <FormAlert message={formError} />
      <Button type="submit" variant="outline" disabled={pending} className="min-h-11">
        {t(kind === "reject" ? "of.reject" : "of.reverse")}
      </Button>
    </form>
  );
}

function ReceiptFace({ school, sub }: { school: ReceiptSchool; sub: OnlineSubmission }) {
  const t = useT();
  const locale = useLocale() ?? "en";
  const rows: [string, string][] = [
    [t("of.receipt", { no: sub.receipt_no ?? "" }), formatDate(sub.paid_on, locale)],
    [t("of.forStudent"), `${sub.student_name} (${sub.admission_no})${sub.class_label ? ` · ${sub.class_label}` : ""}`],
    [t("of.challan"), `${sub.challan_no} · ${sub.period}`],
    [t("of.method"), t(methodKey(sub.method))],
    [t("of.reference"), sub.reference],
  ];
  return (
    <div data-testid="online-receipt" className="flex flex-col gap-3 bg-white p-5 text-neutral-900">
      <div className="flex items-center gap-3">
        <SchoolLogo name={school.shortName || school.name} logoUrl={school.logoUrl} size={48} />
        <div className="min-w-0">
          <p className="break-words text-lg font-bold leading-tight text-primary">{school.name}</p>
          <p className="text-sm font-semibold uppercase tracking-wide">{t("of.receiptTitle")}</p>
        </div>
      </div>
      <div className="h-1 rounded-full bg-[image:var(--primary-gradient)]" aria-hidden="true" />
      <dl className="flex flex-col gap-1 text-sm">
        {rows.map(([label, value]) => (
          <div key={label} className="flex flex-wrap justify-between gap-2">
            <dt className="text-neutral-600">{label}</dt>
            <dd className="break-all font-medium">{value}</dd>
          </div>
        ))}
        <div className="mt-2 flex flex-wrap justify-between gap-2 border-t pt-2 text-base font-bold">
          <dt>{t("of.amount")}</dt>
          <dd>{formatRupees(sub.amount_minor)}</dd>
        </div>
      </dl>
      {sub.status === "reversed" ? (
        <p className="font-bold uppercase text-red-700">{t("of.status.reversed")}</p>
      ) : null}
    </div>
  );
}

/** Receipt preview + print (school logo/colours), for office and parent. */
export function ReceiptPrint({ school, sub }: { school: ReceiptSchool; sub: OnlineSubmission }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  if (!sub.receipt_no) return null;
  return (
    <div className="flex flex-col gap-2">
      <Button type="button" variant="outline" className="min-h-11 self-start" onClick={() => setOpen(!open)}>
        {t("of.printReceipt")}
      </Button>
      {open ? (
        <>
          <div className="overflow-hidden rounded-xl border shadow-sm">
            <ReceiptFace school={school} sub={sub} />
          </div>
          <Button type="button" className="min-h-11 self-start" onClick={() => window.print()}>
            {t("of.printReceipt")}
          </Button>
          {createPortal(
            <div className="print-slip">
              <ReceiptFace school={school} sub={sub} />
            </div>,
            document.body,
          )}
        </>
      ) : null}
    </div>
  );
}
