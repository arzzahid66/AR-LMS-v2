"use client";

import { useT } from "@/components/locale-provider";
import { PdfDownload } from "@/components/fee-desk/pdf-button";
import { challanPdfHref, parentPdfErrorKey } from "@/lib/parent/views";

export function ParentPdfButton({ child, challan }: { child: string; challan: string }) {
  const t = useT();
  return (
    <PdfDownload
      href={challanPdfHref(child, challan)}
      label={t("pdf.challan")}
      variant="default"
      waitText={t("pp.pdf.wait")}
      retryLabel={t("pp.pdf.retry")}
      errorText={(status) => t(parentPdfErrorKey(status))}
      slowText={t("pp.pdf.slow")}
    />
  );
}
