import { ApiSheetPage } from "@/components/roll-call/sheet-page";
import { ApiTeacherDay } from "@/components/roll-call/teacher-day";
import { MarkAttendance } from "@/components/teacher/mark-attendance";
import { requireSection } from "@/lib/section-guard";
import { isApiMode } from "@/lib/tenant";

export default async function Page({ searchParams }: { searchParams: Promise<{ section?: string }> }) {
  const { section } = await searchParams;
  // API mode: today's sheet of one section (the layout checks sign-in and permission, the API the section).
  if (isApiMode()) {
    if (!section) return <ApiTeacherDay attendanceOnly />;
    return <ApiSheetPage sectionId={section} />;
  }
  await requireSection("attendance");
  return <MarkAttendance sectionId={section} />;
}
