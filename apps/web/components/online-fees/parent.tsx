"use client";

import { useLocale, useT } from "@/components/locale-provider";
import { useRef, useState, type FormEvent } from "react";
import { useRouter } from "next/navigation";
import { FormAlert } from "@/components/auth/form-bits";
import { ReceiptPrint, type ReceiptSchool } from "@/components/online-fees/forms";
import { Pill } from "@/components/school/bits";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField } from "@/components/ui/form-field";
import { formatDate, formatMonth } from "@/lib/format";
import { formatRupees, parseRupees } from "@/lib/money";
import {
  PROOF_ACCEPT,
  methodKey,
  onlineErrorKey,
  proofFileProblem,
  statusKey,
  statusTone,
  type OnlineAccount,
  type OnlineSubmission,
} from "@/lib/online-fees/rules";
import { cn } from "@/lib/utils";

export type PayChallan = {
  id: string;
  challan_no: string;
  period: string;
  balance_minor: number;
  due_date: string;
};

function fileToBase64(file: File): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result).split(",", 2)[1] ?? "");
    reader.onerror = () => reject(new Error("read failed"));
    reader.readAsDataURL(file);
  });
}

/** Parent pay-online: school accounts, submit proof, own payment status. */
export function ParentOnlineFees({
  childId,
  accounts,
  challans,
  submissions,
  school,
  today,
}: {
  childId: string;
  accounts: OnlineAccount[];
  challans: PayChallan[];
  submissions: OnlineSubmission[];
  school: ReceiptSchool;
  today: string;
}) {
  const t = useT();
  const locale = useLocale() ?? "en";
  const router = useRouter();
  const fileRef = useRef<HTMLInputElement>(null);
  const [error, setError] = useState<string | undefined>();
  const [sent, setSent] = useState(false);
  const [busy, setBusy] = useState(false);
  const open = challans.filter((c) => c.balance_minor > 0);

  async function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(undefined);
    setSent(false);
    const formEl = event.currentTarget;
    const form = new FormData(formEl);
    const file = fileRef.current?.files?.[0];
    const amount = parseRupees(String(form.get("amount") ?? ""));
    if (!amount || amount <= 0) return setError(t("of.err.amount"));
    const reference = String(form.get("reference") ?? "").trim();
    if (reference.length < 3) return setError(t("of.err.reference"));
    const paidOn = String(form.get("paid_on") ?? "");
    if (!paidOn) return setError(t("of.err.date"));
    if (!file || file.size === 0) return setError(t("of.err.proofPick"));
    const proofProblem = proofFileProblem(file);
    if (proofProblem) return setError(t(proofProblem === "size" ? "of.err.proofTooLarge" : "of.err.proof"));
    setBusy(true);
    try {
      const res = await fetch(`/parent/fees/online/submit?child=${childId}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          challan_id: String(form.get("challan_id") ?? ""),
          method: String(form.get("method") ?? ""),
          amount_minor: amount,
          reference,
          payer_name: String(form.get("payer_name") ?? "").trim() || null,
          payer_phone: String(form.get("payer_phone") ?? "").trim() || null,
          paid_on: paidOn,
          proof_base64: await fileToBase64(file),
          idempotency_key: crypto.randomUUID(),
        }),
      });
      if (!res.ok) {
        const detail = (await res.json().catch(() => null))?.detail;
        setError(t(onlineErrorKey(res.status, typeof detail === "string" ? detail : "")));
        return;
      }
      setSent(true);
      formEl.reset();
      router.refresh();
    } catch {
      setError(t("of.err.lost"));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="grid gap-5 lg:grid-cols-2">
      <section className="flex flex-col gap-3 lg:col-span-2">
        <h2 className="text-lg font-semibold">{t("of.accounts")}</h2>
        {accounts.length === 0 ? (
          <p className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">{t("of.noAccounts")}</p>
        ) : (
          <div className="grid gap-3 lg:grid-cols-2">
            {accounts.map((account) => (
            <div key={account.method} className="rounded-xl border bg-card p-4 shadow-sm" data-testid="online-account">
              <p className="text-base font-semibold">{t(methodKey(account.method))}</p>
              <p className="mt-1 text-sm">
                {t("of.payTo")}: <span className="font-medium">{account.account_title}</span>
                {account.bank_name ? ` · ${account.bank_name}` : ""}
              </p>
              <p className="break-all text-lg font-bold tracking-wide" dir="ltr">
                {account.account_number}
              </p>
              {account.instructions ? (
                <p className="mt-1 whitespace-pre-wrap text-sm text-muted-foreground">{account.instructions}</p>
              ) : null}
            </div>
            ))}
          </div>
        )}
        <p className="text-sm text-muted-foreground">{t("of.copyNote")}</p>
      </section>

      {accounts.length > 0 && open.length > 0 ? (
        <form onSubmit={onSubmit} noValidate className="flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-sm">
          <FormField id="of-challan" label={t("of.chooseChallan")}>
            <select id="of-challan" name="challan_id" className={fieldClass} required>
              {open.map((c) => (
                <option key={c.id} value={c.id}>
                  {formatMonth(c.period, locale)} · {c.challan_no} · {formatRupees(c.balance_minor)}
                </option>
              ))}
            </select>
          </FormField>
          <FormField id="of-method" label={t("of.chooseMethod")}>
            <select id="of-method" name="method" className={fieldClass} required>
              {accounts.map((a) => (
                <option key={a.method} value={a.method}>
                  {t(methodKey(a.method))}
                </option>
              ))}
            </select>
          </FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField id="of-amount" label={t("of.amount")}>
              <input
                id="of-amount" name="amount"
                inputMode="decimal"
                dir="ltr"
                defaultValue={String(open[0].balance_minor / 100)}
                className={fieldClass}
                required
              />
            </FormField>
            <FormField id="of-paid-on" label={t("of.paidOn")}>
              <input id="of-paid-on" name="paid_on" type="date" max={today} defaultValue={today} className={fieldClass} required />
            </FormField>
          </div>
          <FormField id="of-reference" label={t("of.reference")}>
            <input id="of-reference" name="reference" dir="ltr" maxLength={64} className={fieldClass} required />
          </FormField>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField id="of-payer-name" label={t("of.payerName")}>
              <input id="of-payer-name" name="payer_name" dir="auto" maxLength={120} className={fieldClass} />
            </FormField>
            <FormField id="of-payer-phone" label={t("of.payerPhone")}>
              <input id="of-payer-phone" name="payer_phone" type="tel" dir="ltr" maxLength={20} className={fieldClass} />
            </FormField>
          </div>
          <FormField id="of-proof" label={t("of.proof")}>
            <input
              ref={fileRef}
              id="of-proof" name="proof"
              type="file"
              accept={PROOF_ACCEPT}
              className={cn(fieldClass, "h-auto py-2 file:mr-3 file:min-h-11 file:rounded-md file:border-0 file:bg-primary file:px-3 file:text-primary-foreground")}
              required
            />
          </FormField>
          <FormAlert message={error} />
          {sent ? (
            <p role="status" className="rounded-md bg-green-100 px-3 py-2 text-sm font-medium text-green-900">
              {t("of.sent")}
            </p>
          ) : null}
          <Button type="submit" disabled={busy} className="min-h-11">
            {busy ? t("of.submitting") : t("of.submit")}
          </Button>
        </form>
      ) : accounts.length > 0 ? (
        <p className="rounded-xl border bg-card p-4 text-sm text-muted-foreground">{t("of.noChallans")}</p>
      ) : null}

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">{t("of.myPayments")}</h2>
        {submissions.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("of.myPaymentsEmpty")}</p>
        ) : (
          <ul className="flex flex-col gap-3">
            {submissions.map((sub) => (
              <li key={sub.id} className="flex flex-col gap-2 rounded-xl border bg-card p-4 shadow-sm" data-testid="my-online-payment">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="min-w-0 flex-1 break-words font-semibold">
                    {formatMonth(sub.period, locale)} · {t(methodKey(sub.method))}
                  </span>
                  <Pill tone={statusTone(sub.status)}>{t(statusKey(sub.status))}</Pill>
                  <span className="font-bold">{formatRupees(sub.amount_minor)}</span>
                </div>
                <p className="text-sm text-muted-foreground">
                  {t("of.reference")}: <span className="break-all">{sub.reference}</span> · {t("of.paidOn")}{" "}
                  {formatDate(sub.paid_on, locale)}
                  {sub.receipt_no ? ` · ${t("of.receipt", { no: sub.receipt_no })}` : ""}
                </p>
                {sub.decision_reason ? (
                  <p className="text-sm">
                    {t("of.reason")}: {sub.decision_reason}
                  </p>
                ) : null}
                <ReceiptPrint school={school} sub={sub} />
              </li>
            ))}
          </ul>
        )}
      </section>
    </div>
  );
}
