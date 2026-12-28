"""School website + online admissions v1 (Phase 3).

Revision ID: 0051
Revises: 0050
Create Date: 2026-12-28

Module `website` plus feature flag `school_website`, off for every
school (pilot-first: module on + flag pilot for one school). The public
page lives on the school's own host/slug and shows the school's name,
logo and colours from the existing branding tables (RULES R5.5: the
same settings feed the website we host for them) — no platform
branding is hard-coded. New permissions website.view / website.manage;
existing schools' system roles are backfilled for principal only
(admin holds everything by construction; teacher/accountant get none
because the inbox holds parent phone numbers), new schools get them
from seed_system_roles. Both need a school-wide (all-branches) grant:
the public page and its inbox belong to the whole school.

`school_website_settings` is one row per school (no row = defaults:
no headline/about/contact, admissions closed): office-edited headline,
about, admissions open switch + optional open/close dates, and public
contact phone/email/address. `admission_inquiries` is the no-account
public form's inbox: parent name/phone, the class sought (free text —
parents write "Grade 5"), message, the privacy-consent time, and the
office workflow status new/contacted/converted/rejected with a note.
Converting is a status + note only in v1; no student row is created
(the office admits through Students as today). Inquiries are never
deleted by the app (no DELETE grant). Parent name, phone, message and
office note are redacted from audit_log; the settings contact phone /
email are redacted too, even though the office publishes them.
"""

from collections.abc import Sequence

import sqlalchemy as sa
from alembic import op

from migrations.helpers import audit_columns, tenant_id_column, tenant_table

revision: str = "0051"
down_revision: str | None = "0050"
branch_labels: str | Sequence[str] | None = None
depends_on: str | Sequence[str] | None = None

_ACTOR = "00000000-0000-0000-0000-000000000000"

_SETTINGS_COLS = (
    "headline, about, admissions_open, admissions_opens_on, admissions_closes_on,"
    " contact_phone, contact_email, contact_address"
)


def upgrade() -> None:
    # One row per school; no row = defaults with admissions closed.
    op.create_table(
        "school_website_settings",
        tenant_id_column(),
        sa.Column("headline", sa.Text, nullable=True),
        sa.Column("about", sa.Text, nullable=True),
        sa.Column("admissions_open", sa.Boolean, server_default=sa.false(), nullable=False),
        sa.Column("admissions_opens_on", sa.Date, nullable=True),
        sa.Column("admissions_closes_on", sa.Date, nullable=True),
        sa.Column("contact_phone", sa.Text, nullable=True),
        sa.Column("contact_email", sa.Text, nullable=True),
        sa.Column("contact_address", sa.Text, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.CheckConstraint(
            "admissions_opens_on IS NULL OR admissions_closes_on IS NULL"
            " OR admissions_opens_on <= admissions_closes_on",
            name="school_website_dates",
        ),
        sa.CheckConstraint(
            "headline IS NULL OR length(headline) <= 160", name="school_website_headline"
        ),
        sa.CheckConstraint("about IS NULL OR length(about) <= 4000", name="school_website_about"),
    )
    tenant_table("school_website_settings", "SELECT", "INSERT", f"UPDATE ({_SETTINGS_COLS})")
    # Published contact details still stay out of the audit history.
    op.execute("DROP TRIGGER audit_log ON school_website_settings")
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE"
        " ON school_website_settings FOR EACH ROW EXECUTE FUNCTION audit_log_row("
        "'tenant_id', 'contact_phone,contact_email')"
    )

    op.create_table(
        "admission_inquiries",
        tenant_id_column(),
        sa.Column("id", sa.Uuid, server_default=sa.text("uuidv7()"), nullable=False),
        sa.Column("parent_name", sa.Text, nullable=False),
        sa.Column("phone", sa.Text, nullable=False),  # normalised: + and digits
        sa.Column("child_class", sa.Text, nullable=False),  # free text, e.g. Grade 5
        sa.Column("message", sa.Text, nullable=True),
        sa.Column("consent_at", sa.DateTime(timezone=True), nullable=False),
        sa.Column("status", sa.Text, server_default="new", nullable=False),
        sa.Column("office_note", sa.Text, nullable=True),
        *audit_columns(),
        sa.PrimaryKeyConstraint("tenant_id", "id"),
        sa.ForeignKeyConstraint(["tenant_id"], ["tenants.id"]),
        sa.CheckConstraint(
            "status IN ('new', 'contacted', 'converted', 'rejected')",
            name="admission_inquiry_status",
        ),
        sa.CheckConstraint("phone ~ '^\\+?[0-9]{7,15}$'", name="admission_inquiry_phone"),
        sa.CheckConstraint(
            "length(parent_name) BETWEEN 1 AND 120 AND length(child_class) BETWEEN 1 AND 80",
            name="admission_inquiry_names",
        ),
        sa.CheckConstraint(
            "message IS NULL OR length(message) <= 2000", name="admission_inquiry_message"
        ),
        sa.CheckConstraint(
            "office_note IS NULL OR length(office_note) <= 2000",
            name="admission_inquiry_note",
        ),
    )
    op.create_index(
        "admission_inquiries_status", "admission_inquiries", ["tenant_id", "status", "created_at"]
    )
    # Office workflow only: status + note change, the parent's words never do,
    # and nothing is deleted (a rejected inquiry is history, not trash).
    tenant_table("admission_inquiries", "SELECT", "INSERT", "UPDATE (status, office_note)")
    # A parent's name/phone/message and the office note never reach audit_log.
    op.execute("DROP TRIGGER audit_log ON admission_inquiries")
    op.execute(
        "CREATE TRIGGER audit_log AFTER INSERT OR UPDATE OR DELETE ON admission_inquiries"
        " FOR EACH ROW EXECUTE FUNCTION audit_log_row("
        "'tenant_id', 'parent_name,phone,message,office_note')"
    )

    # Existing schools, system roles only (0050 precedent): principal only.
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
                " CROSS JOIN (VALUES ('website.view'), ('website.manage')) AS k(key)"
                " WHERE r.is_system AND r.key = 'principal'"
                " ON CONFLICT DO NOTHING"
            )
        )

    op.execute(sa.text(f"SELECT set_config('app.user_id', '{_ACTOR}', true)"))
    op.execute(
        "INSERT INTO feature_flags (key, stage, description) VALUES"
        " ('school_website', 'off',"
        " 'School website + online admissions: public page on the school''s own"
        " host with its branding, office-edited headline/about/contact, admissions"
        " window and a no-account inquiry form feeding an office inbox')"
        " ON CONFLICT DO NOTHING"
    )


def downgrade() -> None:
    # Flag row and website.* role rows stay (0044/0050 precedent).
    op.drop_table("admission_inquiries")
    op.drop_table("school_website_settings")
