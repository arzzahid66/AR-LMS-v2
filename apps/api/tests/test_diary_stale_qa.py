"""QA probes for the stale diary guard (fix/stale-diary-entry), beyond the
backend's own test: races, locked-window precedence, office paths,
field-level corrections, malformed `expected`, cross-school scope."""

import asyncio
from datetime import timedelta
from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _flags_on, _h
from tests.test_diary import N, _items, _put, _world

pytestmark = pytest.mark.anyio

CHANGED = "someone else changed this diary entry; reload the page"


async def test_concurrent_saves_exactly_one_wins(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "daily_diary", "parent_portal"):
        # Create-vs-create: both pages loaded an empty slot.
        r1, r2 = await asyncio.gather(
            _put(client, w.sara, w, w.sec_a, w.math, homework="Sara version"),
            _put(client, w.nadia, w, w.sec_a, w.math, homework="Nadia version"),
        )
        assert sorted([r1.status_code, r2.status_code]) == [200, 409], (r1.text, r2.text)
        loser = r1 if r1.status_code == 409 else r2
        assert loser.json()["detail"] == CHANGED
        items = await _items(client, N, _h(a))
        assert len(items) == 1 and items[0]["homework"] in {"Sara version", "Nadia version"}

        # Edit-vs-edit: both pages loaded the same entry.
        loaded = {"homework": items[0]["homework"], "note": None, "due_date": None}
        r1, r2 = await asyncio.gather(
            _put(client, w.sara, w, w.sec_a, w.math, homework="Sara edit", expected=loaded),
            _put(client, w.nadia, w, w.sec_a, w.math, homework="Nadia edit", expected=loaded),
        )
        assert sorted([r1.status_code, r2.status_code]) == [200, 409], (r1.text, r2.text)
        items = await _items(client, N, _h(a))
        assert len(items) == 1 and items[0]["homework"] in {"Sara edit", "Nadia edit"}


async def test_locked_window_and_taught_check_beat_the_compare(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "daily_diary", "parent_portal"):
        old = w.today - timedelta(days=3)
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "INSERT INTO diary_entries (section_id, subject_id, entry_date, homework)"
                    " VALUES (:sec, :sub, :d, 'Old homework')"
                ),
                {"sec": w.sec_a, "sub": w.math, "d": old},
            )
        # Stale expected on a locked day: the locked refusal wins, for
        # teacher and office alike (never the changed-entry message).
        stale: dict[str, Any] = {"homework": "Something else", "note": None, "due_date": None}
        for h in (w.sara, _h(a)):
            r = await _put(client, h, w, w.sec_a, w.math, on=old, expected=stale)
            assert r.status_code == 409, r.text
            assert "locked" in r.json()["detail"] and "someone else" not in r.json()["detail"]
        # Not-taught subject: 422 before the compare, no existence hint.
        r = await _put(client, w.nadia, w, w.sec_a, w.science, expected=stale)
        assert r.status_code == 422, r.text


