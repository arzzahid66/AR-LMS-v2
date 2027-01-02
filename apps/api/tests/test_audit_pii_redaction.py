"""0070: identity/health/private-note fields never reach audit_log.

Mirrors student leave (0068) and medical_notes (0069): audit_log is append-only
and platform-visible, so CNICs, contact details, a student's dob/blood group/
Form-B/religion/emergency contact and private free-text notes are dropped at the
audit trigger on every table that holds them. Names, statuses, dates, amounts
and the actor still reach it, and the records themselves keep every field.
Dummy values only.
"""

import json
from uuid import uuid4

import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import TEST_USER_ID, School, set_context

pytestmark = pytest.mark.anyio

# table -> (redacted keys, dummy secret text that must not appear, kept fields)
_CASES: dict[str, tuple[tuple[str, ...], str, dict[str, object]]] = {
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
        "dummy-secret",
        {"first_name": "Ali", "status": "active", "admission_no": "ADM-DUMMY-1"},
    ),
    "guardians": (
        ("cnic", "phone", "email", "email_key", "phone_key"),
        "dummy-secret",
        {"first_name": "Aslam", "relation": "father"},
    ),
    "staff": (
        ("cnic", "phone", "email", "address", "email_key", "phone_key"),
        "dummy-secret",
        {"name": "Nadia", "status": "active", "employee_no": "EMP-DUMMY-1"},
    ),
    "families": (("address", "primary_phone"), "dummy-secret", {"family_no": "FAM-DUMMY-1"}),
    "users": (
        ("password_hash", "email", "phone", "email_key", "phone_key"),
        "dummy-secret",
        {"username": "dummy-user", "status": "active"},
    ),
    "diary_entries": (("note",), "dummy-secret", {"homework": "Read page 4"}),
    "staff_attendance": (("note",), "dummy-secret", {"status": "P", "date": "2026-12-31"}),
    "salary_structures": (
        ("note",),
        "dummy-secret",
        {"effective_month": "2026-12", "basic_minor": 100000},
    ),
}


async def test_pii_never_reaches_the_audit_log(
    owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    branch = a.branch_ids[0]
    ids = {name: uuid4() for name in (*_CASES, "class", "section", "subject")}
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO users (id, username, email, phone, password_hash) VALUES"
                " (:id, 'dummy-user', 'dummy-secret@example.com', '0300-dummy-secret',"
                " '$argon2id$dummy-secret')"
            ),
            {"id": ids["users"]},
        )
        await conn.execute(
            text(
                "INSERT INTO families (id, family_no, primary_phone, address) VALUES"
                " (:id, 'FAM-DUMMY-1', '0300-dummy-secret', 'dummy-secret street')"
            ),
            {"id": ids["families"]},
        )
        await conn.execute(
            text(
                "INSERT INTO guardians (id, family_id, first_name, relation, phone, cnic, email)"
                " VALUES (:id, :fam, 'Aslam', 'father', '0300-dummy-secret',"
                " '00000-dummy-secret-0', 'dummy-secret@example.com')"
            ),
            {"id": ids["guardians"], "fam": ids["families"]},
        )
        await conn.execute(
            text(
                "INSERT INTO students (id, branch_id, admission_no, family_id, first_name, dob,"
                " form_b_no, blood_group, religion, medical_notes, emergency_name,"
                " emergency_phone) VALUES (:id, :br, 'ADM-DUMMY-1', :fam, 'Ali', '2015-01-02',"
                " 'dummy-secret-formb', 'dummy-secret-bg', 'dummy-secret-religion',"
                " 'dummy-secret medical', 'dummy-secret uncle', '0300-dummy-secret')"
            ),
            {"id": ids["students"], "br": branch, "fam": ids["families"]},
        )
        await conn.execute(
            text(
                "INSERT INTO staff (id, branch_id, employee_no, name, cnic, phone, email,"
                " address) VALUES (:id, :br, 'EMP-DUMMY-1', 'Nadia', '00000-dummy-secret-0',"
                " '0300-dummy-secret', 'dummy-secret@example.com', 'dummy-secret street')"
            ),
            {"id": ids["staff"], "br": branch},
        )
        await conn.execute(
            text("INSERT INTO classes (id, branch_id, name) VALUES (:id, :br, 'Grade 5')"),
            {"id": ids["class"], "br": branch},
        )
        await conn.execute(
            text("INSERT INTO sections (id, class_id, name) VALUES (:id, :cls, 'A')"),
            {"id": ids["section"], "cls": ids["class"]},
        )
        await conn.execute(
            text("INSERT INTO subjects (id, name) VALUES (:id, 'Maths')"),
            {"id": ids["subject"]},
        )
        await conn.execute(
            text(
                "INSERT INTO diary_entries (id, section_id, subject_id, entry_date, homework,"
                " note) VALUES (:id, :sec, :sub, '2026-12-31', 'Read page 4',"
                " 'dummy-secret diary note')"
            ),
            {"id": ids["diary_entries"], "sec": ids["section"], "sub": ids["subject"]},
        )
        await conn.execute(
            text(
                "INSERT INTO staff_attendance (id, staff_id, branch_id, date, status, note,"
                " marked_by, marked_at) VALUES (:id, :staff, :br, '2026-12-31', 'P',"
                " 'dummy-secret attendance note', :by, now())"
            ),
            {
                "id": ids["staff_attendance"],
                "staff": ids["staff"],
                "br": branch,
                "by": ids["users"],
            },
        )
        await conn.execute(
            text(
                "INSERT INTO salary_structures (id, staff_id, branch_id, effective_month,"
                " basic_minor, allowances_minor, deductions_minor, note) VALUES (:id, :staff,"
                " :br, '2026-12', 100000, 0, 0, 'dummy-secret salary note')"
            ),
            {"id": ids["salary_structures"], "staff": ids["staff"], "br": branch},
        )
        # An update on every table too, so before/after both go through the trigger.
        for table in _CASES:
            await conn.execute(
                text(f"UPDATE {table} SET updated_at = updated_at WHERE id = :id"),  # noqa: S608
                {"id": ids[table]},
            )

        log = (
            await conn.execute(
                text(
                    "SELECT table_name, actor_user_id, action, before, after FROM audit_log"
                    " WHERE row_id = ANY(:ids)"
                ),
                {"ids": [str(ids[t]) for t in _CASES]},
            )
        ).all()
        # The records themselves keep the fields.
        stored = (
            await conn.execute(
                text(
                    "SELECT (SELECT cnic FROM guardians WHERE id = :g),"
                    " (SELECT emergency_phone FROM students WHERE id = :s),"
                    " (SELECT note FROM diary_entries WHERE id = :d)"
                ),
                {"g": ids["guardians"], "s": ids["students"], "d": ids["diary_entries"]},
            )
        ).one()

    assert stored[0] == "00000-dummy-secret-0"
    assert stored[1] == "0300-dummy-secret"
    assert stored[2] == "dummy-secret diary note"
    for table, (redacted, secret, kept) in _CASES.items():
        rows = [r for r in log if r.table_name == table]
        assert sorted(r.action for r in rows) == ["INSERT", "UPDATE"], table
        for row in rows:
            assert row.actor_user_id == TEST_USER_ID, table
            for side in (row.before, row.after):
                if side is None:
                    continue
                for key in redacted:
                    assert key not in side, (table, key)
                for key, value in kept.items():
                    assert side[key] == value, (table, key)
        assert secret not in json.dumps([r.before for r in rows] + [r.after for r in rows]), table


