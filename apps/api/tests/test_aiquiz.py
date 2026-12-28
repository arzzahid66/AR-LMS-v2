"""Phase 3 AI quiz generator: rule-based drafts, teacher review.

No external AI/key: drafts are templated from lesson/topic text,
private to the author, limited per day, and only an accepted draft
enters the question bank (as a normal draft question).
"""

from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.questionbank.generator import generate_drafts, sentences
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _flags_on, _one
from tests.test_questionbank import World, _world

pytestmark = pytest.mark.anyio

Q = "/api/v1/questionbank"
GEN = f"{Q}/ai-drafts/generate"
FLAGS = ("question_bank", "ai_quiz_generator")

SOURCE = (
    "Photosynthesis is the process by which green plants make their own food. "
    "Chlorophyll is the green pigment found inside the leaves of plants. "
    "Sunlight provides the energy that plants need for photosynthesis to happen. "
    "Carbon dioxide is a gas that plants take in from the surrounding air. "
    "Oxygen is released into the air as a by-product of photosynthesis. "
    "Glucose is the sugar that plants produce and store for later energy. "
    "Water is absorbed by the roots and travels up through the stem. "
    "The stomata are tiny openings on leaves that let gases move in and out."
)


def _body(w: World, **over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "class_id": w.cls,
        "subject_id": w.math,
        "topic": "Photosynthesis",
        "source_text": SOURCE,
        "count": 6,
    }
    body.update(over)
    return body


def test_generator_is_deterministic_and_grounded() -> None:
    a = generate_drafts(SOURCE, "Photosynthesis", 6, ["mcq", "true_false", "short"])
    b = generate_drafts(SOURCE, "Photosynthesis", 6, ["mcq", "true_false", "short"])
    assert [d.text for d in a] == [d.text for d in b] and len(a) == 6
    assert {d.qtype for d in a} == {"mcq", "true_false", "short"}
    for d in a:
        assert d.source_sentence in sentences(SOURCE)  # grounded, not invented
        if d.qtype == "mcq":
            assert len(d.options) >= 3
            assert d.correct_option in {o["key"] for o in d.options}
    assert generate_drafts("Too short.", "X", 5, ["mcq"]) == []


