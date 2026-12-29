import type { components } from "@fss/api-client";
import type { MessageKey } from "@/messages/en";

// School shop pure rules: permissions, payment methods, bill maths and
// refusal wording. Money is whole paisa everywhere (RULES R4.1); the bill
// total here is only what the counter shows — the API recomputes it from
// stored prices and stock before saving.

export type ShopProduct = components["schemas"]["Product"];
export type ShopSale = components["schemas"]["Sale"];
export type ShopSummary = components["schemas"]["ShopSummaryOut"];
export type ShopBranch = components["schemas"]["ShopBranch"];
export type PaymentMethod = "cash" | "bank" | "jazzcash" | "easypaisa" | "card";

export const PAYMENT_METHODS: readonly PaymentMethod[] = [
  "cash",
  "jazzcash",
  "easypaisa",
  "bank",
  "card",
];

export const METHOD_KEYS: Record<PaymentMethod, MessageKey> = {
  cash: "shop.method.cash",
  bank: "shop.method.bank",
  jazzcash: "shop.method.jazzcash",
  easypaisa: "shop.method.easypaisa",
  card: "shop.method.card",
};

export const canViewShop = (permissions: readonly string[]) => permissions.includes("shop.view");
export const canManageShop = (permissions: readonly string[]) =>
  permissions.includes("shop.manage");
export const canReverseShop = (permissions: readonly string[]) =>
  permissions.includes("shop.reverse");

export type CartLine = { productId: string; qty: number };

/** Bill total in paisa from the products on screen (display only). */
export function cartTotalMinor(products: readonly ShopProduct[], cart: readonly CartLine[]): number {
  const price = new Map(products.map((p) => [p.id, p.sale_price_minor]));
  return cart.reduce((sum, line) => sum + (price.get(line.productId) ?? 0) * line.qty, 0);
}

export function cartCount(cart: readonly CartLine[]): number {
  return cart.reduce((sum, line) => sum + line.qty, 0);
}

/** Add one unit, never above the stock on screen. */
export function addToCart(
  cart: readonly CartLine[],
  product: ShopProduct,
): CartLine[] {
  const line = cart.find((l) => l.productId === product.id);
  if (!line) return product.stock_qty > 0 ? [...cart, { productId: product.id, qty: 1 }] : [...cart];
  return cart.map((l) =>
    l.productId === product.id ? { ...l, qty: Math.min(l.qty + 1, product.stock_qty) } : l,
  );
}

export function setCartQty(
  cart: readonly CartLine[],
  product: ShopProduct,
  qty: number,
): CartLine[] {
  if (!Number.isSafeInteger(qty) || qty <= 0)
    return cart.filter((l) => l.productId !== product.id);
  const capped = Math.min(qty, product.stock_qty);
  if (cart.some((l) => l.productId === product.id))
    return cart.map((l) => (l.productId === product.id ? { ...l, qty: capped } : l));
  return [...cart, { productId: product.id, qty: capped }];
}

export function isLowStock(product: ShopProduct): boolean {
  return product.is_active && product.stock_qty <= product.low_stock_threshold;
}

/** Plain words for an API refusal; a 409 keeps the server's plain reason. */
export function shopErrorKey(status: number): MessageKey {
  if (status === 403) return "shop.err.noAccess";
  if (status === 404) return "shop.err.notFound";
  if (status === 422) return "shop.err.fields";
  return "shop.err.generic";
}
