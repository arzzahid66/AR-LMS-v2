"use client";

import { useT } from "@/components/locale-provider";
import { useActionState, useState } from "react";
import { Button } from "@/components/ui/button";
import { fieldClass } from "@/components/ui/field";
import { FormField, fieldAria } from "@/components/ui/form-field";
import { initialAuthState, type AuthFormState } from "@/lib/auth/form-state";
import { keepOnFailure } from "@/lib/fee-desk/offline";
import { addShopStock, reverseShopSale, saveShopProduct } from "@/lib/shop/actions";
import type { ShopProduct, ShopSale } from "@/lib/shop/rules";
import { cn } from "@/lib/utils";

// Shop forms (client): every write is a server action; the API is the real
// check. Nothing is stored on the phone: a dropped connection keeps the
// typed words on this screen and success shows only after the server
// replies. Tap targets are at least 44px.

function StateNote({ state }: { state: AuthFormState }) {
  const t = useT();
  if (state.error)
    return (
      <p role="alert" className="rounded-md bg-danger px-3 py-2 text-sm text-danger-foreground">
        {state.error}
      </p>
    );
  if (state.done)
    return (
      <p role="status" className="text-sm font-medium text-muted-foreground">
        {t("shop.products.saved")}
      </p>
    );
  return null;
}

const rupeesText = (minor: number) => (minor % 100 === 0 ? String(minor / 100) : (minor / 100).toFixed(2));

/** Add a product to one branch, or edit the selected one. */
export function ShopProductForm({
  branchId,
  product,
}: {
  branchId: string;
  product?: ShopProduct;
}) {
  const t = useT();
  const [state, formAction, pending] = useActionState(
    keepOnFailure(t, saveShopProduct, "shop.err.lost"),
    initialAuthState,
  );
  const v = state.values;
  const id = product ? `shop-product-${product.id}` : "shop-product-new";
  return (
    <form
      action={formAction}
      noValidate
      className="flex flex-col gap-3"
      data-testid={product ? "shop-product-edit-form" : "shop-product-add-form"}
    >
      <input type="hidden" name="product_id" value={product?.id ?? ""} />
      <input type="hidden" name="branch_id" value={branchId} />
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={`${id}-name`} label={t("shop.products.name")}>
          <input
            name="name"
            dir="auto"
            required
            maxLength={120}
            defaultValue={v?.name ?? product?.name ?? ""}
            className={fieldClass}
            data-testid="shop-product-name"
            {...fieldAria(`${id}-name`)}
          />
        </FormField>
        <FormField id={`${id}-sku`} label={t("shop.products.sku")}>
          <input
            name="sku"
            dir="ltr"
            maxLength={64}
            defaultValue={v?.sku ?? product?.sku ?? ""}
            className={fieldClass}
            data-testid="shop-product-sku"
            {...fieldAria(`${id}-sku`)}
          />
        </FormField>
        <FormField id={`${id}-category`} label={t("shop.products.category")}>
          <input
            name="category"
            dir="auto"
            maxLength={60}
            defaultValue={v?.category ?? product?.category ?? ""}
            className={fieldClass}
            {...fieldAria(`${id}-category`)}
          />
        </FormField>
        <FormField id={`${id}-sale`} label={t("shop.products.salePrice")}>
          <input
            name="sale_price"
            inputMode="decimal"
            dir="ltr"
            required
            defaultValue={v?.sale_price ?? (product ? rupeesText(product.sale_price_minor) : "")}
            className={fieldClass}
            data-testid="shop-product-sale-price"
            {...fieldAria(`${id}-sale`)}
          />
        </FormField>
        <FormField id={`${id}-cost`} label={t("shop.products.costPrice")}>
          <input
            name="cost_price"
            inputMode="decimal"
            dir="ltr"
            defaultValue={v?.cost_price ?? (product ? rupeesText(product.cost_price_minor) : "")}
            className={fieldClass}
            {...fieldAria(`${id}-cost`)}
          />
        </FormField>
        <FormField id={`${id}-threshold`} label={t("shop.products.threshold")}>
          <input
            name="threshold"
            inputMode="numeric"
            dir="ltr"
            defaultValue={v?.threshold ?? String(product?.low_stock_threshold ?? 5)}
            className={fieldClass}
            {...fieldAria(`${id}-threshold`)}
          />
        </FormField>
        {!product ? (
          <FormField id={`${id}-opening`} label={t("shop.products.opening")}>
            <input
              name="opening_qty"
              inputMode="numeric"
              dir="ltr"
              defaultValue={v?.opening_qty ?? "0"}
              className={fieldClass}
              data-testid="shop-product-opening"
              {...fieldAria(`${id}-opening`)}
            />
          </FormField>
        ) : null}
      </div>
      <StateNote state={state} />
      <Button type="submit" disabled={pending} className="min-h-11 self-start" data-testid="shop-product-save">
        {pending ? t("shop.products.saving") : product ? t("shop.products.save") : t("shop.products.add")}
      </Button>
    </form>
  );
}

