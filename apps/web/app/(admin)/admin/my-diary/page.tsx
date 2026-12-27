import { notFound } from "next/navigation";
import { TeacherDiaryPage } from "@/components/diary/teacher";
import { diaryEnabled } from "@/lib/diary/flags";
import { one } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isApiMode() || !diaryEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return <TeacherDiaryPage base="/admin/my-diary" date={one(q.date)} />;
}
