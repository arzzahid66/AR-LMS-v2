import { notFound } from "next/navigation";
import { QuizPage } from "@/components/onlineexams/office";
import { onlineExamsEnabled } from "@/lib/onlineexams/flags";
import { uuidParam } from "@/lib/onlineexams/rules";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({ params }: { params: Promise<{ quizId: string }> }) {
  if (!isApiMode() || !onlineExamsEnabled(await getCurrentTenant())) notFound();
  const quizId = uuidParam((await params).quizId);
  if (!quizId) notFound();
  return <QuizPage base="/teacher/quizzes" quizId={quizId} />;
}
