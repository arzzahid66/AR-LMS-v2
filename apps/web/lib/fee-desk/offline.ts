// For forms using useActionState: a dropped connection rejects the server action itself, which would
// replace the page with the error screen and lose what was typed. Return it as a form error instead.
import { unstable_rethrow } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import type { Translate } from "@/lib/i18n";
import type { MessageKey } from "@/messages/en";

type Action = (prev: AuthFormState, fd: FormData) => Promise<AuthFormState>;

// `t` is the caller's useT() (LocaleProvider: cookie choice, else the school's
// default_locale) — a bare getT() here read only the cookie, so a no-cookie
// Urdu-default school got this one message in English on an Urdu screen.
export const keepOnFailure =
  (t: Translate, action: Action, message: MessageKey = "sch.err.unavailable"): Action =>
  async (prev, fd) => {
    try {
      return await action(prev, fd);
    } catch (e) {
      unstable_rethrow(e);
      const values = Object.fromEntries([...fd].filter((x): x is [string, string] => typeof x[1] === "string"));
      return { error: t(message), values };
    }
  };
