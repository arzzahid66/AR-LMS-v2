"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import type { AuthFormState } from "@/lib/auth/form-state";
import { parseRupees } from "@/lib/money";
import { isForwardedAction, isPlatformRequest } from "@/lib/platform/request";
import { errorDetail, scall, UUID_RE } from "@/lib/school/api";
import { writeSignal } from "@/lib/school/write";
import { isApiMode } from "@/lib/tenant";
import { PAYMENT_METHODS, shopErrorKey, type PaymentMethod } from "@/lib/shop/rules";
import { detailOrPlain } from "@/lib/i18n";
import { getServerLocale, getServerT } from "@/lib/i18n-server";

// School shop writes (API mode). The API checks module, flag, permission,
// branch scope, stock and amounts; these actions only shape the form and
// translate refusals into plain words. Nothing is stored in the browser:
// on failure the typed values return to the same screen only. A sale
// carries a client_request_id made when the bill started, so a retry after
// a dropped connection returns the same receipt instead of selling twice.

const field = (form: FormData, name: string) => String(form.get(name) ?? "");

async function guard(): Promise<void> {
  if (!isApiMode() || (await isPlatformRequest()) || (await isForwardedAction()))
    redirect("/login");
}

async function finish(
  status: number,
  detail: string,
  values?: Record<string, string>,
  data?: Record<string, string>,
): Promise<AuthFormState> {
  const t = await getServerT();
  if (status === 200 || status === 201) return { done: true, values, data };
  if (status === 0 || status >= 500) return { error: t("shop.err.lost"), values };
  if (status === 409 && detail)
    return { error: detailOrPlain(t, await getServerLocale(), "shop.err.conflict", "shop.err.conflictPlain", detail), values };
  return { error: t(shopErrorKey(status)), values };
}

const orNull = (value: string) => (value.trim() ? value.trim() : null);

function wholeQty(value: string): number | null {
  if (!/^\d{1,7}$/.test(value.trim())) return null;
  const n = Number(value.trim());
  return Number.isSafeInteger(n) ? n : null;
}

