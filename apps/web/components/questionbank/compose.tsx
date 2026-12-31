"use client";

import { useT } from "@/components/locale-provider";
import { useMemo, useState } from "react";
import { z } from "zod";
import { FormAlert, useAuthForm } from "@/components/auth/form-bits";
import { BilingualText } from "@/components/questionbank/bits";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField } from "@/components/ui/form-field";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import { saveComposition } from "@/lib/questionbank/actions";
import {
  addableQuestions,
  composeState,
  compositionMarks,
  effectiveMarks,
  moved,
  sectionMarks,
  type ComposeSection,
  type QbPaperDetail,
  type QbQuestion,
} from "@/lib/questionbank/rules";
import { cn } from "@/lib/utils";

const emptySchema = z.object({}).passthrough();
const areaClass = cn(fieldClass, "h-auto py-2 leading-relaxed");
const emptySection = (): ComposeSection => ({
  title_en: "",
  title_ur: "",
  instructions_en: "",
  instructions_ur: "",
  items: [],
});

/**
 * Paper composer: sections of approved questions (same class + subject
 * only — the picker is fed approved questions and the API re-checks),
 * reorder by up/down buttons (360px-safe, no drag), per-question marks,
 * live section + total marks. Saving replaces the whole composition.
 */
export function ComposeEditor({ paper, approved }: { paper: QbPaperDetail; approved: QbQuestion[] }) {
  const t = useT();
  const { state, formAction, pending, formError } = useAuthForm(
    keepOnFailure(t, saveComposition, "qb.err.lost"),
    emptySchema,
  );
  const byId = useMemo(() => new Map(approved.map((q) => [q.id, q])), [approved]);
  const ownMarks = useMemo(() => {
    const map = new Map(approved.map((q) => [q.id, q.marks]));
    for (const section of paper.sections) {
      for (const q of section.questions) if (!map.has(q.question_id)) map.set(q.question_id, q.marks);
    }
    return map;
  }, [approved, paper]);
  const [sections, setSections] = useState<ComposeSection[]>(() =>
    paper.sections.length > 0 ? composeState(paper, ownMarks) : [emptySection()],
  );
  const [target, setTarget] = useState(0);
  const [search, setSearch] = useState("");
  const total = compositionMarks(sections, ownMarks);
  const count = sections.reduce((sum, s) => sum + s.items.length, 0);
  const addable = addableQuestions(approved, sections).filter((q) => {
    const needle = search.trim().toLowerCase();
    if (!needle) return true;
    return [q.text_en, q.text_ur, q.topic].some((v) => v?.toLowerCase().includes(needle));
  });
  const targetIndex = Math.min(target, sections.length - 1);

  const patchSection = (index: number, patch: Partial<ComposeSection>) =>
    setSections((prev) => prev.map((s, i) => (i === index ? { ...s, ...patch } : s)));
  const patchItem = (sectionIndex: number, itemIndex: number, marks: string) =>
    setSections((prev) =>
      prev.map((s, i) =>
        i === sectionIndex
          ? { ...s, items: s.items.map((item, j) => (j === itemIndex ? { ...item, marks_override: marks } : item)) }
          : s,
      ),
    );

  return (
    <div className="flex flex-col gap-5">
      <div
        role="status"
        className="flex flex-wrap items-center gap-x-4 gap-y-1 rounded-xl border border-s-4 border-s-primary bg-card p-4 shadow-sm"
      >
        <span className="text-base font-bold">{t("qb.totalMarks", { marks: String(total) })}</span>
        <span className="text-sm text-muted-foreground">{t("qb.questionCount", { count: String(count) })}</span>
      </div>

      {sections.map((section, sectionIndex) => (
        <section
          key={sectionIndex}
          data-testid="qb-section"
          aria-label={section.title_en || section.title_ur || t("qb.addSection")}
          className="flex flex-col gap-3 rounded-xl border bg-background p-4"
        >
          <div className="flex flex-wrap items-center gap-2">
            <span className="text-sm font-bold">
              {section.title_en || section.title_ur || `${t("qb.addSection")} ${sectionIndex + 1}`}
            </span>
            <span className="text-xs text-muted-foreground">
              {t("qb.sectionMarks", { marks: String(sectionMarks(section, ownMarks)) })}
            </span>
            <span className="ms-auto flex gap-1">
              <Button
                type="button"
                variant="outline"
                className="min-h-11 min-w-11 px-3"
                aria-label={t("qb.moveSectionUp")}
                disabled={sectionIndex === 0}
                onClick={() => setSections((prev) => moved(prev, sectionIndex, "up"))}
              >
                ↑
              </Button>
              <Button
                type="button"
                variant="outline"
                className="min-h-11 min-w-11 px-3"
                aria-label={t("qb.moveSectionDown")}
                disabled={sectionIndex === sections.length - 1}
                onClick={() => setSections((prev) => moved(prev, sectionIndex, "down"))}
              >
                ↓
              </Button>
              {sections.length > 1 ? (
                <Button
                  type="button"
                  variant="ghost"
                  className="min-h-11"
                  onClick={() => setSections((prev) => prev.filter((_, i) => i !== sectionIndex))}
                >
                  {t("qb.removeSection")}
                </Button>
              ) : null}
            </span>
          </div>
          <div className="grid gap-3 sm:grid-cols-2">
            <FormField id={`qb-sec-${sectionIndex}-en`} label={t("qb.sectionTitleEn")}>
              <input
                id={`qb-sec-${sectionIndex}-en`}
                dir="auto"
                value={section.title_en}
                onChange={(e) => patchSection(sectionIndex, { title_en: e.target.value })}
                className={fieldClass}
              />
            </FormField>
            <FormField id={`qb-sec-${sectionIndex}-ur`} label={t("qb.sectionTitleUr")}>
              <input
                id={`qb-sec-${sectionIndex}-ur`}
                dir="rtl"
                lang="ur"
                value={section.title_ur}
                onChange={(e) => patchSection(sectionIndex, { title_ur: e.target.value })}
                className={fieldClass}
              />
            </FormField>
            <FormField id={`qb-sec-${sectionIndex}-ins-en`} label={t("qb.sectionInstructionsEn")}>
              <textarea
                id={`qb-sec-${sectionIndex}-ins-en`}
                dir="auto"
                rows={2}
                value={section.instructions_en}
                onChange={(e) => patchSection(sectionIndex, { instructions_en: e.target.value })}
                className={areaClass}
              />
            </FormField>
            <FormField id={`qb-sec-${sectionIndex}-ins-ur`} label={t("qb.sectionInstructionsUr")}>
              <textarea
                id={`qb-sec-${sectionIndex}-ins-ur`}
                dir="rtl"
                lang="ur"
                rows={2}
                value={section.instructions_ur}
                onChange={(e) => patchSection(sectionIndex, { instructions_ur: e.target.value })}
                className={areaClass}
              />
            </FormField>
          </div>

          <ol className="flex flex-col gap-2">
            {section.items.map((item, itemIndex) => {
              const number =
                sections.slice(0, sectionIndex).reduce((sum, s) => sum + s.items.length, 0) + itemIndex + 1;
              const question = byId.get(item.question_id);
              const paperQuestion = paper.sections
                .flatMap((s) => s.questions)
                .find((q) => q.question_id === item.question_id);
              return (
                <li
                  key={item.question_id}
                  data-testid="qb-paper-question"
                  className="flex flex-col gap-2 rounded-lg border bg-card p-3"
                >
                  <div className="flex items-start gap-2">
                    <span className="shrink-0 text-sm font-bold">{t("qb.questionNo", { number: String(number) })}</span>
                    <span className="min-w-0 flex-1 text-sm">
                      <BilingualText
                        en={question?.text_en ?? paperQuestion?.text_en ?? null}
                        ur={question?.text_ur ?? paperQuestion?.text_ur ?? null}
                      />
                      <span className="mt-1 block text-xs text-muted-foreground">
                        {(question?.topic ?? paperQuestion?.topic ?? "")} ·{" "}
                        {t(`qb.qtype.${question?.qtype ?? paperQuestion?.qtype ?? "short"}`)} ·{" "}
                        {t("qb.marksLine", { marks: String(effectiveMarks(item, ownMarks)) })}
                      </span>
                    </span>
                  </div>
                  <div className="flex flex-wrap items-end gap-2">
                    <div className="flex flex-col gap-1">
                      <label htmlFor={`qb-item-marks-${item.question_id}`} className="text-xs font-medium">
                        {t("qb.marksOverride")}
                      </label>
                      <input
                        id={`qb-item-marks-${item.question_id}`}
                        type="number"
                        min={1}
                        max={100}
                        inputMode="numeric"
                        value={item.marks_override}
                        placeholder={String(ownMarks.get(item.question_id) ?? "")}
                        onChange={(e) => patchItem(sectionIndex, itemIndex, e.target.value)}
                        className={cn(fieldClass, "w-24")}
                      />
                    </div>
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 min-w-11 px-3"
                      aria-label={t("qb.moveQuestionUp")}
                      disabled={itemIndex === 0}
                      onClick={() =>
                        patchSection(sectionIndex, { items: moved(section.items, itemIndex, "up") })
                      }
                    >
                      ↑
                    </Button>
                    <Button
                      type="button"
                      variant="outline"
                      className="min-h-11 min-w-11 px-3"
                      aria-label={t("qb.moveQuestionDown")}
                      disabled={itemIndex === section.items.length - 1}
                      onClick={() =>
                        patchSection(sectionIndex, { items: moved(section.items, itemIndex, "down") })
                      }
                    >
                      ↓
                    </Button>
                    <Button
                      type="button"
                      variant="ghost"
                      className="min-h-11"
                      onClick={() =>
                        patchSection(sectionIndex, {
                          items: section.items.filter((_, j) => j !== itemIndex),
                        })
                      }
                    >
                      {t("qb.removeQuestion")}
                    </Button>
                  </div>
                </li>
              );
            })}
          </ol>
        </section>
      ))}

      <Button
        type="button"
        variant="outline"
        className="min-h-11 self-start"
        disabled={sections.length >= 20}
        onClick={() => setSections((prev) => [...prev, emptySection()])}
      >
        {t("qb.addSection")}
      </Button>

      <section aria-label={t("qb.pickQuestion")} className="flex flex-col gap-3 rounded-xl border bg-background p-4">
        <h2 className="text-base font-semibold">{t("qb.pickQuestion")}</h2>
        <div className="grid gap-3 sm:grid-cols-2">
          <FormField id="qb-pick-search" label={t("qb.pickSearch")}>
            <input
              id="qb-pick-search"
              dir="auto"
              value={search}
              onChange={(e) => setSearch(e.target.value)}
              className={fieldClass}
            />
          </FormField>
          <FormField id="qb-pick-section" label={t("qb.pickSection")}>
            <select
              id="qb-pick-section"
              value={targetIndex}
              onChange={(e) => setTarget(Number(e.target.value))}
              className={fieldClass}
            >
              {sections.map((section, i) => (
                <option key={i} value={i}>
                  {section.title_en || section.title_ur || `${t("qb.addSection")} ${i + 1}`}
                </option>
              ))}
            </select>
          </FormField>
        </div>
        {addable.length === 0 ? (
          <p role="status" className="text-sm text-muted-foreground">
            {t("qb.pickNone")}
          </p>
        ) : (
          <ul className="flex flex-col gap-2">
            {addable.map((question) => (
              <li
                key={question.id}
                data-testid="qb-pick-question"
                className="flex items-start gap-3 rounded-lg border bg-card p-3"
              >
                <span className="min-w-0 flex-1 text-sm">
                  <BilingualText en={question.text_en} ur={question.text_ur} />
                  <span className="mt-1 block text-xs text-muted-foreground">
                    {question.topic} · {t(`qb.qtype.${question.qtype}`)} · {t(`qb.difficulty.${question.difficulty}`)} ·{" "}
                    {t("qb.marksLine", { marks: String(question.marks) })}
                  </span>
                </span>
                <Button
                  type="button"
                  className="min-h-11 shrink-0 px-5"
                  onClick={() =>
                    setSections((prev) =>
                      prev.map((s, i) =>
                        i === targetIndex
                          ? { ...s, items: [...s.items, { question_id: question.id, marks_override: "" }] }
                          : s,
                      ),
                    )
                  }
                >
                  {t("qb.addToSection")}
                </Button>
              </li>
            ))}
          </ul>
        )}
      </section>

      <form action={formAction} className="flex flex-col gap-2">
        <input type="hidden" name="paper_id" value={paper.id} />
        <input type="hidden" name="composition_json" value={JSON.stringify(sections)} />
        {/* The composition as loaded (from the server paper, never the typed
            sections): the API compares it under the paper lock and refuses a
            stale save. It only refreshes when a save succeeds and the page
            revalidates — a refusal keeps the old list, so a repeat Save
            keeps refusing instead of overwriting the other save. */}
        <input
          type="hidden"
          name="expected_composition_json"
          value={JSON.stringify(paper.sections.length > 0 ? composeState(paper, ownMarks) : [])}
        />
        <FormAlert message={formError} />
        {state.done ? (
          <p role="status" className="text-sm font-medium text-primary">
            {t("qb.compositionSaved", { marks: String(total) })}
          </p>
        ) : null}
        <Button type="submit" disabled={pending} className="min-h-11 self-start px-6">
          {pending ? t("qb.saving") : t("qb.saveComposition")}
        </Button>
      </form>
    </div>
  );
}
