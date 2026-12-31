import Link from "next/link";
import { RowLink } from "@/components/school/bits";
import { LoadProblem } from "@/components/school/server-bits";
import { MyClassesView } from "@/components/students/my-classes-view";
import { Card, CardDescription } from "@/components/ui/card";
import { getServerT } from "@/lib/i18n-server";
import { scall, signal } from "@/lib/school/api";
import { groupMyClasses } from "@/lib/students/teaching";

/** One's own classes (`base` = the area this login came from), read-only.
 *  The API needs a linked staff record and only ever answers with one's own rows. */
export async function MyClassesPage({ base }: { base: "/teacher/my-classes" | "/admin/my-classes" }) {
  const t = await getServerT();
  const r = await scall((c) => c.GET("/api/v1/students/teaching-assignments/me", { cache: "no-store", signal: signal() }));
  const back =
    base === "/teacher/my-classes" ? { href: "/teacher", label: t("slv.backTeacher") } : { href: "/home", label: t("slv.backHome") };
  return (
    <div className="flex w-full flex-col gap-2 [overflow-wrap:anywhere]">
      <Link href={back.href} className="inline-flex min-h-11 items-center self-start text-sm font-medium underline">
        {back.label}
      </Link>
      {r.kind === "forbidden" ? (
        <Card role="alert">
          <CardDescription>{t("acd.teach.notLinked")}</CardDescription>
        </Card>
      ) : r.kind !== "ok" ? (
        <LoadProblem result={r} />
      ) : (
        <MyClassesView groups={groupMyClasses(r.data.class_teacher_of, r.data.teaching)} />
      )}
    </div>
  );
}

/** The way to one's own classes, beside the my-leave/my-profile links. Hidden when this
 *  login has no linked staff record (the API says so), so nobody is led to a dead end. */
export async function MyClassesLink({ href, className }: { href: string; className?: string }) {
  const t = await getServerT();
  const r = await scall((c) => c.GET("/api/v1/students/teaching-assignments/me", { cache: "no-store", signal: signal() }));
  if (r.kind === "forbidden") return null;
  if (className) {
    return (
      <Link href={href} className={className}>
        {t("acd.teach.myClasses")}
      </Link>
    );
  }
  return (
    <RowLink href={href}>
      <span className="min-w-0 break-words font-semibold">{t("acd.teach.myClasses")}</span>
    </RowLink>
  );
}
