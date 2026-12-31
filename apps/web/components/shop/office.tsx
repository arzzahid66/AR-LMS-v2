import Link from "next/link";
import { ShopProductActiveForm, ShopProductForm, ShopReverseForm, ShopStockForm } from "@/components/shop/forms";
import { ShopPos } from "@/components/shop/pos";
import { PageHeader, Pill } from "@/components/school/bits";
import { LoadProblem, NoAccess } from "@/components/school/server-bits";
import { Card, CardDescription, CardTitle } from "@/components/ui/card";
import { requireUser } from "@/lib/auth/api";
import { formatDate } from "@/lib/format";
import { getServerLocale, getServerT } from "@/lib/i18n-server";
import { formatRupees } from "@/lib/money";
import { shopBranches, shopProducts, shopSales, shopSummary } from "@/lib/shop/data";
import {
  METHOD_KEYS,
  canManageShop,
  canReverseShop,
  canViewShop,
  isLowStock,
} from "@/lib/shop/rules";
import { cn } from "@/lib/utils";

export type ShopTab = "pos" | "products" | "sales";

const shell = "flex max-w-6xl flex-col gap-4 [overflow-wrap:anywhere]";

/**
 * School shop screen: summary, counter (POS), products & stock, sales.
 * Branch picker + tabs are plain links (work at 360px, no client state to
 * lose); the POS bill itself is the only client piece. shop.view reads,
 * shop.manage sells and stocks, shop.reverse undoes a sale.
 */
