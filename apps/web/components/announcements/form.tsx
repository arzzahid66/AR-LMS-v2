"use client";

import { useT } from "@/components/locale-provider";
import { useActionState, useMemo, useState } from "react";
import { FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { Button } from "@/components/ui/button";
import { Card } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { createAnnouncement, deleteAnnouncement, updateAnnouncement } from "@/lib/announcements/actions";
import type { Pickers } from "@/lib/announcements/pickers";
import {
  BODY_MAX,
  FORM_AUDIENCES,
  TITLE_MAX,
  announcementSchema,
  charCount,
  formAudienceOf,
  publishAtLocal,
  roleLabel,
  type Announcement,
  type FormAudience,
} from "@/lib/announcements/rules";
import { initialAuthState } from "@/lib/auth/form-state";
import { cn } from "@/lib/utils";

/**
 * Create/edit one announcement. The audience picker only asks for the chosen target;
 * choices come from the existing branch/class/role lists, already scoped to this login.
 * A target the login cannot list (or whole-school without all-branch access) is disabled
 * here, and the API still has the final say.
 */
export function AnnouncementForm({ pickers, initial }: { pickers: Pickers; initial?: Announcement }) {
  const t = useT();
  const schema = useMemo(() => announcementSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(
    initial ? updateAnnouncement : createAnnouncement,
    schema,
  );

  // The current target stays selectable even when this login cannot list it any more.
  const branches = useMemo(() => {
    const list = [...pickers.branches];
    if (initial?.branch_id && !list.some((b) => b.id === initial.branch_id)) {
      list.push({ id: initial.branch_id, name: initial.branch_name ?? initial.branch_id });
    }
    return list;
  }, [pickers.branches, initial]);
  const classes = useMemo(() => {
    const list = [...pickers.classes];
    if (initial?.class_id && !list.some((c) => c.id === initial.class_id)) {
      list.push({
        id: initial.class_id,
        name: initial.class_name ?? initial.class_id,
        branch_id: initial.branch_id ?? "",
        sections: initial.section_id ? [{ id: initial.section_id, name: initial.section_name ?? initial.section_id }] : [],
      });
    }
    return list;
  }, [pickers.classes, initial]);
  const roles = useMemo(() => {
    const list = [...pickers.roles];
    if (initial?.audience_role && !list.some((r) => r.key === initial.audience_role)) {
      list.push({ key: initial.audience_role, name: null });
    }
    return list;
  }, [pickers.roles, initial]);
  const branchName = useMemo(() => new Map(branches.map((b) => [b.id, b.name])), [branches]);

  const [audience, setAudience] = useState<FormAudience>(initial ? formAudienceOf(initial) : pickers.schoolWide ? "school" : "branch");
  const [classId, setClassId] = useState(initial?.class_id ?? "");
  const [title, setTitle] = useState(initial?.title ?? "");
  const [body, setBody] = useState(initial?.body ?? "");
  const [publishMode, setPublishMode] = useState<"now" | "keep" | "later">(
    initial ? (initial.is_published ? "keep" : "later") : "now",
  );
  const sections = classes.find((c) => c.id === classId)?.sections ?? [];

  const available: Record<FormAudience, boolean> = {
    school: pickers.schoolWide,
    branch: branches.length > 0,
    class: classes.length > 0,
    section: classes.some((c) => c.sections.length > 0),
    role: roles.length > 0,
  };
  const unavailableHint = (a: FormAudience) =>
    a === "school"
      ? t("ann.err.schoolWide")
      : a === "class" || a === "section"
        ? t("ann.form.noClasses")
        : t("ann.form.noBranches");

  return (
    <Card>
      <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-4">
        {initial ? <input type="hidden" name="announcement_id" value={initial.id} /> : null}
        {/* Fields of audiences that are not chosen stay present (empty) for the shared schema. */}
        {audience !== "branch" && audience !== "role" ? <input type="hidden" name="branch_id" value="" /> : null}
        {audience !== "class" && audience !== "section" ? <input type="hidden" name="class_id" value="" /> : null}
        {audience !== "section" ? <input type="hidden" name="section_id" value="" /> : null}
        {audience !== "role" ? <input type="hidden" name="audience_role" value="" /> : null}
        {publishMode !== "later" ? <input type="hidden" name="publish_at" value="" /> : null}

        <FormField id="ann-title" label={t("ann.form.title")} hint={t("ann.form.titleHint")} error={errors.title}>
          <input
            name="title"
            dir="auto"
            maxLength={TITLE_MAX}
            value={title}
            onChange={(e) => setTitle(e.target.value)}
            className={fieldClass}
            {...fieldAria("ann-title", errors.title)}
          />
          <p className="text-end text-xs text-muted-foreground">{t("ann.form.chars", { count: String(charCount(title.trim())), max: String(TITLE_MAX) })}</p>
        </FormField>

        <FormField id="ann-body" label={t("ann.form.body")} hint={t("ann.form.bodyHint")} error={errors.body}>
          <textarea
            name="body"
            dir="auto"
            rows={5}
            maxLength={BODY_MAX}
            value={body}
            onChange={(e) => setBody(e.target.value)}
            className={cn(fieldClass, "py-2 leading-relaxed")}
            {...fieldAria("ann-body", errors.body)}
          />
          <p className="text-end text-xs text-muted-foreground">{t("ann.form.chars", { count: String(charCount(body.trim())), max: String(BODY_MAX) })}</p>
        </FormField>

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">{t("ann.form.audience")}</legend>
          <div className="grid gap-2 sm:grid-cols-2">
            {FORM_AUDIENCES.map((a) => {
              const disabled = !available[a] && audience !== a;
              return (
                <label
                  key={a}
                  className={cn(
                    "flex min-h-11 cursor-pointer flex-col gap-0.5 rounded-xl border p-3",
                    audience === a ? "border-primary bg-primary/5 ring-1 ring-primary" : "hover:bg-muted",
                    disabled && "cursor-not-allowed opacity-50",
                  )}
                >
                  <span className="flex items-center gap-2 text-sm font-semibold">
                    <input
                      type="radio"
                      name="audience"
                      value={a}
                      checked={audience === a}
                      disabled={disabled}
                      onChange={() => setAudience(a)}
                      className="size-4 shrink-0 accent-[var(--primary)]"
                    />
                    {t(`ann.form.aud.${a}`)}
                  </span>
                  <span className="ps-6 text-xs text-muted-foreground">{disabled ? unavailableHint(a) : t(`ann.form.aud.${a}Hint`)}</span>
                </label>
              );
            })}
          </div>
        </fieldset>

        {audience === "branch" ? (
          <FormField id="ann-branch" label={t("ann.form.branch")} error={errors.branch_id}>
            <select name="branch_id" defaultValue={initial?.branch_id ?? ""} className={fieldClass} {...fieldAria("ann-branch", errors.branch_id)}>
              <option value="">{t("ann.form.branchPick")}</option>
              {branches.map((b) => (
                <option key={b.id} value={b.id}>
                  {b.name}
                </option>
              ))}
            </select>
          </FormField>
        ) : null}

        {audience === "class" || audience === "section" ? (
          <FormField id="ann-class" label={t("ann.form.class")} error={errors.class_id}>
            <select
              name="class_id"
              value={classId}
              onChange={(e) => setClassId(e.target.value)}
              className={fieldClass}
              {...fieldAria("ann-class", errors.class_id)}
            >
              <option value="">{t("ann.form.classPick")}</option>
              {classes.map((c) => (
                <option key={c.id} value={c.id}>
                  {branchName.size > 1 && branchName.get(c.branch_id) ? `${c.name} · ${branchName.get(c.branch_id)}` : c.name}
                </option>
              ))}
            </select>
          </FormField>
        ) : null}

        {audience === "section" ? (
          <FormField id="ann-section" label={t("ann.form.section")} error={errors.section_id}>
            <select
              key={classId}
              name="section_id"
              defaultValue={initial?.class_id === classId ? (initial?.section_id ?? "") : ""}
              disabled={!classId}
              className={fieldClass}
              {...fieldAria("ann-section", errors.section_id)}
            >
              <option value="">{t("ann.form.sectionPick")}</option>
              {sections.map((s) => (
                <option key={s.id} value={s.id}>
                  {s.name}
                </option>
              ))}
            </select>
          </FormField>
        ) : null}

        {audience === "role" ? (
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField id="ann-role" label={t("ann.form.role")} error={errors.audience_role}>
              <select name="audience_role" defaultValue={initial?.audience_role ?? ""} className={fieldClass} {...fieldAria("ann-role", errors.audience_role)}>
                <option value="">{t("ann.form.rolePick")}</option>
                {roles.map((r) => (
                  <option key={r.key} value={r.key}>
                    {r.name ?? roleLabel(t, r.key)}
                  </option>
                ))}
              </select>
            </FormField>
            <FormField id="ann-role-branch" label={pickers.schoolWide ? t("ann.form.roleBranch") : t("ann.form.branch")} error={errors.branch_id}>
              <select
                name="branch_id"
                defaultValue={initial?.branch_id ?? (pickers.schoolWide ? "" : (branches[0]?.id ?? ""))}
                className={fieldClass}
                {...fieldAria("ann-role-branch", errors.branch_id)}
              >
                {pickers.schoolWide ? <option value="">{t("ann.form.roleBranchAll")}</option> : null}
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </FormField>
          </div>
        ) : null}

        <fieldset className="flex flex-col gap-2">
          <legend className="mb-1 text-sm font-medium">{t("ann.form.publish")}</legend>
          <div className="flex flex-wrap gap-2">
            {(initial ? (["keep", "now", "later"] as const) : (["now", "later"] as const)).map((mode) => (
              <label
                key={mode}
                className={cn(
                  "flex min-h-11 cursor-pointer items-center gap-2 rounded-full border px-4 text-sm font-medium",
                  publishMode === mode ? "border-primary bg-primary text-primary-foreground" : "hover:bg-muted",
                )}
              >
                <input
                  type="radio"
                  name="publish_mode"
                  value={mode}
                  checked={publishMode === mode}
                  onChange={() => setPublishMode(mode)}
                  className="sr-only"
                />
                {t(mode === "now" ? "ann.form.publishNow" : mode === "keep" ? "ann.form.publishKeep" : "ann.form.publishLater")}
              </label>
            ))}
          </div>
          {publishMode === "later" ? (
            <FormField id="ann-publish-at" label={t("ann.form.publishAt")} hint={t("ann.form.publishAtHint")} error={errors.publish_at}>
              <input
                name="publish_at"
                type="datetime-local"
                defaultValue={initial && !initial.is_published ? publishAtLocal(initial.publish_at) : ""}
                className={fieldClass}
                {...fieldAria("ann-publish-at", errors.publish_at)}
              />
            </FormField>
          ) : null}
        </fieldset>

        <FormAlert message={formError} />
        {state.done ? (
          <p role="status" className="rounded-md bg-success px-3 py-2 text-sm font-medium text-success-foreground">
            {t("sch.saved")}
          </p>
        ) : null}
        <Button type="submit" disabled={pending} className="self-start px-6">
          {pending ? t("sch.saving") : initial ? t("ann.form.save") : t("ann.form.create")}
        </Button>
      </form>
    </Card>
  );
}

/** Delete with a second, explicit tap (no browser dialog). Success leaves to the list. */
export function DeleteAnnouncement({ id }: { id: string }) {
  const t = useT();
  const [state, formAction, pending] = useActionState(deleteAnnouncement, initialAuthState);
  const [asking, setAsking] = useState(false);
  return (
    <div className="flex flex-col gap-2">
      <FormAlert message={state.error} />
      {asking ? (
        <form action={formAction} className="flex flex-col gap-2 rounded-xl border border-danger-foreground/30 bg-danger p-3">
          <input type="hidden" name="announcement_id" value={id} />
          <p className="text-sm font-medium text-danger-foreground">{t("ann.form.deleteSure")}</p>
          <div className="flex flex-wrap gap-2">
            <Button type="button" variant="outline" onClick={() => setAsking(false)} disabled={pending}>
              {t("ann.form.keep")}
            </Button>
            <Button key="yes" type="submit" variant="destructive" disabled={pending}>
              {pending ? t("sch.saving") : t("ann.form.deleteYes")}
            </Button>
          </div>
        </form>
      ) : (
        <Button key="ask" type="button" variant="ghost" size="sm" className="self-start text-danger-foreground" onClick={() => setAsking(true)}>
          {t("ann.form.delete")}
        </Button>
      )}
    </div>
  );
}
