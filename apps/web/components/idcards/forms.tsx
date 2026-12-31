"use client";

import { useT } from "@/components/locale-provider";
import { useEffect, useMemo, useRef, useState, useTransition } from "react";
import { FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { PrintSheet, type PrintCard, type PrintSchool } from "@/components/idcards/print-sheet";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import { bulkIssueCards, issueCard, regenerateCard, revokeCard, searchPeople, type PersonChoice } from "@/lib/idcards/actions";
import type { CardBranchChoice, CardClassChoice } from "@/lib/idcards/pickers";
import {
  bulkSchema,
  issueSchema,
  regenerateSchema,
  revokeSchema,
  type BulkTarget,
  type IdCard,
  type IssuedCard,
  type PersonType,
} from "@/lib/idcards/rules";
import { cn } from "@/lib/utils";

/** The one-time issued cards from a finished action, until the sheet closes. */
function usePrintSheet(data: Record<string, string> | undefined, detail?: string) {
  const [closedFor, setClosedFor] = useState<string | null>(null);
  const raw = data?.issued;
  const cards = useMemo<PrintCard[]>(() => {
    if (!raw || raw === closedFor) return [];
    try {
      const issued = JSON.parse(raw) as IssuedCard[];
      return detail && issued.length === 1 ? [{ ...issued[0], detail }] : issued;
    } catch {
      return [];
    }
  }, [raw, closedFor, detail]);
  return {
    cards,
    skipped: Number(data?.skipped ?? 0) || 0,
    show: Boolean(raw) && raw !== closedFor,
    close: () => setClosedFor(raw ?? null),
  };
}

const toggleClass = (active: boolean) =>
  cn(
    "min-h-11 flex-1 rounded-md border px-4 py-2 text-sm font-semibold transition-colors",
    active ? "border-primary bg-primary bg-[image:var(--primary-gradient)] text-primary-foreground" : "bg-background hover:bg-muted",
  );

/** Issue one card: search a student/staff member, issue, print straight away. */
export function IssueForm({ school, canStudents, canStaff }: { school: PrintSchool; canStudents: boolean; canStaff: boolean }) {
  const t = useT();
  const schema = useMemo(() => issueSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(keepOnFailure(t, issueCard, "id.err.lost"), schema);
  const [personType, setPersonType] = useState<PersonType>(canStudents ? "student" : "staff");
  const [query, setQuery] = useState("");
  const [people, setPeople] = useState<PersonChoice[]>([]);
  const [picked, setPicked] = useState<PersonChoice | null>(null);
  const [searchError, setSearchError] = useState<string | undefined>();
  const [searching, startSearch] = useTransition();
  const sheet = usePrintSheet(state.done ? state.data : undefined, picked?.detail);
  const timer = useRef<ReturnType<typeof setTimeout> | null>(null);

  useEffect(() => () => {
    if (timer.current) clearTimeout(timer.current);
  }, []);

  const search = (type: PersonType, value: string) => {
    if (timer.current) clearTimeout(timer.current);
    if (value.trim().length < 2) {
      setPeople([]);
      setSearchError(undefined);
      return;
    }
    timer.current = setTimeout(() => {
      startSearch(async () => {
        try {
          const answer = await searchPeople(type, value);
          setPeople(answer.people);
          setSearchError(answer.error);
        } catch {
          // Offline: say the search did not run, never "nobody matches".
          setPeople([]);
          setSearchError(t("id.err.offlineSearch"));
        }
      });
    }, 350);
  };

  if (!canStudents && !canStaff) {
    return (
      <p role="alert" className="text-sm text-muted-foreground">
        {t("id.noPicker")}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3 print:hidden">
        <input type="hidden" name="person_type" value={personType} />
        <input type="hidden" name="person_id" value={picked?.id ?? ""} />
        <div className="flex gap-2" role="group" aria-label={t("id.personType")}>
          {canStudents ? (
            <button
              type="button"
              aria-pressed={personType === "student"}
              className={toggleClass(personType === "student")}
              onClick={() => {
                setPersonType("student");
                setPicked(null);
                search("student", query);
              }}
            >
              {t("id.student")}
            </button>
          ) : null}
          {canStaff ? (
            <button
              type="button"
              aria-pressed={personType === "staff"}
              className={toggleClass(personType === "staff")}
              onClick={() => {
                setPersonType("staff");
                setPicked(null);
                search("staff", query);
              }}
            >
              {t("id.staff")}
            </button>
          ) : null}
        </div>
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id="id-issue-search" label={t("id.personSearch")} hint={t("id.personSearchHint")} error={errors.person_id}>
            <input
              type="search"
              dir="auto"
              autoComplete="off"
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPicked(null);
                search(personType, e.target.value);
              }}
              className={fieldClass}
              {...fieldAria("id-issue-search", errors.person_id)}
            />
          </FormField>
          <FormField id="id-issue-person" label={t("id.personPick")}>
            <select
              value={picked?.id ?? ""}
              onChange={(e) => setPicked(people.find((p) => p.id === e.target.value) ?? null)}
              className={fieldClass}
              {...fieldAria("id-issue-person", undefined)}
            >
              <option value="">{searching ? t("id.searching") : t("id.personPick")}</option>
              {people.map((p) => (
                <option key={p.id} value={p.id}>
                  {p.name} · {p.no}
                  {p.detail ? ` · ${p.detail}` : ""}
                </option>
              ))}
            </select>
          </FormField>
        </div>
        {query.trim().length >= 2 && !searching && people.length === 0 ? (
          <p role="status" className="text-sm text-muted-foreground">
            {searchError ?? t("id.noPeople")}
          </p>
        ) : null}
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id="id-issue-expires" label={t("id.expires")} error={errors.expires_on}>
            <input name="expires_on" type="date" className={fieldClass} {...fieldAria("id-issue-expires", errors.expires_on)} />
          </FormField>
        </div>
        <FormAlert message={formError} />
        <Button type="submit" disabled={pending} className="self-start px-6">
          {pending ? t("sch.saving") : t("id.issueBtn")}
        </Button>
      </form>
      {sheet.show ? <PrintSheet school={school} cards={sheet.cards} skipped={sheet.skipped} onClose={sheet.close} /> : null}
    </div>
  );
}

/** Bulk issue: a section, a whole class, or a branch's staff. */
export function BulkForm({
  school,
  branches,
  classes,
}: {
  school: PrintSchool;
  branches: CardBranchChoice[];
  classes: CardClassChoice[];
}) {
  const t = useT();
  const schema = useMemo(() => bulkSchema(t), [t]);
  const { state, formAction, pending, onSubmit, errors, formError } = useAuthForm(keepOnFailure(t, bulkIssueCards, "id.err.lost"), schema);
  const [target, setTarget] = useState<BulkTarget>(classes.length > 0 ? "section" : "staff");
  const sheet = usePrintSheet(state.done ? state.data : undefined);
  const sections = classes.flatMap((c) => c.sections.map((s) => ({ id: s.id, label: `${c.name} · ${s.name}` })));

  if (classes.length === 0 && branches.length === 0) {
    return (
      <p role="alert" className="text-sm text-muted-foreground">
        {t("id.noBulkPickers")}
      </p>
    );
  }

  return (
    <div className="flex flex-col gap-3">
      <form action={formAction} onSubmit={onSubmit} noValidate className="flex flex-col gap-3 print:hidden">
        <input type="hidden" name="target" value={target} />
        <FormField id="id-bulk-target" label={t("id.bulkFor")}>
          <select
            value={target}
            onChange={(e) => setTarget(e.target.value as BulkTarget)}
            className={fieldClass}
            {...fieldAria("id-bulk-target", undefined)}
          >
            {classes.length > 0 ? <option value="section">{t("id.bulkSection")}</option> : null}
            {classes.length > 0 ? <option value="class">{t("id.bulkClass")}</option> : null}
            {branches.length > 0 ? <option value="staff">{t("id.bulkStaff")}</option> : null}
          </select>
        </FormField>
        <div className="grid gap-3 sm:grid-cols-2">
          {target === "section" ? (
            <FormField id="id-bulk-section" label={t("id.section")} error={errors.section_id}>
              <select name="section_id" defaultValue="" className={fieldClass} {...fieldAria("id-bulk-section", errors.section_id)}>
                <option value="">{t("id.sectionPick")}</option>
                {sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.label}
                  </option>
                ))}
              </select>
            </FormField>
          ) : null}
          {target === "class" ? (
            <FormField id="id-bulk-class" label={t("id.class")} error={errors.class_id}>
              <select name="class_id" defaultValue="" className={fieldClass} {...fieldAria("id-bulk-class", errors.class_id)}>
                <option value="">{t("id.classPick")}</option>
                {classes.map((c) => (
                  <option key={c.id} value={c.id}>
                    {c.name}
                  </option>
                ))}
              </select>
            </FormField>
          ) : null}
          {target === "staff" ? (
            <FormField id="id-bulk-branch" label={t("id.branch")} error={errors.branch_id}>
              <select name="branch_id" defaultValue="" className={fieldClass} {...fieldAria("id-bulk-branch", errors.branch_id)}>
                <option value="">{t("id.branchPick")}</option>
                {branches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.name}
                  </option>
                ))}
              </select>
            </FormField>
          ) : null}
          {/* The other targets' fields stay empty so the API gets exactly one. */}
          {target !== "section" ? <input type="hidden" name="section_id" value="" /> : null}
          {target !== "class" ? <input type="hidden" name="class_id" value="" /> : null}
          {target !== "staff" ? <input type="hidden" name="branch_id" value="" /> : null}
          <FormField id="id-bulk-expires" label={t("id.expires")} error={errors.expires_on}>
            <input name="expires_on" type="date" className={fieldClass} {...fieldAria("id-bulk-expires", errors.expires_on)} />
          </FormField>
        </div>
        <FormAlert message={formError} />
        <Button type="submit" disabled={pending} className="self-start px-6">
          {pending ? t("sch.saving") : t("id.bulkBtn")}
        </Button>
      </form>
      {sheet.show ? <PrintSheet school={school} cards={sheet.cards} skipped={sheet.skipped} onClose={sheet.close} /> : null}
    </div>
  );
}

