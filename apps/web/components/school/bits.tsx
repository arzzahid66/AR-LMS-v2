import Link from "next/link";
import type { ReactNode } from "react";
import { cn } from "@/lib/utils";

export function PageHeader({ title, description, back, className }: { title: string; description?: string; back?: { href: string; label: string; prefetch?: boolean }; className?: string }) {
  return (
    <div className={cn("mb-4 flex flex-col gap-1", className)}>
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
export function RowLink({ href, children, className }: { href: string; children: ReactNode; className?: string }) {
  return (
    <Link href={href} className={cn("card-hover flex min-h-11 cursor-pointer flex-col gap-1 rounded-2xl border bg-card p-4 text-card-foreground shadow-[var(--shadow-card)] hover:bg-muted/40", className)}>
      {children}
    </Link>
  );
}
