"use client";

import { useT } from "@/components/locale-provider";
import { useRef, useState, type FormEvent } from "react";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { normalizeSchoolCode, schoolCodeHref } from "@/lib/school-code";
import { cn } from "@/lib/utils";

/**
 * Bare-link school picker: type the school code, land on /login?school=<code>
 * (a full load, so proxy.ts saves the school cookie and the school's own
 * branding/manifest take over). `attempted` is a code that was not found.
 */
export function SchoolCodeForm({ attempted }: { attempted?: string }) {
  const t = useT();
  const [value, setValue] = useState((attempted ?? "").toUpperCase());
  const [error, setError] = useState<string | undefined>(
    attempted ? t("schoolCode.err.notFound", { code: attempted.toUpperCase() }) : undefined,
  );
  const [opening, setOpening] = useState(false);
  const inputRef = useRef<HTMLInputElement>(null);

  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (!value.trim()) {
      setError(t("schoolCode.err.empty"));
      inputRef.current?.focus();
      return;
    }
    const code = normalizeSchoolCode(value);
    if (!code) {
      setError(t("schoolCode.err.invalid"));
      inputRef.current?.focus();
      return;
    }
    setError(undefined);
    setOpening(true);
    window.location.assign(schoolCodeHref(code));
  };

  return (
    <form onSubmit={submit} noValidate className="mt-1 flex flex-col gap-3">
      <div className="flex flex-col gap-1.5">
        <label htmlFor="school-code" className="text-sm font-semibold">
          {t("schoolCode.label")}
        </label>
        <input
          ref={inputRef}
          id="school-code"
          name="school"
          value={value}
          onChange={(event) => {
            setValue(event.target.value.toUpperCase());
            if (error) setError(undefined);
          }}
          placeholder={t("schoolCode.placeholder")}
          autoComplete="off"
          autoCapitalize="characters"
          dir="ltr"
          autoCorrect="off"
          spellCheck={false}
          enterKeyHint="go"
          aria-invalid={error ? true : undefined}
          aria-describedby={error ? "school-code-error" : "school-code-hint"}
          className={cn(fieldClass, "min-h-12 text-center font-mono text-lg font-bold tracking-widest uppercase placeholder:font-sans placeholder:text-base placeholder:font-normal placeholder:tracking-normal")}
        />
        {error ? (
          <p id="school-code-error" role="alert" className="rounded-lg border border-danger-foreground/30 bg-danger px-3 py-2 text-sm text-danger-foreground">
            {error}
          </p>
        ) : (
          <p id="school-code-hint" className="text-sm text-muted-foreground">
            {t("schoolCode.bodyUr")}
          </p>
        )}
      </div>
      <Button type="submit" disabled={opening} className="min-h-12 w-full text-base">
        {opening ? t("schoolCode.opening") : t("schoolCode.open")}
        <svg aria-hidden="true" viewBox="0 0 24 24" className="size-5 shrink-0 rtl:-scale-x-100" fill="none" stroke="currentColor" strokeWidth="2" strokeLinecap="round" strokeLinejoin="round">
          <path d="M5 12h14M13 6l6 6-6 6" />
        </svg>
      </Button>
      <p className="text-center text-[13px] leading-relaxed text-muted-foreground">{t("schoolCode.help")}</p>
    </form>
  );
}
