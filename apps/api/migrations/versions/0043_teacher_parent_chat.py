"""Teacher-parent chat (Phase 2): in-app messages about one child.

Revision ID: 0043
Revises: 0042
Create Date: 2026-12-28

Module `chat` plus feature flag `teacher_parent_chat`, off for every
school: both must be on (diary/syllabus pattern), and parents also need
`parent_portal`. New permissions chat.view / chat.manage / chat.moderate;
existing schools' system roles are backfilled (admin/principal all three,
teacher chat.view only), new schools get them from seed_system_roles.
The accountant gets none: office conversations belong to chat.manage
holders (admin/principal by default).

A conversation is anchored to one student, one parent login, one
branch and one counterparty: a teacher (staff row) or the office
(staff_id NULL). One conversation per parent + student + branch +
counterparty (partial unique indexes include branch_id, security S1:
after a branch transfer the old thread is read-only history and a new
thread opens at the new branch). One open report per reporter +
conversation (+ message) is enforced by a partial unique index
(security S5). Messages are text only in v1 (no attachments: no upload
surface, no storage question) and immutable: the app gets SELECT +
INSERT only and a guard trigger refuses UPDATE for everyone (DELETE is
owner-only cleanup: the app has no DELETE grant).
Message bodies, report reasons and block reasons are redacted from
audit_log (online-fees precedent). No DELETE grant on any chat table.

`chat_reads` is one last-read marker per login per conversation (the
office side is shared: any chat.manage holder's marker counts for the
parent's read receipt, each holder keeps their own unread count).
`chat_notifications` is the push queue (attendance_alerts pattern):
one row per message + recipient login, generic payload only, due_at
delayed past quiet hours by the API. Reads and the queue are stamped
but not copied to audit_log (queue precedent: the worker rewrites them).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0043"
down_revision: str | None = "0042"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"  # audit columns need an actor


def _fk(table: str, column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=f"{table}_{column}_fkey",
    )


def _id() -> sa.Column[object]:
    return sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False)


def _redact(table: str, columns: str) -> None:
    """Replace the generic audit trigger with one that drops sensitive
    columns (online-fees precedent, 0042)."""
    op.execute(f"DROP TRIGGER audit_log ON {table}")
    op.execute(
        f"CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON {table}"
        f" FOR EACH ROW EXECUTE FUNCTION audit_log_row('tenant_id', '{columns}')"
    )


def upgrade() -> None:
    # One row per school; no row = the defaults below (Mon-Sat 08:00-16:00
    # school time). Timezone itself lives on tenants.timezone.
    op.create_table(
        "chat_settings",
        tenant_id_column(),
        sa.Column("quiet_enabled", sa.Boolean, server_default=sa.true(), nullable=False),
        # ISO weekdays, comma list: 1 = Monday .. 7 = Sunday
        sa.Column("office_days", sa.Text, server_default="1,2,3,4,5,6", nullable=False),
        sa.Column("office_start", sa.Time, server_default="08:00", nullable=False),
        sa.Column("office_end", sa.Time, server_default="16:00", nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.CheckConstraint("office_days ~ '^[1-7](,[1-7])*$'", name="chat_settings_days"),
        sa.CheckConstraint("office_start < office_end", name="chat_settings_hours"),
    )
    tenant_table("chat_settings", "SELECT", "INSERT", "UPDATE")

    op.create_table(
        "chat_conversations",
        tenant_id_column(),
        _id(),
        sa.Column("student_id", sa.Uuid, nullable=False),
        # the student's branch for this thread: scope anchor for the
        # office/moderation views and part of the one-thread key, so a
        # transferred child gets a new thread at the new branch (S1)
        sa.Column("branch_id", sa.Uuid, nullable=False),
        sa.Column("parent_user_id", sa.Uuid, nullable=False),  # the guardian login
        sa.Column("counterparty_type", sa.Text, nullable=False),  # teacher | office
        sa.Column("staff_id", sa.Uuid, nullable=True),  # teacher only
        sa.Column("is_blocked", sa.Boolean, server_default=sa.false(), nullable=False),
        sa.Column("blocked_by", sa.Uuid, nullable=True),
        sa.Column("blocked_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("blocked_reason", sa.Text, nullable=True),
        sa.Column("last_message_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("chat_conversations", "student_id", "students"),
        _fk("chat_conversations", "branch_id", "branches"),
        _fk("chat_conversations", "parent_user_id", "users"),
        _fk("chat_conversations", "staff_id", "staff"),
        _fk("chat_conversations", "blocked_by", "users"),
        sa.CheckConstraint(
            "counterparty_type IN ('teacher', 'office')",
            name="chat_conversations_counterparty",
        ),
        sa.CheckConstraint(
            "(counterparty_type = 'teacher') = (staff_id IS NOT NULL)",
            name="chat_conversations_staff",
        ),
        sa.CheckConstraint(
            "CASE WHEN is_blocked"
            " THEN blocked_by IS NOT NULL AND blocked_at IS NOT NULL"
            "   AND coalesce(length(btrim(blocked_reason)), 0) BETWEEN 1 AND 500"
            " ELSE blocked_by IS NULL AND blocked_at IS NULL"
            "   AND blocked_reason IS NULL END",
            name="chat_conversations_block",
        ),
    )
    # One thread per parent + child + branch + teacher, and one per
    # parent + child + branch + office (branch in the key, security S1).
    # Another guardian of the same child has their own thread.
    op.create_index(
        "chat_conversations_teacher_key",
        "chat_conversations",
        ["tenant_id", "student_id", "branch_id", "parent_user_id", "staff_id"],
        unique=True,
        postgresql_where=sa.text("counterparty_type = 'teacher'"),
    )
    op.create_index(
        "chat_conversations_office_key",
        "chat_conversations",
        ["tenant_id", "student_id", "branch_id", "parent_user_id"],
        unique=True,
        postgresql_where=sa.text("counterparty_type = 'office'"),
    )
    op.create_index(
        "chat_conversations_parent",
        "chat_conversations",
        ["tenant_id", "parent_user_id", "last_message_at"],
    )
    op.create_index(
        "chat_conversations_staff",
        "chat_conversations",
        ["tenant_id", "staff_id", "last_message_at"],
    )
    op.create_index(
        "chat_conversations_branch",
        "chat_conversations",
        ["tenant_id", "branch_id", "last_message_at"],
    )
    tenant_table(
        "chat_conversations",
        "SELECT",
        "INSERT",
        "UPDATE (is_blocked, blocked_by, blocked_at, blocked_reason, last_message_at)",
    )
    _redact("chat_conversations", "blocked_reason")

    op.create_table(
        "chat_messages",
        tenant_id_column(),
        _id(),
        sa.Column("conversation_id", sa.Uuid, nullable=False),
        # per-conversation order, assigned under the conversation row lock
        sa.Column("seq", sa.Integer, nullable=False),
        sa.Column("sender_user_id", sa.Uuid, nullable=False),
        sa.Column("sender_kind", sa.Text, nullable=False),  # parent | teacher | office
        sa.Column("body", sa.Text, nullable=False),  # text only in v1
        # sent outside office hours: accepted, push delayed, UI shows why
        sa.Column("quiet", sa.Boolean, server_default=sa.false(), nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("chat_messages", "conversation_id", "chat_conversations"),
        _fk("chat_messages", "sender_user_id", "users"),
        sa.UniqueConstraint("tenant_id", "conversation_id", "seq", name="chat_messages_seq_key"),
        sa.CheckConstraint("seq > 0", name="chat_messages_seq"),
        sa.CheckConstraint(
            "sender_kind IN ('parent', 'teacher', 'office')", name="chat_messages_sender"
        ),
        sa.CheckConstraint("length(btrim(body)) BETWEEN 1 AND 2000", name="chat_messages_body"),
    )
    tenant_table("chat_messages", "SELECT", "INSERT")  # immutable: no edit/delete
    _redact("chat_messages", "body")
    op.execute(
        """
        CREATE FUNCTION chat_message_guard() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog AS $$
        BEGIN
          RAISE EXCEPTION 'chat: messages cannot be edited'
            USING ERRCODE = 'check_violation';
        END $$;
        """
    )
    op.execute(
        "CREATE TRIGGER chat_message_guard BEFORE UPDATE ON chat_messages"
        " FOR EACH ROW EXECUTE FUNCTION chat_message_guard()"
    )

    op.create_table(
        "chat_reads",
        tenant_id_column(),
        _id(),
        sa.Column("conversation_id", sa.Uuid, nullable=False),
        sa.Column("user_id", sa.Uuid, nullable=False),
        sa.Column("last_read_seq", sa.Integer, server_default="0", nullable=False),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("chat_reads", "conversation_id", "chat_conversations"),
        _fk("chat_reads", "user_id", "users"),
        sa.UniqueConstraint("tenant_id", "conversation_id", "user_id", name="chat_reads_user_key"),
        sa.CheckConstraint("last_read_seq >= 0", name="chat_reads_seq"),
    )
    tenant_table("chat_reads", "SELECT", "INSERT", "UPDATE (last_read_seq)", log=False)

    op.create_table(
        "chat_reports",
        tenant_id_column(),
        _id(),
        sa.Column("conversation_id", sa.Uuid, nullable=False),
        sa.Column("message_id", sa.Uuid, nullable=True),  # NULL = whole thread
        sa.Column("reported_by", sa.Uuid, nullable=False),
        sa.Column("reason", sa.Text, nullable=False),
        sa.Column("status", sa.Text, server_default="open", nullable=False),
        sa.Column("resolved_by", sa.Uuid, nullable=True),
        sa.Column("resolved_at", sa.DateTime(timezone=True), nullable=True),
        sa.Column("resolution_note", sa.Text, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("chat_reports", "conversation_id", "chat_conversations"),
        _fk("chat_reports", "message_id", "chat_messages"),
        _fk("chat_reports", "reported_by", "users"),
        _fk("chat_reports", "resolved_by", "users"),
        sa.CheckConstraint("status IN ('open', 'resolved')", name="chat_reports_status"),
        sa.CheckConstraint("length(btrim(reason)) BETWEEN 1 AND 1000", name="chat_reports_reason"),
        sa.CheckConstraint(
            "CASE status WHEN 'open'"
            " THEN resolved_by IS NULL AND resolved_at IS NULL"
            "   AND resolution_note IS NULL"
            " ELSE resolved_by IS NOT NULL AND resolved_at IS NOT NULL"
            "   AND coalesce(length(btrim(resolution_note)), 0) <= 1000 END",
            name="chat_reports_resolution",
        ),
    )
    op.create_index("chat_reports_queue", "chat_reports", ["tenant_id", "status", "created_at"])
    # One open report per reporter + conversation (+ message): repeats
    # dedupe instead of flooding the moderation queue (security S5).
    # coalesce so whole-thread reports (message_id NULL) dedupe too.
    op.create_index(
        "chat_reports_open_key",
        "chat_reports",
        [
            "tenant_id",
            "conversation_id",
            "reported_by",
            sa.text("coalesce(message_id, '00000000-0000-0000-0000-000000000000'::uuid)"),
        ],
        unique=True,
        postgresql_where=sa.text("status = 'open'"),
    )
    tenant_table(
        "chat_reports",
        "SELECT",
        "INSERT",
        "UPDATE (status, resolved_by, resolved_at, resolution_note)",
    )
    _redact("chat_reports", "reason,resolution_note")
    op.execute(
        """
        CREATE FUNCTION chat_report_guard() RETURNS trigger
        LANGUAGE plpgsql SET search_path = pg_catalog AS $$
        BEGIN
          IF to_jsonb(NEW) - '{status,resolved_by,resolved_at,resolution_note,
                updated_at,updated_by}'::text[]
             <> to_jsonb(OLD) - '{status,resolved_by,resolved_at,resolution_note,
                updated_at,updated_by}'::text[]
          THEN
            RAISE EXCEPTION 'chat: a filed report cannot be edited'
              USING ERRCODE = 'check_violation';
          END IF;
          IF NOT (OLD.status = 'open' AND NEW.status = 'resolved') THEN
            RAISE EXCEPTION 'chat: % cannot become %', OLD.status, NEW.status
              USING ERRCODE = 'check_violation';
          END IF;
          RETURN NEW;
        END $$;
        """
    )
    op.execute(
        "CREATE TRIGGER chat_report_guard BEFORE UPDATE ON chat_reports"
        " FOR EACH ROW EXECUTE FUNCTION chat_report_guard()"
    )

    op.create_table(
        "chat_notifications",  # the push queue: one row per message + recipient
        tenant_id_column(),
        _id(),
        sa.Column("conversation_id", sa.Uuid, nullable=False),
        sa.Column("message_id", sa.Uuid, nullable=False),
        sa.Column("recipient_user_id", sa.Uuid, nullable=False),
        # which inbox the push opens: parent | teacher | office
        sa.Column("recipient_kind", sa.Text, nullable=False),
        sa.Column("state", sa.Text, server_default="pending", nullable=False),
        sa.Column("due_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("attempts", sa.Integer, server_default="0", nullable=False),
        sa.Column("claim", sa.Uuid, nullable=True),
        sa.Column("claimed_until", sa.DateTime(timezone=True), nullable=True),
        sa.Column("sent_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("chat_notifications", "conversation_id", "chat_conversations"),
        _fk("chat_notifications", "message_id", "chat_messages"),
        _fk("chat_notifications", "recipient_user_id", "users"),
        sa.UniqueConstraint(
            "tenant_id",
            "message_id",
            "recipient_user_id",
            name="chat_notifications_message_key",
        ),
        sa.CheckConstraint(
            "recipient_kind IN ('parent', 'teacher', 'office')",
            name="chat_notifications_kind",
        ),
        sa.CheckConstraint(
            "state IN ('pending', 'sent', 'failed', 'no_phone', 'skipped', 'expired')",
            name="chat_notifications_state",
        ),
    )
    op.create_index(
        "chat_notifications_due",
        "chat_notifications",
        ["tenant_id", "state", "due_at"],
        postgresql_where=sa.text("state = 'pending'"),
    )
    tenant_table(
        "chat_notifications",
        "SELECT",
        "INSERT",
        "UPDATE (state, due_at, attempts, claim, claimed_until, sent_at)",
        log=False,
    )

    # chat.moderate is a new permission action (idcards.scan precedent).
    op.drop_constraint("role_permissions_format", "role_permissions")
    op.create_check_constraint(
        "role_permissions_format",
        "role_permissions",
        "permission_key ~ '^[a-z]+\\."
        "(view|manage|reverse|waive|approve|write|marks|scan|moderate)$'",
    )

    # Existing schools, system roles only. FORCE RLS binds the owner, so set
    # each school's context (0041 precedent).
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
                " CROSS JOIN (VALUES ('chat.view'), ('chat.manage'),"
                "   ('chat.moderate')) AS k(key)"
                " WHERE r.is_system AND (r.key IN ('admin', 'principal')"
                "   OR (r.key = 'teacher' AND k.key = 'chat.view'))"
                " ON CONFLICT DO NOTHING"
            )
        )

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES"
        " ('teacher_parent_chat', 'off',"
        " 'In-app teacher-parent chat about a child, with office moderation')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # The flag row and chat.* role rows stay: unused code ignores them
    # (0041 precedent).
    op.drop_table("chat_notifications")
    op.drop_table("chat_reports")
    op.drop_table("chat_reads")
    op.drop_table("chat_messages")
    op.execute("DROP FUNCTION chat_message_guard()")
    op.execute("DROP FUNCTION chat_report_guard()")
    op.drop_table("chat_conversations")
    op.drop_table("chat_settings")
    # The wider role_permissions_format stays: chat.* rows stay too, and
    # the old constraint would reject them (0039 precedent).
