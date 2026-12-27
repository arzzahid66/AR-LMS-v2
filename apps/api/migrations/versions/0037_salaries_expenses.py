"""Salaries & expenses (Phase 2): payroll structures, payslips, payments, expenses, P&L.

Revision ID: 0037
Revises: 0036
Create Date: 2026-12-27

Module `payroll` plus feature flag `salaries_expenses`, off for every school:
both must be on before any endpoint answers (exams pattern). New permissions
payroll.view / payroll.manage / payroll.approve / payroll.reverse (the format
CHECK already allows approve/reverse); existing schools' system roles are
backfilled (admin/principal all four, accountant view+manage only, so the
person entering money neither approves expenses nor reverses salary payments),
new schools get them from seed_system_roles.

Money is bigint paisa only (RULES R4.1) and insert/reverse only (R4.2):
- `salary_structures` is insert-only history: a change is a new version with
  an effective month; the newest version at or before a month applies.
- `payslips` snapshot the structure amounts for one staff + month; amounts
  never update. Regenerating a changed, still-unpaid slip voids it (the only
  UPDATE, once, and only while it has no payments — trigger-enforced) and
  inserts a fresh one. A slip with any payment row is immutable.
- `salary_payments` is insert-only: partial payments against a slip, a wrong
  one fixed by a reversing row. A trigger locks the slip and keeps the paid
  total between 0 and the slip's net, so parallel payments cannot overpay.
- `expenses` move pending -> approved/rejected, and pending/approved ->
  cancelled (status + reason, never DELETE, amounts never update); only
  approved rows count in the P&L. A trigger enforces the transitions.
- `expense_categories` are school-wide (branch_id NULL) or one branch's;
  deactivated, never deleted.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0037"
down_revision: str | None = "0036"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"  # audit columns need an actor
_PERIOD = r"^[1-9][0-9]{3}-(0[1-9]|1[0-2])$"
_MAX = 100_000_000_000  # Rs 1 billion in paisa, as fees MAX_AMOUNT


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


def _function(name: str, body: str) -> None:
    op.execute(
        f"CREATE FUNCTION {name}() RETURNS trigger LANGUAGE plpgsql"
        f" SET search_path = pg_catalog AS $$ {body} $$"
    )


def upgrade() -> None:
    op.create_table(
        "salary_structures",
        tenant_id_column(),
        _id(),
        sa.Column("staff_id", sa.Uuid, nullable=False),
        # the staff member's branch when the version was written: scope anchor
        sa.Column("branch_id", sa.Uuid, nullable=False),
        sa.Column("effective_month", sa.Text, nullable=False),  # yyyy-mm
        _money("basic_minor"),
        _money("allowances_minor"),
        _money("deductions_minor"),
        sa.Column("note", sa.Text, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("salary_structures", "staff_id", "staff"),
        _fk("salary_structures", "branch_id", "branches"),
        sa.CheckConstraint(f"effective_month ~ '{_PERIOD}'", name="salary_structures_month"),
        sa.CheckConstraint(
            f"basic_minor BETWEEN 0 AND {_MAX} AND allowances_minor BETWEEN 0 AND {_MAX}"
            f" AND deductions_minor BETWEEN 0 AND {_MAX}",
            name="salary_structures_amounts",
        ),
        # net pay can never be negative
        sa.CheckConstraint(
            "deductions_minor <= basic_minor + allowances_minor",
            name="salary_structures_net",
        ),
        sa.CheckConstraint(
            "note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500",
            name="salary_structures_note",
        ),
    )
    op.create_index(
        "salary_structures_staff_month",
        "salary_structures",
        ["tenant_id", "staff_id", "effective_month"],
    )
    tenant_table("salary_structures", "SELECT", "INSERT")  # insert-only history

    op.create_table(
        "payslips",
        tenant_id_column(),
        _id(),
        sa.Column("staff_id", sa.Uuid, nullable=False),
        sa.Column("branch_id", sa.Uuid, nullable=False),
        sa.Column("structure_id", sa.Uuid, nullable=False),
        sa.Column("period", sa.Text, nullable=False),  # yyyy-mm
        _money("basic_minor"),
        _money("allowances_minor"),
        _money("deductions_minor"),
        _money("net_minor"),  # basic + allowances - deductions, snapshotted
        sa.Column("voided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("voided_by", sa.Uuid, nullable=True),
        sa.Column("void_reason", sa.Text, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("payslips", "staff_id", "staff"),
        _fk("payslips", "branch_id", "branches"),
        _fk("payslips", "structure_id", "salary_structures"),
        _fk("payslips", "voided_by", "users"),
        sa.CheckConstraint(f"period ~ '{_PERIOD}'", name="payslips_period"),
        sa.CheckConstraint(
            f"basic_minor BETWEEN 0 AND {_MAX} AND allowances_minor BETWEEN 0 AND {_MAX}"
            f" AND deductions_minor BETWEEN 0 AND {_MAX}",
            name="payslips_amounts",
        ),
        sa.CheckConstraint(
            "net_minor = basic_minor + allowances_minor - deductions_minor AND net_minor >= 0",
            name="payslips_net",
        ),
        sa.CheckConstraint(
            "num_nonnulls(voided_at, voided_by, void_reason) IN (0, 3)"
            " AND (void_reason IS NULL OR length(btrim(void_reason)) BETWEEN 1 AND 500)",
            name="payslips_void",
        ),
    )
    # one live slip per staff + month; voided ones stay as history
    op.create_index(
        "payslips_one_live",
        "payslips",
        ["tenant_id", "staff_id", "period"],
        unique=True,
        postgresql_where=sa.text("voided_at IS NULL"),
    )
    op.create_index("payslips_period_branch", "payslips", ["tenant_id", "period", "branch_id"])
    tenant_table("payslips", "SELECT", "INSERT")
    op.execute("GRANT UPDATE (voided_at, voided_by, void_reason) ON payslips TO fss_app")

    op.create_table(
        "salary_payments",
        tenant_id_column(),
        _id(),
        sa.Column("payslip_id", sa.Uuid, nullable=False),
        sa.Column("method", sa.Text, nullable=False),
        _money("amount_minor"),  # negative on a reversal
        sa.Column("paid_on", sa.Date, nullable=False),
        sa.Column("reference", sa.Text, nullable=True),
        sa.Column("reverses_payment_id", sa.Uuid, nullable=True),
        sa.Column("reason", sa.Text, nullable=True),  # why reversed
        sa.Column("idempotency_key", sa.Uuid, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("salary_payments", "payslip_id", "payslips"),
        _fk("salary_payments", "reverses_payment_id", "salary_payments"),
        sa.UniqueConstraint(
            "tenant_id", "reverses_payment_id", name="salary_payments_one_reversal"
        ),
        sa.CheckConstraint("method IN ('cash', 'bank')", name="salary_payments_method"),
        sa.CheckConstraint(
            "CASE WHEN reverses_payment_id IS NULL"
            f" THEN amount_minor BETWEEN 1 AND {_MAX} AND reason IS NULL"
            "   AND (method <> 'bank' OR coalesce(length(btrim(reference)), 0) > 0)"
            f" ELSE amount_minor BETWEEN -{_MAX} AND -1"
            "   AND coalesce(length(btrim(reason)), 0) BETWEEN 1 AND 500 END",
            name="salary_payments_kind",
        ),
        sa.CheckConstraint(
            "reference IS NULL OR length(btrim(reference)) BETWEEN 1 AND 200",
            name="salary_payments_reference",
        ),
    )
    op.create_index(
        "salary_payments_idempotency",
        "salary_payments",
        ["tenant_id", "idempotency_key"],
        unique=True,
        postgresql_where=sa.text("idempotency_key IS NOT NULL"),
    )
    op.create_index("salary_payments_payslip", "salary_payments", ["tenant_id", "payslip_id"])
    op.create_index("salary_payments_paid_on", "salary_payments", ["tenant_id", "paid_on"])
    tenant_table("salary_payments", "SELECT", "INSERT")  # insert/reverse only

    op.create_table(
        "expense_categories",
        tenant_id_column(),
        _id(),
        sa.Column("branch_id", sa.Uuid, nullable=True),  # NULL = every branch
        sa.Column("name", sa.Text, nullable=False),
        sa.Column("is_active", sa.Boolean, server_default=sa.true(), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("expense_categories", "branch_id", "branches"),
        sa.CheckConstraint("length(btrim(name)) BETWEEN 1 AND 100", name="expense_categories_name"),
    )
    op.execute(
        "CREATE UNIQUE INDEX expense_categories_name_key ON expense_categories"
        " (tenant_id, coalesce(branch_id, '00000000-0000-0000-0000-000000000000'::uuid),"
        " lower(btrim(name)))"
    )
    tenant_table("expense_categories", "SELECT", "INSERT", "UPDATE (name, is_active)")

    op.create_table(
        "expenses",
        tenant_id_column(),
        _id(),
        sa.Column("branch_id", sa.Uuid, nullable=False),
        sa.Column("category_id", sa.Uuid, nullable=False),
        _money("amount_minor"),
        sa.Column("expense_date", sa.Date, nullable=False),
        sa.Column("note", sa.Text, nullable=True),
        sa.Column("status", sa.Text, server_default="pending", nullable=False),
        sa.Column("decided_by", sa.Uuid, nullable=True),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("decision_reason", sa.Text, nullable=True),
        sa.Column("cancelled_by", sa.Uuid, nullable=True),
        sa.Column("cancelled_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("cancel_reason", sa.Text, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("expenses", "branch_id", "branches"),
        _fk("expenses", "category_id", "expense_categories"),
        _fk("expenses", "decided_by", "users"),
        _fk("expenses", "cancelled_by", "users"),
        sa.CheckConstraint(
            "status IN ('pending', 'approved', 'rejected', 'cancelled')",
            name="expenses_status",
        ),
        sa.CheckConstraint(f"amount_minor BETWEEN 1 AND {_MAX}", name="expenses_amount"),
        sa.CheckConstraint(
            "note IS NULL OR length(btrim(note)) BETWEEN 1 AND 500", name="expenses_note"
        ),
        # decision/cancel columns match the status, in the database too
        sa.CheckConstraint(
            "CASE status"
            " WHEN 'pending' THEN decided_by IS NULL AND decided_at IS NULL"
            "   AND decision_reason IS NULL AND cancelled_by IS NULL"
            "   AND cancelled_at IS NULL AND cancel_reason IS NULL"
            " WHEN 'approved' THEN decided_by IS NOT NULL AND decided_at IS NOT NULL"
            "   AND cancelled_by IS NULL AND cancelled_at IS NULL AND cancel_reason IS NULL"
            " WHEN 'rejected' THEN decided_by IS NOT NULL AND decided_at IS NOT NULL"
            "   AND coalesce(length(btrim(decision_reason)), 0) BETWEEN 1 AND 500"
            "   AND cancelled_by IS NULL AND cancelled_at IS NULL AND cancel_reason IS NULL"
            " ELSE cancelled_by IS NOT NULL AND cancelled_at IS NOT NULL"
            "   AND coalesce(length(btrim(cancel_reason)), 0) BETWEEN 1 AND 500 END",
            name="expenses_decision_shape",
        ),
    )
    op.create_index(
        "expenses_date_branch", "expenses", ["tenant_id", "expense_date", "branch_id", "status"]
    )
    tenant_table(
        "expenses",
        "SELECT",
        "INSERT",
        "UPDATE (status, decided_by, decided_at, decision_reason,"
        " cancelled_by, cancelled_at, cancel_reason)",
    )

    _guards()

    # Existing schools, system roles only. FORCE RLS binds the owner, so set
    # each school's context (exams precedent).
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
                " CROSS JOIN (VALUES ('payroll.view'), ('payroll.manage'),"
                "   ('payroll.approve'), ('payroll.reverse')) AS k(key)"
                " WHERE r.is_system AND (r.key IN ('admin', 'principal')"
                "   OR (r.key = 'accountant'"
                "       AND k.key IN ('payroll.view', 'payroll.manage')))"
                " ON CONFLICT DO NOTHING"
            )
        )

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES"
        " ('salaries_expenses', 'off',"
        " 'Salaries & expenses: payroll structures, payslips, salary payments,"
        " expense approval and the monthly P&L')"
        " ON CONFLICT DO NOTHING"
    )


def _guards() -> None:
    # A payslip is voided at most once, and only while no payment row exists:
    # once money has moved against it (even if later reversed) it is immutable.
    _function(
        "payslip_void_guard",
        """
        BEGIN
          IF OLD.voided_at IS NOT NULL THEN
            RAISE EXCEPTION 'payslip is already void' USING ERRCODE = 'check_violation';
          END IF;
          IF EXISTS (SELECT 1 FROM public.salary_payments p WHERE p.payslip_id = OLD.id) THEN
            RAISE EXCEPTION 'payslip with payments cannot be voided'
              USING ERRCODE = 'check_violation';
          END IF;
          RETURN NEW;
        END;
        """,
    )
    op.execute(
        "CREATE TRIGGER payslip_void_guard BEFORE UPDATE ON payslips"
        " FOR EACH ROW EXECUTE FUNCTION payslip_void_guard()"
    )

    # Salary payments: lock the slip, keep paid within [0, net]; a reversal
    # mirrors its original exactly and the original is not itself a reversal.
    _function(
        "salary_payment_guard",
        """
        DECLARE
          slip record;
          paid bigint;
          orig record;
        BEGIN
          SELECT net_minor, voided_at INTO slip FROM public.payslips
            WHERE id = NEW.payslip_id FOR UPDATE;
          IF NOT FOUND THEN
            RAISE EXCEPTION 'payslip not found' USING ERRCODE = 'foreign_key_violation';
          END IF;
          IF slip.voided_at IS NOT NULL THEN
            RAISE EXCEPTION 'payslip is void' USING ERRCODE = 'check_violation';
          END IF;
          IF NEW.reverses_payment_id IS NOT NULL THEN
            SELECT payslip_id, amount_minor, reverses_payment_id INTO orig
              FROM public.salary_payments WHERE id = NEW.reverses_payment_id;
            IF NOT FOUND OR orig.payslip_id <> NEW.payslip_id
               OR orig.reverses_payment_id IS NOT NULL
               OR NEW.amount_minor <> -orig.amount_minor THEN
              RAISE EXCEPTION 'reversal must mirror its original payment'
                USING ERRCODE = 'check_violation';
            END IF;
          END IF;
          SELECT coalesce(sum(amount_minor), 0) INTO paid FROM public.salary_payments
            WHERE payslip_id = NEW.payslip_id;
          IF paid + NEW.amount_minor < 0 OR paid + NEW.amount_minor > slip.net_minor THEN
            RAISE EXCEPTION 'salary payment exceeds the payslip balance'
              USING ERRCODE = 'check_violation';
          END IF;
          RETURN NEW;
        END;
        """,
    )
    op.execute(
        "CREATE TRIGGER salary_payment_guard BEFORE INSERT ON salary_payments"
        " FOR EACH ROW EXECUTE FUNCTION salary_payment_guard()"
    )

    # Expense status only moves forward: pending -> approved/rejected/cancelled,
    # approved -> cancelled. Rejected and cancelled are terminal.
    _function(
        "expense_status_guard",
        """
        BEGIN
          IF NOT ((OLD.status = 'pending' AND NEW.status IN ('approved', 'rejected', 'cancelled'))
               OR (OLD.status = 'approved' AND NEW.status = 'cancelled')) THEN
            RAISE EXCEPTION 'expense cannot move from % to %', OLD.status, NEW.status
              USING ERRCODE = 'check_violation';
          END IF;
          RETURN NEW;
        END;
        """,
    )
    op.execute(
        "CREATE TRIGGER expense_status_guard BEFORE UPDATE ON expenses"
        " FOR EACH ROW EXECUTE FUNCTION expense_status_guard()"
    )


def downgrade() -> None:
    # The flag row and payroll.* role rows stay: unused code ignores them
    # (exams precedent).
    for table in (
        "expenses",
        "expense_categories",
        "salary_payments",
        "payslips",
        "salary_structures",
    ):
        op.drop_table(table)
    for function in ("expense_status_guard", "salary_payment_guard", "payslip_void_guard"):
        op.execute(f"DROP FUNCTION IF EXISTS {function}()")
