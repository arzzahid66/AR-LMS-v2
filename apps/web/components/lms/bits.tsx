import { BilingualText } from "@/components/questionbank/bits";
import { Pill } from "@/components/school/bits";
import { formatDateTime } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { isHttpsLink, type Lesson } from "@/lib/lms/rules";

/** Draft = staff only, published = parents see it, archived = history. */
export async function LessonStatusPill({ status }: { status: Lesson["status"] }) {
  const t = await getServerT();
  const tone = status === "published" ? "good" : status === "draft" ? "warn" : "muted";
  return <Pill tone={tone}>{t(`lms.status.${status}`)}</Pill>;
}

/**
 * The lesson's external links as big tap targets (new tab, no referrer
 * beyond the origin). A stored value that is not a plain https link is
 * never rendered as an href, whatever the API sent.
 */
export async function LessonLinks({ lesson }: { lesson: Pick<Lesson, "video_url" | "pdf_url"> }) {
  const t = await getServerT();
  const links = [
    lesson.video_url && isHttpsLink(lesson.video_url)
      ? { href: lesson.video_url, label: t("lms.watchVideo") }
      : null,
    lesson.pdf_url && isHttpsLink(lesson.pdf_url) ? { href: lesson.pdf_url, label: t("lms.openPdf") } : null,
  ].filter((link) => link !== null);
  if (links.length === 0) return null;
  return (
    <div className="mt-3 flex flex-wrap gap-2">
      {links.map((link) => (
        <a
          key={link.label}
          href={link.href}
          target="_blank"
          rel="noopener noreferrer"
          className="inline-flex min-h-11 items-center rounded-xl bg-primary px-4 text-sm font-semibold text-primary-foreground hover:opacity-90"
        >
          {link.label}
        </a>
      ))}
    </div>
  );
}

/** One lesson's words: EN title/description, then UR right-to-left. */
export function LessonBody({ lesson, titleClassName }: { lesson: Lesson; titleClassName?: string }) {
  return (
    <div className="min-w-0">
      <BilingualText
        en={lesson.title_en}
        ur={lesson.title_ur}
        className={titleClassName ?? "break-words text-base font-semibold"}
      />
      {lesson.description_en || lesson.description_ur ? (
        <div className="mt-1 text-sm text-muted-foreground">
          <BilingualText en={lesson.description_en} ur={lesson.description_ur} />
        </div>
      ) : null}
    </div>
  );
}

/** Published date line (parents and staff), when the lesson is live. */
export async function PublishedLine({ lesson }: { lesson: Lesson }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  if (!lesson.published_at) return null;
  return (
    <p className="mt-1 text-xs text-muted-foreground">
      {t("lms.publishedOn", { date: formatDateTime(lesson.published_at, locale) })}
    </p>
  );
}
