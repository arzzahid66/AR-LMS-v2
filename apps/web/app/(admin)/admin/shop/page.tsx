import { notFound } from "next/navigation";
import { ShopOfficePage, type ShopTab } from "@/components/shop/office";
import { getCurrentTenant, isApiMode } from "@/lib/tenant";
import { schoolShopEnabled } from "@/lib/shop/flags";

export default async function Page({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  if (!isApiMode() || !schoolShopEnabled(await getCurrentTenant())) notFound();
  const q = await searchParams;
  const one = (value: string | string[] | undefined) =>
    Array.isArray(value) ? value[0] : value;
  const rawTab = one(q.tab);
  const tab: ShopTab = rawTab === "products" || rawTab === "sales" ? rawTab : "pos";
  return (
    <ShopOfficePage
      tab={tab}
      branchId={one(q.branch) ?? null}
      editProductId={one(q.edit) ?? null}
      stockProductId={one(q.stock) ?? null}
    />
  );
}
