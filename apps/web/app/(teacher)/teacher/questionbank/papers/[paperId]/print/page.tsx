import { notFound } from "next/navigation";
import { questionBankEnabled } from "@/lib/questionbank/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";
import { PaperPrintPage } from "@/components/questionbank/paper";
import { uuidParam } from "@/lib/questionbank/rules";

export default async function Page({ params }: { params: Promise<{ paperId: string }> }) {
  if (!isApiMode() || !questionBankEnabled(await getCurrentTenant())) notFound();
  const paperId = uuidParam((await params).paperId);
  if (!paperId) notFound();
  return <PaperPrintPage base="/teacher/questionbank" paperId={paperId} />;
}
