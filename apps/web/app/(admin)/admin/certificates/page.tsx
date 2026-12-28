import { notFound } from "next/navigation";
import { OfficeCertificatesPage } from "@/components/certificates/office";
import { certificatesEnabled } from "@/lib/certificates/flags";
import { one } from "@/lib/parent/views";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isApiMode() || !certificatesEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  return (
    <OfficeCertificatesPage
      query={{ q: one(q.q), kind: one(q.kind), status: one(q.status), page: one(q.page) }}
    />
  );
}
