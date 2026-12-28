import { notFound } from "next/navigation";
import { WebsiteOfficePage } from "@/components/website/office";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";
import { schoolWebsiteEnabled } from "@/lib/website/flags";
import { INQUIRY_STATUSES, type InquiryStatus } from "@/lib/website/rules";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isApiMode() || !schoolWebsiteEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  const raw = Array.isArray(q.status) ? q.status[0] : q.status;
  const status: InquiryStatus | "all" = (INQUIRY_STATUSES as readonly string[]).includes(raw ?? "")
    ? (raw as InquiryStatus)
    : "all";
  return <WebsiteOfficePage status={status} />;
}