async def test_login_keys_never_reach_audit_on_update_or_delete(
    owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """0074 QA: email_key/phone_key carry real-format contact values, so the
    redaction must hold on UPDATE (before+after) and DELETE (before) too,
    not only on INSERT with dummy values."""
    a, _ = two_schools
    user_id, staff_id, guardian_id, family_id = uuid4(), uuid4(), uuid4(), uuid4()
    secrets = (
        "qa-old@example.com",
        "qa-new@example.com",
        "03001234567",
        "03217654321",
        "email_key",
        "phone_key",
    )
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO users (id, username, email, phone, password_hash) VALUES"
                " (:id, 'qa-keys', 'qa-old@example.com', '0300-1234567', '$argon2id$dummy')"
            ),
            {"id": user_id},
        )
        await conn.execute(
            text("INSERT INTO families (id, family_no) VALUES (:id, 'FAM-QA-KEYS')"),
            {"id": family_id},
        )
        await conn.execute(
            text(
                "INSERT INTO guardians (id, family_id, first_name, relation, email, phone)"
                " VALUES (:id, :fam, 'Qa', 'father', 'qa-old@example.com', '0300-1234567')"
            ),
            {"id": guardian_id, "fam": family_id},
        )
        await conn.execute(
            text(
                "INSERT INTO staff (id, branch_id, employee_no, name, email, phone)"
                " VALUES (:id, :br, 'EMP-QA-KEYS', 'Qa', 'qa-old@example.com', '0300-1234567')"
            ),
            {"id": staff_id, "br": a.branch_ids[0]},
        )
        for table in ("users", "guardians", "staff"):
            await conn.execute(
                text(
                    f"UPDATE {table} SET email = 'qa-new@example.com',"  # noqa: S608 (test)
                    " phone = '+92 321 7654321' WHERE id = :id"
                ),
                {"id": {"users": user_id, "guardians": guardian_id, "staff": staff_id}[table]},
            )
        # The generated keys really do hold the new contact values.
        keys = (
            await conn.execute(
                text("SELECT email_key, phone_key FROM users WHERE id = :id"), {"id": user_id}
            )
        ).one()
        assert (keys.email_key, keys.phone_key) == ("qa-new@example.com", "03217654321")
        for table, row_id in (
            ("guardians", guardian_id),
            ("staff", staff_id),
            ("users", user_id),
            ("families", family_id),
        ):
            await conn.execute(text(f"DELETE FROM {table} WHERE id = :id"), {"id": row_id})  # noqa: S608
        log = (
            await conn.execute(
                text(
                    "SELECT table_name, action, before, after FROM audit_log"
                    " WHERE row_id = ANY(:ids)"
                ),
                {"ids": [str(user_id), str(staff_id), str(guardian_id)]},
            )
        ).all()

    for table in ("users", "staff", "guardians"):
        rows = [r for r in log if r.table_name == table]
        assert sorted(r.action for r in rows) == ["DELETE", "INSERT", "UPDATE"], table
        dumped = json.dumps([r.before for r in rows] + [r.after for r in rows])
        for secret in secrets:
            assert secret not in dumped, (table, secret)
