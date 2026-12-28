import { notFound } from "next/navigation";
import { aiQuizEnabled, questionBankEnabled } from "@/lib/questionbank/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";
import { QuestionBankPage } from "@/components/questionbank/office";
import { one } from "@/lib/parent/views";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const school = await getCurrentTenant();
  if (!isApiMode() || !questionBankEnabled(school)) notFound();
  const q = await searchParams;
  const query = Object.fromEntries(
    ["view", "class", "subject", "status", "pstatus", "difficulty", "type", "topic", "q", "mine", "astatus"].map((k) => [k, one(q[k])]),
  );
  return <QuestionBankPage base="/teacher/questionbank" query={query} aiEnabled={aiQuizEnabled(school)} />;
}
