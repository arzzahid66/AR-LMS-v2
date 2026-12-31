import Link from "next/link";
import { LiveCountdown, LiveStatusPill, LiveWhen } from "@/components/lms/live-bits";
import { LiveJoinButton } from "@/components/lms/live-join-button";
import { ChildSwitch, childName, loadChild } from "@/components/parent/api-shared";
import { PageHeader } from "@/components/school/bits";
import { LoadProblem } from "@/components/school/server-bits";
import { Card, CardDescription } from "@/components/ui/card";
import { getServerT } from "@/lib/i18n-server";
import { showLiveReminder } from "@/lib/lms/live-rules";
import { alertsEnabled } from "@/lib/parent/alerts";
import { getCurrentTenant } from "@/lib/tenant";
import { getChildLiveClasses } from "@/lib/parent/data";

const shell = "mx-auto flex w-full max-w-3xl flex-col gap-4 [overflow-wrap:anywhere]";

/**
 * Parent live classes: the selected child's section's upcoming and
 * running online classes (plus today's cancellations). The Join
 * button appears only inside the join window — before that the API
 * sends no meeting link at all, so there is nothing to leak. Tapping
 * Join records the tap for the teacher (join attendance).
 */
export async function ParentLiveClassesPage({ childId }: { childId: string | undefined }) {
  const t = await getServerT();
  const { stop, child, items } = await loadChild("/parent/live-classes", childId);
  if (!child) return stop;
  const result = await getChildLiveClasses(child.id);
  const header = (
    <PageHeader title={t("live.title")} description={t("live.parentDesc", { name: childName(child) })} />
  );
  if (result.kind !== "ok") {
    return (
      <div className={shell}>
        {header}
        <ChildSwitch items={items} current={child.id} path="/parent/live-classes" />
        <LoadProblem result={result} />
      </div>
    );
  }
  const data = result.data;
  // Reminders only reach a subscribed phone. Point at the existing
  // phone-alerts card (More) once, only when that flow is on for this
  // school and a reminder is actually ahead — no dead-end link.
  const showAlertsLink =
    alertsEnabled(await getCurrentTenant()) && data.sessions.some(showLiveReminder);
  return (
    <div className={shell}>
      {header}
      <ChildSwitch items={items} current={child.id} path="/parent/live-classes" />
      {data.class_name && data.section_name ? (
        <p className="text-sm font-medium text-muted-foreground">
          {t("lms.classLine", { className: data.class_name, sectionName: data.section_name })}
        </p>
      ) : null}
      {showAlertsLink ? (
        <p className="text-sm leading-6 text-muted-foreground" data-testid="live-reminder-alerts">
          {t("live.reminderAlertsHint")}{" "}
          <Link
            href="/parent/more#phone-alerts"
            className="-my-2.5 inline-flex min-h-11 items-center align-middle font-semibold text-primary underline underline-offset-2"
          >
            {t("live.reminderAlertsLink")}
          </Link>
        </p>
      ) : null}
      {!data.section_id ? (
        <Card>
          <CardDescription>{t("live.parentNoClass")}</CardDescription>
        </Card>
      ) : data.sessions.length === 0 ? (
        <Card>
          <CardDescription>{t("live.parentNone")}</CardDescription>
        </Card>
      ) : (
        <ol className="flex flex-col gap-3">
          {data.sessions.map((session) => (
            <li key={session.id} className="rounded-2xl border bg-card p-4 shadow-sm" data-testid="parent-live-class">
              <div className="flex flex-wrap items-start gap-2">
                <div className="min-w-0 flex-1">
                  <p dir="auto" className="break-words text-base font-semibold">
                    {session.title}
                  </p>
                  <p className="mt-1 flex flex-wrap items-center gap-x-2 gap-y-1 text-xs text-muted-foreground">
                    <span>{session.subject_name}</span>
                    <span>{t("live.byTeacher", { name: session.teacher_name })}</span>
                  </p>
                  <LiveWhen session={session} />
                  <LiveCountdown session={session} />
                  {session.notes ? (
                    <p dir="auto" className="mt-1 text-sm text-muted-foreground">
                      {session.notes}
                    </p>
                  ) : null}
                </div>
                <LiveStatusPill session={session} />
              </div>
              <LiveJoinButton childId={child.id} session={session} />
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}
