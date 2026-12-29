"""School shop: products, stock ledger, POS sales and reversals.

Branch-scoped office work. Products live in one branch; stock is the sum of
insert-only `shop_stock_movements` (opening/purchase in, sale out, reversal
back in, reasoned adjustments). A sale snapshots unit prices, takes a
per-school receipt number, and can only be undone by a reversal (status +
reason + stock back) — amounts and items are never edited or deleted
(RULES R4.1/R4.2). Selling locks the product rows, so two counters cannot
sell the same last unit. `client_request_id` makes a POS double-tap safe:
the same request returns the same receipt instead of selling twice.

Gated by module `shop` (router mount) and flag `school_shop` (here).
Permissions: shop.view reads, shop.manage runs the counter and stock,
shop.reverse undoes a sale (not in the accountant's defaults).
"""

from datetime import date, datetime
from typing import Annotated, Literal
from uuid import UUID

from fastapi import APIRouter, Depends, Query, Response
from pydantic import BaseModel, Field, model_validator
from sqlalchemy import text
from sqlalchemy.exc import IntegrityError

from app.core.csvfile import NO_STORE
from app.core.flags import require_flag
from app.core.rbac import Access, branch_in_scope, guard, not_found
from app.core.tenancy import CurrentTenantDB
from app.modules.shop.common import (
    ERRORS,
    FLAG,
    MANAGE,
    REVERSE,
    VIEW,
    Category,
    Name,
    Note,
    Paisa,
    Qty,
    Reason,
    Sku,
    Threshold,
    conflict,
    school_today,
    scope_ids,
)

PaymentMethod = Literal["cash", "bank", "jazzcash", "easypaisa", "card"]
SaleStatus = Literal["completed", "reversed"]
StockKind = Literal["opening", "purchase", "adjustment_in", "adjustment_out"]


async def _no_store(response: Response) -> None:
    response.headers.update(NO_STORE)


router = APIRouter(
    tags=["shop"],
    responses=ERRORS,
    dependencies=[Depends(require_flag(FLAG)), Depends(_no_store)],
)


# ---- Branch picker ----


class ShopBranch(BaseModel):
    id: UUID
    name: str


@router.get("/branches", operation_id="shopListBranches")
async def list_branches(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
) -> list[ShopBranch]:
    """Branch choices for the shop screens, in shop.view scope only.

    Deliberately not the branches list API: the default accountant holds
    shop.view/manage but not branches.view (payroll pickers precedent).
    """
    rows = (
        await db.session.execute(
            text(
                "SELECT id, name FROM branches WHERE is_active"
                " AND (CAST(:scope AS uuid[]) IS NULL OR id = ANY(:scope))"
                " ORDER BY is_main DESC, name, id"
            ),
            {"scope": scope_ids(access, VIEW)},
        )
    ).all()
    return [ShopBranch.model_validate(r._asdict()) for r in rows]


# ---- Products ----


class ProductCreate(BaseModel):
    branch_id: UUID
    name: Name
    sku: Sku | None = None
    category: Category | None = None
    sale_price_minor: Paisa
    cost_price_minor: Paisa = 0
    low_stock_threshold: Threshold = 5
    opening_qty: Annotated[int, Field(strict=True, ge=0, le=1_000_000)] = 0


class ProductUpdate(BaseModel):
    name: Name | None = None
    sku: Sku | None = None
    category: Category | None = None
    sale_price_minor: Paisa | None = None
    cost_price_minor: Paisa | None = None
    low_stock_threshold: Threshold | None = None
    is_active: bool | None = None


class Product(BaseModel):
    id: UUID
    branch_id: UUID
    branch_name: str
    name: str
    sku: str | None
    category: str | None
    sale_price_minor: int
    cost_price_minor: int
    low_stock_threshold: int
    is_active: bool
    stock_qty: int
    created_at: datetime


