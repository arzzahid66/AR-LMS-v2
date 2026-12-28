import { notFound } from "next/navigation";
import { ParentCertificatesPage } from "@/components/certificates/parent";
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
  return <ParentCertificatesPage childId={one(q.child)} />;
}
