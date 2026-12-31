"use client";

import { Button } from "@/components/ui/button";
import { useT } from "@/components/locale-provider";

export function PrintButton({ label }: { label?: string }) {
  const t = useT();
  return (
    <Button type="button" onClick={() => window.print()}>
      {label ?? t("fd.receipt.print")}
    </Button>
  );
}
