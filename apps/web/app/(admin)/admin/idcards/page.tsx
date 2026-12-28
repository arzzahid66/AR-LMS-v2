import { notFound } from "next/navigation";
import { OfficeCardsPage } from "@/components/idcards/office";
import { idcardsEnabled } from "@/lib/idcards/flags";
import { one } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isApiMode() || !idcardsEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return (
    <OfficeCardsPage
      query={{
        q: one(q.q),
        person: one(q.person),
        status: one(q.status),
        branch: one(q.branch),
        section: one(q.section),
        page: one(q.page),
        day: one(q.day),
        direction: one(q.direction),
        result: one(q.result),
      }}
    />
  );
}
