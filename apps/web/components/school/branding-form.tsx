"use client";

import { useT } from "@/components/locale-provider";
import { useMemo } from "react";
import { FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { ColorFields } from "@/components/branding/color-fields";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { BrandColors } from "@/lib/branding/colors";
import { updateSchoolBranding } from "@/lib/school/actions";
import { brandingColorsSchema } from "@/lib/school/schemas";

/** School settings → Branding & colours: the five white-label colours for this school. */
export function SchoolBrandingForm({ initial, defaultLocale = "en" }: { initial: BrandColors; defaultLocale?: string }) {
  const t = useT();
  const schema = useMemo(() => brandingColorsSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(updateSchoolBranding, schema);
  return (
    <Card className="max-w-2xl">
      <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
        <FormAlert message={formError} />
        <ColorFields initial={{ ...initial, ...state.values }} errors={errors} />
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("locale.defaultTitle")}
          <select name="default_locale" defaultValue={state.values?.default_locale ?? defaultLocale} className="min-h-11 rounded-md border border-border bg-card px-3">
            <option value="en">English</option>
            <option value="roman">Roman Urdu</option>
            <option value="ur">اردو</option>
          </select>
          <span className="text-xs font-normal text-muted-foreground">{t("locale.defaultHint")}</span>
        </label>
        <Button type="submit" disabled={pending} className="w-full sm:w-auto sm:self-start">
          {pending ? t("sch.saving") : t("brand.save")}
        </Button>
        {state.done ? (
          <p role="status" className="text-sm text-success-foreground">
            {t("sch.saved")}
          </p>
        ) : null}
      </form>
    </Card>
  );
}
