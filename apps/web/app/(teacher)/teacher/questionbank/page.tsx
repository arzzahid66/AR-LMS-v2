import { notFound } from "next/navigation";
import { questionBankEnabled } from "@/lib/questionbank/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";
import { QuestionBankPage } from "@/components/questionbank/office";
import { one } from "@/lib/parent/views";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isApiMode() || !questionBankEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  const query = Object.fromEntries(
    ["view", "class", "subject", "status", "pstatus", "difficulty", "type", "topic", "q", "mine"].map((k) => [k, one(q[k])]),
  );
  return <QuestionBankPage base="/teacher/questionbank" query={query} />;
}
