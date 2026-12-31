"use client";

import { useT } from "@/components/locale-provider";
import { useActionState, useMemo, useState } from "react";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { initialAuthState } from "@/lib/auth/form-state";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import { formatRupees, parseRupees } from "@/lib/money";
import { createShopSale } from "@/lib/shop/actions";
import {
  METHOD_KEYS,
  PAYMENT_METHODS,
  addToCart,
  cartCount,
  cartTotalMinor,
  isLowStock,
  setCartQty,
  type CartLine,
  type PaymentMethod,
  type ShopProduct,
} from "@/lib/shop/rules";
import { cn } from "@/lib/utils";

// Counter (POS): tap products to build a bill, enter amount received, see
// change before saving. The bill lives only on this screen; the sale is
// saved by a server action and success shows only after the server replies
// with the receipt. client_request_id is made when the bill starts, so a
// retry after a dropped connection cannot sell twice.

export function ShopPos({
  branchId,
  products,
  canManage,
}: {
  branchId: string;
  products: ShopProduct[];
  canManage: boolean;
}) {
  const t = useT();
  const [search, setSearch] = useState("");
  const [cart, setCart] = useState<CartLine[]>([]);
  const [method, setMethod] = useState<PaymentMethod>("cash");
  const [tendered, setTendered] = useState("");
  const [requestId, setRequestId] = useState(() => crypto.randomUUID());
  const [state, formAction, pending] = useActionState(
    keepOnFailure(t, createShopSale, "shop.err.lost"),
    initialAuthState,
  );

  const sellable = useMemo(
    () => products.filter((p) => p.is_active && p.branch_id === branchId),
    [products, branchId],
  );
  const shown = useMemo(() => {
    const q = search.trim().toLowerCase();
    if (!q) return sellable;
    return sellable.filter(
      (p) =>
        p.name.toLowerCase().includes(q) ||
        (p.sku ?? "").toLowerCase().includes(q) ||
        (p.category ?? "").toLowerCase().includes(q),
    );
  }, [sellable, search]);
  const byId = useMemo(() => new Map(sellable.map((p) => [p.id, p])), [sellable]);
  const total = cartTotalMinor(sellable, cart);
  const tenderedMinor = parseRupees(tendered);
  const change = tenderedMinor === null ? null : tenderedMinor - total;
  const receipt = state.done ? state.data : undefined;

  function newSale() {
    setCart([]);
    setTendered("");
    setMethod("cash");
    setRequestId(crypto.randomUUID());
  }

  if (receipt) {
    let items: { product_name: string; qty: number; line_total_minor: number }[] = [];
    try {
      items = JSON.parse(receipt.items_json ?? "[]") as typeof items;
    } catch {
      items = [];
    }
    return (
      <div className="flex flex-col gap-4" data-testid="shop-receipt">
        <div className="rounded-2xl border-2 border-dashed p-4 [overflow-wrap:anywhere]">
          <p className="text-lg font-bold">{t("shop.pos.receipt", { receipt: receipt.receipt_no ?? "" })}</p>
          <p role="status" className="text-sm text-muted-foreground">
            {t("shop.pos.receiptSaved")}
          </p>
          <ul className="mt-3 flex flex-col gap-1 text-sm">
            {items.map((item, i) => (
              <li key={i} className="flex justify-between gap-3">
                <span dir="auto">
                  {item.product_name} × {item.qty}
                </span>
                <span className="font-medium">{formatRupees(item.line_total_minor)}</span>
              </li>
            ))}
          </ul>
          <dl className="mt-3 flex flex-col gap-1 border-t pt-3 text-sm">
            <div className="flex justify-between font-bold">
              <dt>{t("shop.pos.total")}</dt>
              <dd>{formatRupees(Number(receipt.total_minor ?? 0))}</dd>
            </div>
            <div className="flex justify-between">
              <dt>{t("shop.pos.tendered")}</dt>
              <dd>{formatRupees(Number(receipt.tendered_minor ?? 0))}</dd>
            </div>
            <div className="flex justify-between">
              <dt>{t("shop.pos.change", { amount: "" }).replace(/:\s*$/, "")}</dt>
              <dd>{formatRupees(Number(receipt.change_minor ?? 0))}</dd>
            </div>
          </dl>
        </div>
        <div className="flex flex-wrap gap-2">
          <Button type="button" onClick={newSale} data-testid="shop-new-sale" className="min-h-11">
            {t("shop.pos.newSale")}
          </Button>
          <Button
            type="button"
            variant="outline"
            onClick={() => window.print()}
            className="min-h-11"
          >
            {t("shop.pos.print")}
          </Button>
        </div>
      </div>
    );
  }

  return (
    <div className="grid gap-4 lg:grid-cols-[1fr_360px]">
      <div className="flex flex-col gap-3">
        <FormField id="shop-pos-search" label={t("shop.pos.search")} hint={t("shop.pos.searchHint")}>
          <input
            type="search"
            dir="auto"
            value={search}
            onChange={(e) => setSearch(e.target.value)}
            className={fieldClass}
            data-testid="shop-pos-search"
            {...fieldAria("shop-pos-search")}
          />
        </FormField>
        {sellable.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("shop.pos.empty")}</p>
        ) : shown.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("shop.pos.noMatch")}</p>
        ) : (
          <ul className="grid grid-cols-2 gap-2 sm:grid-cols-3" data-testid="shop-pos-products">
            {shown.map((product) => {
              const out = product.stock_qty <= 0;
              const inCart = cart.find((l) => l.productId === product.id)?.qty ?? 0;
              return (
                <li key={product.id}>
                  <button
                    type="button"
                    disabled={!canManage || out}
                    onClick={() => setCart((c) => addToCart(c, product))}
                    className={cn(
                      "flex min-h-24 w-full flex-col items-start gap-1 rounded-2xl border p-3 text-left transition",
                      "hover:border-primary/60 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring",
                      inCart > 0 && "border-primary bg-primary/5",
                      out && "opacity-50",
                    )}
                    data-testid={`shop-pos-product-${product.sku ?? product.id}`}
                  >
                    <span dir="auto" className="font-semibold leading-snug [overflow-wrap:anywhere]">
                      {product.name}
                    </span>
                    <span className="text-sm font-bold text-primary">
                      {formatRupees(product.sale_price_minor)}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {out
                        ? t("shop.pos.outOfStock")
                        : `${t("shop.pos.inStock", { count: String(product.stock_qty) })}${isLowStock(product) ? ` · ${t("shop.pos.low")}` : ""}`}
                      {inCart > 0 ? ` · × ${inCart}` : ""}
                    </span>
                  </button>
                </li>
              );
            })}
          </ul>
        )}
      </div>

      <form
        action={formAction}
        noValidate
        className="flex h-fit flex-col gap-3 rounded-2xl border bg-card p-4 lg:sticky lg:top-4"
        data-testid="shop-pos-bill"
      >
        <h3 className="text-base font-bold">
          {t("shop.pos.bill")}
          {cart.length > 0 ? ` (${cartCount(cart)})` : ""}
        </h3>
        <input type="hidden" name="branch_id" value={branchId} />
        <input
          type="hidden"
          name="items_json"
          value={JSON.stringify(cart.map((l) => ({ product_id: l.productId, qty: l.qty })))}
        />
        <input type="hidden" name="client_request_id" value={requestId} />
        {cart.length === 0 ? (
          <p className="text-sm text-muted-foreground">{t("shop.pos.billEmpty")}</p>
        ) : (
          <ul className="flex flex-col gap-2">
            {cart.map((line) => {
              const product = byId.get(line.productId);
              if (!product) return null;
              return (
                <li key={line.productId} className="flex items-center gap-2 text-sm">
                  <span dir="auto" className="min-w-0 flex-1 [overflow-wrap:anywhere]">
                    {product.name}
                    <span className="block text-xs text-muted-foreground">
                      {formatRupees(product.sale_price_minor)} × {line.qty} ={" "}
                      {formatRupees(product.sale_price_minor * line.qty)}
                    </span>
                  </span>
                  <span className="flex items-center gap-1">
                    <button
                      type="button"
                      aria-label={`- ${product.name}`}
                      className="flex h-11 w-11 items-center justify-center rounded-full bg-muted text-lg font-bold"
                      onClick={() => setCart((c) => setCartQty(c, product, line.qty - 1))}
                    >
                      −
                    </button>
                    <input
                      aria-label={t("shop.pos.qty", { name: product.name })}
                      inputMode="numeric"
                      className="h-11 w-14 rounded-md border bg-background text-center"
                      value={line.qty}
                      onChange={(e) =>
                        setCart((c) => setCartQty(c, product, Number(e.target.value) || 0))
                      }
                    />
                    <button
                      type="button"
                      aria-label={`+ ${product.name}`}
                      className="flex h-11 w-11 items-center justify-center rounded-full bg-muted text-lg font-bold"
                      onClick={() => setCart((c) => addToCart(c, product))}
                    >
                      +
                    </button>
                  </span>
                </li>
              );
            })}
          </ul>
        )}
        <p className="flex justify-between border-t pt-3 text-lg font-bold" data-testid="shop-pos-total">
          <span>{t("shop.pos.total")}</span>
          <span>{formatRupees(total)}</span>
        </p>
        <div className="grid grid-cols-2 gap-2">
          <FormField id="shop-pos-customer" label={t("shop.pos.customer")}>
            <input
              name="customer_name"
              dir="auto"
              maxLength={120}
              defaultValue={state.values?.customer_name ?? ""}
              className={fieldClass}
              {...fieldAria("shop-pos-customer")}
            />
          </FormField>
          <FormField id="shop-pos-class" label={t("shop.pos.customerClass")}>
            <input
              name="customer_class"
              dir="auto"
              maxLength={60}
              defaultValue={state.values?.customer_class ?? ""}
              className={fieldClass}
              {...fieldAria("shop-pos-class")}
            />
          </FormField>
        </div>
        <FormField id="shop-pos-method" label={t("shop.pos.method")}>
          <select
            name="payment_method"
            value={method}
            onChange={(e) => setMethod(e.target.value as PaymentMethod)}
            className={fieldClass}
            data-testid="shop-pos-method"
            {...fieldAria("shop-pos-method")}
          >
            {PAYMENT_METHODS.map((m) => (
              <option key={m} value={m}>
                {t(METHOD_KEYS[m])}
              </option>
            ))}
          </select>
        </FormField>
        <FormField id="shop-pos-tendered" label={t("shop.pos.tendered")}>
          <input
            name="tendered"
            inputMode="decimal"
            dir="ltr"
            value={tendered}
            onChange={(e) => setTendered(e.target.value)}
            placeholder={total > 0 ? String(total / 100) : "0"}
            className={fieldClass}
            data-testid="shop-pos-tendered"
            {...fieldAria("shop-pos-tendered")}
          />
        </FormField>
        {change !== null && cart.length > 0 ? (
          <p
            role="status"
            className={cn(
              "rounded-md px-3 py-2 text-sm font-semibold",
              change >= 0
                ? "bg-success text-success-foreground"
                : "bg-danger text-danger-foreground",
            )}
            data-testid="shop-pos-change"
          >
            {change >= 0
              ? t("shop.pos.change", { amount: formatRupees(change) })
              : t("shop.pos.short", { amount: formatRupees(-change) })}
          </p>
        ) : null}
        {state.error ? (
          <p role="alert" className="rounded-md bg-danger px-3 py-2 text-sm text-danger-foreground">
            {state.error}
          </p>
        ) : null}
        <Button
          type="submit"
          disabled={!canManage || pending || cart.length === 0 || change === null || change < 0}
          className="min-h-12 text-base"
          data-testid="shop-pos-sell"
        >
          {pending ? t("shop.pos.selling") : t("shop.pos.sell")}
        </Button>
      </form>
    </div>
  );
}
