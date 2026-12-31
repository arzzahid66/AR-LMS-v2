"use client";

import { useLinkStatus } from "next/link";
import { useT } from "@/components/locale-provider";

/**
 * Inside a <Link> (which must be `relative`): shows the tap was taken. Another child, month or page of the
 * same screen does not show loading.tsx, so on a slow network nothing else would change.
 */
export function LinkPending() {
  const t = useT();
  if (!useLinkStatus().pending) return null;
  return (
    <span role="status" className="absolute inset-0 animate-pulse rounded-[inherit] bg-current opacity-20">
      <span className="sr-only">{t("app.loading")}</span>
    </span>
  );
}
