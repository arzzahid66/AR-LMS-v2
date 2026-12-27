import { notFound } from "next/navigation";
import { examsEnabled } from "@/lib/exams/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";
import { TeacherExamsPage } from "@/components/exams/teacher";

export default async function Page() {
  if (!isApiMode() || !examsEnabled(await getCurrentTenant())) notFound();
  return <TeacherExamsPage base="/admin/my-exams" />;
}
