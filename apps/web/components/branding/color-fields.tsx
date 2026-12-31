"use client";

import { useT } from "@/components/locale-provider";
import { useState } from "react";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { COLOR_FIELDS, DEFAULT_COLORS, NEUTRAL_PAGE_BACKGROUND, isHexColor, lowPrimaryContrast, pickColors, type BrandColors, type ColorField } from "@/lib/branding/colors";
import type { MessageKey } from "@/messages/en";

const LABEL: Record<ColorField, MessageKey> = {
  primary_color: "brand.primary",
  gradient_color: "brand.gradient",
  background_color: "brand.background",
  success_color: "brand.success",
  warning_color: "brand.warning",
};

/**
 * The five white-label colours: a colour picker + hex box per colour (kept in
 * sync), a live preview, a primary/background contrast warning and reset to
 * the owner defaults. Submits plain form fields named after the API fields.
 */
export function ColorFields({ initial, errors = {} }: { initial: Partial<BrandColors>; errors?: Record<string, string> }) {
  const t = useT();
  const [colors, setColors] = useState<BrandColors>(() => pickColors(initial));
  const set = (field: ColorField, value: string) => setColors((c) => ({ ...c, [field]: value }));
  const preview = pickColors(colors); // invalid hex previews as the default, never breaks the preview
  const lowContrast = isHexColor(colors.primary_color) && isHexColor(colors.background_color) && lowPrimaryContrast({ primary_color: colors.primary_color, background_color: NEUTRAL_PAGE_BACKGROUND });

  return (
    <div className="flex flex-col gap-3">
      <div className="grid gap-3 sm:grid-cols-2">
        {COLOR_FIELDS.map((field) => (
          <FormField key={field} id={`color-${field}`} label={t(LABEL[field])} hint={t("brand.hexHint")} error={errors[field]}>
            <div className="flex items-center gap-2">
              <input
                type="color"
                aria-label={t(LABEL[field])}
                value={isHexColor(colors[field]) ? colors[field] : DEFAULT_COLORS[field]}
                onChange={(e) => set(field, e.target.value.toUpperCase())}
                className="h-11 w-14 shrink-0 cursor-pointer rounded-md border bg-background p-1"
              />
              <input
                name={field}
                value={colors[field]}
                onChange={(e) => set(field, e.target.value)}
                className={fieldClass}
                autoComplete="off"
                autoCapitalize="characters"
                spellCheck={false}
                maxLength={7}
                {...fieldAria(`color-${field}`, errors[field])}
              />
            </div>
          </FormField>
        ))}
      </div>

      {lowContrast ? (
        <p role="alert" className="rounded-md bg-warning px-3 py-2 text-sm font-medium text-warning-foreground">
          {t("brand.contrastWarn")}
        </p>
      ) : null}

      <div aria-label={t("brand.preview")} className="flex flex-col gap-2 rounded-lg border p-3" style={{ background: NEUTRAL_PAGE_BACKGROUND, borderTop: `3px solid ${preview.primary_color}` }}>
        <div
          className="flex min-h-11 items-center rounded-md px-3 text-sm font-semibold text-white"
          style={{ background: `linear-gradient(135deg, ${preview.primary_color}, ${preview.gradient_color})` }}
        >
          {t("brand.previewButton")}
        </div>
        <div className="flex flex-wrap gap-2 text-sm font-medium">
          <span className="rounded-full px-3 py-1" style={{ background: preview.success_color, color: "#ffffff" }}>
            {t("brand.previewSuccess")}
          </span>
          <span className="rounded-full px-3 py-1" style={{ background: preview.warning_color, color: "#1c1005" }}>
            {t("brand.previewWarning")}
          </span>
        </div>
      </div>

      <Button type="button" variant="outline" className="self-start" onClick={() => setColors({ ...DEFAULT_COLORS })}>
        {t("brand.reset")}
      </Button>
    </div>
  );
}