async def test_flag_gating_and_teacher_pen(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    school, other = two_schools
    w = await _world(owner_engine, school)
    # Both flags off -> 403; question_bank on but ai flag off -> still 403
    # (second school, because pilot rows live until school teardown).
    assert (await client.post(GEN, headers=w.sara, json=_body(w))).status_code == 403
    w2 = await _world(owner_engine, other)
    async with _flags_on(owner_engine, other, "question_bank"):
        assert (await client.post(GEN, headers=w2.sara, json=_body(w2))).status_code == 403
    async with _flags_on(owner_engine, school, *FLAGS):
        # Accountant / view-only / untaught-subject teacher cannot generate.
        assert (await client.post(GEN, headers=w.accountant, json=_body(w))).status_code == 403
        assert (await client.post(GEN, headers=w.viewer, json=_body(w))).status_code == 403
        assert (await client.post(GEN, headers=w.bilal, json=_body(w))).status_code == 404
        assert (
            await client.post(GEN, headers=w.sara, json=_body(w, subject_id=w.english))
        ).status_code in (404, 422)
        r = await client.post(GEN, headers=w.sara, json=_body(w))
        assert r.status_code == 201, r.text
        data = r.json()
        assert data["generated_count"] == 6 and len(data["drafts"]) == 6
        assert data["usage"]["user_generations_today"] == 1
        assert data["usage"]["user_daily_limit"] == 10
        # Drafts are author-private: another teacher sees none of them.
        assert (await client.get(f"{Q}/ai-drafts", headers=w.bilal)).json() == []
        mine = (await client.get(f"{Q}/ai-drafts", headers=w.sara)).json()
        assert len(mine) == 6
    # Audit history never holds the answer key, model answers or the
    # source sentence (a fragment of the teacher's pasted text).
    async with owner_engine.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        rows = (
            await conn.execute(
                text(
                    "SELECT coalesce(before::text, '') || coalesce(after::text, '')"
                    " FROM audit_log WHERE table_name = 'ai_quiz_drafts'"
                )
            )
        ).scalars()
        blob = " ".join(rows)
        assert blob
        assert "correct_option" not in blob and "model_answer" not in blob
        assert "source_sentence" not in blob


async def test_review_accept_into_bank_and_reject(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)
    async with _flags_on(owner_engine, school, *FLAGS):
        r = await client.post(GEN, headers=w.sara, json=_body(w))
        drafts = r.json()["drafts"]
        first, second = drafts[0], drafts[1]
        # Teacher edits, then accepts: lands in the bank as a DRAFT question.
        edit = {
            "topic": first["topic"],
            "qtype": first["qtype"],
            "difficulty": first["difficulty"],
            "marks": 2,
            "text_en": first["text_en"],
            "text_ur": first["text_ur"],
            "options": first["options"],
            "correct_option": first["correct_option"],
            "model_answer_en": first["model_answer_en"],
            "model_answer_ur": first["model_answer_ur"],
        }
        assert (
            await client.patch(f"{Q}/ai-drafts/{first['id']}", headers=w.sara, json=edit)
        ).status_code == 200
        r = await client.post(f"{Q}/ai-drafts/{first['id']}/accept", headers=w.sara)
        assert r.status_code == 200, r.text
        accepted = r.json()
        assert accepted["status"] == "accepted" and accepted["accepted_question_id"]
        q = await client.get(f"{Q}/questions/{accepted['accepted_question_id']}", headers=w.sara)
        assert q.status_code == 200 and q.json()["status"] == "draft" and q.json()["marks"] == 2
        # Double-accept and edit-after-accept are refused.
        assert (
            await client.post(f"{Q}/ai-drafts/{first['id']}/accept", headers=w.sara)
        ).status_code == 409
        assert (
            await client.patch(f"{Q}/ai-drafts/{first['id']}", headers=w.sara, json=edit)
        ).status_code == 409
        # Reject path; rejected draft cannot be accepted afterwards.
        assert (
            await client.post(f"{Q}/ai-drafts/{second['id']}/reject", headers=w.sara)
        ).status_code == 200
        assert (
            await client.post(f"{Q}/ai-drafts/{second['id']}/accept", headers=w.sara)
        ).status_code == 409
        # Thin text drafts nothing (422, no usage charged is fine either way).
        thin = _body(w, source_text="Plants are green. " * 12)
        assert (await client.post(GEN, headers=w.sara, json=thin)).status_code == 422


async def test_daily_usage_limit_and_lesson_source(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)
    # A published lesson of the class + subject can be the source.
    async with owner_engine.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'lms', true) ON CONFLICT DO NOTHING"
            ),
            {"t": school.id},
        )
        lesson = await _one(
            conn,
            "INSERT INTO lms_lessons (class_id, subject_id, title_en,"
            " description_en, video_url, status, published_at, author_id)"
            " SELECT :c, :s, 'Photosynthesis', :d, 'https://example.com/v',"
            " 'published', now(), id FROM users LIMIT 1 RETURNING id",
            c=w.cls,
            s=w.math,
            d=SOURCE,
        )
    async with _flags_on(owner_engine, school, *FLAGS):
        body = _body(w, lesson_id=str(lesson), source_text=None, count=3)
        r = await client.post(GEN, headers=w.sara, json=body)
        assert r.status_code == 201, r.text
        # Fill the teacher's daily quota on the ledger, then 429.
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            author = await _one(conn, "SELECT author_id FROM ai_quiz_generations LIMIT 1")
            for _ in range(9):
                await conn.execute(
                    text(
                        "INSERT INTO ai_quiz_generations (class_id, subject_id, topic,"
                        " source_kind, source_hash, requested_count, generated_count,"
                        " author_id) VALUES (:c, :s, 'T', 'text', repeat('c', 64),"
                        " 1, 1, :a)"
                    ),
                    {"c": w.cls, "s": w.math, "a": author},
                )
        r = await client.post(GEN, headers=w.sara, json=_body(w))
        assert r.status_code == 429, r.text
        usage = (await client.get(f"{Q}/ai-drafts/usage", headers=w.sara)).json()
        assert usage["user_generations_today"] == 10
