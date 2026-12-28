import { notFound } from "next/navigation";
import { OfficeOnlineFeesPage } from "@/components/online-fees/office";
import { onlineFeesEnabled } from "@/lib/online-fees/flags";
import { one } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isApiMode() || !onlineFeesEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return <OfficeOnlineFeesPage query={{ status: one(q.status), page: one(q.page) }} />;
}
