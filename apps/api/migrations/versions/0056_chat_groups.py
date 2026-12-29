"""Messages groups: office-started individual / class-parents / teachers /
custom conversations with participants, on the existing chat module.

Revision ID: 0056
Revises: 0054
Create Date: 2026-12-29

NOTE (coordination): drafted as 0055 revising 0053 while the
live-classes clone held 0054; live classes merged/pushed first
(Neon 0054), so this migration was renumbered 0056 revising 0054 on
merge. Both are additive and touch disjoint tables.

Design: a group is a `chat_conversations` row with
`conversation_kind='group'`, `counterparty_type='group'`, a title and
optional class/section anchor; its people live in the new
`chat_participants` table (soft-removed rows stay so past messages keep
their sender name and history stays auditable). Messages, read markers,
reports, block state and the push queue are the existing tables, so
moderation / reports / block / seen keep working unchanged. Direct
(parent-child-counterparty) rows keep their old shape, enforced by the
shape check. No new flag: module `chat` + flag `teacher_parent_chat`
still gate everything (parents also need `parent_portal`).
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0056"
down_revision: str | None = "0054"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None


def _fk(table: str, column: str, target: str) -> sa.ForeignKeyConstraint:
    return sa.ForeignKeyConstraint(
        ["tenant_id", column],
        [f"{target}.tenant_id", f"{target}.id"],
        name=f"{table}_{column}_fkey",
    )


def _id() -> sa.Column[object]:
    return sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False)


def upgrade() -> None:
    op.add_column(
        "chat_conversations",
        sa.Column("conversation_kind", sa.Text, server_default="direct", nullable=False),
    )
    op.add_column("chat_conversations", sa.Column("group_kind", sa.Text, nullable=True))
    op.add_column("chat_conversations", sa.Column("title", sa.Text, nullable=True))
    op.add_column("chat_conversations", sa.Column("class_id", sa.Uuid, nullable=True))
    op.add_column("chat_conversations", sa.Column("section_id", sa.Uuid, nullable=True))
    op.create_foreign_key(
        "chat_conversations_class_id_fkey",
        "chat_conversations",
        "classes",
        ["tenant_id", "class_id"],
        ["tenant_id", "id"],
    )
    op.create_foreign_key(
        "chat_conversations_section_id_fkey",
        "chat_conversations",
        "sections",
        ["tenant_id", "section_id"],
        ["tenant_id", "id"],
    )
    # Group rows have no single student/parent (and a school-wide group
    # may have no branch); the shape check below keeps direct rows whole.
    op.alter_column("chat_conversations", "student_id", nullable=True)
    op.alter_column("chat_conversations", "branch_id", nullable=True)
    op.alter_column("chat_conversations", "parent_user_id", nullable=True)

    op.drop_constraint("chat_conversations_counterparty", "chat_conversations")
    op.create_check_constraint(
        "chat_conversations_counterparty",
        "chat_conversations",
        "counterparty_type IN ('teacher', 'office', 'group')",
    )
    op.drop_constraint("chat_conversations_staff", "chat_conversations")
    op.create_check_constraint(
        "chat_conversations_staff",
        "chat_conversations",
        "(counterparty_type = 'teacher') = (staff_id IS NOT NULL)",
    )
    op.create_check_constraint(
        "chat_conversations_kind",
        "chat_conversations",
        "conversation_kind IN ('direct', 'group')",
    )
    op.create_check_constraint(
        "chat_conversations_shape",
        "chat_conversations",
        "CASE conversation_kind"
        " WHEN 'direct' THEN counterparty_type IN ('teacher', 'office')"
        "   AND student_id IS NOT NULL AND branch_id IS NOT NULL"
        "   AND parent_user_id IS NOT NULL AND group_kind IS NULL"
        "   AND title IS NULL AND class_id IS NULL AND section_id IS NULL"
        " ELSE counterparty_type = 'group' AND student_id IS NULL"
        "   AND parent_user_id IS NULL AND staff_id IS NULL"
        "   AND group_kind IN ('individual', 'class_parents', 'teachers', 'custom')"
        "   AND coalesce(length(btrim(title)), 0) BETWEEN 1 AND 120"
        "   AND (section_id IS NULL OR class_id IS NOT NULL)"
        " END",
    )
    # One persistent class-parents / teachers group per class (or section):
    # re-opening it syncs participants instead of spawning duplicates.
    op.create_index(
        "chat_conversations_group_key",
        "chat_conversations",
        [
            "tenant_id",
            "group_kind",
            "class_id",
            sa.text("coalesce(section_id, '00000000-0000-0000-0000-000000000000'::uuid)"),
        ],
        unique=True,
        postgresql_where=sa.text(
            "conversation_kind = 'group'"
            " AND group_kind IN ('class_parents', 'teachers')"
            " AND class_id IS NOT NULL"
        ),
    )
    op.create_index(
        "chat_conversations_group_kind",
        "chat_conversations",
        ["tenant_id", "conversation_kind", "last_message_at"],
    )
    op.execute("GRANT UPDATE (title) ON chat_conversations TO fss_app")

    op.create_table(
        "chat_participants",
        tenant_id_column(),
        _id(),
        sa.Column("conversation_id", sa.Uuid, nullable=False),
        sa.Column("user_id", sa.Uuid, nullable=False),
        # How this person speaks in the group.
        sa.Column("participant_kind", sa.Text, nullable=False),  # parent|teacher|office
        # Name snapshot at join time: past messages keep a sender name
        # even after removal or a later rename. Redacted from audit_log.
        sa.Column("display_name", sa.Text, nullable=False),
        sa.Column("is_active", sa.Boolean, server_default=sa.true(), nullable=False),
        sa.Column("removed_at", sa.DateTime(timezone=True), nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        _fk("chat_participants", "conversation_id", "chat_conversations"),
        _fk("chat_participants", "user_id", "users"),
        sa.UniqueConstraint(
            "tenant_id", "conversation_id", "user_id", name="chat_participants_user_key"
        ),
        sa.CheckConstraint(
            "participant_kind IN ('parent', 'teacher', 'office')",
            name="chat_participants_kind",
        ),
        sa.CheckConstraint(
            "length(btrim(display_name)) BETWEEN 1 AND 200",
            name="chat_participants_name",
        ),
        sa.CheckConstraint("is_active = (removed_at IS NULL)", name="chat_participants_active"),
    )
    op.create_index(
        "chat_participants_user",
        "chat_participants",
        ["tenant_id", "user_id", "is_active"],
    )
    op.create_index(
        "chat_participants_conversation",
        "chat_participants",
        ["tenant_id", "conversation_id", "is_active"],
    )
    tenant_table(
        "chat_participants",
        "SELECT",
        "INSERT",
        "UPDATE (participant_kind, display_name, is_active, removed_at)",
    )
    # Names out of the append-only audit log (0043 precedent).
    op.execute("DROP TRIGGER audit_log ON chat_participants")
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON chat_participants"
        " FOR EACH ROW EXECUTE FUNCTION audit_log_row('tenant_id', 'display_name')"
    )


def downgrade() -> None:
    op.drop_table("chat_participants")
    # Group rows cannot survive the old NOT NULL shape; they are removed
    # with their messages/reads/reports/notifications. FORCE RLS binds
    # the owner too, so delete per school with its context set.
    # (Downgrade is a local-dev path; production rolls forward.)
    bind = op.get_bind()
    for (tid,) in bind.execute(sa.text("SELECT id FROM tenants")):
        bind.execute(
            sa.text(
                "SELECT set_config('app.tenant_id', :t, true),"
                " set_config('app.user_id', '00000000-0000-0000-0000-000000000000', true)"
            ),
            {"t": str(tid)},
        )
        bind.execute(
            sa.text(
                "DELETE FROM chat_notifications WHERE conversation_id IN"
                " (SELECT id FROM chat_conversations WHERE conversation_kind = 'group')"
            )
        )
        bind.execute(
            sa.text(
                "DELETE FROM chat_reports WHERE conversation_id IN"
                " (SELECT id FROM chat_conversations WHERE conversation_kind = 'group')"
            )
        )
        bind.execute(
            sa.text(
                "DELETE FROM chat_reads WHERE conversation_id IN"
                " (SELECT id FROM chat_conversations WHERE conversation_kind = 'group')"
            )
        )
        bind.execute(
            sa.text(
                "DELETE FROM chat_messages WHERE conversation_id IN"
                " (SELECT id FROM chat_conversations WHERE conversation_kind = 'group')"
            )
        )
        bind.execute(sa.text("DELETE FROM chat_conversations WHERE conversation_kind = 'group'"))
    op.execute("REVOKE UPDATE (title) ON chat_conversations FROM fss_app")
    op.drop_index("chat_conversations_group_kind", table_name="chat_conversations")
    op.drop_index("chat_conversations_group_key", table_name="chat_conversations")
    op.drop_constraint("chat_conversations_shape", "chat_conversations")
    op.drop_constraint("chat_conversations_kind", "chat_conversations")
    op.drop_constraint("chat_conversations_staff", "chat_conversations")
    op.create_check_constraint(
        "chat_conversations_staff",
        "chat_conversations",
        "(counterparty_type = 'teacher') = (staff_id IS NOT NULL)",
    )
    op.drop_constraint("chat_conversations_counterparty", "chat_conversations")
    op.create_check_constraint(
        "chat_conversations_counterparty",
        "chat_conversations",
        "counterparty_type IN ('teacher', 'office')",
    )
    op.drop_constraint("chat_conversations_section_id_fkey", "chat_conversations")
    op.drop_constraint("chat_conversations_class_id_fkey", "chat_conversations")
    op.alter_column("chat_conversations", "parent_user_id", nullable=False)
    op.alter_column("chat_conversations", "branch_id", nullable=False)
    op.alter_column("chat_conversations", "student_id", nullable=False)
    op.drop_column("chat_conversations", "section_id")
    op.drop_column("chat_conversations", "class_id")
    op.drop_column("chat_conversations", "title")
    op.drop_column("chat_conversations", "group_kind")
    op.drop_column("chat_conversations", "conversation_kind")
