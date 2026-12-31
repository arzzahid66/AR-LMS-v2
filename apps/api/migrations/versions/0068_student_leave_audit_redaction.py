"""Student leave audit redaction: reason/note never reach audit_log, old rows scrubbed.

Revision ID: 0068
Revises: 0067
Create Date: 2026-12-31

0023 left the generic audit trigger on student_leave_requests, so the parent's reason
(often medical/private) and the school's rejection note were copied into the append-only,
platform-visible audit_log. Staff leave (0025) already redacts both; this closes the
inconsistency the same way and scrubs the copies already written. Status, dates and the
actor still reach audit_log, so who decided what, and when, stays provable.
"""

from collections.abc import Sequence

from alembic import op

revision: str = "0068"
down_revision: str | None = "0067"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def upgrade() -> None:
    # Reason and note are private (often medical) and audit_log is append-only and
    # platform-visible, so they never enter it; status/dates/actor still do (0025).
    op.execute("DROP TRIGGER audit_log ON student_leave_requests")
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON student_leave_requests"
        " FOR EACH ROW EXECUTE FUNCTION audit_log_row('tenant_id', 'reason,note')"
    )
    # Scrub the copies 0023 already wrote. audit_log is append-only for the app (fss_app
    # has no privileges on it at all) and no trigger blocks UPDATE; the only barrier is
    # FORCE RLS, which binds the owner to one school at a time. Like the 0012 backfill,
    # un-force it inside this transaction (the ALTER locks the table until commit, so no
    # one else sees that state), scrub every school's student-leave rows, then re-force.
    # Only the reason/note keys of the before/after JSON go; the audit_log.reason column
    # is the separate app.reason setting (never a leave reason) and stays untouched, as
    # do other tables' rows.
    op.execute("ALTER TABLE audit_log NO FORCE ROW LEVEL SECURITY")
    op.execute(
        "UPDATE audit_log"
        " SET before = before - 'reason' - 'note', after = after - 'reason' - 'note'"
        " WHERE table_name = 'student_leave_requests'"
        " AND (before ? 'reason' OR before ? 'note' OR after ? 'reason' OR after ? 'note')"
    )
    op.execute("ALTER TABLE audit_log FORCE ROW LEVEL SECURITY")


def downgrade() -> None:
    # The trigger goes back to the generic 0023 form. The scrub is irreversible: the
    # reason/note copies it removed cannot be restored (the requests themselves keep
    # their reason/note; only the audit_log copies are gone).
    op.execute("DROP TRIGGER audit_log ON student_leave_requests")
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON student_leave_requests"
        " FOR EACH ROW EXECUTE FUNCTION audit_log_row('tenant_id')"
    )
