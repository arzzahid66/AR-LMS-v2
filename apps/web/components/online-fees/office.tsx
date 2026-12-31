import Link from "next/link";
import { AccountForm, ReasonForm, ReceiptPrint, VerifyForm, type ReceiptSchool } from "@/components/online-fees/forms";
import { PageHeader, Pill } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/api";
import { formatDate } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { isMaskedContact } from "@/lib/masked-contact";
import { formatRupees } from "@/lib/money";
import {
  ONLINE_STATUSES,
  methodKey,
  statusKey,
  statusTone,
  type OnlineStatus,
  type OnlineSubmission,
} from "@/lib/online-fees/rules";
import { scall, signal } from "@/lib/school/api";
import { getCurrentTenant } from "@/lib/tenant";
import { cn } from "@/lib/utils";

const shell = "flex w-full flex-col gap-6 [overflow-wrap:anywhere]";
const get = () => ({ cache: "no-store" as const, signal: signal() });

export type OnlineFeesQuery = { status?: string; page?: string };

/**
 * Office online payments: destination accounts (admin/principal writes),
 * the verification queue (fees.manage decides, fees.reverse undoes), proof
 * viewing and receipt print. Branch scope is the API's; out-of-scope rows
 * simply never arrive.
 */
export async function OfficeOnlineFeesPage({ query }: { query: OnlineFeesQuery }) {
  const t = await getServerT();
  const me = await requireUser("/admin/fees/online");
  if (!me.permissions.includes("fees.view") && !me.permissions.includes("fees.manage")) {
    return <NoAccess />;
  }
  const canManageAccounts = me.permissions.includes("fees.approve");
  const status = ONLINE_STATUSES.find((s) => s === query.status) as OnlineStatus | undefined;
  const page = Math.max(1, Number.parseInt(query.page ?? "1", 10) || 1);

  const [accounts, submissions, school] = await Promise.all([
    scall((c) => c.GET("/api/v1/fees/online/accounts", get())),
    scall((c) =>
      c.GET("/api/v1/fees/online/submissions", {
        ...get(),
        params: { query: { status, page, page_size: 25 } },
      }),
    ),
    getCurrentTenant(),
  ]);

  const header = <PageHeader title={t("of.title")} description={t("of.desc")} />;
  if (accounts.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <LoadProblem result={accounts} />
      </div>
    );
  }
  if (submissions.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <LoadProblem result={submissions} />
      </div>
    );
  }
  const receiptSchool: ReceiptSchool = {
    name: school.tenant.name,
    shortName: school.branding.short_name,
    logoUrl: school.branding.logo_url,
  };
  const pages = Math.max(1, Math.ceil(submissions.data.total / submissions.data.page_size));

  return (
    <div className={shell}>
      {header}

      <section className="flex flex-col gap-3">
        <div>
          <h2 className="text-lg font-semibold">{t("of.accounts")}</h2>
          <p className="text-sm text-muted-foreground">{t("of.accountsHelp")}</p>
        </div>
        {canManageAccounts ? (
          <div className="grid gap-3 lg:grid-cols-3">
            {accounts.data.map((account) => (
              <AccountForm key={account.method} account={account} />
            ))}
          </div>
        ) : (
          <div className="grid gap-3 sm:grid-cols-3">
            {accounts.data.map((account) => (
              <Card key={account.method}>
                <CardTitle>{t(methodKey(account.method))}</CardTitle>
                <CardDescription>
                  {account.is_enabled
                    ? `${account.account_title} · ${account.account_number}`
                    : t("of.noAccounts")}
                </CardDescription>
              </Card>
            ))}
          </div>
        )}
      </section>

      <section className="flex flex-col gap-3">
        <h2 className="text-lg font-semibold">{t("of.queue")}</h2>
        <nav className="flex flex-wrap gap-2" aria-label={t("of.queue")}>
          {[undefined, ...ONLINE_STATUSES].map((s) => (
            <Link
              key={s ?? "all"}
              href={s ? `/admin/fees/online?status=${s}` : "/admin/fees/online"}
              className={cn(
                "inline-flex min-h-11 items-center rounded-full border px-3 text-sm font-medium",
                status === s && "bg-primary text-primary-foreground",
              )}
            >
              {s ? t(statusKey(s)) : t("of.filterAll")}
            </Link>
          ))}
        </nav>
        {submissions.data.items.length === 0 ? (
          <Card>
            <CardDescription>{t("of.queueEmpty")}</CardDescription>
          </Card>
        ) : (
          <ul className="flex flex-col gap-3">
            {submissions.data.items.map((sub) => (
              <SubmissionCard key={sub.id} sub={sub} school={receiptSchool} />
            ))}
          </ul>
        )}
        {pages > 1 ? (
          <nav className="flex gap-2">
            {page > 1 ? (
              <Link className="inline-flex min-h-11 items-center underline" href={`/admin/fees/online?status=${status ?? ""}&page=${page - 1}`}>
                ←
              </Link>
            ) : null}
            {page < pages ? (
              <Link className="inline-flex min-h-11 items-center underline" href={`/admin/fees/online?status=${status ?? ""}&page=${page + 1}`}>
                →
              </Link>
            ) : null}
          </nav>
        ) : null}
      </section>
    </div>
  );
}

