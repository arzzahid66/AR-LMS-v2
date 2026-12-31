"use client";

import { useLocale, useT } from "@/components/locale-provider";
import { useSyncExternalStore } from "react";
import { createPortal } from "react-dom";
import QRCode from "react-qr-code";
import { SchoolLogo } from "@/components/branding/school-logo";
import { Button } from "@/components/ui/button";
import { verifyUrl, type IssuedCertificate } from "@/lib/certificates/rules";
import { formatDate } from "@/lib/format";
import { cn } from "@/lib/utils";

export type CertSchool = { name: string; shortName: string; logoUrl: string | null; slug: string };

/** One certificate face: school branding, heading, rendered wording, serial,
 *  date, signature line and the QR verification code. */
export function CertificateFace({ school, cert }: { school: CertSchool; cert: IssuedCertificate }) {
  const t = useT();
  const locale = useLocale() ?? "en";
  const origin = useSyncExternalStore(
    () => () => {},
    () => window.location.origin,
    () => "",
  );
  const landscape = cert.orientation === "landscape";
  return (
    <div
      data-testid="certificate-face"
      className={cn(
        "cert-face relative flex w-full flex-col bg-white text-neutral-900 shadow-sm",
        landscape ? "aspect-[297/210]" : "aspect-[210/297]",
      )}
    >
      <div className="pointer-events-none absolute inset-3 rounded-sm border-2 border-primary/70" aria-hidden="true" />
      <div className="pointer-events-none absolute inset-4 rounded-sm border border-primary/30" aria-hidden="true" />
      <div className="relative flex flex-1 flex-col items-center px-[7%] py-[5%] text-center">
        <SchoolLogo name={school.shortName || school.name} logoUrl={school.logoUrl} size={56} />
        <p className="mt-2 text-[clamp(15px,2.6vw,26px)] font-bold leading-tight text-primary">{school.name}</p>
        <div className="mt-2 h-1 w-28 rounded-full bg-[image:var(--primary-gradient)]" aria-hidden="true" />
        <h3 dir="auto" className="mt-[3%] text-[clamp(16px,3vw,30px)] font-bold uppercase tracking-wide">{cert.title}</h3>
        {/* dir=auto: the wording is the school's own template language, so an
            English certificate on an Urdu screen (and the reverse) keeps
            its reading order instead of the page direction. */}
        <p dir="auto" className="mt-[3%] max-w-[92%] whitespace-pre-wrap text-[clamp(12px,1.9vw,19px)] leading-relaxed">
          {cert.body}
        </p>
        <div className="mt-auto flex w-full items-end justify-between gap-4 pt-4 text-start">
          <div className="text-[clamp(10px,1.4vw,14px)] leading-relaxed text-neutral-700">
            <p>
              {t("cert.serial")} <span className="font-semibold text-neutral-900">{cert.serial_no}</span>
            </p>
            <p>
              {t("cert.date")} <span className="font-semibold text-neutral-900">{formatDate(cert.issued_on, locale)}</span>
            </p>
            {cert.status === "revoked" ? (
              <p className="font-bold uppercase text-red-700">{t("cert.statusRevoked")}</p>
            ) : null}
          </div>
          <div className="flex flex-col items-center gap-1">
            {origin ? (
              <QRCode value={verifyUrl(origin, cert.verify_code, school.slug)} size={84} />
            ) : (
              <span className="block h-[84px] w-[84px]" aria-hidden="true" />
            )}
            <span className="max-w-28 text-center text-[10px] leading-tight text-neutral-600">
              {t("cert.verifyHint")}
            </span>
          </div>
          <div className="text-center text-[clamp(10px,1.4vw,14px)] text-neutral-700">
            <div className="mb-1 h-8 w-36 border-b border-neutral-400" aria-hidden="true" />
            <p>{t("cert.signature")}</p>
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * Print sheet for one certificate: screen preview + a body-level print copy
 * (the .idcard-print-root pattern) so paper gets exactly one A4 page in the
 * certificate's orientation (`.cert-print-root` in globals.css). The verify
 * code is recomputable, so reprinting is always safe.
 */
export function CertificatePrint({
  school,
  cert,
  onClose,
}: {
  school: CertSchool;
  cert: IssuedCertificate;
  onClose: () => void;
}) {
  const t = useT();
  const mounted = useSyncExternalStore(
    () => () => {},
    () => true,
    () => false,
  );
  return (
    <div className="flex flex-col gap-3" data-testid="certificate-print">
      <div className="rounded-xl border border-s-4 border-s-primary bg-card p-4 shadow-sm print:hidden">
        <h3 className="text-base font-semibold">{t("cert.printTitle")}</h3>
        <p role="status" className="mt-1 text-sm text-muted-foreground">
          {t("cert.printDesc")}
        </p>
        <div className="mt-3 flex flex-wrap gap-2">
          <Button type="button" className="min-h-11 px-6" onClick={() => window.print()}>
            {t("cert.printBtn")}
          </Button>
          <Button type="button" variant="outline" className="min-h-11" onClick={onClose}>
            {t("cert.printDone")}
          </Button>
        </div>
      </div>
      <div className="overflow-x-auto print:hidden">
        <div className={cert.orientation === "landscape" ? "min-w-[560px]" : "mx-auto max-w-[520px]"}>
          <CertificateFace school={school} cert={cert} />
        </div>
      </div>
      {mounted
        ? createPortal(
            <div className={cn("cert-print-root", cert.orientation === "landscape" ? "cert-landscape" : "cert-portrait")}>
              <CertificateFace school={school} cert={cert} />
            </div>,
            document.body,
          )
        : null}
    </div>
  );
}
