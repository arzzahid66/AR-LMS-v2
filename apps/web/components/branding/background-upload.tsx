"use client";

import { useT } from "@/components/locale-provider";
import { useActionState, useEffect, useRef, useState, type FormEvent } from "react";
import { FormAlert } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { initialAuthState, type AuthFormState } from "@/lib/auth/form-state";

type Action = (prev: AuthFormState, formData: FormData) => Promise<AuthFormState>;

const MAX_BYTES = 8 * 1024 * 1024;

/**
 * School background photo (Settings → Branding, school's own setting, never
 * Super Admin): ONE form, ONE save button for the photo + both switches.
 * Owner bug 2026-12-29: separate Upload / Save-choices buttons let the
 * switches save "successfully" while the picked photo was never uploaded.
 */
export function BackgroundUpload({
  backgroundUrl,
  hasBackground,
  onLogin,
  onApp,
  saveAction,
  removeAction,
}: {
  backgroundUrl: string | null;
  hasBackground: boolean;
  onLogin: boolean;
  onApp: boolean;
  saveAction: Action;
  removeAction: Action;
}) {
  const t = useT();
  const [saveState, saveFormAction, saving] = useActionState(saveAction, initialAuthState);
  const [removeState, removeFormAction, removing] = useActionState(removeAction, initialAuthState);
  const [preview, setPreview] = useState<string | null>(null);
  const [localError, setLocalError] = useState<string | undefined>();
  const fileRef = useRef<HTMLInputElement>(null);

  useEffect(() => () => {
    if (preview) URL.revokeObjectURL(preview);
  }, [preview]);

  const onPick = () => {
    const file = fileRef.current?.files?.[0];
    setLocalError(undefined);
    setPreview(file ? URL.createObjectURL(file) : null);
  };
  const onSubmit = (event: FormEvent<HTMLFormElement>) => {
    const file = fileRef.current?.files?.[0];
    const form = event.currentTarget;
    const wantsShow =
      (form.elements.namedItem("background_on_login") as HTMLInputElement)?.checked ||
      (form.elements.namedItem("background_on_app") as HTMLInputElement)?.checked;
    if (file && file.size === 0) {
      event.preventDefault();
      setLocalError(t("brand.errEmpty"));
    } else if (file && file.size > MAX_BYTES) {
      event.preventDefault();
      setLocalError(t("brand.bgErrSize"));
    } else if (file && !/^image\/(jpeg|png|webp)$/.test(file.type)) {
      event.preventDefault();
      setLocalError(t("brand.bgErrType"));
    } else if (!file && !hasBackground && wantsShow) {
      event.preventDefault();
      setLocalError(t("brand.bgErrNoPhoto"));
    }
  };
  const shown = preview ?? backgroundUrl;

  return (
    <div className="flex flex-col gap-3">
      <div>
        <p className="text-sm font-medium">{t("brand.bg")}</p>
        <p className="text-sm text-muted-foreground">{t("brand.bgHint")}</p>
      </div>
      {shown ? (
        // eslint-disable-next-line @next/next/no-img-element -- preview of the school photo
        <img src={shown} alt="" className="aspect-[16/7] w-full rounded-xl border object-cover object-center" />
      ) : (
        <p className="text-sm text-muted-foreground">{t("brand.bgNone")}</p>
      )}
      <FormAlert message={localError ?? saveState.error ?? removeState.error} />
      <form action={saveFormAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-2">
        <input type="hidden" name="has_background" value={hasBackground ? "1" : "0"} />
        <input
          ref={fileRef}
          type="file"
          name="background"
          accept="image/jpeg,image/png,image/webp"
          aria-label={t("brand.bg")}
          onChange={onPick}
          className="min-h-11 max-w-full text-sm file:mr-3 file:min-h-11 file:rounded-md file:border file:bg-muted file:px-3 file:text-sm file:font-medium"
        />
        <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-xl border px-3 py-2">
          <span className="text-sm font-medium">{t("brand.bgOnLogin")}</span>
          <input type="checkbox" name="background_on_login" defaultChecked={onLogin} className="h-6 w-6 shrink-0 accent-[var(--primary)]" />
        </label>
        <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-xl border px-3 py-2">
          <span className="text-sm font-medium">{t("brand.bgOnApp")}</span>
          <input type="checkbox" name="background_on_app" defaultChecked={onApp} className="h-6 w-6 shrink-0 accent-[var(--primary)]" />
        </label>
        <div>
          <Button type="submit" disabled={saving} className="min-h-11">
            {t("brand.bgSaveToggles")}
          </Button>
        </div>
      </form>
      {hasBackground ? (
        <form action={removeFormAction}>
          <Button type="submit" variant="outline" disabled={removing} className="min-h-11">
            {t("brand.bgRemove")}
          </Button>
        </form>
      ) : null}
      {saveState.done ? <p role="status" className="text-sm text-success-foreground">{t("brand.bgSaved")}</p> : null}
      {removeState.done ? <p role="status" className="text-sm text-success-foreground">{t("brand.bgRemoved")}</p> : null}
    </div>
  );
}
