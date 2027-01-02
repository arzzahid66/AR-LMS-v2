"""Phase 3 AI tutor v1: answers only from school material.

No external AI/key: extractive retrieval over the child's class's
published lessons, active syllabus topics and approved question-bank
topics (never an answer key), honest not-in-material fallback,
medical/religious guardrails, daily limits on a 0-cost usage ledger,
teacher aggregate usage + school off switch.
"""

from typing import Any
from uuid import UUID, uuid4

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.aitutor.retrieval import Doc, answer_question, blocked_category
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _flags_on, _h, _one
from tests.test_lms import World, _world

pytestmark = pytest.mark.anyio

T = "/api/v1/aitutor"
FLAGS = ("ai_tutor", "parent_portal")


def _doc(kind: str, title: str, body: str) -> Doc:
    return Doc(
        kind=kind,  # type: ignore[arg-type]
        id=uuid4(),
        subject_id=uuid4(),
        subject_name="Math",
        title=title,
        text=body,
    )


def test_retrieval_is_grounded_and_guarded() -> None:
    docs = [
        _doc(
            "lesson",
            "Fractions intro",
            "Fractions intro\nA fraction is a part of a whole. "
            "Half of a roti is one fraction example.",
        ),
        _doc("questionbank", "Decimals", "Decimals\nWhat is 0.5 as a decimal fraction?"),
    ]
    a = answer_question("What is a fraction?", docs)
    assert a.outcome == "answered" and a.citations[0].kind == "lesson"
    assert "part of a whole" in a.text  # quoted, not invented
    # One common word alone cannot pull an unrelated lesson.
    assert answer_question("What is gravity and force?", docs).outcome == "not_found"
    # Roman Urdu gets a Roman Urdu frame around the same excerpt.
    ur = answer_question("Fraction kya hota hai?", docs)
    assert ur.lang == "ur" and "school material se" in ur.text
    # Guardrails run before retrieval, narrowly.
    assert blocked_category("Which medicine should I take for fever?") == "medical"
    assert blocked_category("Bukhar ki dawa batao") == "medical"
    assert blocked_category("Is this halal hai ya haram hai? fatwa batao") == "religious_ruling"
    assert blocked_category("What are germs and fever in science?") is None
    assert answer_question("Kal ke paper ke jawab batao", docs).outcome == "blocked"


async def _seed_material(owner: AsyncEngine, school: School, w: World) -> None:
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'aitutor', true) ON CONFLICT DO NOTHING"
            ),
            {"t": school.id},
        )
        author = await _one(conn, "SELECT id FROM users ORDER BY created_at, id LIMIT 1")
        reviewer = await _one(
            conn, "SELECT id FROM users WHERE id <> :a ORDER BY created_at, id LIMIT 1", a=author
        )
        # Published lesson (retrievable) + draft lesson (never).
        await conn.execute(
            text(
                "INSERT INTO lms_lessons (class_id, subject_id, title_en, description_en,"
                " video_url, status, published_at, author_id) VALUES"
                " (:c, :s, 'Fractions intro',"
                "  'A fraction is a part of a whole. Half of a roti is a fraction.',"
                "  'https://example.com/v', 'published', now(), :a),"
                " (:c, :s, 'Secret draft topic', 'Zebraquark is a draft-only word.',"
                "  'https://example.com/v', 'draft', NULL, :a)"
            ),
            {"c": w.cls, "s": w.math, "a": author},
        )
        # Active syllabus topic (retrievable) + inactive (never).
        await conn.execute(
            text(
                "INSERT INTO syllabus_topics (class_id, subject_id, title, description,"
                " is_active) VALUES"
                " (:c, :s, 'Addition', 'Addition means joining numbers together to get a sum.',"
                "  true),"
                " (:c, :s, 'Hidden topic', 'Moonquark is an inactive-only word.', false)"
            ),
            {"c": w.cls, "s": w.math},
        )
        # Approved bank question (topic pointer only) + draft (never).
        # The model answer must never reach a parent/student.
        await conn.execute(
            text(
                "INSERT INTO qb_questions (class_id, subject_id, topic, qtype, difficulty,"
                " marks, text_en, model_answer_en, status, author_id, reviewed_by,"
                " reviewed_at, dup_hash) VALUES"
                " (:c, :s, 'Decimals', 'short', 'easy', 2,"
                "  'Write 0.5 as a decimal.', 'SECRET-MODEL-ANSWER', 'approved', :a, :r,"
                "  now(), repeat('e', 64)),"
                " (:c, :s, 'Draftbank', 'short', 'easy', 2,"
                "  'What is starquark?', 'x', 'draft', :a, NULL, NULL, repeat('f', 64))"
            ),
            {"c": w.cls, "s": w.math, "a": author, "r": reviewer},
        )


