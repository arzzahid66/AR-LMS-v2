"""Email/phone login identifiers (core auth, RULES R2.1).

Additive only: an immutable login_phone_key(text) function (the SQL twin of
app.core.identity.login_phone_key: one bare Pakistani number, +92 / 0092 /
92 / leading 0, canonical 0 + 9-10 digits, placeholders such as 03000000000
map to '' and match nobody), generated lookup-key columns on the rows login
resolves through - users (every role), staff and guardians (the contact the
school holds when the login row has none, as in forgot-password) - and a
plain (tenant_id, key) index per key.

Generated plain columns, not expression indexes: lower/btrim/login_phone_key
are not LEAKPROOF, so under forced RLS the planner may not use them as index
quals (it would evaluate them on other schools' index entries) and an
expression index degrades to a tenant-prefix scan with the expression as a
filter. A stored generated column is computed on write and compared as a
plain column, so every login branch is a point index lookup. The columns
rewrite the three tables once at migration time; they are small.

The indexes are deliberately NOT unique: families share an inbox/number and
a teacher who is also a parent holds two logins, so shared values exist in
live data and must keep working as contact details. Uniqueness is enforced
at login resolution instead: an email/phone naming more than one account in
the school resolves to nobody (generic failure, log in by username), so it
can never open the wrong account. No new table, so no new RLS: the existing
forced-RLS policies on users/staff/guardians scope every lookup to the
school resolved from the host.

EXECUTE on login_phone_key goes to fss_app (login) and fss_platform:
computing the generated phone_key checks EXECUTE for the writing role, and
school onboarding inserts the first admin as fss_platform (phone NULL - the
key is still computed). The function is a pure text normaliser, reads no
table, search_path pinned, invoker rights.

email_key/phone_key duplicate contact PII, so the audit triggers redact them
alongside email/phone (0070); username_key duplicates the username, which
audit already keeps. Downgrade restores the 0070 trigger lists.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0074"
down_revision: str | None = "0073"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_FUNCTION = r"""
CREATE FUNCTION login_phone_key(value text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE SET search_path = pg_catalog
AS $$
  SELECT CASE
    WHEN v !~ '^\+?[0-9 ().-]+$' THEN ''
    WHEN v LIKE '+%' AND d NOT LIKE '92%' THEN ''
    WHEN k !~ '^0[0-9]{9,10}$' THEN ''
    WHEN substr(k, 5) ~ '^(.)\1+$' THEN ''
    ELSE k
  END
  FROM (
    SELECT v, d,
      CASE
        WHEN d ~ '^0092[0-9]{10}$' THEN '0' || substr(d, 5)
        WHEN d ~ '^92[0-9]{10}$' THEN '0' || substr(d, 3)
        ELSE d
      END AS k
    FROM (
      SELECT btrim(coalesce(value, '')) AS v,
             regexp_replace(coalesce(value, ''), '[^0-9]', '', 'g') AS d
    ) raw
  ) norm
$$
"""

# (table, generated key columns: name -> expression)
_KEY_COLUMNS = (
    (
        "users",
        (
            ("username_key", "lower(username)"),
            ("email_key", "lower(btrim(email))"),
            ("phone_key", "login_phone_key(phone)"),
        ),
    ),
    (
        "staff",
        (
            ("email_key", "lower(btrim(email))"),
            ("phone_key", "login_phone_key(phone)"),
        ),
    ),
    (
        "guardians",
        (
            ("email_key", "lower(btrim(email))"),
            ("phone_key", "login_phone_key(phone)"),
        ),
    ),
)

# (index name, table, key column)
_INDEXES = (
    ("users_login_username", "users", "username_key"),
    ("users_login_email", "users", "email_key"),
    ("staff_login_email", "staff", "email_key"),
    ("guardians_login_email", "guardians", "email_key"),
    ("users_login_phone", "users", "phone_key"),
    ("staff_login_phone", "staff", "phone_key"),
    ("guardians_login_phone", "guardians", "phone_key"),
)

# table -> audit-redacted columns (0070 list, then with the login keys added)
_REDACT_BEFORE = {
    "users": ("password_hash", "email", "phone"),
    "staff": ("cnic", "phone", "email", "address"),
    "guardians": ("cnic", "phone", "email"),
}
_REDACT_AFTER = {
    table: (*columns, "email_key", "phone_key") for table, columns in _REDACT_BEFORE.items()
}


def _audit_trigger(table: str, columns: tuple[str, ...]) -> None:
    op.execute(f"DROP TRIGGER audit_log ON {table}")
    op.execute(
        f"CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON {table}"
        f" FOR EACH ROW EXECUTE FUNCTION audit_log_row('tenant_id',{','.join(columns)!r})"
    )


def upgrade() -> None:
    op.execute(_FUNCTION)
    op.execute("REVOKE ALL ON FUNCTION login_phone_key(text) FROM PUBLIC")
    # fss_platform too: onboarding inserts the first admin and computing the
    # generated phone_key checks EXECUTE for the writing role.
    op.execute("GRANT EXECUTE ON FUNCTION login_phone_key(text) TO fss_app, fss_platform")
    for table, columns in _KEY_COLUMNS:
        for name, expression in columns:
            op.execute(
                f"ALTER TABLE {table} ADD COLUMN {name} text"
                f" GENERATED ALWAYS AS ({expression}) STORED"
            )
    for name, table, column in _INDEXES:
        op.execute(f"CREATE INDEX {name} ON {table} (tenant_id, {column})")
    for table, redact in _REDACT_AFTER.items():
        _audit_trigger(table, redact)


def downgrade() -> None:
    for table, redact in _REDACT_BEFORE.items():
        _audit_trigger(table, redact)
    for name, _table, _column in _INDEXES:
        op.execute(f"DROP INDEX {name}")
    for table, key_columns in _KEY_COLUMNS:
        for name, _expression in key_columns:
            op.execute(f"ALTER TABLE {table} DROP COLUMN {name}")
    op.execute("DROP FUNCTION login_phone_key(text)")
