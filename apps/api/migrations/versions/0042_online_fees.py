"""Online fees (Phase 2): parent payment proof, office verification.

Revision ID: 0042
Revises: 0041
Create Date: 2026-12-28

Flag `online_fees` seeded off; the feature lives in the fees module (the
module must also be on), so verification writes the same payments /
payment_allocations ledger as counter collection. No merchant or gateway
account: parents transfer to the school's own JazzCash / Easypaisa / bank
account and upload proof; the office verifies by hand.

- `online_payment_accounts`: one destination account per method per school,
  enabled/disabled per method. Parents see only their own school's enabled
  accounts (RLS). The account number is redacted from audit_log.
- `online_payment_submissions`: a parent's claim against one challan.
  Amount/method/reference are immutable after submit (guard trigger);
  status moves pending -> verified | rejected, verified -> reversed only.
  A reference may be claimed once per school+method while pending or
  verified (partial unique index; a rejected claim frees it for a corrected
  resubmit). Reference/payer/reason are redacted from audit_log.
- `online_payment_proofs`: the proof bytes (image re-encoded / PDF checked
  by the API; no object storage yet, tenant_logo precedent). Insert-only,
  bytes redacted from audit_log.
- `payments.method` grows to cash/bank/jazzcash/easypaisa so a verified
  online payment is a normal ledger payment with its reference; every
  non-cash payment needs a reference.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0042"
down_revision: str | None = "0041"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"  # audit columns need an actor
_METHODS = "'jazzcash', 'easypaisa', 'bank'"


def _fk(table: str, column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=f"{table}_{column}_fkey",
    )


def _id() -> sa.Column[object]:
    return sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False)


def _redact(table: str, columns: str) -> None:
    """Replace the generic audit trigger with one that drops sensitive columns
    (users.password_hash precedent, 0039)."""
    op.execute(f"DROP TRIGGER audit_log ON {table}")
    op.execute(
        f"CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON {table}"
        f" FOR EACH ROW EXECUTE FUNCTION audit_log_row('tenant_id', '{columns}')"
    )


def upgrade() -> None:
    # Verified online payments are ordinary ledger payments.
    op.execute("ALTER TABLE payments DROP CONSTRAINT payments_method")
    op.execute(
        "ALTER TABLE payments ADD CONSTRAINT payments_method"
        " CHECK (method IN ('cash', 'bank', 'jazzcash', 'easypaisa'))"
    )
    op.execute("ALTER TABLE payments DROP CONSTRAINT payments_kind")
    op.execute(
        "ALTER TABLE payments ADD CONSTRAINT payments_kind CHECK ("
        " CASE WHEN reverses_payment_id IS NULL"
        " THEN amount_minor > 0 AND reason IS NULL AND idempotency_key IS NOT NULL"
        "   AND (method = 'cash' OR coalesce(length(btrim(reference)), 0) > 0)"
        " ELSE amount_minor < 0 AND coalesce(length(btrim(reason)), 0) BETWEEN 1 AND 500 END)"
    )

    op.create_table(
        "online_payment_accounts",
        tenant_id_column(),
        _id(),
        sa.Column("method", sa.Text, nullable=False),
        sa.Column("account_title", sa.Text, nullable=False),
        sa.Column("account_number", sa.Text, nullable=False),  # mobile no. / IBAN / account no.
        sa.Column("bank_name", sa.Text, nullable=True),  # bank method only
        sa.Column("instructions", sa.Text, server_default="", nullable=False),
        sa.Column("is_enabled", sa.Boolean, server_default=sa.false(), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.UniqueConstraint("tenant_id", "method", name="online_payment_accounts_method_key"),
        sa.CheckConstraint(f"method IN ({_METHODS})", name="online_payment_accounts_method"),
        sa.CheckConstraint(
            "length(btrim(account_title)) BETWEEN 1 AND 120",
            name="online_payment_accounts_title",
        ),
        sa.CheckConstraint(
            "length(btrim(account_number)) BETWEEN 4 AND 64",
            name="online_payment_accounts_number",
        ),
        sa.CheckConstraint(
            "bank_name IS NULL OR length(btrim(bank_name)) BETWEEN 1 AND 120",
            name="online_payment_accounts_bank",
        ),
        sa.CheckConstraint(
            "length(instructions) <= 1000", name="online_payment_accounts_instructions"
        ),
    )
    tenant_table(
        "online_payment_accounts",
        "SELECT",
        "INSERT",
        "UPDATE (account_title, account_number, bank_name, instructions, is_enabled)",
    )
    _redact("online_payment_accounts", "account_number,instructions")

    op.create_table(
        "online_payment_submissions",
        tenant_id_column(),
        _id(),
        sa.Column("student_id", sa.Uuid, nullable=False),
        sa.Column("challan_id", sa.Uuid, nullable=False),
        sa.Column("branch_id", sa.Uuid, nullable=False),  # student's branch: scope anchor
        sa.Column("submitted_by", sa.Uuid, nullable=False),  # the parent's login
        sa.Column("method", sa.Text, nullable=False),
        sa.Column("amount_minor", sa.BigInteger, nullable=False),  # paisa, immutable
        sa.Column("reference", sa.Text, nullable=False),  # transaction / reference id
        sa.Column("payer_name", sa.Text, nullable=True),
        sa.Column("payer_phone", sa.Text, nullable=True),
        sa.Column("paid_on", sa.Date, nullable=False),  # day the parent says they paid
        sa.Column("status", sa.Text, server_default="pending", nullable=False),
        sa.Column("decision_reason", sa.Text, nullable=True),  # reject / reverse reason
        sa.Column("decided_by", sa.Uuid, nullable=True),
        sa.Column("decided_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("payment_id", sa.Uuid, nullable=True),  # ledger payment once verified
        sa.Column("reversal_payment_id", sa.Uuid, nullable=True),
        sa.Column("idempotency_key", sa.Uuid, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("online_payment_submissions", "student_id", "students"),
        _fk("online_payment_submissions", "challan_id", "fee_challans"),
        _fk("online_payment_submissions", "branch_id", "branches"),
        _fk("online_payment_submissions", "submitted_by", "users"),
        _fk("online_payment_submissions", "decided_by", "users"),
        _fk("online_payment_submissions", "payment_id", "payments"),
        _fk("online_payment_submissions", "reversal_payment_id", "payments"),
        sa.UniqueConstraint(
            "tenant_id", "idempotency_key", name="online_payment_submissions_idempotency_key"
        ),
        sa.CheckConstraint(f"method IN ({_METHODS})", name="online_payment_submissions_method"),
        sa.CheckConstraint("amount_minor > 0", name="online_payment_submissions_amount"),
        sa.CheckConstraint(
            "length(btrim(reference)) BETWEEN 3 AND 64",
            name="online_payment_submissions_reference",
        ),
        sa.CheckConstraint(
            "status IN ('pending', 'verified', 'rejected', 'reversed')",
            name="online_payment_submissions_status",
        ),
        sa.CheckConstraint(
            "CASE status"
            " WHEN 'pending' THEN decided_by IS NULL AND decided_at IS NULL"
            "   AND payment_id IS NULL AND reversal_payment_id IS NULL"
            " WHEN 'verified' THEN decided_by IS NOT NULL AND decided_at IS NOT NULL"
            "   AND payment_id IS NOT NULL AND reversal_payment_id IS NULL"
            " WHEN 'rejected' THEN decided_by IS NOT NULL AND decided_at IS NOT NULL"
            "   AND payment_id IS NULL AND reversal_payment_id IS NULL"
            "   AND coalesce(length(btrim(decision_reason)), 0) BETWEEN 1 AND 500"
            " ELSE payment_id IS NOT NULL AND reversal_payment_id IS NOT NULL"
            "   AND coalesce(length(btrim(decision_reason)), 0) BETWEEN 1 AND 500 END",
            name="online_payment_submissions_decision",
        ),
    )
    # One live claim per transaction reference, per school + method. A
    # rejected (or reversed) claim frees the reference for a corrected
    # resubmit; other schools are never compared (tenant_id leads).
    op.create_index(
        "online_payment_submissions_reference_key",
        "online_payment_submissions",
        ["tenant_id", "method", sa.text("lower(btrim(reference))")],
        unique=True,
        postgresql_where=sa.text("status IN ('pending', 'verified')"),
    )
    op.create_index(
        "online_payment_submissions_queue",
        "online_payment_submissions",
        ["tenant_id", "status", "created_at"],
    )
    op.create_index(
        "online_payment_submissions_student",
        "online_payment_submissions",
        ["tenant_id", "student_id"],
    )
    tenant_table(
        "online_payment_submissions",
        "SELECT",
        "INSERT",
        "UPDATE (status, decision_reason, decided_by, decided_at, payment_id, reversal_payment_id)",
    )
    _redact(
        "online_payment_submissions",
        "reference,payer_name,payer_phone,decision_reason",
    )
    # Money claims are immutable: only the decision columns may move, and
    # only pending -> verified|rejected, verified -> reversed.
    op.execute(
        """
        CREATE FUNCTION online_submission_guard() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog AS $$
        BEGIN
          IF TG_OP = 'INSERT' THEN
            IF NEW.status <> 'pending' THEN
              RAISE EXCEPTION 'online_fees: a submission starts pending'
                USING ERRCODE = 'check_violation';
            END IF;
            RETURN NEW;
          END IF;
          IF to_jsonb(NEW) - '{status,decision_reason,decided_by,decided_at,
                payment_id,reversal_payment_id,updated_at,updated_by}'::text[]
             <> to_jsonb(OLD) - '{status,decision_reason,decided_by,decided_at,
                payment_id,reversal_payment_id,updated_at,updated_by}'::text[]
          THEN
            RAISE EXCEPTION 'online_fees: a submitted claim cannot be edited'
              USING ERRCODE = 'check_violation';
          END IF;
          IF NOT ((OLD.status = 'pending' AND NEW.status IN ('verified', 'rejected'))
               OR (OLD.status = 'verified' AND NEW.status = 'reversed'))
          THEN
            RAISE EXCEPTION 'online_fees: % cannot become %', OLD.status, NEW.status
              USING ERRCODE = 'check_violation';
          END IF;
          RETURN NEW;
        END $$;
        """
    )
    op.execute(
        "CREATE TRIGGER online_submission_guard"
        " BEFORE UPDATE ON online_payment_submissions"
        " FOR EACH ROW EXECUTE FUNCTION online_submission_guard()"
    )

    op.create_table(
        "online_payment_proofs",
        tenant_id_column(),
        _id(),
        sa.Column("submission_id", sa.Uuid, nullable=False),
        sa.Column("content_type", sa.Text, nullable=False),
        sa.Column("byte_size", sa.Integer, nullable=False),
        sa.Column("sha256", sa.Text, nullable=False),
        sa.Column("data", sa.LargeBinary, nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("online_payment_proofs", "submission_id", "online_payment_submissions"),
        sa.UniqueConstraint(
            "tenant_id", "submission_id", name="online_payment_proofs_submission_key"
        ),
        sa.CheckConstraint(
            "content_type IN ('image/png', 'image/jpeg', 'image/webp', 'application/pdf')",
            name="online_payment_proofs_type",
        ),
        sa.CheckConstraint(
            "byte_size > 0 AND byte_size <= 2097152 AND octet_length(data) = byte_size",
            name="online_payment_proofs_size",
        ),
        sa.CheckConstraint("sha256 ~ '^[0-9a-f]{64}$'", name="online_payment_proofs_sha"),
    )
    tenant_table("online_payment_proofs", "SELECT", "INSERT")
    _redact("online_payment_proofs", "data")

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES"
        " ('online_fees', 'off',"
        " 'Parents pay by JazzCash/Easypaisa/bank transfer with proof; office verifies')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row stays: unused code ignores it (0039 precedent). Restoring
    # the payments checks fails if online payments exist: they are ledger
    # history and must not be rewritten to downgrade.
    op.drop_table("online_payment_proofs")
    op.execute("DROP TRIGGER online_submission_guard ON online_payment_submissions")
    op.execute("DROP FUNCTION online_submission_guard()")
    op.drop_table("online_payment_submissions")
    op.drop_table("online_payment_accounts")
    op.execute("ALTER TABLE payments DROP CONSTRAINT payments_kind")
    op.execute(
        "ALTER TABLE payments ADD CONSTRAINT payments_kind CHECK ("
        " CASE WHEN reverses_payment_id IS NULL"
        " THEN amount_minor > 0 AND reason IS NULL AND idempotency_key IS NOT NULL"
        "   AND (method <> 'bank' OR coalesce(length(btrim(reference)), 0) > 0)"
        " ELSE amount_minor < 0 AND coalesce(length(btrim(reason)), 0) BETWEEN 1 AND 500 END)"
    )
    op.execute("ALTER TABLE payments DROP CONSTRAINT payments_method")
    op.execute(
        "ALTER TABLE payments ADD CONSTRAINT payments_method CHECK (method IN ('cash', 'bank'))"
    )
