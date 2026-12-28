import { notFound } from "next/navigation";
import { QuizzesPage } from "@/components/onlineexams/office";
import { onlineExamsEnabled } from "@/lib/onlineexams/flags";
import { one } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isApiMode() || !onlineExamsEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return (
    <QuizzesPage
      base="/teacher/quizzes"
      query={{ classId: one(q.class), subjectId: one(q.subject), status: one(q.status), mine: one(q.mine) }}
    />
  );
}
