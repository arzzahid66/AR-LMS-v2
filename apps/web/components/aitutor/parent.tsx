import { AskTutorForm } from "@/components/aitutor/forms";
import { ChildSwitch, childName, loadChild } from "@/components/parent/api-shared";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem } from "@/components/school/server-bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { getServerT } from "@/lib/i18n-server";
import { childTutorStatus } from "@/lib/aitutor/data";
import { PARENT_SHELL } from "@/lib/parent/shell";

const shell = PARENT_SHELL;

/** Parent AI tutor: ask about the selected child's class. Answers come
 *  only from that class's published lessons, syllabus topics and approved
 *  question-bank topics, with the source shown; anything else gets a
 *  plain "not in school material" or a safety redirect. */
export async function ParentTutorPage({ childId }: { childId: string | undefined }) {
  const t = await getServerT();
  const { stop, child, items } = await loadChild("/parent/tutor", childId);
  if (!child) return stop;
  const result = await childTutorStatus(child.id);
  const header = (
    <PageHeader title={t("tutor.title")} description={t("tutor.parentDesc", { name: childName(child) })} />
  );
  if (result.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <ChildSwitch items={items} current={child.id} path="/parent/tutor" />
        <LoadProblem result={result} />
      </div>
    );
  }
  const status = result.data;
  return (
    <div className={shell}>
      {header}
      <ChildSwitch items={items} current={child.id} path="/parent/tutor" />
      <Card data-testid="tutor-how">
        <CardTitle>{t("tutor.howTitle")}</CardTitle>
        <CardDescription>{t("tutor.howBody")}</CardDescription>
        <p className="mt-2 text-sm text-muted-foreground">
          {t("tutor.limitLine", { limit: String(status.student_daily_limit) })} ·{" "}
          {t("tutor.todayCount", {
            count: String(status.questions_today),
            limit: String(status.student_daily_limit),
          })}
        </p>
      </Card>
      {!status.class_id ? (
        <Card>
          <CardDescription>{t("tutor.parentNoClass")}</CardDescription>
        </Card>
      ) : !status.enabled ? (
        <Card data-testid="tutor-off">
          <CardTitle>{t("tutor.offTitle")}</CardTitle>
          <CardDescription>{t("tutor.offBody")}</CardDescription>
        </Card>
      ) : (
        <Card>
          <CardTitle>
            {t("tutor.askTitle", { className: status.class_name ?? "" })}
          </CardTitle>
          <div className="mt-4">
            <AskTutorForm studentId={child.id} status={status} />
          </div>
        </Card>
      )}
    </div>
  );
}