/** Stop / resume selling one product (never deleted). */
export function ShopProductActiveForm({ product }: { product: ShopProduct }) {
  const t = useT();
  const [state, formAction, pending] = useActionState(
    keepOnFailure(t, saveShopProduct, "shop.err.lost"),
    initialAuthState,
  );
  return (
    <form action={formAction} className="flex flex-col gap-1">
      <input type="hidden" name="product_id" value={product.id} />
      <input type="hidden" name="branch_id" value={product.branch_id} />
      <input type="hidden" name="name" value={product.name} />
      <input type="hidden" name="sku" value={product.sku ?? ""} />
      <input type="hidden" name="category" value={product.category ?? ""} />
      <input type="hidden" name="sale_price" value={rupeesText(product.sale_price_minor)} />
      <input type="hidden" name="cost_price" value={rupeesText(product.cost_price_minor)} />
      <input type="hidden" name="threshold" value={product.low_stock_threshold} />
      <input type="hidden" name="is_active" value={product.is_active ? "false" : "true"} />
      <Button
        type="submit"
        variant="outline"
        disabled={pending}
        className="min-h-11"
        data-testid={`shop-product-active-${product.sku ?? product.id}`}
      >
        {product.is_active ? t("shop.products.stop") : t("shop.products.resume")}
      </Button>
      {state.error ? (
        <p role="alert" className="text-sm text-danger-foreground">
          {state.error}
        </p>
      ) : null}
    </form>
  );
}

const STOCK_KINDS = ["purchase", "opening", "adjustment_in", "adjustment_out"] as const;

/** Stock in / adjustment for one product. */
export function ShopStockForm({ product }: { product: ShopProduct }) {
  const t = useT();
  const [state, formAction, pending] = useActionState(
    keepOnFailure(t, addShopStock, "shop.err.lost"),
    initialAuthState,
  );
  const v = state.values;
  const id = `shop-stock-${product.id}`;
  return (
    <form action={formAction} noValidate className="flex flex-col gap-3" data-testid="shop-stock-form">
      <input type="hidden" name="product_id" value={product.id} />
      <div className="grid gap-3 sm:grid-cols-2">
        <FormField id={`${id}-kind`} label={t("shop.stock.kind")}>
          <select
            name="kind"
            defaultValue={v?.kind ?? "purchase"}
            className={fieldClass}
            data-testid="shop-stock-kind"
            {...fieldAria(`${id}-kind`)}
          >
            {STOCK_KINDS.map((kind) => (
              <option key={kind} value={kind}>
                {t(`shop.stock.${kind}`)}
              </option>
            ))}
          </select>
        </FormField>
        <FormField id={`${id}-qty`} label={t("shop.stock.qty")}>
          <input
            name="qty"
            inputMode="numeric"
            dir="ltr"
            required
            defaultValue={v?.qty ?? ""}
            className={fieldClass}
            data-testid="shop-stock-qty"
            {...fieldAria(`${id}-qty`)}
          />
        </FormField>
        <FormField id={`${id}-cost`} label={t("shop.stock.unitCost")}>
          <input
            name="unit_cost"
            inputMode="decimal"
            dir="ltr"
            defaultValue={v?.unit_cost ?? ""}
            className={fieldClass}
            {...fieldAria(`${id}-cost`)}
          />
        </FormField>
        <FormField id={`${id}-reference`} label={t("shop.stock.reference")}>
          <input
            name="reference"
            dir="auto"
            maxLength={500}
            defaultValue={v?.reference ?? ""}
            className={fieldClass}
            {...fieldAria(`${id}-reference`)}
          />
        </FormField>
        <FormField id={`${id}-reason`} label={t("shop.stock.reason")}>
          <input
            name="reason"
            dir="auto"
            maxLength={500}
            defaultValue={v?.reason ?? ""}
            className={fieldClass}
            data-testid="shop-stock-reason"
            {...fieldAria(`${id}-reason`)}
          />
        </FormField>
      </div>
      <StateNote state={state} />
      <Button type="submit" disabled={pending} className="min-h-11 self-start" data-testid="shop-stock-save">
        {pending ? t("shop.products.saving") : t("shop.stock.save")}
      </Button>
    </form>
  );
}

/** Reverse one sale: two-step (open, reason, confirm). */
export function ShopReverseForm({ sale }: { sale: ShopSale }) {
  const t = useT();
  const [open, setOpen] = useState(false);
  const [state, formAction, pending] = useActionState(
    keepOnFailure(t, reverseShopSale, "shop.err.lost"),
    initialAuthState,
  );
  if (!open)
    return (
      <Button
        type="button"
        variant="outline"
        className="min-h-11"
        onClick={() => setOpen(true)}
        data-testid={`shop-reverse-open-${sale.receipt_no}`}
      >
        {t("shop.sales.reverse")}
      </Button>
    );
  const id = `shop-reverse-${sale.id}`;
  return (
    <form
      action={formAction}
      noValidate
      className={cn("flex w-full flex-col gap-2 rounded-xl border border-danger-foreground/30 bg-danger p-3")}
      data-testid="shop-reverse-form"
    >
      <input type="hidden" name="sale_id" value={sale.id} />
      <FormField id={`${id}-reason`} label={t("shop.sales.reverseReason")} hint={t("shop.sales.reverseHint")}>
        <input
          name="reason"
          dir="auto"
          required
          maxLength={500}
          defaultValue={state.values?.reason ?? ""}
          className={fieldClass}
          data-testid="shop-reverse-reason"
          {...fieldAria(`${id}-reason`)}
        />
      </FormField>
      {state.error ? (
        <p role="alert" className="text-sm font-medium text-danger-foreground">
          {state.error}
        </p>
      ) : null}
      <div className="flex flex-wrap gap-2">
        <Button type="submit" disabled={pending} className="min-h-11" data-testid="shop-reverse-confirm">
          {pending ? t("shop.products.saving") : t("shop.sales.reverseConfirm")}
        </Button>
        <Button type="button" variant="outline" className="min-h-11" onClick={() => setOpen(false)}>
          {t("shop.sales.cancel")}
        </Button>
      </div>
    </form>
  );
}
