import { notFound } from "next/navigation";
import { ParentQuizzesPage } from "@/components/onlineexams/parent";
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
  return <ParentQuizzesPage childId={one(q.child)} quizId={one(q.quiz)} />;
}
