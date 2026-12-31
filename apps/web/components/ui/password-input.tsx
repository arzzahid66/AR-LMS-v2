"use client";

import { useT } from "@/components/locale-provider";
import { useState, type InputHTMLAttributes } from "react";
import { fieldClass } from "@/components/ui/field";
import { cn } from "@/lib/utils";

export function EyeIcon({ open, className }: { open: boolean; className?: string }) {
  return (
    <svg
      aria-hidden="true"
      viewBox="0 0 24 24"
      className={cn("size-5", className)}
      fill="none"
      stroke="currentColor"
      strokeWidth="1.8"
      strokeLinecap="round"
      strokeLinejoin="round"
    >
      <path d="M2.5 12S6 5 12 5s9.5 7 9.5 7-3.5 7-9.5 7-9.5-7-9.5-7z" />
      <circle cx="12" cy="12" r="3" />
      {open ? null : <path d="m4 4 16 16" />}
    </svg>
  );
}

/**
 * Password field with a show/hide eye. Hidden by default; the toggle only
 * flips the input type — the value is never copied into state or logged, and
 * name/autoComplete pass through untouched for password managers.
 */
export function PasswordInput({ className, ...props }: Omit<InputHTMLAttributes<HTMLInputElement>, "type">) {
  const t = useT();
  const [visible, setVisible] = useState(false);
  return (
    <span className="relative block">
      <input {...props} type={visible ? "text" : "password"} className={cn(fieldClass, "pe-12", className)} />
      <button
        type="button"
        aria-label={visible ? t("auth.hidePassword") : t("auth.showPassword")}
        aria-pressed={visible}
        data-testid="password-eye"
        onClick={() => setVisible((v) => !v)}
        className="absolute end-0 top-0 flex size-11 cursor-pointer items-center justify-center rounded-lg text-muted-foreground outline-none transition-colors duration-150 hover:bg-muted/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <EyeIcon open={visible} />
      </button>
    </span>
  );
}

/**
 * A one-time secret shown on screen (a generated temporary password): an eye
 * to hide/reveal it. Shown by default — the office must read/copy it once;
 * the value itself is rendered only while revealed.
 */
export function SecretValue({
  value,
  testId = "temp-password",
  className,
}: {
  value: string;
  testId?: string;
  className?: string;
}) {
  const t = useT();
  const [visible, setVisible] = useState(true);
  return (
    <span className="inline-flex max-w-full items-center gap-1">
      <code
        data-testid={testId}
        aria-label={visible ? undefined : t("auth.hidePassword")}
        className={cn("min-w-0 rounded-md border bg-muted px-3 py-2 font-mono text-base break-all", className)}
      >
        {visible ? value : "••••••••••"}
      </code>
      <button
        type="button"
        aria-label={visible ? t("auth.hidePassword") : t("auth.showPassword")}
        aria-pressed={visible}
        data-testid="password-eye"
        onClick={() => setVisible((v) => !v)}
        className="flex size-11 shrink-0 items-center justify-center rounded-md text-muted-foreground outline-none transition-colors hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring"
      >
        <EyeIcon open={visible} />
      </button>
    </span>
  );
}
