import { notFound } from "next/navigation";
import { MyStaffProfilePage } from "@/components/students/staff-profile-page";
import { staffProfileEnabled } from "@/lib/students/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page() {
  if (!isApiMode() || !staffProfileEnabled(await getCurrentTenant())) notFound();
  return <MyStaffProfilePage base="/teacher/my-profile" />;
}
