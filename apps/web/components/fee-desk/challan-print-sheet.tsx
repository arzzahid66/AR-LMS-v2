import type { components } from "@fss/api-client";
import { CHALLAN_COPIES, challanPrintModel } from "@/lib/fee-desk/challan-print";
import { formatDate, formatMonth } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { formatRupees } from "@/lib/money";
import type { ShellTenant } from "@/lib/tenant-map";
import { SchoolLogo } from "@/components/branding/school-logo";

type Challan = components["schemas"]["ChallanDetail"];

/**
 * One A4 landscape sheet, three copies (Bank / School / Parent), for the
 * browser's own print dialog (M6) — the no-PDF-renderer path. Screen shows a
 * scrollable true-size preview (works at 360px); @media print in globals.css
 * makes it fill the page exactly. School branding: the five tenant colours
 * arrive as CSS variables from the shell theme (primary/gradient header,
 * background tint, success payable box, warning due/void accents).
 */
export async function ChallanPrintSheet({ challan: c, school }: { challan: Challan; school: ShellTenant }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const model = challanPrintModel(c);
  const dense = c.items.length > 8;
  return (
    <div className="challan-scroll overflow-x-auto pb-2 print:overflow-visible print:pb-0">
      <div
        className={`challan-sheet grid grid-cols-3 bg-white text-black shadow-md print:shadow-none ${dense ? "text-[11px] leading-snug" : "text-[12.5px] leading-normal"}`}
        role="article"
        aria-label={t("fd.print.title")}
      >
        {CHALLAN_COPIES.map((copy) => (
          <section key={copy} className="challan-copy flex min-w-0 flex-col gap-2 border-dashed border-neutral-400 px-4 py-3 [&:not(:last-child)]:border-e">
            <p className="text-center font-bold uppercase tracking-widest">{t(`fd.print.${copy}`)}</p>
            <header className="flex items-center gap-2 rounded-md bg-[image:var(--primary-gradient)] px-2.5 py-2 text-[var(--primary-foreground)]">
              <SchoolLogo name={school.branding.short_name} logoUrl={school.branding.logo_url} size={36} className="rounded bg-white" />
              <div className="min-w-0">
                <p className="break-words font-bold leading-tight">{school.tenant.name}</p>
                <p className="text-[11px] opacity-90">{t("fd.challan.title")}</p>
              </div>
            </header>

            {model.banner ? (
              <p className={`rounded border-2 px-2 py-1 text-center font-bold ${model.banner === "void" ? "border-[var(--warning-color)] bg-[var(--warning)] text-[var(--warning-foreground)]" : "border-[var(--success-color)] bg-[var(--success)] text-[var(--success-foreground)]"}`}>
                {t(`fd.print.${model.banner}`)}
              </p>
            ) : null}
            {model.banner === "void" && c.void_reason ? (
              <p className="break-words text-[11px] text-neutral-600">{t("fd.print.voidReason", { reason: c.void_reason })}</p>
            ) : null}

            <table className="w-full border-collapse">
              <tbody>
                <Info label={t("fees.col.challan")} value={c.challan_no} strong />
                <Info label={t("fees.col.student")} value={c.student_name} strong />
                <Info label={t("fd.print.admission")} value={c.admission_no} />
                <Info label={t("fd.print.class")} value={`${c.class_name} - ${c.section_name}`} />
                <Info label={t("fd.print.month")} value={formatMonth(c.period, locale)} />
                <Info label={t("fd.print.issue")} value={formatDate(c.issue_date, locale)} />
                <tr>
                  <th className="w-[38%] py-0.5 pe-2 text-start align-top font-normal text-neutral-600">{t("fd.print.due")}</th>
                  <td className="py-0.5 align-top">
                    <span className="rounded bg-[var(--warning)] px-1.5 py-0.5 font-bold text-[var(--warning-foreground)]">{formatDate(c.due_date, locale)}</span>
                  </td>
                </tr>
              </tbody>
            </table>

            <table className="w-full border-collapse">
              <thead>
                <tr className="border-b border-black text-start">
                  <th className="py-1 text-start">{t("fd.print.fee")}</th>
                  <th className="py-1 text-end">{t("fd.print.amount")}</th>
                </tr>
              </thead>
              <tbody>
                {c.items.map((i) => (
                  <Line
                    key={`${i.fee_head_id}:${i.adjustment_id ?? ""}`}
                    label={i.adjustment_id ? t("fd.challan.discount", { head: i.description }) : i.description}
                    value={formatRupees(i.amount_minor)}
                  />
                ))}
                <Line label={t("fd.challan.monthTotal")} value={formatRupees(c.total_minor)} strong top />
                <Line label={t("fd.print.paidSoFar")} value={formatRupees(c.paid_minor)} />
                {c.status !== "void" ? <Line label={t("fd.print.balanceMonth")} value={formatRupees(c.balance_minor)} /> : null}
                {c.previous_balances.map((p) => (
                  <Line key={p.challan_id} label={`${formatMonth(p.period, locale)} (${p.challan_no})`} value={formatRupees(p.balance_minor)} muted />
                ))}
                <Line label={t("fd.print.previous")} value={formatRupees(c.previous_balance_minor)} />
              </tbody>
            </table>

            {model.payableMinor !== null ? (
              <p className="mt-auto flex items-baseline justify-between gap-2 rounded-md border-2 border-[var(--success-color)] bg-[var(--success)] px-2.5 py-1.5 font-bold text-[var(--success-foreground)]">
                <span>{t("fd.challan.payable")}</span>
                <span className="whitespace-nowrap text-[15px] tabular-nums">{formatRupees(model.payableMinor)}</span>
              </p>
            ) : (
              <p className="mt-auto rounded-md border-2 border-dashed border-[var(--warning-color)] px-2.5 py-1.5 text-center font-bold text-[var(--warning-foreground)]">
                {t("fd.print.void")}
              </p>
            )}
            <p className="text-[10.5px] text-neutral-500">{t("fd.print.asOf", { date: formatDate(new Date().toISOString().slice(0, 10), locale) })}</p>
            <p className="mt-6 w-3/5 border-t border-black pt-1 text-[10.5px] text-neutral-600">
              {copy === "parent" ? t("fd.print.receivedBy") : t("fd.print.signStamp")}
            </p>
          </section>
        ))}
      </div>
    </div>
  );
}

function Info({ label, value, strong }: { label: string; value: string; strong?: boolean }) {
  return (
    <tr>
      <th className="w-[38%] py-0.5 pe-2 text-start align-top font-normal text-neutral-600">{label}</th>
      <td className={`break-words py-0.5 align-top ${strong ? "font-bold" : ""}`}>{value}</td>
    </tr>
  );
}

function Line({ label, value, strong, top, muted }: { label: string; value: string; strong?: boolean; top?: boolean; muted?: boolean }) {
  return (
    <tr className={`${strong ? "font-bold" : ""} ${top ? "border-t border-black" : ""} ${muted ? "text-neutral-500" : ""}`}>
      <td className="break-words py-0.5 pe-2 align-top">{label}</td>
      <td className="whitespace-nowrap py-0.5 text-end align-top tabular-nums">{value}</td>
    </tr>
  );
}
