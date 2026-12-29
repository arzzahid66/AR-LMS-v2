"use client";

import { useActionState, useEffect, useRef, useState, type FormEvent } from "react";
import { FormAlert } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { initialAuthState, type AuthFormState } from "@/lib/auth/form-state";
import { getT } from "@/lib/i18n";

type Action = (prev: AuthFormState, formData: FormData) => Promise<AuthFormState>;

const MAX_BYTES = 8 * 1024 * 1024;

/**
 * School background photo (Settings → Branding, school's own setting, never
 * Super Admin): upload one HD building photo, then two switches decide where
 * it shows — login background and/or app background after login. Both off (or
 * no photo) = neutral colour.
 */
export function BackgroundUpload({
  backgroundUrl,
  hasBackground,
  onLogin,
  onApp,
  uploadAction,
  removeAction,
  togglesAction,
}: {
  backgroundUrl: string | null;
  hasBackground: boolean;
  onLogin: boolean;
  onApp: boolean;
  uploadAction: Action;
  removeAction: Action;
  togglesAction: Action;
}) {
  const t = getT();
  const [uploadState, uploadFormAction, uploading] = useActionState(uploadAction, initialAuthState);
  const [removeState, removeFormAction, removing] = useActionState(removeAction, initialAuthState);
  const [toggleState, toggleFormAction, saving] = useActionState(togglesAction, initialAuthState);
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
    if (!file) {
      event.preventDefault();
      setLocalError(t("brand.bgErrPick"));
    } else if (file.size > MAX_BYTES) {
      event.preventDefault();
      setLocalError(t("brand.bgErrSize"));
    } else if (!/^image\/(jpeg|png|webp)$/.test(file.type)) {
      event.preventDefault();
      setLocalError(t("brand.bgErrType"));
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
      <FormAlert message={localError ?? uploadState.error ?? removeState.error ?? toggleState.error} />
      <form action={uploadFormAction} onSubmit={onSubmit} noValidate className="flex flex-wrap items-center gap-2">
        <input
          ref={fileRef}
          type="file"
          name="background"
          accept="image/jpeg,image/png,image/webp"
          aria-label={t("brand.bg")}
          onChange={onPick}
          className="min-h-11 max-w-full text-sm file:mr-3 file:min-h-11 file:rounded-md file:border file:bg-muted file:px-3 file:text-sm file:font-medium"
        />
        <Button type="submit" disabled={uploading} className="min-h-11">
          {hasBackground ? t("brand.bgReplace") : t("brand.bgUpload")}
        </Button>
      </form>
      <form action={toggleFormAction} className="flex flex-col gap-2">
        <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-xl border px-3 py-2">
          <span className="text-sm font-medium">{t("brand.bgOnLogin")}</span>
          <input type="checkbox" name="background_on_login" defaultChecked={onLogin} className="h-6 w-6 shrink-0 accent-[var(--primary)]" />
        </label>
        <label className="flex min-h-11 cursor-pointer items-center justify-between gap-3 rounded-xl border px-3 py-2">
          <span className="text-sm font-medium">{t("brand.bgOnApp")}</span>
          <input type="checkbox" name="background_on_app" defaultChecked={onApp} className="h-6 w-6 shrink-0 accent-[var(--primary)]" />
        </label>
        <div>
          <Button type="submit" variant="outline" disabled={saving} className="min-h-11">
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
      {uploadState.done ? <p role="status" className="text-sm text-success-foreground">{t("brand.bgSaved")}</p> : null}
      {toggleState.done ? <p role="status" className="text-sm text-success-foreground">{t("brand.bgTogglesSaved")}</p> : null}
      {removeState.done ? <p role="status" className="text-sm text-success-foreground">{t("brand.bgRemoved")}</p> : null}
    </div>
  );
}
