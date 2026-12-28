import Link from "next/link";
import { notFound } from "next/navigation";
import type { ReactNode } from "react";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { getT } from "@/lib/i18n";
import type { SResult } from "@/lib/school/api";
import { cn } from "@/lib/utils";

export function PageHeader({ title, description, back }: { title: string; description?: string; back?: { href: string; label: string; prefetch?: boolean } }) {
  return (
    <div className="mb-4 flex flex-col gap-1">
      {back ? (
        <Link href={back.href} prefetch={back.prefetch} className="inline-flex min-h-11 items-center text-sm font-medium underline">
          {back.label}
        </Link>
      ) : null}
      <h1 className="break-words text-[22px] font-bold leading-tight tracking-tight">{title}</h1>
      {description ? <p className="text-sm text-muted-foreground">{description}</p> : null}
    </div>
  );
}

export function NoAccess() {
  const t = getT();
  return (
    <Card role="alert">
      <CardTitle>{t("sch.noAccess.title")}</CardTitle>
      <CardDescription>{t("sch.noAccess.body")}</CardDescription>
    </Card>
  );
}

/** Shown instead of a page whose data call did not return 200: no access, gone (404) or server down. */
export function LoadProblem({ result }: { result: Exclude<SResult<unknown>, { kind: "ok" }> }) {
  const t = getT();
  if (result.kind === "not_found") notFound();
  if (result.kind === "forbidden") return <NoAccess />;
  return (
    <Card role="alert">
      <CardTitle>{t("sch.loadFailed.title")}</CardTitle>
      <CardDescription>{t("sch.loadFailed.body")}</CardDescription>
    </Card>
  );
}

export function Pill({
  children,
  tone = "muted",
  className,
  "data-testid": testId,
}: {
  children: ReactNode;
  tone?: "muted" | "good" | "warn";
  className?: string;
  "data-testid"?: string;
}) {
  return (
    <span
      data-testid={testId}
      className={cn(
        "inline-flex shrink-0 items-center rounded-full px-2.5 py-1 text-xs font-semibold ring-1 ring-inset ring-black/5",
        tone === "good" && "bg-success text-success-foreground",
        tone === "warn" && "bg-warning text-warning-foreground",
        tone === "muted" && "bg-muted text-foreground",
        className,
      )}
    >
      {children}
    </span>
  );
}

/** A list row that opens a detail page (whole row is the tap target, at least 44px tall). */
export function RowLink({ href, children }: { href: string; children: ReactNode }) {
  return (
    <Link href={href} className="card-hover flex min-h-11 cursor-pointer flex-col gap-1 rounded-2xl border bg-card p-4 text-card-foreground shadow-[var(--shadow-card)] hover:bg-muted/40">
      {children}
    </Link>
  );
}