export async function ShopOfficePage({
  tab,
  branchId,
  editProductId,
  stockProductId,
}: {
  tab: ShopTab;
  branchId: string | null;
  editProductId: string | null;
  stockProductId: string | null;
}) {
  const t = await getServerT();
  const locale = await getServerLocale();
  const me = await requireUser("/admin/shop");
  const header = <PageHeader title={t("shop.title")} description={t("shop.desc")} />;
  if (!canViewShop(me.permissions) && !canManageShop(me.permissions))
    return (
      <div className={shell}>
        {header}
        <NoAccess />
      </div>
    );
  const branchesResult = await shopBranches();
  if (branchesResult.kind !== "ok")
    return (
      <div className={shell}>
        {header}
        <LoadProblem result={branchesResult} />
      </div>
    );
  const branches = branchesResult.data;
  const branch = branches.find((b) => b.id === branchId) ?? branches[0] ?? null;
  const activeBranchId = branch?.id ?? null;
  const [summaryResult, productsResult, salesResult] = await Promise.all([
    shopSummary(activeBranchId),
    shopProducts(activeBranchId, true),
    shopSales(activeBranchId),
  ]);
  if (summaryResult.kind !== "ok")
    return (
      <div className={shell}>
        {header}
        <LoadProblem result={summaryResult} />
      </div>
    );
  if (productsResult.kind !== "ok")
    return (
      <div className={shell}>
        {header}
        <LoadProblem result={productsResult} />
      </div>
    );
  if (salesResult.kind !== "ok")
    return (
      <div className={shell}>
        {header}
        <LoadProblem result={salesResult} />
      </div>
    );
  const summary = summaryResult.data;
  const products = productsResult.data;
  const sales = salesResult.data;
  const manage = canManageShop(me.permissions);
  const reverse = canReverseShop(me.permissions);
  const href = (next: Partial<{ tab: ShopTab; branch: string }>) => {
    const params = new URLSearchParams();
    const nextTab = next.tab ?? tab;
    if (nextTab !== "pos") params.set("tab", nextTab);
    const nextBranch = next.branch ?? activeBranchId;
    if (nextBranch) params.set("branch", nextBranch);
    const query = params.toString();
    return query ? `/admin/shop?${query}` : "/admin/shop";
  };
  const tabs: { key: ShopTab; label: string }[] = [
    { key: "pos", label: t("shop.tab.pos") },
    { key: "products", label: t("shop.tab.products") },
    { key: "sales", label: t("shop.tab.sales") },
  ];
  const editing = products.find((p) => p.id === editProductId) ?? null;
  const stocking = products.find((p) => p.id === stockProductId) ?? null;

  return (
    <div className={shell}>
      {header}
      {!manage ? <p className="text-sm text-muted-foreground">{t("shop.viewOnly")}</p> : null}

      {branches.length > 1 ? (
        <nav aria-label={t("shop.branch")} className="flex flex-wrap gap-1" data-testid="shop-branches">
          {branches.map((b) => (
            <Link
              key={b.id}
              href={href({ branch: b.id })}
              prefetch={false}
              aria-current={b.id === activeBranchId ? "page" : undefined}
              className={cn(
                "inline-flex min-h-11 items-center rounded-full px-3 text-sm font-medium",
                b.id === activeBranchId ? "bg-primary text-primary-foreground" : "bg-muted text-foreground",
              )}
            >
              {b.name}
            </Link>
          ))}
        </nav>
      ) : branch ? (
        <p className="text-sm font-medium text-muted-foreground">
          {t("shop.branch")}: {branch.name}
        </p>
      ) : null}

      <section className="grid grid-cols-2 gap-2 lg:grid-cols-4" data-testid="shop-summary">
        <Card>
          <CardDescription>{t("shop.todaySales")}</CardDescription>
          <p className="mt-1 text-2xl font-bold">{formatRupees(summary.today_total_minor)}</p>
          <p className="text-xs text-muted-foreground">
            {t("shop.todayCount", { count: String(summary.today_sales_count) })}
          </p>
        </Card>
        <Card>
          <CardDescription>{t("shop.productsCount")}</CardDescription>
          <p className="mt-1 text-2xl font-bold">{summary.product_count}</p>
        </Card>
        <Card>
          <CardDescription>{t("shop.lowStock")}</CardDescription>
          <p className="mt-1 text-2xl font-bold">{summary.low_stock_count}</p>
          <p className="text-xs text-muted-foreground">{t("shop.lowStockHint")}</p>
        </Card>
        <Card>
          <CardDescription>{t("shop.stockValue")}</CardDescription>
          <p className="mt-1 text-2xl font-bold">{formatRupees(summary.stock_value_minor)}</p>
        </Card>
      </section>

      <nav aria-label={t("shop.title")} className="flex flex-wrap gap-1" data-testid="shop-tabs">
        {tabs.map(({ key, label }) => (
          <Link
            key={key}
            href={href({ tab: key })}
            prefetch={false}
            aria-current={tab === key ? "page" : undefined}
            className={cn(
              "inline-flex min-h-11 items-center rounded-full px-4 text-sm font-semibold",
              tab === key ? "bg-primary text-primary-foreground" : "bg-muted text-foreground",
            )}
            data-testid={`shop-tab-${key}`}
          >
            {label}
          </Link>
        ))}
      </nav>

      {tab === "pos" && activeBranchId ? (
        <Card data-testid="shop-pos">
          <ShopPos branchId={activeBranchId} products={products} canManage={manage} />
        </Card>
      ) : null}

      {tab === "products" ? (
        <div className="flex flex-col gap-4">
          <Card data-testid="shop-products">
            <CardTitle>{t("shop.products.title")}</CardTitle>
            <CardDescription>{t("shop.products.body")}</CardDescription>
            {products.length === 0 ? (
              <p className="mt-4 text-sm text-muted-foreground">{t("shop.products.empty")}</p>
            ) : (
              <ul className="mt-4 flex flex-col gap-2">
                {products.map((product) => (
                  <li
                    key={product.id}
                    className="flex flex-wrap items-center gap-3 rounded-xl border p-3"
                    data-testid="shop-product-row"
                  >
                    <div className="min-w-0 flex-1">
                      <p dir="auto" className="font-semibold">
                        {product.name}{" "}
                        {!product.is_active ? (
                          <Pill tone="muted">{t("shop.products.inactive")}</Pill>
                        ) : isLowStock(product) ? (
                          <Pill tone="warn">{t("shop.lowStock")}</Pill>
                        ) : null}
                      </p>
                      <p className="text-sm text-muted-foreground">
                        {[product.sku, product.category].filter(Boolean).join(" · ")}
                        {product.sku || product.category ? " · " : ""}
                        {formatRupees(product.sale_price_minor)} ·{" "}
                        {t("shop.pos.inStock", { count: String(product.stock_qty) })}
                      </p>
                    </div>
                    {manage ? (
                      <span className="flex flex-wrap gap-2">
                        <Link
                          href={`/admin/shop?tab=products&branch=${activeBranchId}&stock=${product.id}`}
                          prefetch={false}
                          className="inline-flex min-h-11 items-center rounded-full bg-muted px-3 text-sm font-medium"
                          data-testid={`shop-stock-open-${product.sku ?? product.id}`}
                        >
                          {t("shop.stock.title")}
                        </Link>
                        <Link
                          href={`/admin/shop?tab=products&branch=${activeBranchId}&edit=${product.id}`}
                          prefetch={false}
                          className="inline-flex min-h-11 items-center rounded-full bg-muted px-3 text-sm font-medium"
                          data-testid={`shop-edit-open-${product.sku ?? product.id}`}
                        >
                          {t("shop.products.edit")}
                        </Link>
                        <ShopProductActiveForm product={product} />
                      </span>
                    ) : null}
                  </li>
                ))}
              </ul>
            )}
          </Card>
          {manage && stocking ? (
            <Card data-testid="shop-stock-card">
              <CardTitle>
                {t("shop.stock.title")} — {stocking.name}
              </CardTitle>
              <div className="mt-3">
                <ShopStockForm product={stocking} />
              </div>
            </Card>
          ) : null}
          {manage && activeBranchId ? (
            <Card data-testid="shop-product-form-card">
              <CardTitle>
                {editing ? `${t("shop.products.edit")} — ${editing.name}` : t("shop.products.add")}
              </CardTitle>
              <div className="mt-3">
                <ShopProductForm
                  key={editing ? editing.id : `new-${products.length}`}
                  branchId={activeBranchId}
                  product={editing ?? undefined}
                />
              </div>
            </Card>
          ) : null}
        </div>
      ) : null}

      {tab === "sales" ? (
        <Card data-testid="shop-sales">
          <CardTitle>{t("shop.sales.title")}</CardTitle>
          {sales.length === 0 ? (
            <p className="mt-4 text-sm text-muted-foreground">{t("shop.sales.empty")}</p>
          ) : (
            <ul className="mt-4 flex flex-col gap-2">
              {sales.map((sale) => (
                <li
                  key={sale.id}
                  className="flex flex-wrap items-center gap-3 rounded-xl border p-3"
                  data-testid="shop-sale-row"
                >
                  <div className="min-w-0 flex-1">
                    <p className="font-semibold">
                      {sale.receipt_no} · {formatRupees(sale.total_minor)}{" "}
                      <Pill tone={sale.status === "reversed" ? "warn" : "good"}>
                        {t(sale.status === "reversed" ? "shop.sales.reversed" : "shop.sales.completed")}
                      </Pill>
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {formatDate(sale.sold_on, locale)} · {t(METHOD_KEYS[sale.payment_method as keyof typeof METHOD_KEYS] ?? "shop.method.cash")}
                      {sale.customer_name ? ` · ${sale.customer_name}` : ""}
                      {sale.customer_class ? ` (${sale.customer_class})` : ""}
                    </p>
                    <p className="text-sm text-muted-foreground">
                      {sale.items.map((i) => `${i.product_name} × ${i.qty}`).join(", ")}
                    </p>
                    {sale.reversal_reason ? (
                      <p dir="auto" className="text-sm text-muted-foreground">
                        {sale.reversal_reason}
                      </p>
                    ) : null}
                  </div>
                  {reverse && sale.status === "completed" ? <ShopReverseForm sale={sale} /> : null}
                </li>
              ))}
            </ul>
          )}
        </Card>
      ) : null}
    </div>
  );
}