_PRODUCT_SELECT = (
    "SELECT p.id, p.branch_id, b.name AS branch_name, p.name, p.sku, p.category,"
    " p.sale_price_minor, p.cost_price_minor, p.low_stock_threshold, p.is_active,"
    " coalesce(m.qty, 0)::int AS stock_qty, p.created_at"
    " FROM shop_products p JOIN branches b ON b.tenant_id = p.tenant_id AND b.id = p.branch_id"
    " LEFT JOIN (SELECT product_id, sum(qty_delta) AS qty FROM shop_stock_movements"
    "            GROUP BY product_id) m ON m.product_id = p.id"
)


async def _product(db: CurrentTenantDB, product_id: UUID) -> Product | None:
    row = (
        await db.session.execute(text(_PRODUCT_SELECT + " WHERE p.id = :id"), {"id": product_id})
    ).first()
    return Product.model_validate(row._asdict()) if row else None


async def _require_branch(db: CurrentTenantDB, branch_id: UUID) -> None:
    found = (
        await db.session.execute(text("SELECT 1 FROM branches WHERE id = :id"), {"id": branch_id})
    ).first()
    if found is None:
        raise not_found("branch")


@router.get("/products", operation_id="shopListProducts")
async def list_products(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    branch_id: UUID | None = None,
    search: Annotated[str, Query(max_length=120)] | None = None,
    include_inactive: bool = False,
    low_only: bool = False,
) -> list[Product]:
    if branch_id is not None and not branch_in_scope(access, VIEW, branch_id):
        raise not_found("branch")
    rows = (
        await db.session.execute(
            text(
                _PRODUCT_SELECT
                + " WHERE (CAST(:scope AS uuid[]) IS NULL OR p.branch_id = ANY(:scope))"
                " AND (CAST(:branch AS uuid) IS NULL OR p.branch_id = :branch)"
                " AND (:all OR p.is_active)"
                " AND (CAST(:q AS text) IS NULL"
                "      OR p.name ILIKE '%' || :q || '%' ESCAPE '\\'"
                "      OR coalesce(p.sku, '') ILIKE '%' || :q || '%' ESCAPE '\\'"
                "      OR coalesce(p.category, '') ILIKE '%' || :q || '%' ESCAPE '\\')"
                " AND (NOT :low OR coalesce(m.qty, 0) <= p.low_stock_threshold)"
                " ORDER BY p.name, p.id LIMIT 500"
            ),
            {
                "scope": scope_ids(access, VIEW),
                "branch": branch_id,
                "all": include_inactive,
                "q": (
                    search.strip().replace("\\", "\\\\").replace("%", "\\%").replace("_", "\\_")
                    if search and search.strip()
                    else None
                ),
                "low": low_only,
            },
        )
    ).all()
    return [Product.model_validate(r._asdict()) for r in rows]