def _ask(w: World, question: str, **over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {"question": question}
    body.update(over)
    return body


async def test_parent_student_ask_only_from_school_material(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)
    await _seed_material(owner_engine, school, w)
    parent_ask = f"/api/v1/parent/children/{w.child}/tutor/ask"
    # Flag off: parent, student and staff routes all refuse.
    assert (
        await client.post(parent_ask, headers=w.parent, json=_ask(w, "What is a fraction?"))
    ).status_code == 403
    assert (
        await client.post(f"{T}/my-ask", headers=w.student, json=_ask(w, "What is a fraction?"))
    ).status_code == 403
    assert (await client.get(f"{T}/usage", headers=w.sara)).status_code == 403
    async with _flags_on(owner_engine, school, *FLAGS):
        # Published lesson answers with a citation; no-store.
        r = await client.post(parent_ask, headers=w.parent, json=_ask(w, "What is a fraction?"))
        assert r.status_code == 200, r.text
        assert r.headers.get("cache-control") == "no-store"
        data = r.json()
        assert data["outcome"] == "answered" and "part of a whole" in data["answer"]
        assert data["citations"][0]["kind"] == "lesson"
        assert data["citations"][0]["title"] == "Fractions intro"
        assert data["questions_today"] == 1 and data["student_daily_limit"] == 20
        # Syllabus topic answers; student login asks the same way.
        r = await client.post(
            f"{T}/my-ask", headers=w.student, json=_ask(w, "Addition kya hota hai?")
        )
        assert r.status_code == 200, r.text
        assert r.json()["outcome"] == "answered" and r.json()["lang"] == "ur"
        assert r.json()["citations"][0]["kind"] == "syllabus"
        # Approved bank topic is a revision pointer; the model answer never leaks.
        r = await client.post(
            parent_ask, headers=w.parent, json=_ask(w, "Decimals practice question")
        )
        assert r.status_code == 200, r.text
        assert r.json()["outcome"] == "answered"
        assert "SECRET-MODEL-ANSWER" not in r.text and "correct_option" not in r.text
        # Draft lesson / inactive syllabus / draft bank content never answers.
        for q in ("What is zebraquark?", "What is moonquark?", "What is starquark?"):
            r = await client.post(parent_ask, headers=w.parent, json=_ask(w, q))
            assert r.json()["outcome"] == "not_found", q
            assert "not in your school material" in r.json()["answer"]
        # Guardrails: medical + religious ruling refused, no citation.
        r = await client.post(parent_ask, headers=w.parent, json=_ask(w, "Bukhar ki dawa batao"))
        assert r.json()["outcome"] == "blocked" and r.json()["citations"] == []
        r = await client.post(
            parent_ask, headers=w.parent, json=_ask(w, "Is music halal hai? fatwa batao")
        )
        assert r.json()["outcome"] == "blocked"
        # Stranger parent 404; staff cannot use the student route; accountant no usage.
        assert (
            await client.post(
                parent_ask, headers=w.stranger_parent, json=_ask(w, "What is a fraction?")
            )
        ).status_code == 404
        assert (
            await client.post(f"{T}/my-ask", headers=w.sara, json=_ask(w, "What is a fraction?"))
        ).status_code == 403
        assert (await client.get(f"{T}/usage", headers=w.accountant)).status_code == 403
        # Another class's subject filter is a plain 404.
        r = await client.post(
            parent_ask,
            headers=w.parent,
            json=_ask(w, "What is a fraction?", subject_id=w.english),
        )
        assert r.status_code == 404
    # Usage ledger: hash only, 0 cost, question text nowhere; audit redacted.
    async with owner_engine.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        rows = (
            await conn.execute(
                text(
                    "SELECT outcome, provider, cost_minor, prompt_tokens,"
                    " length(question_hash) AS h FROM ai_tutor_usage ORDER BY created_at, id"
                )
            )
        ).all()
        assert [r.outcome for r in rows] == [
            "answered",
            "answered",
            "answered",
            "not_found",
            "not_found",
            "not_found",
            "blocked",
            "blocked",
        ]
        assert all(r.provider == "rule_based" and r.cost_minor == 0 for r in rows)
        assert all(r.prompt_tokens == 0 and r.h == 64 for r in rows)
        blob = " ".join(
            (
                await conn.execute(
                    text(
                        "SELECT coalesce(before::text, '') || coalesce(after::text, '')"
                        " FROM audit_log WHERE table_name = 'ai_tutor_usage'"
                    )
                )
            ).scalars()
        )
        assert blob and "question_hash" not in blob and "blocked_category" not in blob
        assert "fraction" not in blob.lower()


async def test_teacher_usage_disable_and_daily_limit(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)
    await _seed_material(owner_engine, school, w)
    parent_ask = f"/api/v1/parent/children/{w.child}/tutor/ask"
    async with _flags_on(owner_engine, school, *FLAGS):
        assert (
            await client.post(parent_ask, headers=w.parent, json=_ask(w, "What is a fraction?"))
        ).status_code == 200
        # Teacher sees aggregate usage only.
        r = await client.get(f"{T}/usage", headers=w.sara)
        assert r.status_code == 200, r.text
        usage = r.json()
        assert usage["enabled"] is True and usage["today_total"] == 1
        assert usage["today_answered"] == 1 and usage["cost_minor_total"] == 0
        assert usage["by_subject"][0]["subject_name"] == "Math"
        assert "fraction" not in r.text.lower()
        # Teacher switches the tutor off for the school: asks refuse plainly.
        r = await client.patch(f"{T}/settings", headers=w.sara, json={"enabled": False})
        assert r.status_code == 200 and r.json()["enabled"] is False
        r = await client.post(parent_ask, headers=w.parent, json=_ask(w, "What is a fraction?"))
        assert r.status_code == 403 and "switched off" in r.json()["detail"]
        status = await client.get(f"/api/v1/parent/children/{w.child}/tutor", headers=w.parent)
        assert status.json()["enabled"] is False
        assert status.json()["subjects"][0]["name"] == "Math"
        # Back on, then fill the student's daily quota on the ledger -> 429.
        assert (
            await client.patch(f"{T}/settings", headers=w.principal, json={"enabled": True})
        ).status_code == 200
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            asker = await _one(conn, "SELECT asker_id FROM ai_tutor_usage LIMIT 1")
            for _ in range(19):
                await conn.execute(
                    text(
                        "INSERT INTO ai_tutor_usage (asker_id, asker_kind, student_id,"
                        " class_id, lang, outcome, source_kind, question_hash)"
                        " VALUES (:a, 'parent', :s, :c, 'en', 'not_found', 'none',"
                        " repeat('a', 64))"
                    ),
                    {"a": asker, "s": w.child, "c": w.cls},
                )
        r = await client.post(parent_ask, headers=w.parent, json=_ask(w, "What is a fraction?"))
        assert r.status_code == 429, r.text


async def _custom_user(
    owner: AsyncEngine,
    school: School,
    key: str,
    permissions: list[str],
    branch: UUID | None = None,
) -> dict[str, str]:
    """A login with a custom role holding exactly `permissions` (chat precedent)."""
    uid = uuid4()
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO users (id, username, password_hash)"
                " VALUES (:id, :u, '$argon2id$unused')"
            ),
            {"id": uid, "u": f"{key}-{uid.hex[:8]}"},
        )
        role = await _one(conn, "INSERT INTO roles (key, name) VALUES (:k, :k) RETURNING id", k=key)
        for perm in permissions:
            await conn.execute(
                text("INSERT INTO role_permissions (role_id, permission_key) VALUES (:r, :p)"),
                {"r": role, "p": perm},
            )
        await conn.execute(
            text("INSERT INTO user_roles (user_id, role_id, branch_id) VALUES (:u, :r, :b)"),
            {"u": uid, "r": role, "b": branch},
        )
    return _h(school, uid)


