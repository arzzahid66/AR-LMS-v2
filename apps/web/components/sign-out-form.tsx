"use client";

import { startTransition, useRef, type FormEvent, type ReactNode } from "react";
import { clearAllAttempts, hasAttempt } from "@/lib/fee-desk/attempt";
import { useT } from "@/components/locale-provider";
import { endPhone, markSigningOut, pushSupported } from "@/lib/parent/push";
import { clearPhoneCaches, ownerSchoolKey } from "@/lib/parent/pwa";
import { clearOwnQueueEntries, hasQueueEntries } from "@/lib/roll-call/offline";

/**
 * A sign-out button's form: forgets what this tab kept for the signed-in user. `owner` (school and user, API
 * mode) asks first when a payment of theirs still has no answer, or attendance is still queued on this phone
 * (M3 offline queue). Parent alerts on this phone end here too: the browser drops them first, so it works
 * when the server is down or the session has expired.
 */
export function SignOutForm({ action, owner, children }: { action: (formData: FormData) => Promise<void>; owner?: string; children: ReactNode }) {
  const t = useT();
  const leaving = useRef(false);
  const onSubmit = (event: FormEvent) => {
    // Without network the sign-out never leaves the browser: say so, someone else may use this phone next.
    if (!navigator.onLine) {
      event.preventDefault();
      markSigningOut();
      void clearPhoneCaches(ownerSchoolKey(owner));
      void endPhone(); // the phone may be handed over anyway
      return window.alert(t("shell.signOutOffline"));
    }
    if (owner && hasAttempt(owner) && !window.confirm(t("fd.pending.signOutConfirm"))) return event.preventDefault();
    if (owner && hasQueueEntries(owner) && !window.confirm(t("rc.offline.signOutConfirm"))) return event.preventDefault();
    clearAllAttempts();
    if (owner) clearOwnQueueEntries(owner);
    // Non-shell caches + install dismissal go with the login (the public shell may stay).
    // Always awaited before submitting, push supported or not: a racing navigation
    // could abort the clearing and leave caches for the next user of this phone.
    const cleared = clearPhoneCaches(ownerSchoolKey(owner));
    event.preventDefault();
    if (leaving.current) return;
    leaving.current = true;
    markSigningOut();
    const data = new FormData(event.currentTarget as HTMLFormElement);
    void Promise.all([pushSupported() ? endPhone() : Promise.resolve(null), cleared]).then(([endpoint]) => {
      if (endpoint) data.set("push_endpoint", endpoint);
      startTransition(async () => {
        try {
          await action(data);
        } finally {
          leaving.current = false;
        }
      });
    });
  };
  return (
    <form action={action} onSubmit={onSubmit}>
      {children}
    </form>
  );
}