/** Regenerate (reprint) + revoke for one card row, each behind a confirm. */
export function CardActions({ school, card }: { school: PrintSchool; card: IdCard }) {
  const t = useT();
  const [open, setOpen] = useState<"regenerate" | "revoke" | null>(null);
  const regenSchema = useMemo(() => regenerateSchema(t), [t]);
  const regen = useAuthForm(keepOnFailure(t, regenerateCard, "id.err.lost"), regenSchema);
  const revSchema = useMemo(() => revokeSchema(t), [t]);
  const rev = useAuthForm(keepOnFailure(t, revokeCard, "id.err.lost"), revSchema);
  const sheet = usePrintSheet(regen.state.done ? regen.state.data : undefined);
  const id = (field: string) => `id-card-${card.id}-${field}`;

  return (
    <div className="flex w-full flex-col gap-2">
      <div className="flex flex-wrap gap-2 print:hidden">
        <Button
          type="button"
          variant="outline"
          aria-expanded={open === "regenerate"}
          onClick={() => setOpen(open === "regenerate" ? null : "regenerate")}
        >
          {t("id.regenerate")}
        </Button>
        {card.status === "active" ? (
          <Button
            type="button"
            variant="ghost"
            aria-expanded={open === "revoke"}
            onClick={() => setOpen(open === "revoke" ? null : "revoke")}
          >
            {t("id.revoke")}
          </Button>
        ) : null}
      </div>

      {open === "regenerate" ? (
        <form
          action={regen.formAction}
          onSubmit={regen.onSubmit}
          noValidate
          className="flex flex-col gap-3 rounded-lg border bg-muted/40 p-3 print:hidden"
        >
          <input type="hidden" name="card_id" value={card.id} />
          <p role="alert" className="text-sm font-medium">
            {t("id.regenerateHint", { name: card.person_name })}
          </p>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField id={id("expires")} label={t("id.expires")} error={regen.errors.expires_on}>
              <input
                name="expires_on"
                type="date"
                defaultValue={card.expires_on ?? ""}
                className={fieldClass}
                {...fieldAria(id("expires"), regen.errors.expires_on)}
              />
            </FormField>
          </div>
          <FormAlert message={regen.formError} />
          <Button type="submit" disabled={regen.pending} className="self-start px-6">
            {regen.pending ? t("sch.saving") : t("id.regenerateBtn")}
          </Button>
        </form>
      ) : null}
      {sheet.show ? <PrintSheet school={school} cards={sheet.cards} skipped={sheet.skipped} onClose={sheet.close} /> : null}

      {open === "revoke" ? (
        <form
          action={rev.formAction}
          onSubmit={rev.onSubmit}
          noValidate
          className="flex flex-col gap-3 rounded-lg border bg-muted/40 p-3 print:hidden"
        >
          <input type="hidden" name="card_id" value={card.id} />
          <p role="alert" className="text-sm font-medium">
            {t("id.revokeHint", { name: card.person_name })}
          </p>
          <FormAlert message={rev.formError} />
          {rev.state.done && rev.state.data?.notice ? (
            <p role="status" className="rounded-md bg-success px-3 py-2 text-sm font-medium text-success-foreground">
              {rev.state.data.notice}
            </p>
          ) : (
            <Button type="submit" disabled={rev.pending} className="self-start px-6">
              {rev.pending ? t("sch.saving") : t("id.revokeBtn")}
            </Button>
          )}
        </form>
      ) : null}
    </div>
  );
}
