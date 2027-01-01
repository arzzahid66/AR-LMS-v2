import { LessonBody, LessonLinks, PublishedLine } from "@/components/lms/bits";
import { ChildSwitch, childName, loadChild } from "@/components/parent/api-shared";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem } from "@/components/school/server-bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { getServerT } from "@/lib/i18n-server";
import { getChildLessons } from "@/lib/parent/data";
import { PARENT_SHELL } from "@/lib/parent/shell";

const shell = PARENT_SHELL;

/** Parent lessons: published video/PDF lessons of the selected child's
 *  class, grouped by subject. Drafts/archived never reach this screen. */
export async function ParentLessonsPage({ childId }: { childId: string | undefined }) {
  const t = await getServerT();
  const { stop, child, items } = await loadChild("/parent/lessons", childId);
  if (!child) return stop;
  const result = await getChildLessons(child.id);
  const header = (
    <PageHeader title={t("lms.title")} description={t("lms.parentDesc", { name: childName(child) })} />
  );
  if (result.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <ChildSwitch items={items} current={child.id} path="/parent/lessons" />
        <LoadProblem result={result} />
      </div>
    );
  }
  const data = result.data;
  const subjects = data.subjects.filter((subject) => subject.lessons.length > 0);
  return (
    <div className={shell}>
      {header}
      <ChildSwitch items={items} current={child.id} path="/parent/lessons" />
      {data.class_name && data.section_name ? (
        <p className="text-sm font-medium text-muted-foreground">
          {t("lms.classLine", { className: data.class_name, sectionName: data.section_name })}
        </p>
      ) : null}
      {!data.class_id ? (
        <Card>
          <CardDescription>{t("lms.parentNoClass")}</CardDescription>
        </Card>
      ) : subjects.length === 0 ? (
        <Card>
          <CardDescription>{t("lms.parentNone")}</CardDescription>
        </Card>
      ) : (
        subjects.map((subject) => (
          <Card key={subject.subject_id} data-testid="parent-lessons-subject">
            <CardTitle>{subject.subject_name}</CardTitle>
            <ol className="mt-4 flex flex-col gap-3">
              {subject.lessons.map((lesson) => (
                <li key={lesson.id} className="rounded-xl border bg-background p-4" data-testid="parent-lesson">
                  <LessonBody lesson={lesson} />
                  <PublishedLine lesson={lesson} />
                  <LessonLinks lesson={lesson} />
                </li>
              ))}
            </ol>
          </Card>
        ))
      )}
    </div>
  );
}
