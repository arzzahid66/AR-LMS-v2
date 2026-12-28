import { z } from "zod";
import type { components } from "@fss/api-client";
import { uuidParam } from "@/lib/diary/rules";
import type { Translate } from "@/lib/i18n";
import type { MessageKey } from "@/messages/en";

// Pure LMS-lessons rules (no Next.js imports): permission/menu gating, link
// validation, form schemas and refusal wording. The API re-checks everything
// (module, flag, branch and assignment scope, https links).

type S = components["schemas"];
export type Lesson = S["LessonOut"];
export type LessonStatus = Lesson["status"];
export type MyLessons = S["MyLessonsOut"];

export { uuidParam };

export const canViewLessons = (permissions: readonly string[]) => permissions.includes("lms.view");
export const canManageLessons = (permissions: readonly string[]) => permissions.includes("lms.manage");
/** Writing needs the teacher's pen or the office's manage right; the API re-checks scope. */
export const canWriteLessons = (permissions: readonly string[]) =>
  permissions.includes("lms.write") || canManageLessons(permissions);
/** The staff list itself answers any of view/write/manage (visibility is per row). */
export const canOpenLessons = (permissions: readonly string[]) =>
  canViewLessons(permissions) || canWriteLessons(permissions);
/** A write-without-manage login is narrowed by the API to its own assignments. */
export const isTeacherScoped = (permissions: readonly string[]) =>
  permissions.includes("lms.write") && !canManageLessons(permissions);

/** Menu entry: the shared office screen, else none (accountants hold no lms right). */
export function lessonsHref(permissions: readonly string[]): string | null {
  return canOpenLessons(permissions) ? "/admin/lessons" : null;
}

/**
 * May this login change this lesson (edit/publish/unpublish/archive)?
 * Archived is locked for everyone; the office (manage) may touch anyone's
 * lesson in scope, a write-only teacher only their own. The API re-checks
 * branch + assignment scope, so a stale assignment answers 404 plainly.
 */
export function canEditLesson(
  permissions: readonly string[],
  lesson: Pick<Lesson, "status" | "author_id">,
  meId: string,
): boolean {
  if (lesson.status === "archived") return false;
  if (canManageLessons(permissions)) return true;
  return permissions.includes("lms.write") && lesson.author_id === meId;
}

/** The status filter the screen asked for; anything else means all. */
export function statusParam(value: string | undefined): LessonStatus | undefined {
  return value === "draft" || value === "published" || value === "archived" ? value : undefined;
}

/**
 * An external link a parent phone can open, mirroring the API: https only,
 * dotted hostname of plain labels (never an IP address in any spelling, so
 * a lesson cannot point at the phone's own network), no credentials, no
 * spaces/backslash/control characters, at most 2000 characters.
 * Used for the form and again before rendering a stored link as an href.
 */
export function isHttpsLink(value: string): boolean {
  const link = value.trim();
  if (link.length === 0 || link.length > 2000 || /[\s\\\u0000-\u001f\u007f]/.test(link)) return false;
  try {
    const url = new URL(link);
    if (url.protocol !== "https:" || url.username !== "" || url.password !== "") return false;
    if (url.port !== "" && Number(url.port) === 0) return false;
    const labels = url.hostname.replace(/\.$/, "").split(".");
    if (labels.length < 2) return false;
    // 127.0.0.1 and its obfuscated spellings (0x7f.1, 0177.0.0.1) are
    // normalised by URL to a dotted quad; a numeric last label is an IP
    // form either way, never a site name.
    if (/^\d+$/.test(labels[labels.length - 1])) return false;
    return labels.every(
      (label) =>
        label.length >= 1 &&
        label.length <= 63 &&
        !label.startsWith("-") &&
        !label.endsWith("-") &&
        /^[a-z0-9-]+$/.test(label),
    );
  } catch {
    return false;
  }
}

const uuid = (t: Translate) => z.string().refine((v) => uuidParam(v) === v, t("lms.err.target"));
const optionalText = (max: number) => z.string().trim().max(max).default("");
const optionalLink = (t: Translate) =>
  z
    .string()
    .trim()
    .max(2000)
    .refine((v) => v === "" || isHttpsLink(v), t("lms.err.link"))
    .default("");

/** Add a lesson, or edit one (lesson_id present). One schema for browser + action. */
export function lessonSchema(t: Translate) {
  return z
    .object({
      lesson_id: z.string().default(""),
      class_id: uuid(t),
      subject_id: uuid(t),
      sort_order: z.string().default(""),
      title_en: optionalText(200),
      title_ur: optionalText(200),
      description_en: optionalText(2000),
      description_ur: optionalText(2000),
      video_url: optionalLink(t),
      pdf_url: optionalLink(t),
    })
    .superRefine((form, ctx) => {
      if (!form.title_en && !form.title_ur) {
        ctx.addIssue({ code: "custom", path: ["title_en"], message: t("lms.err.title") });
      }
      if (!form.video_url && !form.pdf_url) {
        ctx.addIssue({ code: "custom", path: ["video_url"], message: t("lms.err.needLink") });
      }
    });
}
export type LessonForm = z.infer<ReturnType<typeof lessonSchema>>;

const blankToNull = (value: string) => (value === "" ? null : value);

function lessonFields(form: LessonForm) {
  const order = Number.parseInt(form.sort_order, 10);
  return {
    title_en: blankToNull(form.title_en),
    title_ur: blankToNull(form.title_ur),
    description_en: blankToNull(form.description_en),
    description_ur: blankToNull(form.description_ur),
    video_url: blankToNull(form.video_url),
    pdf_url: blankToNull(form.pdf_url),
    sort_order: Number.isFinite(order) ? order : null,
  };
}

/** Form values -> the create body (order appends server-side when omitted). */
export function lessonCreateBody(form: LessonForm): S["LessonIn"] {
  return { class_id: form.class_id, subject_id: form.subject_id, ...lessonFields(form) };
}

/** Form values -> the full-replace edit body; the current order is kept. */
export function lessonUpdateBody(form: LessonForm): S["LessonFields"] {
  return lessonFields(form);
}

/** Plain words for an API refusal; the detail text is matched, never shown raw. */
export function lessonErrorKey(status: number, detail: string): MessageKey {
  if (status === 404) return "lms.err.notFound";
  if (status === 403) return "lms.err.noAccess";
  if (status === 409) return "lms.err.state";
  if (status === 429) return "lms.err.tooMany";
  if (status === 422 && detail.includes("not taught")) return "lms.err.notTaught";
  if (status === 422 && detail.includes("https")) return "lms.err.link";
  if (status === 422 && detail.includes("title")) return "lms.err.title";
  if (status === 422 && detail.includes("video link")) return "lms.err.needLink";
  return "lms.err.generic";
}
