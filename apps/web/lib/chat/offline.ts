// Chat writes offline (PWA): a dropped connection rejects the server action itself,
// which would replace the thread with the error screen and lose the typed message.
// Plain fail instead: the page and the text stay, nothing is queued or stored on the
// phone, and the note says it may or may not have been sent (reload before retrying).
import { unstable_rethrow } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import type { Translate } from "@/lib/i18n";

type Action = (prev: AuthFormState, form: FormData) => Promise<AuthFormState>;

// `t` is the caller's useT() (LocaleProvider: cookie choice, else the school's
// default_locale) — a bare getT() here read only the cookie, so a no-cookie
// Urdu-default school got this one message in English on an Urdu screen.
export const orLost =
  (t: Translate, action: Action): Action =>
  async (prev, form) => {
    try {
      return await action(prev, form);
    } catch (error) {
      unstable_rethrow(error); // redirects (thread opened, sign-in) go on
      const values = Object.fromEntries([...form].filter((x): x is [string, string] => typeof x[1] === "string"));
      return { error: t("chat.err.lost"), values };
    }
  };
