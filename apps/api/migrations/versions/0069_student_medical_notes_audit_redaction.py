"""Student medical_notes audit redaction: never reaches audit_log, old rows scrubbed.

Revision ID: 0069
Revises: 0068
Create Date: 2026-12-31

0008 left the generic audit trigger on students, so medical_notes (private health
information, shown only to branch managers in the API) was copied into the append-only,
platform-visible audit_log on every insert/update. Same fix as student leave reason/note
(0068) and staff leave (0025): redact the column at the trigger and scrub the copies
already written. The student record itself keeps medical_notes; name, status, dates and
the actor still reach audit_log, so who changed what, and when, stays provable.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0069"
down_revision: str | None = "0068"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # medical_notes is private health information and audit_log is append-only and
    # platform-visible, so it never enters it; the rest of the row still does (0068).
    op.execute("DROP TRIGGER audit_log ON students")
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON students"
        " FOR EACH ROW EXECUTE FUNCTION audit_log_row('tenant_id', 'medical_notes')"
    )
    # Scrub the copies 0008 already wrote, exactly as 0068 did for student leave:
    # audit_log is append-only for the app (fss_app has no privileges on it) and no
    # trigger blocks UPDATE; the only barrier is FORCE RLS, which binds the owner to
    # one school at a time. Un-force it inside this transaction (the ALTER locks the
    # table until commit, so no one else sees that state), scrub every school's
    # students rows, then re-force. Only the medical_notes key of the before/after
    # JSON goes; other tables' rows and the students records themselves are untouched.
    op.execute("ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY")
    op.execute(
        "UPDATE audit_log"
        " SET before = before - 'medical_notes', after = after - 'medical_notes'"
        " WHERE table_name = 'students'"
        " AND (before ? 'medical_notes' OR after ? 'medical_notes')"
    )
    op.execute("ALTER TABLE audit_log FORCE ROW LEVEL SECURITY")


def downgrade() -> None:
    # The trigger goes back to the generic 0008 form. The scrub is irreversible: the
    # medical_notes copies it removed cannot be restored (the students records keep
    # their medical_notes; only the audit_log copies are gone).
    op.execute("DROP TRIGGER audit_log ON students")
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON students"
        " FOR EACH ROW EXECUTE FUNCTION audit_log_row('tenant_id')"
    )