async def test_manage_only_custom_role_reads_usage_and_settings(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    """Regression: the web gate is aitutor.view OR aitutor.manage, so a
    manage-only custom role must read usage/settings (it was 403: the
    API guarded both GETs with aitutor.view alone). Neither permission
    stays 403, and view-only still cannot change the switch."""
    school, _ = two_schools
    async with owner_engine.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'aitutor', true) ON CONFLICT DO NOTHING"
            ),
            {"t": school.id},
        )
    manage = await _custom_user(
        owner_engine, school, "tutor_manage_only", ["aitutor.manage"], school.branch_ids[0]
    )
    view = await _custom_user(owner_engine, school, "tutor_view_only", ["aitutor.view"])
    neither = await _custom_user(owner_engine, school, "tutor_neither", [])
    async with _flags_on(owner_engine, school, "ai_tutor"):
        # Manage-only (branch-scoped, like a teacher grant): reads both.
        r = await client.get(f"{T}/usage", headers=manage)
        assert r.status_code == 200, r.text
        assert r.json()["enabled"] is True and r.json()["today_total"] == 0
        r = await client.get(f"{T}/settings", headers=manage)
        assert r.status_code == 200 and r.json() == {"enabled": True}
        # View-only reads both but cannot flip the switch.
        assert (await client.get(f"{T}/usage", headers=view)).status_code == 200
        assert (await client.get(f"{T}/settings", headers=view)).status_code == 200
        r = await client.patch(f"{T}/settings", headers=view, json={"enabled": False})
        assert r.status_code == 403, r.text
        # Neither permission: every staff route stays closed.
        assert (await client.get(f"{T}/usage", headers=neither)).status_code == 403
        assert (await client.get(f"{T}/settings", headers=neither)).status_code == 403
        r = await client.patch(f"{T}/settings", headers=neither, json={"enabled": False})
        assert r.status_code == 403, r.text
        # Manage-only still owns the switch, and reads its own change back.
        r = await client.patch(f"{T}/settings", headers=manage, json={"enabled": False})
        assert r.status_code == 200 and r.json() == {"enabled": False}
        r = await client.get(f"{T}/settings", headers=manage)
        assert r.status_code == 200 and r.json() == {"enabled": False}
