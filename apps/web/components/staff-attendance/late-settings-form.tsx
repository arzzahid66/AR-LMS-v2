"use client";

import { useT } from "@/components/locale-provider";
import { useState, useTransition } from "react";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { saveLateSettings } from "@/lib/staff-attendance/actions";

export type LateRules = {
  school_start_time: string;
  grace_minutes: number;
  lates_per_deduction_day: number;
  enabled: boolean;
};

/** Late-rules settings on the monthly report (office, staff.manage).
 * Deduction days are information only; nothing cuts salary. */
export function LateSettingsForm({ rules, canManage }: { rules: LateRules; canManage: boolean }) {
  const t = useT();
  const [pending, start] = useTransition();
  const [message, setMessage] = useState<string | null>(null);
  if (!rules.enabled) {
    return (
      <section className="rounded-xl border bg-card p-4">
        <h3 className="font-semibold">{t("sta.late.title")}</h3>
        <p className="mt-1 text-sm text-muted-foreground">{t("sta.late.off")}</p>
      </section>
    );
  }
  return (
    <section className="rounded-xl border bg-card p-4">
      <h3 className="font-semibold">{t("sta.late.title")}</h3>
      <p className="mt-1 text-sm text-muted-foreground">{t("sta.late.desc")}</p>
      <form
        className="mt-3 grid gap-3 sm:grid-cols-3"
        onSubmit={(event) => {
          event.preventDefault();
          const form = new FormData(event.currentTarget);
          start(async () => {
            const result = await saveLateSettings({
              school_start_time: String(form.get("school_start_time") ?? ""),
              grace_minutes: Number(form.get("grace_minutes")),
              lates_per_deduction_day: Number(form.get("lates_per_deduction_day")),
            });
            setMessage(result.ok ? t("sta.late.saved") : result.error);
          });
        }}
      >
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("sta.late.start")}
          <input
            name="school_start_time"
            type="time"
            dir="ltr"
            required
            disabled={!canManage}
            defaultValue={rules.school_start_time.slice(0, 5)}
            className={fieldClass}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("sta.late.grace")}
          <input
            name="grace_minutes"
            type="number"
            inputMode="numeric"
            min={0}
            max={120}
            required
            disabled={!canManage}
            defaultValue={rules.grace_minutes}
            className={fieldClass}
          />
        </label>
        <label className="flex flex-col gap-1 text-sm font-medium">
          {t("sta.late.threshold")}
          <input
            name="lates_per_deduction_day"
            type="number"
            inputMode="numeric"
            min={1}
            max={31}
            required
            disabled={!canManage}
            defaultValue={rules.lates_per_deduction_day}
            className={fieldClass}
          />
        </label>
        {canManage ? (
          <Button type="submit" disabled={pending} className="min-h-11 self-start px-6">
            {t("sta.late.save")}
          </Button>
        ) : null}
      </form>
      {message ? (
        <p role="status" className="mt-2 text-sm font-medium text-primary">
          {message}
        </p>
      ) : null}
    </section>
  );
}
