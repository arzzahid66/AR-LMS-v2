"use client";

import { useT } from "@/components/locale-provider";

/**
 * The school code people type (FSS01), shown plainly everywhere the Super Admin
 * or a parent needs to read it back: mono, bold, base size, always LTR so the
 * code itself never flips in Urdu. `label`: "school" = "School code:",
 * "code" = "Code" (login page, under the school name), "none" = chip only.
 */
export function SchoolCodeChip({ code, label = "school" }: { code: string; label?: "school" | "code" | "none" }) {
  const t = useT();
  return (
    <span className="inline-flex flex-wrap items-center gap-1.5 text-sm">
      {label === "school" ? <span className="font-medium">{t("schoolCode.label")}:</span> : null}
      {label === "code" ? <span aria-hidden="true">·</span> : null}
      {label === "code" ? <span className="font-medium">{t("login.code")}</span> : null}
      <span dir="ltr" className="rounded-md border bg-muted px-2 py-0.5 font-mono text-base font-bold tracking-wide">
        {code}
      </span>
    </span>
  );
}
