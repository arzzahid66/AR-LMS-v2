import Link from "next/link";
import { LoadProblem } from "@/components/school/server-bits";
import { buttonVariants } from "@/components/ui/button";
import { Card, CardDescription } from "@/components/ui/card";
import { getServerT } from "@/lib/i18n-server";
import { attendanceErrorKey } from "@/lib/roll-call/errors";
import type { SResult } from "@/lib/school/api";

// Server-only companion to bits.tsx (reads the locale cookie; bits.tsx is
// also imported by client sheets).

/** A page whose data call was refused: the attendance reason in plain words, else the shared load states. */
export async function AttendanceProblem({ result, back }: { result: Exclude<SResult<unknown>, { kind: "ok" }>; back?: { href: string; label: string } }) {
  const t = await getServerT();
  const key = result.kind === "invalid" ? attendanceErrorKey(result.detail) : null;
  if (!key) return <LoadProblem result={result} />;
  return (
    <Card role="alert" className="flex flex-col items-start gap-3">
      <CardDescription>{t(key)}</CardDescription>
      {back ? (
        <Link href={back.href} className={buttonVariants({ variant: "outline" })}>
          {back.label}
        </Link>
      ) : null}
    </Card>
  );
}
