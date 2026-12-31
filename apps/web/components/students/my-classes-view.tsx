"use client";

import { useT } from "@/components/locale-provider";
import { useEffect, useRef } from "react";
import { Pill } from "@/components/school/bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import type { MyClassGroup } from "@/lib/students/teaching";

/** Read-only grouped cards for My classes: one card per class-section, class-teacher
 *  sections first and badged, subjects as pills. No edit controls at all — the office assigns. */
export function MyClassesView({ groups }: { groups: MyClassGroup[] }) {
  const t = useT();
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => {
    heading.current?.focus({ preventScroll: true });
  }, []);
  return (
    <div className="flex flex-col gap-4">
      <div className="flex flex-col gap-1">
        <h1 ref={heading} tabIndex={-1} className="break-words text-xl font-semibold leading-tight outline-none">
          {t("acd.teach.myClasses")}
        </h1>
        <p className="text-sm text-muted-foreground">{t("acd.teach.myClassesDesc")}</p>
      </div>
      {groups.length === 0 ? (
        <Card className="flex flex-col gap-2">
          <CardTitle className="text-base">{t("acd.teach.emptyTitle")}</CardTitle>
          <CardDescription>{t("acd.teach.emptyBody")}</CardDescription>
        </Card>
      ) : (
        <ul className="flex flex-col gap-3">
          {groups.map((group) => (
            <li key={group.key} data-testid="my-class-card">
              <Card className="flex flex-col gap-3">
                <div className="flex min-w-0 flex-wrap items-center gap-2">
                  <CardTitle className="min-w-0 break-words text-base">
                    <bdi>
                      {group.className} - {group.sectionName}
                    </bdi>
                  </CardTitle>
                  <span className="ms-auto flex shrink-0 flex-wrap gap-1.5">
                    {group.isClassTeacher ? <Pill tone="good">{t("acd.teach.classTeacherBadge")}</Pill> : null}
                    {group.studentCount !== null ? <Pill>{t("acd.setup.students", { count: String(group.studentCount) })}</Pill> : null}
                  </span>
                </div>
                {group.subjects.length === 0 ? (
                  <p className="text-sm text-muted-foreground">{t("acd.teach.noSubjectsHere")}</p>
                ) : (
                  <ul className="flex flex-wrap gap-1.5" aria-label={t("acd.teach.title")}>
                    {group.subjects.map((subject) => (
                      <li key={subject} className="rounded-full border bg-muted/50 px-3 py-1.5 text-sm font-medium">
                        <bdi>{subject}</bdi>
                      </li>
                    ))}
                  </ul>
                )}
              </Card>
            </li>
          ))}
        </ul>
      )}
    </div>
  );
}
