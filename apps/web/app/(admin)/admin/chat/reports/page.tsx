import { notFound } from "next/navigation";
import { chatEnabled } from "@/lib/chat/flags";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";
import { ReportsPage } from "@/components/chat/office";
import { one } from "@/lib/parent/views";

export default async function Page({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  if (!isApiMode() || !chatEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return <ReportsPage status={one(q.status) === "resolved" ? "resolved" : "open"} resolvedNotice={one(q.resolved) === "1"} />;
}
