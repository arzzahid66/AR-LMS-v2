"""Push bodies follow the school default language (core.push_text).

Regression guard: every sender used to hard-code an English body, so an
Urdu/Roman-default school rang phones in English. These tests pin the
three-language parity, the exact English wording (unchanged), the
unknown-locale fallback, and that every sender actually reads
tenant_branding.default_locale and asks push_text for its body — a new
sender that hard-codes English fails here.
"""

import re
from datetime import datetime
from pathlib import Path

from app.core import push_text
from app.modules.attendance.alerts import MESSAGES, message

APP = Path(__file__).resolve().parents[1] / "app"

# Every module that builds a Web Push payload (worker.py deliver_* list).
SENDERS = [
    "modules/announcements/notifications.py",
    "modules/attendance/alerts.py",
    "modules/attendance/notifications.py",
    "modules/chat/notifications.py",
    "modules/diary/notifications.py",
    "modules/exams/notifications.py",
    "modules/fees/notifications.py",
    "modules/lms/reminders.py",
    "modules/website/notifications.py",
]

ENGLISH = {
    "announcement": "A new announcement has been posted. Open the app to see it.",
    "leave_requested": "A new leave request has arrived. Open the app to see it.",
    "leave_decided": "A leave request has been decided. Open the app to see it.",
    "chat": "You have a new message.",
    "diary": "New homework diary has been posted. Open the app to see it.",
    "exams": "Exam results have been published. Open the app to see them.",
    "fees": "A new fee challan has been issued. Open the app to see it.",
    "website_inquiry": "A new admission inquiry has arrived. Open the app to see it.",
    "live_parent": "A live class starts soon. Open the app to join.",
    "live_teacher": "Your live class starts soon. Open the app to start it.",
}


def test_english_bodies_unchanged() -> None:
    assert {k: v["en"] for k, v in push_text.BODIES.items()} == ENGLISH


def test_every_body_has_all_three_languages() -> None:
    for key, texts in push_text.BODIES.items():
        assert set(texts) == {"en", "ur", "roman"}, key
        assert all(t.strip() for t in texts.values()), key
        # Urdu is Urdu script; Roman/English stay Latin letters.
        assert re.search(r"[؀-ۿ]", texts["ur"]), key
        assert not re.search(r"[؀-ۿ]", texts["roman"]), key
        assert texts["ur"] != texts["en"] and texts["roman"] != texts["en"], key


def test_resolve_and_body_fallback() -> None:
    assert push_text.resolve_push_locale("ur") == "ur"
    assert push_text.resolve_push_locale("roman") == "roman"
    for bad in (None, "", "en", "UR", "urdu", "fr"):
        assert push_text.resolve_push_locale(bad) == "en"
        assert push_text.body("fees", bad) == ENGLISH["fees"]
    assert push_text.body("fees", "ur") == push_text.BODIES["fees"]["ur"]
    assert push_text.body("fees", "roman") == push_text.BODIES["fees"]["roman"]


def test_attendance_messages_parity_and_placeholders() -> None:
    assert set(MESSAGES) == {"en", "ur", "roman"}
    keys = set(MESSAGES["en"])
    for lang, words in MESSAGES.items():
        assert set(words) == keys, lang
        for key, text in words.items():
            assert set(re.findall(r"\{(\w+)\}", text)) == set(
                re.findall(r"\{(\w+)\}", MESSAGES["en"][key])
            ), (lang, key)
    at = datetime(2026, 12, 31, 7, 45)
    assert "Ali" in message("P", None, "Ali", at, "ur")
    assert message("P", None, "Ali", at, "ur") != message("P", None, "Ali", at, "en")
    assert message("A", None, "Ali", at, "roman") != message("A", None, "Ali", at, "en")
    # Unknown language never crashes the worker: English, as before.
    assert message("P", None, "Ali", at, "xx") == message("P", None, "Ali", at, "en")
    assert "Hazir" in message("P", "A", "Ali", at, "roman")


def test_every_sender_reads_school_default_locale() -> None:
    for rel in SENDERS:
        src = (APP / rel).read_text()
        assert "default_locale" in src, f"{rel} does not read the school default language"
        assert "push_text" in src, f"{rel} does not take its push body from core.push_text"
        # No hard-coded English push body left behind.
        assert not re.search(r'"body":\s*"', src), f"{rel} hard-codes a push body"
        assert not re.search(r'^BODY(_\w+)? = "', src, re.M), f"{rel} hard-codes BODY"


# ---- DB proof: an Urdu-default school's fee push rings in Urdu ----
# (generic body only; targeting/coalescing stay covered by
# test_fee_challan_push.py, whose English-default schools still ring
# the exact English BODY asserted there.)

import httpx  # noqa: E402
import pytest  # noqa: E402
from sqlalchemy import text as _text  # noqa: E402
from sqlalchemy.ext.asyncio import AsyncEngine  # noqa: E402

from tests.conftest import TEST_USER_ID, School, set_context  # noqa: E402
from tests.test_attendance_alerts import FakePush, Phone, fake, vapid_key  # noqa: E402,F401
from tests.test_attendance_api import _flags_on  # noqa: E402
from tests.test_fee_challan_push import _subscribe, _world  # noqa: E402
from tests.test_fees_api import generate  # noqa: E402


@pytest.mark.anyio
async def test_urdu_default_school_fee_push_rings_in_urdu(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    app_engine: AsyncEngine,
    two_schools: tuple[School, School],
    fake: FakePush,  # noqa: F811 (fixture)
    vapid_key: object,  # noqa: F811 (fixture)
) -> None:
    from app.modules.fees.notifications import deliver_all

    a, _b = two_schools
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(
            _text("UPDATE tenant_branding SET default_locale = 'ur' WHERE tenant_id = :t"),
            {"t": a.id},
        )
    w = await _world(client, owner_engine, a)
    phone = Phone.new()
    async with _flags_on(owner_engine, a, "parent_portal"):
        await _subscribe(client, w, "parent_siblings", phone)
        made = await generate(client, w.fees)
        assert made["created"] == 3, made
        out = await deliver_all(app_engine, fake.transport())
        assert out["errors"] == 0 and out["sent"] == 1, out
        [got] = phone.received(fake)
        assert got["body"] == push_text.BODIES["fees"]["ur"]
        assert got["body"] != push_text.BODIES["fees"]["en"]
        assert got["url"] == "/parent/fees"
