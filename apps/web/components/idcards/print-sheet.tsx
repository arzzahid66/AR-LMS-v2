"use client";

import { useLocale, useT } from "@/components/locale-provider";
import { memo, useEffect, useState } from "react";
import { createPortal } from "react-dom";
import QRCode from "react-qr-code";
import { SchoolLogo } from "@/components/branding/school-logo";
import { Button } from "@/components/ui/button";
import { formatDate } from "@/lib/format";
import { cardClassLine, personNoKey, type IssuedCard } from "@/lib/idcards/rules";
import { cn } from "@/lib/utils";

export type PrintSchool = { name: string; shortName: string; logoUrl: string | null };

/** One issued card plus an optional detail line the picker knew (roll no. /
 *  designation), which the issue answer itself does not carry. */
export type PrintCard = IssuedCard & { detail?: string };

/**
 * The print sheet shown immediately after issue / bulk / regenerate: the
 * token exists only in this answer, so the sheet warns before closing and
 * the browser asks before leaving the page. Cards are CR80-ish (86 × 54 mm),
 * 2 across on A4, cut along the dashed lines (`.idcard-sheet` in globals.css).
 */
export function PrintSheet({
  school,
  cards,
  skipped,
  onClose,
}: {
  school: PrintSchool;
  cards: PrintCard[];
  skipped: number;
  onClose: () => void;
}) {
  const t = useT();
  const [armed, setArmed] = useState(false);

  // Leaving now loses the only copy of these QR codes: make the browser ask.
  useEffect(() => {
    const warn = (event: BeforeUnloadEvent) => event.preventDefault();
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, []);

  if (cards.length === 0) {
    return (
      <div className="rounded-xl border border-s-4 border-s-primary bg-card p-4 shadow-sm print:hidden" data-testid="idcard-print-sheet">
        <p role="status" className="text-sm font-medium">
          {t("id.printCount", {
            count: "0",
            skipped: skipped > 0 ? t("id.printSkipped", { skipped: String(skipped) }) : "",
          })}
        </p>
        <Button type="button" variant="outline" className="mt-3" onClick={onClose}>
          {t("id.printDone")}
        </Button>
      </div>
    );
  }

  return (
    <div className="flex flex-col gap-3" data-testid="idcard-print-sheet">
      <div className="rounded-xl border border-s-4 border-s-primary bg-card p-4 shadow-sm print:hidden">
        <h3 className="text-base font-semibold">{t("id.printTitle")}</h3>
        <p role="alert" className="mt-1 text-sm font-medium text-danger-foreground">
          {t("id.printWarn")}
        </p>
        <p role="status" className="mt-1 text-sm text-muted-foreground">
          {t("id.printCount", {
            count: String(cards.length),
            skipped: skipped > 0 ? t("id.printSkipped", { skipped: String(skipped) }) : "",
          })}
          {" · "}
          {t("id.printHint")}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" className="px-6" onClick={() => window.print()}>
            {t("id.printBtn")}
          </Button>
          <Button
            type="button"
            variant={armed ? "default" : "outline"}
            onClick={() => (armed ? onClose() : setArmed(true))}
            onBlur={() => setArmed(false)}
          >
            {armed ? t("id.printDoneConfirm") : t("id.printDone")}
          </Button>
        </div>
      </div>

      {/* content-visibility: a bulk sheet can hold hundreds of faces; the
          phone only lays out/paints the ones near the screen. */}
      <div className="idcard-sheet grid grid-cols-1 justify-items-center gap-3 sm:grid-cols-2 [&_.idcard-face]:[content-visibility:auto]">
        {cards.map((card) => (
          <IdCardFace key={card.id} school={school} card={card} />
        ))}
      </div>
      {/* Print copy at body level (the .print-slip pattern): on paper it
          replaces the whole page, so the embedded sheet never clips. */}
      {createPortal(
        <div className="idcard-print-root" aria-hidden="true">
          {cards.map((card) => (
            <IdCardFace key={card.id} school={school} card={card} />
          ))}
        </div>,
        document.body,
      )}
    </div>
  );
}

/** One card face: school header in its colours, person, QR + manual code.
 *  Memoised: arming the close button re-renders the sheet, and a bulk sheet
 *  must not re-encode hundreds of QR codes for that. */
const IdCardFace = memo(function IdCardFace({ school, card }: { school: PrintSchool; card: PrintCard }) {
  const t = useT();
  const locale = useLocale() ?? "en";
  const detail = card.detail?.trim() ? card.detail.trim() : cardClassLine(card, t);
  return (
    <article
      aria-label={`${card.person_name} · ${t(personNoKey(card.person_type), { no: card.person_no })}`}
      data-testid="idcard-face"
      className={cn(
        "idcard-face flex w-full max-w-[86mm] flex-col overflow-hidden rounded-[3mm] border border-dashed border-neutral-400 bg-white text-neutral-900 shadow-sm",
        "h-[54mm]",
      )}
    >
      <header className="flex items-center gap-2 bg-primary bg-[image:var(--primary-gradient)] px-[3mm] py-[2mm] text-primary-foreground">
        <SchoolLogo name={school.shortName} logoUrl={school.logoUrl} size={28} className="rounded bg-white" />
        <p className="min-w-0 flex-1 truncate text-[11pt] font-bold leading-tight">{school.name}</p>
        <span className="shrink-0 rounded-full bg-white/20 px-2 py-0.5 text-[7pt] font-bold tracking-widest">
          {t(card.person_type === "student" ? "id.cardStudent" : "id.cardStaff")}
        </span>
      </header>
      <div className="flex min-h-0 flex-1 items-stretch gap-[3mm] px-[3mm] py-[2mm]">
        <div className="flex min-w-0 flex-1 flex-col">
          <p className="break-words text-[13pt] font-bold leading-tight">
            <bdi>{card.person_name}</bdi>
          </p>
          <p className="mt-[1mm] break-words text-[9pt] font-medium leading-snug text-neutral-700">{detail}</p>
          <p className="text-[9pt] leading-snug text-neutral-700">
            {t(personNoKey(card.person_type), { no: card.person_no })}
            {" · "}
            {card.branch_name}
          </p>
          <div className="mt-auto">
            <p className="text-[7pt] font-medium uppercase tracking-wide text-neutral-500">{t("id.manualCode")}</p>
            <p className="font-mono text-[11pt] font-bold tracking-wider" dir="ltr">
              {card.manual_code}
            </p>
            {card.expires_on ? (
              <p className="text-[7.5pt] text-neutral-500">{t("id.expiresOn", { date: formatDate(card.expires_on, locale) })}</p>
            ) : null}
          </div>
        </div>
        <div className="flex shrink-0 items-center">
          <div className="rounded-[1.5mm] border border-neutral-200 bg-white p-[1.5mm]" data-testid="idcard-qr">
            <QRCode value={card.token} size={256} level="M" bgColor="#ffffff" fgColor="#000000" style={{ width: "24mm", height: "24mm" }} />
          </div>
        </div>
      </div>
    </article>
  );
});
