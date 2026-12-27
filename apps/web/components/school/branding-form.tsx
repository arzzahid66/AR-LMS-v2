"use client";

import { useMemo } from "react";
import { FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { ColorFields } from "@/components/branding/color-fields";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import type { BrandColors } from "@/lib/branding/colors";
import { getT } from "@/lib/i18n";
import { updateSchoolBranding } from "@/lib/school/actions";
import { brandingColorsSchema } from "@/lib/school/schemas";

/** School settings → Branding & colours: the five white-label colours for this school. */
export function SchoolBrandingForm({ initial }: { initial: BrandColors }) {
  const t = getT();
  const schema = useMemo(() => brandingColorsSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(updateSchoolBranding, schema);
  return (
    <Card className="max-w-2xl">
      <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3">
        <FormAlert message={formError} />
        <ColorFields initial={{ ...initial, ...state.values }} errors={errors} />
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
