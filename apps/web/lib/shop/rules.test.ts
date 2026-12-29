import { describe, expect, it } from "vitest";
import {
  addToCart,
  canManageShop,
  canReverseShop,
  canViewShop,
  cartCount,
  cartTotalMinor,
  isLowStock,
  setCartQty,
  shopErrorKey,
  type ShopProduct,
} from "@/lib/shop/rules";

const product = (over: Partial<ShopProduct> = {}): ShopProduct => ({
  id: "11111111-1111-4111-8111-111111111111",
  branch_id: "22222222-2222-4222-8222-222222222222",
  branch_name: "Main",
  name: "Notebook",
  sku: "NB-200",
  category: "Stationery",
  sale_price_minor: 25000,
  cost_price_minor: 18000,
  low_stock_threshold: 5,
  is_active: true,
  stock_qty: 10,
  created_at: "2026-12-28T00:00:00Z",
  ...over,
});

describe("school shop rules", () => {
  it("permissions are separate: counter manage does not imply reverse", () => {
    const accountant = ["shop.view", "shop.manage"];
    expect(canViewShop(accountant)).toBe(true);
    expect(canManageShop(accountant)).toBe(true);
    expect(canReverseShop(accountant)).toBe(false);
    expect(canViewShop(["fees.view"])).toBe(false);
  });

  it("cart maths is whole paisa and capped by stock on screen", () => {
    const notebook = product();
    const pen = product({
      id: "33333333-3333-4333-8333-333333333333",
      name: "Blue pen",
      sku: "PEN-B",
      sale_price_minor: 5000,
      stock_qty: 2,
    });
    let cart = addToCart([], notebook);
    cart = addToCart(cart, notebook);
    cart = addToCart(cart, pen);
    expect(cartCount(cart)).toBe(3);
    expect(cartTotalMinor([notebook, pen], cart)).toBe(55000);
    // Cannot tap past stock; zero removes the line.
    cart = setCartQty(cart, pen, 99);
    expect(cart.find((l) => l.productId === pen.id)?.qty).toBe(2);
    cart = setCartQty(cart, pen, 0);
    expect(cart.some((l) => l.productId === pen.id)).toBe(false);
    expect(addToCart([], product({ stock_qty: 0 }))).toEqual([]);
  });

  it("low stock is active-only and at-or-below threshold", () => {
    expect(isLowStock(product({ stock_qty: 5 }))).toBe(true);
    expect(isLowStock(product({ stock_qty: 6 }))).toBe(false);
    expect(isLowStock(product({ stock_qty: 0, is_active: false }))).toBe(false);
  });

  it("refusals map to plain shop wording", () => {
    expect(shopErrorKey(403)).toBe("shop.err.noAccess");
    expect(shopErrorKey(404)).toBe("shop.err.notFound");
    expect(shopErrorKey(422)).toBe("shop.err.fields");
    expect(shopErrorKey(500)).toBe("shop.err.generic");
  });
});
