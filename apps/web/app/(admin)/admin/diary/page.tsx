import { notFound } from "next/navigation";
import { OfficeDiaryPage } from "@/components/diary/office";
import { diaryEnabled } from "@/lib/diary/flags";
import { one } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isApiMode() || !diaryEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return <OfficeDiaryPage section={one(q.section)} subject={one(q.subject)} date={one(q.date)} page={one(q.page)} />;
}
