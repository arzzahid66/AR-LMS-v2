import Link from "next/link";
import { AnnouncementsPager } from "@/components/announcements/bits";
import { DiaryCard, DiaryEmpty } from "@/components/diary/bits";
import { DiaryEntryForm } from "@/components/diary/form";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { Button, buttonVariants } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { fieldClass } from "@/components/ui/field";
import { requireUser } from "@/lib/auth/api";
import { loadDiaryPickers } from "@/lib/diary/pickers";
import { isDiaryDate, officeDiaryHref, schoolToday, uuidParam } from "@/lib/diary/rules";
import { getServerT } from "@/lib/i18n-server";
import { pageParam } from "@/lib/parent/views";
import { scall, signal } from "@/lib/school/api";
import { can } from "@/lib/school/permissions";

const PAGE_SIZE = 20;
const PATH = "/admin/diary";

/**
 * Office diary: every entry in branch scope, filterable by section, subject and
 * day. With `diary.manage` an entry inside its edit window can be changed here
 * (and a new one written); locked entries stay read-only, as the API enforces.
 */
export async function OfficeDiaryPage({
  section: sectionParam,
  subject: subjectParam,
  date: dateParam,
  page: pageParamValue,
}: {
  section?: string;
  subject?: string;
  date?: string;
  page?: string;
}) {
  const t = await getServerT();
  const me = await requireUser(PATH);
  if (!can(me.permissions, "diary.view")) return <NoAccess />;
  const manage = can(me.permissions, "diary.manage");
  const section = uuidParam(sectionParam);
  const subject = uuidParam(subjectParam);
  const date = dateParam && isDiaryDate(dateParam) ? dateParam : undefined;
  const page = pageParam(pageParamValue);
  const today = schoolToday();
  const [result, pickers] = await Promise.all([
    scall((c) =>
      c.GET("/api/v1/diary", {
        params: {
          query: { page, page_size: PAGE_SIZE, section_id: section, subject_id: subject, date_from: date, date_to: date },
        },
        cache: "no-store",
        signal: signal(),
      }),
    ),
    loadDiaryPickers(me),
  ]);
  const header = <PageHeader title={t("diary.title")} description={t("diary.office.desc")} />;
  const shell = "flex w-full flex-col gap-4 [overflow-wrap:anywhere]";
  if (result.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <LoadProblem result={result} />
      </div>
    );
  }
  const filtered = Boolean(section || subject || date);
  const canPick = pickers.sections.length > 0 && pickers.subjects.length > 0;

  return (
    <div className={shell}>
      {header}
      <form method="get" action={PATH} aria-label={t("diary.filter")} className="grid gap-3 sm:grid-cols-2">
        {canPick ? (
          <>
            <div className="flex flex-col gap-1">
              <label htmlFor="diary-filter-section" className="text-sm font-medium">
                {t("diary.section")}
              </label>
              <select id="diary-filter-section" name="section" defaultValue={section ?? ""} className={fieldClass}>
                <option value="">{t("diary.allSections")}</option>
                {pickers.sections.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.className} - {s.name}
                  </option>
                ))}
              </select>
            </div>
            <div className="flex flex-col gap-1">
              <label htmlFor="diary-filter-subject" className="text-sm font-medium">
                {t("diary.subject")}
              </label>
              <select id="diary-filter-subject" name="subject" defaultValue={subject ?? ""} className={fieldClass}>
                <option value="">{t("diary.allSubjects")}</option>
                {pickers.subjects.map((s) => (
                  <option key={s.id} value={s.id}>
                    {s.name}
                  </option>
                ))}
              </select>
            </div>
          </>
        ) : (
          <p className="text-sm text-muted-foreground sm:col-span-2">{t("diary.noPickers")}</p>
        )}
        <div className="flex flex-col gap-1">
          <label htmlFor="diary-filter-date" className="text-sm font-medium">
            {t("diary.date")}
          </label>
          <input id="diary-filter-date" name="date" type="date" max={today} defaultValue={date ?? ""} className={fieldClass} />
        </div>
        <div className="flex flex-wrap items-end gap-2">
          <Button type="submit" variant="outline">
            {t("diary.show")}
          </Button>
          {filtered ? (
            <Link href={PATH} className={buttonVariants({ variant: "ghost" })}>
              {t("diary.clearFilters")}
            </Link>
          ) : null}
        </div>
      </form>

      {manage && canPick ? (
        <Card>
          <details>
            <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">{t("diary.new")}</summary>
            <div className="pt-3">
              <DiaryEntryForm idPrefix="diary-new" today={today} entryDate={date ?? today} pickers={pickers} />
            </div>
          </details>
        </Card>
      ) : null}
      {!manage ? (
        <Card>
          <CardDescription>{t("diary.viewOnly")}</CardDescription>
        </Card>
      ) : null}

      {result.data.items.length === 0 ? (
        <DiaryEmpty hint={!filtered} />
      ) : (
        <ul className="flex flex-col gap-3">
          {result.data.items.map((entry) => (
            <li key={entry.id} className="flex flex-col gap-2">
              <DiaryCard entry={entry} showSection />
              {manage && entry.editable ? (
                <details className="rounded-xl border bg-card px-4 py-1 shadow-sm">
                  <summary className="flex min-h-11 cursor-pointer items-center text-sm font-semibold">{t("diary.edit")}</summary>
                  <div className="pb-4 pt-2">
                    <DiaryEntryForm idPrefix={`diary-edit-${entry.id}`} today={today} initial={entry} />
                  </div>
                </details>
              ) : manage ? (
                <p className="px-1 text-xs text-muted-foreground">{t("diary.lockedHint")}</p>
              ) : null}
            </li>
          ))}
        </ul>
      )}
      <AnnouncementsPager
        page={page}
        total={result.data.total}
        pageSize={result.data.page_size}
        href={(p) => officeDiaryHref({ section, subject, date, page: p })}
      />
    </div>
  );
}
