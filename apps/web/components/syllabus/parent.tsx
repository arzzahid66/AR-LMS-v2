import { CoveredLine, ProgressBar } from "@/components/syllabus/bits";
import { ChildSwitch, childName, loadChild } from "@/components/parent/api-shared";
import { PageHeader, Pill } from "@/components/school/bits";
import { LoadProblem } from "@/components/school/server-bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { formatDate } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { getChildSyllabus } from "@/lib/parent/data";
import { groupByChapter } from "@/lib/syllabus/rules";
import { PARENT_SHELL } from "@/lib/parent/shell";

const shell = PARENT_SHELL;

/** Parent syllabus: per-subject topics of the selected child's class, with
 *  covered status for the child's own section and a progress bar. */
export async function ParentSyllabusPage({ childId }: { childId: string | undefined }) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const { stop, child, items } = await loadChild("/parent/syllabus", childId);
  if (!child) return stop;
  const result = await getChildSyllabus(child.id);
  const header = (
    <PageHeader title={t("syl.title")} description={t("syl.parentDesc", { name: childName(child) })} />
  );
  if (result.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <ChildSwitch items={items} current={child.id} path="/parent/syllabus" />
        <LoadProblem result={result} />
      </div>
    );
  }
  const data = result.data;
  return (
    <div className={shell}>
      {header}
      <ChildSwitch items={items} current={child.id} path="/parent/syllabus" />
      {data.class_name && data.section_name ? (
        <p className="text-sm font-medium text-muted-foreground">
          {t("syl.classLine", { className: data.class_name, sectionName: data.section_name })}
        </p>
      ) : null}
      {!data.class_id ? (
        <Card>
          <CardDescription>{t("syl.parentNoClass")}</CardDescription>
        </Card>
      ) : data.subjects.length === 0 ? (
        <Card>
          <CardDescription>{t("syl.parentNone")}</CardDescription>
        </Card>
      ) : (
        data.subjects.map((subject) => (
          <Card key={subject.subject_id} data-testid="parent-syllabus-subject">
            <CardTitle>{subject.subject_name}</CardTitle>
            <div className="mt-3">
              <ProgressBar
                label={subject.subject_name}
                percent={subject.percent}
                covered={subject.covered_topics}
                total={subject.total_topics}
                showLabel={false}
              />
            </div>
            {subject.topics.length === 0 ? (
              <CardDescription className="mt-3">{t("syl.parentNoTopics")}</CardDescription>
            ) : (
              <div className="mt-4 flex flex-col gap-4">
                {groupByChapter(subject.topics).map((group, groupIndex) => (
                  <section key={`${group.chapter ?? ""}-${groupIndex}`} aria-label={group.chapter ?? t("syl.noChapter")}>
                    <h2 className="mb-2 text-sm font-semibold tracking-wide text-muted-foreground uppercase">
                      {group.chapter ?? t("syl.noChapter")}
                    </h2>
                    <ol className="flex flex-col gap-2">
                      {group.topics.map((topic) => (
                        <li key={topic.id} className="rounded-xl border bg-background p-3" data-testid="parent-syllabus-topic">
                          <div className="flex flex-wrap items-center gap-2">
                            <span className="min-w-0 flex-1 break-words text-sm font-semibold">{topic.title}</span>
                            {topic.term ? <Pill>{topic.term}</Pill> : null}
                          </div>
                          {topic.description ? (
                            <p className="mt-1 text-sm whitespace-pre-wrap text-muted-foreground">{topic.description}</p>
                          ) : null}
                          {topic.target_date && !topic.covered_on ? (
                            <p className="mt-1 text-xs text-muted-foreground">
                              {t("syl.targetBy", { date: formatDate(topic.target_date, locale) })}
                            </p>
                          ) : null}
                          <p className="mt-2">
                            <CoveredLine
                              coveredOn={topic.covered_on}
                              coveredByName={topic.covered_by_name}
                              note={topic.coverage_note}
                            />
                          </p>
                        </li>
                      ))}
                    </ol>
                  </section>
                ))}
              </div>
            )}
          </Card>
        ))
      )}
    </div>
  );
}
