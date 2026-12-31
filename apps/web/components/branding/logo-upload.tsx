"use client";

import { useT } from "@/components/locale-provider";
import { useActionState, useEffect, useRef, useState, type FormEvent } from "react";
import { SchoolLogo } from "@/components/branding/school-logo";
import { FormAlert } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { initialAuthState, type AuthFormState } from "@/lib/auth/form-state";
import { LOGO_ACCEPT, logoFileProblem } from "@/lib/branding/monogram";

type Action = (prev: AuthFormState, formData: FormData) => Promise<AuthFormState>;

/**
 * School logo upload with preview, replace and remove. Used in the school's
 * Settings → Branding & colours and in the Super Admin per-school branding
 * card; the actions differ, the API checks permissions either way.
 */
export function LogoUpload({
  name,
  logoUrl,
  hasLogo,
  primaryColor,
  gradientColor,
  foregroundColor,
  uploadAction,
  removeAction,
  schoolId,
}: {
  name: string;
  logoUrl: string | null;
  hasLogo: boolean;
  primaryColor?: string;
  gradientColor?: string;
  foregroundColor?: string;
  uploadAction: Action;
  removeAction: Action;
  schoolId?: string;
}) {
  const t = useT();
  const [uploadState, uploadFormAction, uploading] = useActionState(uploadAction, initialAuthState);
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
    if (!file || file.size === 0) {
      event.preventDefault();
      setLocalError(t(file ? "brand.errEmpty" : "brand.logoErrPick"));
      return;
    }
    const problem = logoFileProblem(file);
    if (problem) {
      event.preventDefault();
      setLocalError(t(problem === "size" ? "brand.logoErrSize" : "brand.logoErrType"));
    }
  };

  return (
    <div className="flex flex-col gap-3">
      <div className="flex items-center gap-3">
        <SchoolLogo
          name={name}
          logoUrl={preview ?? logoUrl}
          size={64}
          primaryColor={primaryColor}
          gradientColor={gradientColor}
          foregroundColor={foregroundColor}
          className="rounded-xl border"
        />
        <div className="min-w-0">
          <p className="text-sm font-medium">{t("brand.logo")}</p>
          <p className="text-sm text-muted-foreground">{hasLogo ? name : t("brand.logoNone")}</p>
        </div>
      </div>
      <p className="text-sm text-muted-foreground">{t("brand.logoHint")}</p>
      <FormAlert message={localError ?? uploadState.error ?? removeState.error} />
      <form action={uploadFormAction} onSubmit={onSubmit} noValidate className="flex flex-wrap items-center gap-2">
        {schoolId ? <input type="hidden" name="school_id" value={schoolId} /> : null}
        <input
          ref={fileRef}
          type="file"
          name="logo"
          accept={LOGO_ACCEPT}
          aria-label={t("brand.logo")}
          onChange={onPick}
          className="min-h-11 max-w-full text-sm file:mr-3 file:min-h-11 file:rounded-md file:border file:bg-muted file:px-3 file:text-sm file:font-medium"
        />
        <Button type="submit" disabled={uploading} className="min-h-11">
          {hasLogo ? t("brand.logoReplace") : t("brand.logoUpload")}
        </Button>
      </form>
      {hasLogo ? (
        <form action={removeFormAction}>
          {schoolId ? <input type="hidden" name="school_id" value={schoolId} /> : null}
          <Button type="submit" variant="outline" disabled={removing} className="min-h-11">
            {t("brand.logoRemove")}
          </Button>
        </form>
      ) : null}
      {uploadState.done ? (
        <p role="status" className="text-sm text-success-foreground">{t("brand.logoSaved")}</p>
      ) : null}
      {removeState.done ? (
        <p role="status" className="text-sm text-success-foreground">{t("brand.logoRemoved")}</p>
      ) : null}
    </div>
  );
}