async def test_office_paths_and_field_level_corrections(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, b = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "daily_diary", "parent_portal"):
        due = (w.today + timedelta(days=1)).isoformat()
        loaded = {"homework": "Read chapter 1", "note": "Bring notebook", "due_date": due}
        r = await _put(client, w.sara, w, w.sec_a, w.math, note="Bring notebook", due_date=due)
        assert r.status_code == 200, r.text

        # Office "Write an entry" picker sends expected:null: picking a slot
        # that already has an entry refuses instead of overwriting it.
        r = await _put(client, _h(a), w, w.sec_a, w.math, homework="Office overwrite")
        assert r.status_code == 409 and r.json()["detail"] == CHANGED, r.text

        # Note-only correction: a page holding the old note is stale.
        r = await _put(
            client,
            w.nadia,
            w,
            w.sec_a,
            w.math,
            note="Bring colours",
            due_date=due,
            expected=loaded,
        )
        assert r.status_code == 200, r.text
        r = await _put(client, _h(a), w, w.sec_a, w.math, homework="Office stale", expected=loaded)
        assert r.status_code == 409 and r.json()["detail"] == CHANGED, r.text

        # Due-date-only correction: same.
        loaded2 = {"homework": "Read chapter 1", "note": "Bring colours", "due_date": due}
        r = await _put(
            client,
            w.sara,
            w,
            w.sec_a,
            w.math,
            note="Bring colours",
            expected=loaded2,  # due_date dropped
        )
        assert r.status_code == 200, r.text
        r = await _put(client, w.nadia, w, w.sec_a, w.math, homework="Stale due", expected=loaded2)
        assert r.status_code == 409 and r.json()["detail"] == CHANGED, r.text

        # Identical resave of the loaded entry still succeeds (documented).
        current = {"homework": "Read chapter 1", "note": "Bring colours", "due_date": None}
        r = await _put(client, w.sara, w, w.sec_a, w.math, note="Bring colours", expected=current)
        assert r.status_code == 200, r.text

        # Cross-school: with diary on in school B too, B's admin aiming at
        # school A's section gets 404 before any compare, even naming the
        # exact stored entry.
        async with owner_engine.begin() as conn:
            await set_context(conn, b.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                    " VALUES (:t, 'diary', true) ON CONFLICT DO NOTHING"
                ),
                {"t": b.id},
            )
        async with _flags_on(owner_engine, b, "daily_diary"):
            r = await _put(
                client, _h(b), w, w.sec_a, w.math, homework="Other school", expected=current
            )
            assert r.status_code == 404, r.text


async def test_picker_own_save_adoption_and_locked_picker(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """Pins the contract the picker-wording frontend relies on: a successful
    create returns the stored fields, adopting them as the next `expected`
    lets the same form fix a typo, re-sending `expected: null` on that slot
    is the same 409-changed (an entry now exists), and a locked slot picked
    with `expected: null` answers locked, never changed."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "daily_diary", "parent_portal"):
        due = (w.today + timedelta(days=1)).isoformat()
        r = await _put(
            client,
            _h(a),
            w,
            w.sec_a,
            w.math,
            homework="  Read chpater 1  ",
            note=" Bring notebook ",
            due_date=due,
        )
        assert r.status_code == 200, r.text
        saved = r.json()
        adopted = {
            "homework": saved["homework"],
            "note": saved["note"],
            "due_date": saved["due_date"],
        }
        assert adopted == {
            "homework": "Read chpater 1",
            "note": "Bring notebook",
            "due_date": due,
        }

        # Typo fix from the same form, expected = own saved entry: succeeds.
        r = await _put(
            client,
            _h(a),
            w,
            w.sec_a,
            w.math,
            homework="Read chapter 1",
            note="Bring notebook",
            due_date=due,
            expected=adopted,
        )
        assert r.status_code == 200, r.text

        # Without adoption (expected still null) the same slot is 409-changed:
        # literally true that an entry already exists for it.
        r = await _put(client, _h(a), w, w.sec_a, w.math, homework="Overwrite")
        assert r.status_code == 409 and r.json()["detail"] == CHANGED, r.text
        items = await _items(client, N, _h(a))
        assert [i["homework"] for i in items] == ["Read chapter 1"]

        # Picker on a locked slot that has an entry: locked wins over the
        # compare, so expected:null must not be read as "already exists".
        old = w.today - timedelta(days=3)
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "INSERT INTO diary_entries (section_id, subject_id, entry_date, homework)"
                    " VALUES (:sec, :sub, :d, 'Old homework')"
                ),
                {"sec": w.sec_a, "sub": w.math, "d": old},
            )
        r = await _put(client, _h(a), w, w.sec_a, w.math, on=old, homework="Too late")
        assert r.status_code == 409, r.text
        assert "locked" in r.json()["detail"] and "someone else" not in r.json()["detail"]


async def test_malformed_expected_is_422_and_writes_nothing(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, "daily_diary", "parent_portal"):
        for bad in (
            {"homework": "Read chapter 1"},  # missing note/due_date keys
            {"homework": "Read chapter 1", "note": "", "due_date": None},  # "" is not null
            {"homework": "  ", "note": None, "due_date": None},
            "Read chapter 1",
            42,
        ):
            r = await _put(client, w.sara, w, w.sec_a, w.math, expected=bad)
            assert r.status_code == 422, (bad, r.text)
        assert await _items(client, N, _h(a)) == []
