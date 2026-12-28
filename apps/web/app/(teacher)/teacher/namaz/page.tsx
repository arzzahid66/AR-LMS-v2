import { notFound } from "next/navigation";
import { TeacherNamazPage } from "@/components/namaz/staff";
import { namazEnabled } from "@/lib/namaz/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page() {
  if (!isApiMode() || !namazEnabled(await getCurrentTenant())) notFound();
  return <TeacherNamazPage />;
}