/** Counter sale: cart JSON + payment from the POS form. */
export async function createShopSale(
  _prev: AuthFormState,
  form: FormData,
): Promise<AuthFormState> {
  await guard();
  const values = {
    branch_id: field(form, "branch_id"),
    items_json: field(form, "items_json"),
    payment_method: field(form, "payment_method"),
    tendered: field(form, "tendered"),
    customer_name: field(form, "customer_name"),
    customer_class: field(form, "customer_class"),
    client_request_id: field(form, "client_request_id"),
  };
  let items: { product_id: string; qty: number }[] = [];
  try {
    const parsed: unknown = JSON.parse(values.items_json);
    if (Array.isArray(parsed))
      items = parsed.filter(
        (i): i is { product_id: string; qty: number } =>
          typeof i === "object" &&
          i !== null &&
          typeof (i as { product_id?: unknown }).product_id === "string" &&
          UUID_RE.test((i as { product_id: string }).product_id) &&
          Number.isSafeInteger((i as { qty?: unknown }).qty) &&
          (i as { qty: number }).qty >= 1,
      );
  } catch {
    items = [];
  }
  const tendered = parseRupees(values.tendered);
  const method = (PAYMENT_METHODS as readonly string[]).includes(values.payment_method)
    ? (values.payment_method as PaymentMethod)
    : null;
  if (
    !UUID_RE.test(values.branch_id) ||
    !UUID_RE.test(values.client_request_id) ||
    items.length === 0 ||
    tendered === null ||
    method === null
  )
    return await finish(422, "", values);
  let status = 0;
  let detail = "";
  let receipt: Record<string, string> | undefined;
  await scall(async (client) => {
    const res = await client.POST("/api/v1/shop/sales", {
      body: {
        branch_id: values.branch_id,
        items,
        payment_method: method,
        tendered_minor: tendered,
        customer_name: orNull(values.customer_name),
        customer_class: orNull(values.customer_class),
        client_request_id: values.client_request_id,
      },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    if (res.data)
      receipt = {
        sale_id: res.data.id,
        receipt_no: res.data.receipt_no,
        total_minor: String(res.data.total_minor),
        tendered_minor: String(res.data.tendered_minor),
        change_minor: String(res.data.change_minor),
        payment_method: res.data.payment_method,
        items_json: JSON.stringify(res.data.items),
      };
    return res;
  });
  revalidatePath("/admin/shop");
  return await finish(status, detail, values, receipt);
}

/** Add a product (with optional opening stock) or edit one. */
export async function saveShopProduct(
  _prev: AuthFormState,
  form: FormData,
): Promise<AuthFormState> {
  await guard();
  const values = {
    product_id: field(form, "product_id"),
    branch_id: field(form, "branch_id"),
    name: field(form, "name"),
    sku: field(form, "sku"),
    category: field(form, "category"),
    sale_price: field(form, "sale_price"),
    cost_price: field(form, "cost_price"),
    threshold: field(form, "threshold"),
    opening_qty: field(form, "opening_qty"),
    is_active: field(form, "is_active"),
  };
  const salePrice = parseRupees(values.sale_price);
  const costPrice = values.cost_price.trim() ? parseRupees(values.cost_price) : 0;
  const threshold = wholeQty(values.threshold || "5");
  const opening = wholeQty(values.opening_qty || "0");
  if (
    !values.name.trim() ||
    salePrice === null ||
    costPrice === null ||
    threshold === null ||
    opening === null ||
    (!values.product_id && !UUID_RE.test(values.branch_id))
  )
    return await finish(422, "", values);
  let status = 0;
  let detail = "";
  await scall(async (client) => {
    const res = values.product_id
      ? await client.PATCH("/api/v1/shop/products/{product_id}", {
          params: { path: { product_id: values.product_id } },
          body: {
            name: values.name.trim(),
            sku: orNull(values.sku),
            category: orNull(values.category),
            sale_price_minor: salePrice,
            cost_price_minor: costPrice,
            low_stock_threshold: threshold,
            ...(values.is_active ? { is_active: values.is_active === "true" } : {}),
          },
          signal: writeSignal(),
        })
      : await client.POST("/api/v1/shop/products", {
          body: {
            branch_id: values.branch_id,
            name: values.name.trim(),
            sku: orNull(values.sku),
            category: orNull(values.category),
            sale_price_minor: salePrice,
            cost_price_minor: costPrice,
            low_stock_threshold: threshold,
            opening_qty: opening,
          },
          signal: writeSignal(),
        });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidatePath("/admin/shop");
  return await finish(status, detail, values);
}

/** Stock in / adjustment for one product. */
export async function addShopStock(
  _prev: AuthFormState,
  form: FormData,
): Promise<AuthFormState> {
  await guard();
  const values = {
    product_id: field(form, "product_id"),
    kind: field(form, "kind"),
    qty: field(form, "qty"),
    unit_cost: field(form, "unit_cost"),
    reason: field(form, "reason"),
    reference: field(form, "reference"),
  };
  const kinds = ["opening", "purchase", "adjustment_in", "adjustment_out"] as const;
  const kind = (kinds as readonly string[]).includes(values.kind)
    ? (values.kind as (typeof kinds)[number])
    : null;
  const qty = wholeQty(values.qty);
  const unitCost = values.unit_cost.trim() ? parseRupees(values.unit_cost) : null;
  if (
    !UUID_RE.test(values.product_id) ||
    kind === null ||
    qty === null ||
    qty < 1 ||
    (values.unit_cost.trim() && unitCost === null) ||
    ((kind === "adjustment_in" || kind === "adjustment_out") && !values.reason.trim())
  )
    return await finish(422, "", values);
  let status = 0;
  let detail = "";
  await scall(async (client) => {
    const res = await client.POST("/api/v1/shop/products/{product_id}/stock", {
      params: { path: { product_id: values.product_id } },
      body: {
        kind,
        qty,
        unit_cost_minor: unitCost,
        reason: orNull(values.reason),
        reference: orNull(values.reference),
      },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidatePath("/admin/shop");
  return await finish(status, detail, values);
}

/** Reverse a sale with a reason (shop.reverse; stock goes back). */
export async function reverseShopSale(
  _prev: AuthFormState,
  form: FormData,
): Promise<AuthFormState> {
  await guard();
  const values = { sale_id: field(form, "sale_id"), reason: field(form, "reason") };
  if (!UUID_RE.test(values.sale_id) || !values.reason.trim()) return await finish(422, "", values);
  let status = 0;
  let detail = "";
  await scall(async (client) => {
    const res = await client.POST("/api/v1/shop/sales/{sale_id}/reverse", {
      params: { path: { sale_id: values.sale_id } },
      body: { reason: values.reason.trim() },
      signal: writeSignal(),
    });
    status = res.response.status;
    detail = errorDetail(res.error);
    return res;
  });
  revalidatePath("/admin/shop");
  return await finish(status, detail, values);
}