async function SubmissionCard({ sub, school }: { sub: OnlineSubmission; school: ReceiptSchool }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const proofHref = `/admin/fees/online/proof?submission=${sub.id}`;
  return (
    <li className="flex flex-col gap-3 rounded-xl border bg-card p-4 shadow-sm" data-testid="online-submission">
      <div className="flex flex-wrap items-center gap-2">
        <span className="min-w-0 flex-1 break-words text-base font-semibold">
          {sub.student_name} <span className="text-sm font-normal text-muted-foreground">({sub.admission_no})</span>
        </span>
        <Pill tone={statusTone(sub.status)}>{t(statusKey(sub.status))}</Pill>
        <span className="text-base font-bold">{formatRupees(sub.amount_minor)}</span>
      </div>
      <p className="text-sm text-muted-foreground">
        {t(methodKey(sub.method))} · {t("of.reference")}: <span className="break-all font-medium text-foreground">{sub.reference}</span>
        {" · "}
        {t("of.paidOn")} {formatDate(sub.paid_on, locale)}
        {" · "}
        {t("of.challan")} {sub.challan_no} ({sub.period})
        {sub.class_label ? ` · ${sub.class_label}` : ""}
        {sub.payer_name ? ` · ${t("of.payer")} ${sub.payer_name}` : ""}
        {sub.payer_phone ? (
          <>
            {" · "}
            <span dir="ltr">{sub.payer_phone}</span>
          </>
        ) : null}
        {sub.receipt_no ? ` · ${t("of.receipt", { no: sub.receipt_no })}` : ""}
      </p>
      {isMaskedContact(sub.payer_phone) ? (
        <p className="text-sm text-muted-foreground" data-testid="payer-phone-masked-note">
          {t("of.maskedNote")}
        </p>
      ) : null}
      {sub.decision_reason ? (
        <p className="text-sm">
          {t("of.reason")}: {sub.decision_reason}
        </p>
      ) : null}
      {sub.proof_content_type.startsWith("image/") ? (
        // eslint-disable-next-line @next/next/no-img-element -- proof bytes via our route, no-store
        <img src={proofHref} alt={t("of.viewProof")} className="max-h-80 w-auto max-w-full rounded-lg border object-contain" />
      ) : null}
      <div className="flex flex-wrap items-start gap-3">
        <a
          href={proofHref}
          target="_blank"
          rel="noreferrer"
          className="inline-flex min-h-11 items-center rounded-md border px-3 text-sm font-medium"
        >
          {t("of.viewProof")}
        </a>
        {sub.can_verify ? (
          <div className="flex min-w-56 flex-1 flex-col gap-3">
            <VerifyForm submissionId={sub.id} />
            <ReasonForm submissionId={sub.id} kind="reject" />
          </div>
        ) : null}
        {sub.can_reverse ? (
          <div className="min-w-56 flex-1">
            <ReasonForm submissionId={sub.id} kind="reverse" />
          </div>
        ) : null}
      </div>
      <ReceiptPrint school={school} sub={sub} />
    </li>
  );
}
