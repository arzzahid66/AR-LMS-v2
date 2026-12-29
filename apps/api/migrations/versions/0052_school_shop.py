"""School shop POS + inventory v1 (Phase 3).

Revision ID: 0052
Revises: 0051
Create Date: 2026-12-28

Module `shop` plus feature flag `school_shop`, off for every school
(pilot-first: module on + flag pilot for one school). New permissions
shop.view / shop.manage / shop.reverse; existing schools' system roles are
backfilled (principal all three, accountant view+manage only, so the person
running the counter cannot reverse their own sale), new schools get them
from seed_system_roles. Teachers/parents/students get none.

Money is bigint paisa only (RULES R4.1) and corrections are reverse-only
(R4.2): `shop_products` is the branch catalog (deactivated, never deleted;
price edits apply to future sales only), `shop_stock_movements` is the
insert-only stock ledger (stock = sum of qty_delta, never a stored
counter), `shop_sales` + `shop_sale_items` snapshot prices at sale time and
are never edited or deleted — undoing a sale flips status to reversed with
a reason and writes stock back as `sale_reversal` movements. The customer
name is redacted from audit_log.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0052"
down_revision: str | None = "0051"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"
_MAX = 100_000_000_000  # Rs 1 billion in paisa, as fees/payroll MAX_AMOUNT
_MAX_QTY = 1_000_000


def _fk(table: str, column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=f"{table}_{column}_fkey",
    )


def _id() -> sa.Column[object]:
    return sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False)


def _money(name: str) -> sa.Column[object]:
    return sa.Column(name, sa.BigInteger, nullable=False)


def upgrade() -> None:
    op.create_table(
        "shop_products",
        tenant_id_column(),
        _id(),
        sa.Column("branch_id", sa.Uuid, nullable=False),
        sa.Column("name", sa.Text, nullable=False),
        sa.Column("sku", sa.Text, nullable=True),
        sa.Column("category", sa.Text, nullable=True),
        _money("sale_price_minor"),
        _money("cost_price_minor"),
        sa.Column("low_stock_threshold", sa.Integer, server_default="5", nullable=False),
        sa.Column("is_active", sa.Boolean, server_default=sa.true(), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("shop_products", "branch_id", "branches"),
        sa.CheckConstraint(
            "length(btrim(name)) BETWEEN 1 AND 120"
            " AND (sku IS NULL OR length(btrim(sku)) BETWEEN 1 AND 64)"
            " AND (category IS NULL OR length(btrim(category)) BETWEEN 1 AND 60)",
            name="shop_products_names",
        ),
        sa.CheckConstraint(
            f"sale_price_minor BETWEEN 0 AND {_MAX} AND cost_price_minor BETWEEN 0 AND {_MAX}",
            name="shop_products_prices",
        ),
        sa.CheckConstraint(
            f"low_stock_threshold BETWEEN 0 AND {_MAX_QTY}",
            name="shop_products_threshold",
        ),
    )
    # One SKU per branch per school (names are never identifiers, R1.6).
    op.create_index(
        "shop_products_sku",
        "shop_products",
        ["tenant_id", "branch_id", "sku"],
        unique=True,
        postgresql_where=sa.text("sku IS NOT NULL"),
    )
    op.create_index("shop_products_branch", "shop_products", ["tenant_id", "branch_id", "name"])
    tenant_table(
        "shop_products",
        "SELECT",
        "INSERT",
        "UPDATE (name, sku, category, sale_price_minor, cost_price_minor,"
        " low_stock_threshold, is_active)",
    )

    op.create_table(
        "shop_sales",
        tenant_id_column(),
        _id(),
        sa.Column("branch_id", sa.Uuid, nullable=False),
        sa.Column("receipt_no", sa.Text, nullable=False),
        sa.Column("customer_name", sa.Text, nullable=True),
        sa.Column("customer_class", sa.Text, nullable=True),
        _money("total_minor"),
        _money("tendered_minor"),
        sa.Column("payment_method", sa.Text, nullable=False),
        sa.Column("status", sa.Text, server_default="completed", nullable=False),
        sa.Column("reversal_reason", sa.Text, nullable=True),
        sa.Column("reversed_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("reversed_by", sa.Uuid, nullable=True),
        sa.Column("sold_on", sa.Date, nullable=False),
        sa.Column("client_request_id", sa.Uuid, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("shop_sales", "branch_id", "branches"),
        _fk("shop_sales", "reversed_by", "users"),
        sa.UniqueConstraint("tenant_id", "receipt_no", name="shop_sales_receipt"),
        sa.UniqueConstraint("tenant_id", "client_request_id", name="shop_sales_request"),
        sa.CheckConstraint(
            "payment_method IN ('cash', 'bank', 'jazzcash', 'easypaisa', 'card')",
            name="shop_sales_method",
        ),
        sa.CheckConstraint("status IN ('completed', 'reversed')", name="shop_sales_status"),
        sa.CheckConstraint(
            f"total_minor BETWEEN 0 AND {_MAX} AND tendered_minor BETWEEN total_minor AND {_MAX}"
            " AND (payment_method = 'cash' OR tendered_minor = total_minor)",
            name="shop_sales_amounts",
        ),
        sa.CheckConstraint(
            "(status = 'completed' AND num_nonnulls(reversal_reason, reversed_at, reversed_by) = 0)"
            " OR (status = 'reversed'"
            "     AND num_nonnulls(reversal_reason, reversed_at, reversed_by) = 3"
            "     AND length(btrim(reversal_reason)) BETWEEN 1 AND 500)",
            name="shop_sales_reversal",
        ),
        sa.CheckConstraint(
            "(customer_name IS NULL OR length(btrim(customer_name)) BETWEEN 1 AND 120)"
            " AND (customer_class IS NULL OR length(btrim(customer_class)) BETWEEN 1 AND 60)",
            name="shop_sales_customer",
        ),
    )
    op.create_index(
        "shop_sales_branch_day", "shop_sales", ["tenant_id", "branch_id", "sold_on", "status"]
    )
    # Reverse-only: status/reason columns are the only UPDATE, never DELETE.
    tenant_table(
        "shop_sales",
        "SELECT",
        "INSERT",
        "UPDATE (status, reversal_reason, reversed_at, reversed_by)",
    )
    # The customer's name never reaches audit_log.
    op.execute("DROP TRIGGER audit_log ON shop_sales")
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON shop_sales"
        " FOR EACH ROW EXECUTE FUNCTION audit_log_row('tenant_id', 'customer_name')"
    )

    op.create_table(
        "shop_sale_items",
        tenant_id_column(),
        _id(),
        sa.Column("sale_id", sa.Uuid, nullable=False),
        sa.Column("product_id", sa.Uuid, nullable=False),
        sa.Column("qty", sa.Integer, nullable=False),
        _money("unit_price_minor"),
        _money("line_total_minor"),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("shop_sale_items", "sale_id", "shop_sales"),
        _fk("shop_sale_items", "product_id", "shop_products"),
        sa.UniqueConstraint("tenant_id", "sale_id", "product_id", name="shop_sale_items_one_line"),
        sa.CheckConstraint(
            f"qty BETWEEN 1 AND {_MAX_QTY} AND unit_price_minor BETWEEN 0 AND {_MAX}"
            " AND line_total_minor = qty::bigint * unit_price_minor",
            name="shop_sale_items_amounts",
        ),
    )
    op.create_index("shop_sale_items_sale", "shop_sale_items", ["tenant_id", "sale_id"])
    tenant_table("shop_sale_items", "SELECT", "INSERT")  # insert-only snapshot

    op.create_table(
        "shop_stock_movements",
        tenant_id_column(),
        _id(),
        sa.Column("branch_id", sa.Uuid, nullable=False),
        sa.Column("product_id", sa.Uuid, nullable=False),
        sa.Column("kind", sa.Text, nullable=False),
        sa.Column("qty_delta", sa.Integer, nullable=False),
        sa.Column("unit_cost_minor", sa.BigInteger, nullable=True),
        sa.Column("sale_id", sa.Uuid, nullable=True),
        sa.Column("reason", sa.Text, nullable=True),
        sa.Column("reference", sa.Text, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("shop_stock_movements", "branch_id", "branches"),
        _fk("shop_stock_movements", "product_id", "shop_products"),
        _fk("shop_stock_movements", "sale_id", "shop_sales"),
        sa.CheckConstraint(
            "kind IN ('opening', 'purchase', 'sale', 'sale_reversal',"
            " 'adjustment_in', 'adjustment_out')",
            name="shop_stock_movements_kind",
        ),
        sa.CheckConstraint(
            f"qty_delta <> 0 AND qty_delta BETWEEN -{_MAX_QTY} AND {_MAX_QTY}"
            " AND (kind NOT IN ('opening', 'purchase', 'adjustment_in', 'sale_reversal')"
            "      OR qty_delta > 0)"
            " AND (kind NOT IN ('sale', 'adjustment_out') OR qty_delta < 0)",
            name="shop_stock_movements_qty",
        ),
        sa.CheckConstraint(
            "(kind IN ('sale', 'sale_reversal')) = (sale_id IS NOT NULL)",
            name="shop_stock_movements_sale_link",
        ),
        sa.CheckConstraint(
            "kind NOT IN ('adjustment_in', 'adjustment_out', 'sale_reversal')"
            " OR coalesce(length(btrim(reason)), 0) BETWEEN 1 AND 500",
            name="shop_stock_movements_reason",
        ),
        sa.CheckConstraint(
            f"unit_cost_minor IS NULL OR unit_cost_minor BETWEEN 0 AND {_MAX}",
            name="shop_stock_movements_cost",
        ),
        sa.CheckConstraint(
            "reference IS NULL OR length(btrim(reference)) BETWEEN 1 AND 500",
            name="shop_stock_movements_reference",
        ),
    )
    op.create_index(
        "shop_stock_movements_product",
        "shop_stock_movements",
        ["tenant_id", "product_id", "created_at"],
    )
    tenant_table("shop_stock_movements", "SELECT", "INSERT")  # insert-only ledger

    # Existing schools, system roles only (0051 precedent): principal gets
    # all three, accountant view+manage (never reverse own sale).
    bind = op.get_bind()
    tenant_ids = [r[0] for r in bind.execute(sa.text("SELECT id FROM tenants"))]
    for tid in tenant_ids:
        bind.execute(
            sa.text(
                "SELECT set_config('app.tenant_id', :t, true), set_config('app.user_id', :u, true)"
            ),
            {"t": str(tid), "u": _ACTOR},
        )
        bind.execute(
            sa.text(
                "INSERT INTO role_permissions (role_id, permission_key)"
                " SELECT r.id, k.key FROM roles r"
                " CROSS JOIN (VALUES ('shop.view'), ('shop.manage'), ('shop.reverse')) AS k(key)"
                " WHERE r.is_system AND r.key = 'principal'"
                " ON CONFLICT DO NOTHING"
            )
        )
        bind.execute(
            sa.text(
                "INSERT INTO role_permissions (role_id, permission_key)"
                " SELECT r.id, k.key FROM roles r"
                " CROSS JOIN (VALUES ('shop.view'), ('shop.manage')) AS k(key)"
                " WHERE r.is_system AND r.key = 'accountant'"
                " ON CONFLICT DO NOTHING"
            )
        )

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES"
        " ('school_shop', 'off',"
        " 'School shop: branch products and stock, POS counter sales with receipts,"
        " and reverse-only corrections with a reason')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # Flag row and shop.* role rows stay (0044/0051 precedent).
    op.drop_table("shop_stock_movements")
    op.drop_table("shop_sale_items")
    op.drop_table("shop_sales")
    op.drop_table("shop_products")