@router.post("/products", status_code=201, operation_id="shopCreateProduct")
async def create_product(
    body: ProductCreate,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> Product:
    if not branch_in_scope(access, MANAGE, body.branch_id):
        raise not_found("branch")
    await _require_branch(db, body.branch_id)
    try:
        async with db.session.begin_nested():
            row = (
                await db.session.execute(
                    text(
                        "INSERT INTO shop_products (branch_id, name, sku, category,"
                        " sale_price_minor, cost_price_minor, low_stock_threshold)"
                        " VALUES (:branch, :name, :sku, :category, :sale, :cost, :threshold)"
                        " RETURNING id"
                    ),
                    {
                        "branch": body.branch_id,
                        "name": body.name,
                        "sku": body.sku,
                        "category": body.category,
                        "sale": body.sale_price_minor,
                        "cost": body.cost_price_minor,
                        "threshold": body.low_stock_threshold,
                    },
                )
            ).one()
            if body.opening_qty:
                await db.session.execute(
                    text(
                        "INSERT INTO shop_stock_movements"
                        " (branch_id, product_id, kind, qty_delta, unit_cost_minor, reason)"
                        " VALUES (:branch, :product, 'opening', :qty, :cost, 'Opening stock')"
                    ),
                    {
                        "branch": body.branch_id,
                        "product": row.id,
                        "qty": body.opening_qty,
                        "cost": body.cost_price_minor,
                    },
                )
    except IntegrityError:
        raise conflict("a product with this SKU already exists in this branch") from None
    created = await _product(db, row.id)
    if created is None:  # unreachable: just inserted in this transaction
        raise not_found("product")
    return created


@router.patch("/products/{product_id}", operation_id="shopUpdateProduct")
async def update_product(
    product_id: UUID,
    body: ProductUpdate,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> Product:
    current = await _product(db, product_id)
    if current is None or not branch_in_scope(access, MANAGE, current.branch_id):
        raise not_found("product")
    changes = body.model_dump(exclude_unset=True, exclude_none=True)
    if changes:
        try:
            async with db.session.begin_nested():
                await db.session.execute(
                    text(
                        "UPDATE shop_products SET name = coalesce(:name, name),"
                        " sku = coalesce(:sku, sku), category = coalesce(:category, category),"
                        " sale_price_minor = coalesce(:sale, sale_price_minor),"
                        " cost_price_minor = coalesce(:cost, cost_price_minor),"
                        " low_stock_threshold = coalesce(:threshold, low_stock_threshold),"
                        " is_active = coalesce(:active, is_active) WHERE id = :id"
                    ),
                    {
                        "name": changes.get("name"),
                        "sku": changes.get("sku"),
                        "category": changes.get("category"),
                        "sale": changes.get("sale_price_minor"),
                        "cost": changes.get("cost_price_minor"),
                        "threshold": changes.get("low_stock_threshold"),
                        "active": changes.get("is_active"),
                        "id": product_id,
                    },
                )
        except IntegrityError:
            raise conflict("a product with this SKU already exists in this branch") from None
    updated = await _product(db, product_id)
    if updated is None:
        raise not_found("product")
    return updated


# ---- Stock movements ----


class StockIn(BaseModel):
    kind: StockKind
    qty: Qty
    unit_cost_minor: Paisa | None = None
    reason: Reason | None = None
    reference: Note | None = None

    @model_validator(mode="after")
    def _adjustment_needs_reason(self) -> "StockIn":
        if self.kind in ("adjustment_in", "adjustment_out") and not self.reason:
            raise ValueError("a stock adjustment needs a reason")
        return self


class Movement(BaseModel):
    id: UUID
    product_id: UUID
    kind: str
    qty_delta: int
    unit_cost_minor: int | None
    sale_id: UUID | None
    reason: str | None
    reference: str | None
    created_at: datetime


@router.post("/products/{product_id}/stock", status_code=201, operation_id="shopAddStockMovement")
async def add_stock(
    product_id: UUID,
    body: StockIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> Product:
    # Lock the product row: stock checks and sales serialise on it.
    locked = (
        await db.session.execute(
            text("SELECT branch_id FROM shop_products WHERE id = :id FOR UPDATE"),
            {"id": product_id},
        )
    ).first()
    if locked is None or not branch_in_scope(access, MANAGE, locked.branch_id):
        raise not_found("product")
    delta = -body.qty if body.kind == "adjustment_out" else body.qty
    if delta < 0:
        stock = (
            await db.session.execute(
                text(
                    "SELECT coalesce(sum(qty_delta), 0) FROM shop_stock_movements"
                    " WHERE product_id = :id"
                ),
                {"id": product_id},
            )
        ).scalar_one()
        if stock + delta < 0:
            raise conflict("stock cannot go below zero")
    await db.session.execute(
        text(
            "INSERT INTO shop_stock_movements"
            " (branch_id, product_id, kind, qty_delta, unit_cost_minor, reason, reference)"
            " VALUES (:branch, :product, :kind, :delta, :cost, :reason, :reference)"
        ),
        {
            "branch": locked.branch_id,
            "product": product_id,
            "kind": body.kind,
            "delta": delta,
            "cost": body.unit_cost_minor,
            "reason": body.reason,
            "reference": body.reference,
        },
    )
    updated = await _product(db, product_id)
    if updated is None:
        raise not_found("product")
    return updated


@router.get("/products/{product_id}/movements", operation_id="shopListMovements")
async def list_movements(
    product_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
) -> list[Movement]:
    product = await _product(db, product_id)
    if product is None or not branch_in_scope(access, VIEW, product.branch_id):
        raise not_found("product")
    rows = (
        await db.session.execute(
            text(
                "SELECT id, product_id, kind, qty_delta, unit_cost_minor, sale_id,"
                " reason, reference, created_at FROM shop_stock_movements"
                " WHERE product_id = :id ORDER BY created_at DESC, id DESC LIMIT 200"
            ),
            {"id": product_id},
        )
    ).all()
    return [Movement.model_validate(r._asdict()) for r in rows]


# ---- POS sales ----


class SaleItemIn(BaseModel):
    product_id: UUID
    qty: Qty


class SaleCreate(BaseModel):
    branch_id: UUID
    items: Annotated[list[SaleItemIn], Field(min_length=1, max_length=100)]
    payment_method: PaymentMethod = "cash"
    tendered_minor: Paisa
    customer_name: Name | None = None
    customer_class: Category | None = None
    client_request_id: UUID

    @model_validator(mode="after")
    def _one_line_per_product(self) -> "SaleCreate":
        ids = [i.product_id for i in self.items]
        if len(set(ids)) != len(ids):
            raise ValueError("each product can appear once; increase its quantity instead")
        return self


class SaleItem(BaseModel):
    product_id: UUID
    product_name: str
    qty: int
    unit_price_minor: int
    line_total_minor: int


class Sale(BaseModel):
    id: UUID
    branch_id: UUID
    branch_name: str
    receipt_no: str
    customer_name: str | None
    customer_class: str | None
    total_minor: int
    tendered_minor: int
    change_minor: int
    payment_method: str
    status: SaleStatus
    reversal_reason: str | None
    sold_on: date
    created_at: datetime
    items: list[SaleItem]


_SALE_SELECT = (
    "SELECT s.id, s.branch_id, b.name AS branch_name, s.receipt_no, s.customer_name,"
    " s.customer_class, s.total_minor, s.tendered_minor,"
    " (s.tendered_minor - s.total_minor) AS change_minor, s.payment_method, s.status,"
    " s.reversal_reason, s.sold_on, s.created_at"
    " FROM shop_sales s JOIN branches b ON b.tenant_id = s.tenant_id AND b.id = s.branch_id"
)


async def _sale(db: CurrentTenantDB, sale_id: UUID) -> Sale | None:
    row = (
        await db.session.execute(text(_SALE_SELECT + " WHERE s.id = :id"), {"id": sale_id})
    ).first()
    if row is None:
        return None
    items = (
        await db.session.execute(
            text(
                "SELECT i.product_id, p.name AS product_name, i.qty, i.unit_price_minor,"
                " i.line_total_minor FROM shop_sale_items i"
                " JOIN shop_products p ON p.tenant_id = i.tenant_id AND p.id = i.product_id"
                " WHERE i.sale_id = :id ORDER BY p.name, i.id"
            ),
            {"id": sale_id},
        )
    ).all()
    return Sale(
        **row._asdict(),
        items=[SaleItem.model_validate(r._asdict()) for r in items],
    )


@router.post("/sales", status_code=201, operation_id="shopCreateSale")
async def create_sale(
    body: SaleCreate,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(MANAGE)],
) -> Sale:
    if not branch_in_scope(access, MANAGE, body.branch_id):
        raise not_found("branch")
    await _require_branch(db, body.branch_id)
    # Double-tap / retry safety: the same client request is the same receipt.
    existing = (
        await db.session.execute(
            text("SELECT id, branch_id FROM shop_sales WHERE client_request_id = :key"),
            {"key": body.client_request_id},
        )
    ).first()
    if existing is not None:
        if existing.branch_id != body.branch_id:
            raise conflict("this sale request was already used in another branch")
        sale = await _sale(db, existing.id)
        if sale is None:
            raise not_found("sale")
        return sale
    # Lock every product in id order (one lock order = no deadlock), then
    # judge stock under the lock.
    wanted = {i.product_id: i.qty for i in body.items}
    locked = (
        await db.session.execute(
            text(
                "SELECT id, name, sale_price_minor, is_active FROM shop_products"
                " WHERE branch_id = :branch AND id = ANY(:ids) ORDER BY id FOR UPDATE"
            ),
            {"branch": body.branch_id, "ids": sorted(wanted)},
        )
    ).all()
    if len(locked) != len(wanted):
        raise not_found("product")
    total = 0
    for product in locked:
        if not product.is_active:
            raise conflict(f"{product.name} is not for sale any more")
        stock = (
            await db.session.execute(
                text(
                    "SELECT coalesce(sum(qty_delta), 0) FROM shop_stock_movements"
                    " WHERE product_id = :id"
                ),
                {"id": product.id},
            )
        ).scalar_one()
        if stock < wanted[product.id]:
            raise conflict(f"only {stock} left of {product.name}")
        total += product.sale_price_minor * wanted[product.id]
    if body.tendered_minor < total:
        raise conflict("the amount received is less than the bill total")
    if body.payment_method != "cash" and body.tendered_minor != total:
        raise conflict("for non-cash payment, enter the exact bill total")
    receipt_no = (
        await db.session.execute(
            text(
                "INSERT INTO number_sequences (key, last_value) VALUES ('shop_receipt', 1)"
                " ON CONFLICT (tenant_id, key)"
                " DO UPDATE SET last_value = number_sequences.last_value + 1"
                " RETURNING last_value"
            )
        )
    ).scalar_one()
    try:
        async with db.session.begin_nested():
            sale_row = (
                await db.session.execute(
                    text(
                        "INSERT INTO shop_sales (branch_id, receipt_no, customer_name,"
                        " customer_class, total_minor, tendered_minor, payment_method,"
                        " sold_on, client_request_id)"
                        " VALUES (:branch, :receipt, :customer, :class, :total, :tendered,"
                        " :method, :sold_on, :key) RETURNING id"
                    ),
                    {
                        "branch": body.branch_id,
                        "receipt": f"SHOP-{receipt_no:06d}",
                        "customer": body.customer_name,
                        "class": body.customer_class,
                        "total": total,
                        "tendered": body.tendered_minor,
                        "method": body.payment_method,
                        "sold_on": await school_today(db.session),
                        "key": body.client_request_id,
                    },
                )
            ).one()
            for product in locked:
                qty = wanted[product.id]
                await db.session.execute(
                    text(
                        "INSERT INTO shop_sale_items"
                        " (sale_id, product_id, qty, unit_price_minor, line_total_minor)"
                        " VALUES (:sale, :product, :qty, :price, :line)"
                    ),
                    {
                        "sale": sale_row.id,
                        "product": product.id,
                        "qty": qty,
                        "price": product.sale_price_minor,
                        "line": product.sale_price_minor * qty,
                    },
                )
                await db.session.execute(
                    text(
                        "INSERT INTO shop_stock_movements"
                        " (branch_id, product_id, kind, qty_delta, sale_id)"
                        " VALUES (:branch, :product, 'sale', :delta, :sale)"
                    ),
                    {
                        "branch": body.branch_id,
                        "product": product.id,
                        "delta": -qty,
                        "sale": sale_row.id,
                    },
                )
    except IntegrityError:
        # A parallel retry with the same client_request_id won the race.
        winner = (
            await db.session.execute(
                text("SELECT id FROM shop_sales WHERE client_request_id = :key"),
                {"key": body.client_request_id},
            )
        ).first()
        if winner is None:
            raise conflict("this sale could not be saved; please try again") from None
        sale = await _sale(db, winner.id)
        if sale is None:
            raise not_found("sale") from None
        return sale
    sale = await _sale(db, sale_row.id)
    if sale is None:
        raise not_found("sale")
    return sale


@router.get("/sales", operation_id="shopListSales")
async def list_sales(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    branch_id: UUID | None = None,
    status: SaleStatus | None = None,
    sold_on: date | None = None,
) -> list[Sale]:
    if branch_id is not None and not branch_in_scope(access, VIEW, branch_id):
        raise not_found("branch")
    rows = (
        await db.session.execute(
            text(
                "SELECT s.id FROM shop_sales s"
                " WHERE (CAST(:scope AS uuid[]) IS NULL OR s.branch_id = ANY(:scope))"
                " AND (CAST(:branch AS uuid) IS NULL OR s.branch_id = :branch)"
                " AND (CAST(:status AS text) IS NULL OR s.status = :status)"
                " AND (CAST(:day AS date) IS NULL OR s.sold_on = :day)"
                " ORDER BY s.created_at DESC, s.id DESC LIMIT 200"
            ),
            {
                "scope": scope_ids(access, VIEW),
                "branch": branch_id,
                "status": status,
                "day": sold_on,
            },
        )
    ).all()
    sales: list[Sale] = []
    for row in rows:
        sale = await _sale(db, row.id)
        if sale is not None:
            sales.append(sale)
    return sales


@router.get("/sales/{sale_id}", operation_id="shopGetSale")
async def get_sale(
    sale_id: UUID,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
) -> Sale:
    sale = await _sale(db, sale_id)
    if sale is None or not branch_in_scope(access, VIEW, sale.branch_id):
        raise not_found("sale")
    return sale


class ReverseIn(BaseModel):
    reason: Reason


@router.post("/sales/{sale_id}/reverse", operation_id="shopReverseSale")
async def reverse_sale(
    sale_id: UUID,
    body: ReverseIn,
    db: CurrentTenantDB,
    access: Annotated[Access, guard(REVERSE)],
) -> Sale:
    locked = (
        await db.session.execute(
            text("SELECT branch_id, status FROM shop_sales WHERE id = :id FOR UPDATE"),
            {"id": sale_id},
        )
    ).first()
    if locked is None or not branch_in_scope(access, REVERSE, locked.branch_id):
        raise not_found("sale")
    if locked.status != "completed":
        raise conflict("this sale is already reversed")
    items = (
        await db.session.execute(
            text("SELECT product_id, qty FROM shop_sale_items WHERE sale_id = :id ORDER BY id"),
            {"id": sale_id},
        )
    ).all()
    # Same product lock order as selling, before stock goes back.
    await db.session.execute(
        text("SELECT id FROM shop_products WHERE id = ANY(:ids) ORDER BY id FOR UPDATE"),
        {"ids": sorted({i.product_id for i in items})},
    )
    changed = (
        await db.session.execute(
            text(
                "UPDATE shop_sales SET status = 'reversed', reversal_reason = :reason,"
                " reversed_at = now(), reversed_by ="
                " nullif(current_setting('app.user_id', true), '')::uuid"
                " WHERE id = :id AND status = 'completed' RETURNING id"
            ),
            {"reason": body.reason, "id": sale_id},
        )
    ).first()
    if changed is None:
        raise conflict("this sale is already reversed")
    for item in items:
        await db.session.execute(
            text(
                "INSERT INTO shop_stock_movements"
                " (branch_id, product_id, kind, qty_delta, sale_id, reason)"
                " VALUES (:branch, :product, 'sale_reversal', :qty, :sale, :reason)"
            ),
            {
                "branch": locked.branch_id,
                "product": item.product_id,
                "qty": item.qty,
                "sale": sale_id,
                "reason": body.reason,
            },
        )
    sale = await _sale(db, sale_id)
    if sale is None:
        raise not_found("sale")
    return sale


# ---- Summary ----


class ShopSummaryOut(BaseModel):
    today: date
    today_sales_count: int
    today_total_minor: int
    today_reversed_count: int
    product_count: int
    low_stock_count: int
    stock_value_minor: int


@router.get("/summary", operation_id="shopSummary")
async def summary(
    db: CurrentTenantDB,
    access: Annotated[Access, guard(VIEW)],
    branch_id: UUID | None = None,
) -> ShopSummaryOut:
    if branch_id is not None and not branch_in_scope(access, VIEW, branch_id):
        raise not_found("branch")
    today = await school_today(db.session)
    row = (
        await db.session.execute(
            text(
                "SELECT"
                " (SELECT count(*) FROM shop_sales s WHERE s.sold_on = :today"
                "   AND s.status = 'completed'"
                "   AND (CAST(:scope AS uuid[]) IS NULL OR s.branch_id = ANY(:scope))"
                "   AND (CAST(:branch AS uuid) IS NULL OR s.branch_id = :branch))"
                "   AS today_sales_count,"
                " (SELECT coalesce(sum(s.total_minor), 0) FROM shop_sales s"
                "   WHERE s.sold_on = :today AND s.status = 'completed'"
                "   AND (CAST(:scope AS uuid[]) IS NULL OR s.branch_id = ANY(:scope))"
                "   AND (CAST(:branch AS uuid) IS NULL OR s.branch_id = :branch))"
                "   AS today_total_minor,"
                " (SELECT count(*) FROM shop_sales s WHERE s.sold_on = :today"
                "   AND s.status = 'reversed'"
                "   AND (CAST(:scope AS uuid[]) IS NULL OR s.branch_id = ANY(:scope))"
                "   AND (CAST(:branch AS uuid) IS NULL OR s.branch_id = :branch))"
                "   AS today_reversed_count,"
                " (SELECT count(*) FROM shop_products p WHERE p.is_active"
                "   AND (CAST(:scope AS uuid[]) IS NULL OR p.branch_id = ANY(:scope))"
                "   AND (CAST(:branch AS uuid) IS NULL OR p.branch_id = :branch))"
                "   AS product_count,"
                " (SELECT count(*) FROM shop_products p WHERE p.is_active"
                "   AND (CAST(:scope AS uuid[]) IS NULL OR p.branch_id = ANY(:scope))"
                "   AND (CAST(:branch AS uuid) IS NULL OR p.branch_id = :branch)"
                "   AND coalesce((SELECT sum(m.qty_delta) FROM shop_stock_movements m"
                "                 WHERE m.product_id = p.id), 0) <= p.low_stock_threshold)"
                "   AS low_stock_count,"
                " (SELECT coalesce(sum(greatest(coalesce(st.qty, 0), 0) * p.cost_price_minor), 0)"
                "   FROM shop_products p"
                "   LEFT JOIN (SELECT product_id, sum(qty_delta) AS qty"
                "              FROM shop_stock_movements GROUP BY product_id) st"
                "     ON st.product_id = p.id"
                "   WHERE (CAST(:scope AS uuid[]) IS NULL OR p.branch_id = ANY(:scope))"
                "   AND (CAST(:branch AS uuid) IS NULL OR p.branch_id = :branch))"
                "   AS stock_value_minor"
            ),
            {"today": today, "scope": scope_ids(access, VIEW), "branch": branch_id},
        )
    ).one()
    return ShopSummaryOut(today=today, **row._asdict())
