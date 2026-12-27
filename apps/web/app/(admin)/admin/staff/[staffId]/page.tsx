import { notFound } from "next/navigation";
import { StaffProfilePage } from "@/components/students/staff-profile-page";
import { staffProfileEnabled } from "@/lib/students/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({ params }: { params: Promise<{ staffId: string }> }) {
  if (!isApiMode() || !staffProfileEnabled(await getCurrentTenant())) notFound();
  return <StaffProfilePage staffId={(await params).staffId} />;
}
