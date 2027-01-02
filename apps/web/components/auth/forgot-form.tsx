"use client";

import { useT } from "@/components/locale-provider";
import { useEffect, useMemo, useState } from "react";
import { AuthInput, FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { forgotPassword, resetPasswordOtp } from "@/lib/auth/actions";
import { PASSWORD_MIN, forgotSchema, resetPasswordOtpSchema } from "@/lib/auth/schemas";

const RESEND_COOLDOWN_SECONDS = 30;

/**
 * Forgot password in two steps on one screen: username-or-email, then the
 * 6-digit code from the email plus a new password. Step 1 answers the same
 * whether or not the account exists (no user enumeration).
 */
export function ForgotForm() {
  const t = useT();
  const forgot = useAuthForm(forgotPassword, useMemo(() => forgotSchema(t), [t]));
  const reset = useAuthForm(resetPasswordOtp, useMemo(() => resetPasswordOtpSchema(t), [t]));
  const resend = useAuthForm(forgotPassword, useMemo(() => forgotSchema(t), [t]));

  // Step 2 shows when step 1 answered 202, unless the user went back to
  // change what they typed (that exact answer is then ignored).
  const [backFor, setBackFor] = useState<object | null>(null);
  const [resendBaseline, setResendBaseline] = useState<object | null>(null);
  const [resendReadyAt, setResendReadyAt] = useState(0);
  const [now, setNow] = useState(() => Date.now());
  const username = forgot.state.step === "code" ? (forgot.state.values?.username ?? "") : "";
  const step = username && backFor !== forgot.state ? 2 : 1;
  const resent = resend.state.step === "code" && resend.state !== resendBaseline;
  const cooldown = Math.max(0, Math.ceil((resendReadyAt - now) / 1000));

  useEffect(() => {
    if (cooldown <= 0) return;
    const timer = setInterval(() => setNow(Date.now()), 500);
    return () => clearInterval(timer);
  }, [cooldown]);

  if (reset.state.done) {
    return (
      <div className="mt-4 flex flex-col gap-3">
        <p role="status" className="rounded-md bg-success px-3 py-2 text-sm text-success-foreground">
          {t("auth.reset.done")}
        </p>
        <a href="/login" className="flex min-h-11 items-center justify-center rounded-md bg-primary px-4 text-sm font-medium text-primary-foreground">
          {t("auth.signIn")}
        </a>
      </div>
    );
  }

  if (step === 2) {
    return (
      <div className="mt-4 flex flex-col gap-3">
        <p className="text-sm font-medium text-muted-foreground">{t("auth.forgot.step", { step: "2" })}</p>
        <h2 className="text-base font-semibold">{t("auth.forgot.codeTitle")}</h2>
        <p role="status" className="rounded-md bg-success px-3 py-2 text-sm text-success-foreground">
          {resent ? t("auth.forgot.resent") : t("auth.forgot.sent")}
        </p>
        <p className="flex flex-col items-start text-sm text-muted-foreground [overflow-wrap:anywhere]">
          {t("auth.forgot.youEntered", { username })}
          <button type="button" onClick={() => setBackFor(forgot.state)} className="-my-2 min-h-11 font-medium text-foreground underline underline-offset-4">
            {t("auth.forgot.changeIdentifier")}
          </button>
        </p>
        <form action={reset.formAction} onSubmit={reset.onSubmit} noValidate className="flex flex-col gap-3">
          <FormAlert message={reset.formError} />
          <input type="hidden" name="username" value={username} />
          <AuthInput
            name="code"
            label={t("auth.forgot.code")}
            hint={t("auth.forgot.codeHint")}
            inputMode="numeric"
            autoComplete="one-time-code"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            maxLength={8}
            dir="ltr"
            placeholder="123456"
            className={`${fieldClass} min-h-14 text-center text-2xl font-semibold tracking-[0.45em] placeholder:font-normal placeholder:text-muted-foreground/50`}
            defaultValue={reset.state.values?.code}
            error={reset.errors.code}
          />
          <AuthInput
            name="new_password"
            type="password"
            label={t("auth.change.new")}
            autoComplete="new-password"
            hint={t("auth.change.hint", { min: String(PASSWORD_MIN) })}
            error={reset.errors.new_password}
          />
          <AuthInput name="confirm_password" type="password" label={t("auth.change.confirm")} autoComplete="new-password" error={reset.errors.confirm_password} />
          <Button type="submit" className="w-full" disabled={reset.pending}>
            {reset.pending ? t("auth.saving") : t("auth.forgot.setPassword")}
          </Button>
        </form>
        <form
          action={resend.formAction}
          onSubmit={(event) => {
            resend.onSubmit(event);
            setNow(Date.now());
            setResendReadyAt(Date.now() + RESEND_COOLDOWN_SECONDS * 1000);
          }}
          noValidate
          className="flex flex-col gap-3"
        >
          <FormAlert message={resend.formError} />
          <input type="hidden" name="username" value={username} />
          <Button type="submit" variant="outline" className="w-full" disabled={resend.pending || cooldown > 0}>
            {resend.pending
              ? t("auth.sending")
              : cooldown > 0
                ? t("auth.forgot.resendWait", { seconds: String(cooldown) })
                : t("auth.forgot.resend")}
          </Button>
          <a href="/login" className="flex min-h-11 items-center justify-center text-sm underline underline-offset-4">
            {t("auth.backToLogin")}
          </a>
        </form>
      </div>
    );
  }

  return (
    <form
      action={forgot.formAction}
      onSubmit={(event) => {
        forgot.onSubmit(event);
        setResendBaseline(resend.state);
        setNow(Date.now());
        setResendReadyAt(Date.now() + RESEND_COOLDOWN_SECONDS * 1000);
      }}
      noValidate
      className="mt-4 flex flex-col gap-3"
    >
      <p className="text-sm font-medium text-muted-foreground">{t("auth.forgot.step", { step: "1" })}</p>
      <FormAlert message={forgot.formError} />
      <AuthInput
        name="username"
        label={t("auth.forgot.identifier")}
        hint={t("auth.forgot.identifierHint")}
        autoComplete="username"
        autoCapitalize="none"
        autoCorrect="off"
        spellCheck={false}
        defaultValue={forgot.state.values?.username}
        error={forgot.errors.username}
      />
      <Button type="submit" className="w-full" disabled={forgot.pending}>
        {forgot.pending ? t("auth.sending") : t("auth.forgot.submit")}
      </Button>
      <a href="/login" className="flex min-h-11 items-center justify-center text-sm underline underline-offset-4">
        {t("auth.backToLogin")}
      </a>
    </form>
  );
}
