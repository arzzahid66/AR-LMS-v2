import { notFound } from "next/navigation";
import { MyClassesPage } from "@/components/students/my-classes-page";
import { teachingAssignmentsEnabled } from "@/lib/students/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page() {
  if (!isApiMode() || !teachingAssignmentsEnabled(await getCurrentTenant())) notFound();
  return <MyClassesPage base="/teacher/my-classes" />;
}
