import { notFound } from "next/navigation";
import { StaffTutorPage } from "@/components/aitutor/staff";
import { aiTutorEnabled } from "@/lib/aitutor/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page() {
  if (!isApiMode() || !aiTutorEnabled(await getCurrentTenant())) notFound();
  return <StaffTutorPage base="/teacher/tutor" />;
}
