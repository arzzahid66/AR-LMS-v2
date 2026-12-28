import { notFound } from "next/navigation";
import { GateScanPage } from "@/components/idcards/scan";
import { idcardsEnabled } from "@/lib/idcards/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page() {
  if (!isApiMode() || !idcardsEnabled(await getCurrentTenant())) notFound();
  return <GateScanPage base="/teacher/idcards/scan" />;
}
