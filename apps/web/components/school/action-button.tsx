"use client";

import { useT } from "@/components/locale-provider";
import { useActionState, useState } from "react";
import { FormAlert } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { initialAuthState, type AuthFormState } from "@/lib/auth/form-state";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import type { MessageKey } from "@/messages/en";

type Action = (prev: AuthFormState, formData: FormData) => Promise<AuthFormState>;

/**
 * A one-button form for a server action (disable user, remove role, set current, ...). `confirm` makes the
 * first tap arm the button and the second one submit (no browser dialogs). The server's refusal shows below.
 */
export function ActionButton({
  action,
  fields,
  label,
  pendingLabel,
  variant = "outline",
  size,
  confirm = false,
  danger = false,
  lostMessage,
}: {
  action: Action;
  fields: Record<string, string>;
  label: string;
  pendingLabel?: string;
  variant?: "default" | "outline" | "ghost";
  size?: "default" | "sm";
  confirm?: boolean;
  /** Destructive action (delete/cancel/remove): the armed confirm wears danger, not brand. */
  danger?: boolean;
  /** Keep the page when the answer is lost, and say this instead. */
  lostMessage?: MessageKey;
}) {
  const t = useT();
  const [state, formAction, pending] = useActionState(lostMessage ? keepOnFailure(t, action, lostMessage) : action, initialAuthState);
  const [armed, setArmed] = useState(false);
  return (
    <form
      action={formAction}
      onSubmit={(event) => {
        if (confirm && !armed) {
          event.preventDefault();
          setArmed(true);
        }
      }}
      className="flex flex-col gap-2"
    >
      {Object.entries(fields).map(([name, value]) => (
        <input key={name} type="hidden" name={name} value={value} />
      ))}
      <Button type="submit" variant={armed ? (danger ? "destructive" : "default") : variant} size={size} disabled={pending} onBlur={() => setArmed(false)}>
        {pending ? (pendingLabel ?? t("sch.saving")) : armed ? t("sch.confirm") : label}
      </Button>
      <FormAlert message={state.error} />
    </form>
  );
}

/** "Saved." after a successful edit form. */
export function SavedNote({ done }: { done?: boolean }) {
  const t = useT();
  if (!done) return null;
  return (
    <p role="status" className="text-sm text-muted-foreground">
      {t("sch.saved")}
    </p>
  );
}
