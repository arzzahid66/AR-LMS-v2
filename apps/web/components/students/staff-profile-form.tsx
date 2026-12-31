"use client";

import { useT } from "@/components/locale-provider";
import { useEffect, useMemo, useState } from "react";
import { AuthInput, FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { SavedNote } from "@/components/school/action-button";
import { Select, type Option } from "@/components/students/forms";
import { StaffProfileView, type StaffProfile } from "@/components/students/staff-profile-view";
import { Button } from "@/components/ui/button";
import { Card, CardTitle } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { hhmm } from "@/lib/staff-attendance/sheet";
import { updateStaffProfile } from "@/lib/students/actions";
import { staffEditSchema } from "@/lib/students/schemas";

/**
 * Office profile with one Edit mode (staff.manage in the person's branch only — the page
 * decides, and a masked profile never reaches here). The form mirrors the view groups;
 * Save/Cancel stick to the bottom on a phone, and leaving with unsaved changes asks first.
 */
export function StaffProfileEditor({
  profile,
  branches,
  users,
  showShift,
  showTeaching = false,
}: {
  profile: StaffProfile;
  branches: Option[];
  users: Option[];
  showShift: boolean;
  showTeaching?: boolean;
}) {
  const t = useT();
  const [editing, setEditing] = useState(false);
  const [dirty, setDirty] = useState(false);
  const schema = useMemo(() => staffEditSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(updateStaffProfile, schema);
  const v = state.values ?? {};
  const pick = (name: string, current: string | null | undefined) => v[name] ?? current ?? "";

  // A successful save returns to the view (adjusting state during render, per React docs).
  const [seenState, setSeenState] = useState(state);
  if (state !== seenState) {
    setSeenState(state);
    if (state.done) {
      setEditing(false);
      setDirty(false);
    }
  }

  useEffect(() => {
    if (!editing || !dirty) return;
    const warn = (e: BeforeUnloadEvent) => e.preventDefault();
    // In-app links don't fire beforeunload. On window + capture: runs before Next's own link handler.
    const guardLink = (e: MouseEvent) => {
      const link = (e.target as Element).closest("a[href]");
      if (!link || e.ctrlKey || e.metaKey || e.shiftKey || window.confirm(t("acd.staff.unsavedLeave"))) return;
      e.preventDefault();
      e.stopPropagation();
    };
    window.addEventListener("beforeunload", warn);
    window.addEventListener("click", guardLink, true);
    return () => {
      window.removeEventListener("beforeunload", warn);
      window.removeEventListener("click", guardLink, true);
    };
  }, [editing, dirty, t]);

  if (!editing) {
    return (
      <div className="flex flex-col gap-4">
        <StaffProfileView profile={profile} showShift={showShift} showTeaching={showTeaching} />
        <SavedNote done={state.done} />
        <Button type="button" className="min-h-11 w-full sm:w-auto sm:self-start sm:px-6" onClick={() => setEditing(true)}>
          {t("acd.staff.editProfile")}
        </Button>
      </div>
    );
  }

  return (
    <form
      action={formAction}
      onSubmit={onSubmit}
      onChange={() => setDirty(true)}
      noValidate
      className="flex flex-col gap-4"
      aria-label={t("acd.staff.editProfile")}
    >
      <FormAlert message={formError} />
      <input type="hidden" name="staff_id" value={profile.id} />
      <input type="hidden" name="shift_shown" value={showShift ? "1" : "0"} />
      <input type="hidden" name="user_shown" value={users.length > 0 ? "1" : "0"} />

      <Card className="flex flex-col gap-4">
        <CardTitle className="text-base">{t("acd.staff.employment")}</CardTitle>
        <AuthInput name="name" id="sp-name" label={t("acd.staff.name")} defaultValue={pick("name", profile.name)} error={errors.name} autoComplete="off" />
        <div className="grid gap-4 md:grid-cols-2">
          <AuthInput name="designation" id="sp-desig" label={t("acd.staff.designation")} defaultValue={pick("designation", profile.designation)} error={errors.designation} hint={t("acd.staff.designationHint")} autoComplete="off" />
          <AuthInput name="employee_no" id="sp-emp" label={t("acd.staff.employeeNo")} defaultValue={pick("employee_no", profile.employee_no)} error={errors.employee_no} hint={t("acd.staff.employeeHint")} autoComplete="off" />
          <Select id="sp-branch" name="branch_id" label={t("acd.staff.branch")} options={branches} value={pick("branch_id", profile.branch_id)} error={errors.branch_id} />
          <AuthInput name="joined_on" id="sp-joined" type="date" label={t("acd.staff.joined")} defaultValue={pick("joined_on", profile.joined_on)} error={errors.joined_on} />
        </div>
        {showShift ? (
          <div className="grid grid-cols-2 gap-4">
            <AuthInput name="shift_start" id="sp-shift_start" type="time" label={t("acd.staff.shift_start")} defaultValue={pick("shift_start", hhmm(profile.shift_start))} error={errors.shift_start} />
            <AuthInput name="shift_end" id="sp-shift_end" type="time" label={t("acd.staff.shift_end")} defaultValue={pick("shift_end", hhmm(profile.shift_end))} error={errors.shift_end} />
          </div>
        ) : null}
        {users.length > 0 ? (
          <Select id="sp-user" name="user_id" label={t("acd.staff.login")} options={users} value={pick("user_id", profile.user_id)} blank={t("acd.staff.noLogin")} hint={t("acd.staff.loginHint")} />
        ) : null}
      </Card>

      <Card className="flex flex-col gap-4">
        <CardTitle className="text-base">{t("acd.staff.contact")}</CardTitle>
        <div className="grid gap-4 md:grid-cols-2">
          <AuthInput name="phone" id="sp-phone" type="tel" inputMode="tel" label={t("acd.staff.phone")} defaultValue={pick("phone", profile.phone)} error={errors.phone} autoComplete="off" />
          <AuthInput name="email" id="sp-email" type="email" inputMode="email" label={t("acd.staff.email")} defaultValue={pick("email", profile.email)} error={errors.email} autoComplete="off" />
          <AuthInput name="cnic" id="sp-cnic" inputMode="numeric" label={t("acd.staff.cnic")} defaultValue={pick("cnic", profile.cnic)} error={errors.cnic} autoComplete="off" />
        </div>
        <FormField id="sp-address" label={t("acd.staff.address")} error={errors.address}>
          <textarea
            name="address"
            rows={3}
            maxLength={500}
            defaultValue={pick("address", profile.address)}
            className={`${fieldClass} py-2`}
            {...fieldAria("sp-address", errors.address)}
          />
        </FormField>
      </Card>

      <div className="sticky bottom-3 z-10 flex gap-2 rounded-2xl border bg-card/95 p-2 shadow-lg backdrop-blur">
        <Button type="submit" disabled={pending} className="min-h-11 flex-1">
          {pending ? t("sch.saving") : t("acd.staff.saveBtn")}
        </Button>
        <Button
          type="button"
          variant="outline"
          className="min-h-11 flex-1"
          onClick={() => {
            if (!dirty || window.confirm(t("acd.staff.unsavedLeave"))) {
              setEditing(false);
              setDirty(false);
            }
          }}
        >
          {t("acd.staff.cancelEdit")}
        </Button>
      </div>
    </form>
  );
}
