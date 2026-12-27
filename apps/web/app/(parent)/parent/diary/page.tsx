import { notFound } from "next/navigation";
import { ParentDiaryPage } from "@/components/diary/parent";
import { diaryEnabled } from "@/lib/diary/flags";
import { one, pageParam } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isApiMode() || !diaryEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return <ParentDiaryPage childId={one(q.child)} page={pageParam(one(q.page))} />;
}
