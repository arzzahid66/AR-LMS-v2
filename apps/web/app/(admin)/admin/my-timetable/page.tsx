import { notFound } from "next/navigation";
import { TeacherTimetablePage } from "@/components/timetable/teacher";
import { timetableEnabled } from "@/lib/timetable/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page() {
  if (!isApiMode() || !timetableEnabled(await getCurrentTenant())) notFound();
  return <TeacherTimetablePage base="/admin/my-timetable" />;
}
