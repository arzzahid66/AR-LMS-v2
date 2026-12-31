"""Audit PII redaction: identity/health/private-note fields never reach audit_log.

Revision ID: 0070
Revises: 0069
Create Date: 2026-12-31

The 0068 security audit listed every audited table whose trigger still copies
sensitive columns into the append-only, platform-visible audit_log; 0069 closed
students.medical_notes. This closes the rest of that class the same way (trigger
redaction + scrub of copies already written): student identity/health fields,
guardian/staff/family/user contact + identity fields, and the private free-text
notes on diary entries, staff attendance and salary structures. Names, statuses,
dates, amounts and the actor still reach audit_log, so who changed what, and when,
stays provable; the records themselves and every screen keep the fields as before.

Deliberately untouched: financial reasons/references (expenses, fee challans,
payslips, payments, salary payments, fee adjustments, shop sales/stock, issued
certificates) — that history is the provability those ledgers exist for, an owner
call; public school/branch/website addresses; academic review/coverage notes
(qb_questions.review_note, syllabus_coverage.note).
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0070"
down_revision: str | None = "0069"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

# table -> (columns to redact from now on, columns the pre-0070 trigger redacted).
# guardians has no address column; students' date of birth column is `dob`.
# form_b_no (identity document number, the student equivalent of a CNIC), religion
# and emergency_name (a third party's name, cf. admission_inquiries.parent_name)
# are the same identity/health class as the listed fields, so they go too.
_REDACT: dict[str, tuple[tuple[str, ...], tuple[str, ...]]] = {
    "students": (
        (
            "medical_notes",
            "emergency_phone",
            "emergency_name",
            "dob",
            "blood_group",
            "form_b_no",
            "religion",
        ),
        ("medical_notes",),  # 0069
    ),
    "guardians": (("cnic", "phone", "email"), ()),
    "staff": (("cnic", "phone", "email", "address"), ()),
    "families": (("address", "primary_phone"), ()),
    "users": (("password_hash", "email", "phone"), ("password_hash",)),  # 0005
    "diary_entries": (("note",), ()),
    "staff_attendance": (("note",), ()),
    "salary_structures": (("note",), ()),
}


def _trigger(table: str, columns: tuple[str, ...]) -> None:
    redact = f", '{','.join(columns)}'" if columns else ""
    op.execute(f"DROP TRIGGER audit_log ON {table}")
    op.execute(
        f"CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON {table}"
        f" FOR EACH ROW EXECUTE FUNCTION audit_log_row('tenant_id'{redact})"
    )


def upgrade() -> None:
    for table, (columns, _before) in _REDACT.items():
        _trigger(table, columns)
    # Scrub the copies already written, exactly as 0068/0069: audit_log is
    # append-only for the app (fss_app has no privileges on it) and no trigger
    # blocks UPDATE; the only barrier is FORCE RLS binding the owner to one
    # school. Un-force it once inside this transaction (the ALTER locks the
    # table until commit, so no one else sees that state), scrub every school's
    # rows for all eight tables, then re-force. Only the listed keys of the
    # before/after JSON go, only on their own table's rows, and only rows still
    # carrying a key are rewritten; the records themselves are untouched.
    op.execute("ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY")
    for table, (columns, _before) in _REDACT.items():
        drop = "".join(f" - '{c}'" for c in columns)
        carries = " OR ".join(f"{side} ? '{c}'" for side in ("before", "after") for c in columns)
        op.execute(
            f"UPDATE audit_log SET before = before{drop}, after = after{drop}"  # noqa: S608
            f" WHERE table_name = '{table}' AND ({carries})"
        )
    op.execute("ALTER TABLE audit_log FORCE ROW LEVEL SECURITY")


def downgrade() -> None:
    # Triggers go back to their pre-0070 forms (students keeps the 0069
    # medical_notes redaction, users the 0005 password_hash one). The scrub is
    # irreversible: the copies it removed cannot be restored (the records keep
    # their fields; only the audit_log copies are gone).
    for table, (_columns, before) in _REDACT.items():
        _trigger(table, before)
