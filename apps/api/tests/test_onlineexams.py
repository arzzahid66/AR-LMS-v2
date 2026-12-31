"""Phase 3 online exams/quiz: MCQ quiz from the question bank.

Staff build a quiz from approved MCQ/true-false bank questions
(snapshotted, key never served); a parent runs the child's one timed
attempt on their phone; submit/expiry auto-marks saved answers.
"""

from typing import Any

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.ext.asyncio import AsyncEngine

from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _flags_on, _one, _user
from tests.test_lms import World, _world

pytestmark = pytest.mark.anyio

Q = "/api/v1/onlineexams/quizzes"
FLAGS = ("online_exams", "parent_portal")


async def _setup(owner: AsyncEngine, school: School, w: World) -> dict[str, str]:
    """Module on + approved/draft/short bank questions for Grade 5 Math."""
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'onlineexams', true) ON CONFLICT DO NOTHING"
            ),
            {"t": school.id},
        )
        author = await _user(conn, "teacher")
        reviewer = await _user(conn, "principal")

        async def qb(
            qtype: str,
            status: str,
            marks: int,
            correct: str | None,
            options: str,
            subject: str,
            text_en: str,
            dup: str,
        ) -> str:
            row = await _one(
                conn,
                "INSERT INTO qb_questions (class_id, subject_id, topic, qtype, difficulty,"
                " marks, text_en, options, correct_option, model_answer_en, status,"
                " author_id, dup_hash, reviewed_by, reviewed_at)"
                " VALUES (:c,:s,'Fractions',:qt,'easy',:m,:te,CAST(:opts AS jsonb),:corr,"
                " :model,:st,:author,:dup,:rev,"
                " CASE WHEN :st='approved' THEN now() END) RETURNING id",
                c=w.cls,
                s=subject,
                qt=qtype,
                m=marks,
                te=text_en,
                opts=options,
                corr=correct,
                model="guide" if qtype == "short" else None,
                st=status,
                author=author,
                dup=dup * 64,
                rev=reviewer if status == "approved" else None,
            )
            return str(row)

        return {
            "mcq": await qb(
                "mcq",
                "approved",
                2,
                "B",
                '[{"key":"A","text_en":"3"},{"key":"B","text_en":"5"}]',
                w.math,
                "Half of 10?",
                "a",
            ),
            "tf": await qb("true_false", "approved", 1, "true", "[]", w.math, "2+2=4", "b"),
            "draft": await qb(
                "mcq",
                "draft",
                1,
                "A",
                '[{"key":"A","text_en":"1"},{"key":"B","text_en":"2"}]',
                w.math,
                "Draft question?",
                "c",
            ),
            "short": await qb("short", "approved", 5, None, "[]", w.math, "Explain fractions", "d"),
            "other_subject": await qb(
                "mcq",
                "approved",
                1,
                "A",
                '[{"key":"A","text_en":"1"},{"key":"B","text_en":"2"}]',
                w.english,
                "English question?",
                "e",
            ),
        }


def _quiz(w: World, ids: dict[str, str], **over: Any) -> dict[str, Any]:
    body: dict[str, Any] = {
        "class_id": w.cls,
        "subject_id": w.math,
        "title_en": "Fractions quiz",
        "duration_minutes": 10,
        "question_ids": [ids["mcq"], ids["tf"]],
    }
    body.update(over)
    return body


def _meta(fields: dict[str, Any]) -> dict[str, Any]:
    return {
        k: fields.get(k)
        for k in (
            "title_en",
            "title_ur",
            "instructions_en",
            "instructions_ur",
            "duration_minutes",
            "opens_at",
            "closes_at",
        )
    }


def _parent(w: World, quiz_id: str = "") -> str:
    base = f"/api/v1/parent/children/{w.child}/online-quizzes"
    return f"{base}/{quiz_id}/attempt" if quiz_id else base


async def test_module_and_flag_gating(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)
    ids = await _setup(owner_engine, school, w)
    # Flag off (module on): staff + parent refuse.
    assert (await client.get(Q, headers=w.sara)).status_code == 403
    assert (await client.get(_parent(w), headers=w.parent)).status_code == 403
    async with _flags_on(owner_engine, school, *FLAGS):
        assert (await client.get(Q, headers=w.sara)).status_code == 200
        assert (await client.get(_parent(w), headers=w.parent)).json() == []
    assert (await client.get(Q, headers=w.sara)).status_code == 403
    assert ids["mcq"]


async def test_build_publish_attempt_automark(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)
    ids = await _setup(owner_engine, school, w)
    async with _flags_on(owner_engine, school, *FLAGS):
        # Bad compositions: draft / short / other-subject questions.
        for bad in ("draft", "short", "other_subject"):
            r = await client.post(Q, headers=w.sara, json=_quiz(w, ids, question_ids=[ids[bad]]))
            assert r.status_code == 422, (bad, r.text)
        # Teacher pen: Bilal teaches nothing; accountant has no permission.
        assert (await client.post(Q, headers=w.bilal, json=_quiz(w, ids))).status_code == 404
        assert (await client.post(Q, headers=w.accountant, json=_quiz(w, ids))).status_code == 403
        # Sara (Math teacher) builds; snapshot carries no answer key.
        r = await client.post(Q, headers=w.sara, json=_quiz(w, ids))
        assert r.status_code == 201, r.text
        quiz = r.json()
        assert quiz["status"] == "draft" and quiz["total_marks"] == 3
        assert quiz["question_count"] == 2
        assert "correct_option" not in r.text
        qid = quiz["id"]
        # Draft is invisible to the parent.
        assert (await client.get(_parent(w), headers=w.parent)).json() == []
        r = await client.post(f"{Q}/{qid}/publish", headers=w.sara)
        assert r.status_code == 200 and r.json()["status"] == "published"
        # Published quiz is frozen.
        body = {k: v for k, v in _quiz(w, ids).items() if k not in ("class_id", "subject_id")}
        body["expected_question_ids"] = [ids["mcq"], ids["tf"]]
        body["expected_fields"] = _meta(body)
        assert (await client.patch(f"{Q}/{qid}", headers=w.sara, json=body)).status_code == 409
        # Parent sees it open, not started; stranger parent 404.
        rows = (await client.get(_parent(w), headers=w.parent)).json()
        assert len(rows) == 1 and rows[0]["window"] == "open"
        assert rows[0]["attempt_status"] == "not_started" and rows[0]["total_marks"] == 3
        stranger = _parent(w).replace(w.child, w.child)
        assert (await client.get(stranger, headers=w.stranger_parent)).status_code == 404
        # Start once; second start 409; questions carry no key.
        r = await client.post(_parent(w, qid), headers=w.parent)
        assert r.status_code == 201, r.text
        attempt = r.json()
        assert attempt["status"] == "in_progress" and attempt["score"] is None
        assert len(attempt["questions"]) == 2 and "correct_option" not in r.text
        assert attempt["expires_at"] > attempt["started_at"]
        assert (await client.post(_parent(w, qid), headers=w.parent)).status_code == 409
        qq = {q["qtype"]: q["id"] for q in attempt["questions"]}
        # Save a wrong MCQ answer, then submit with the right TF answer:
        # auto-mark = 0 (mcq) + 1 (tf) = 1 of 3.
        r = await client.put(
            f"{_parent(w, qid)}/answers",
            headers=w.parent,
            json={"answers": [{"quiz_question_id": qq["mcq"], "selected_option": "A"}]},
        )
        assert r.status_code == 200, r.text
        # Invalid option / foreign question are 422.
        r = await client.put(
            f"{_parent(w, qid)}/answers",
            headers=w.parent,
            json={"answers": [{"quiz_question_id": qq["mcq"], "selected_option": "C"}]},
        )
        assert r.status_code == 422
        r = await client.post(
            f"{_parent(w, qid)}/submit",
            headers=w.parent,
            json={"answers": [{"quiz_question_id": qq["true_false"], "selected_option": "true"}]},
        )
        assert r.status_code == 200, r.text
        done = r.json()
        assert done["status"] == "submitted" and done["score"] == 1
        assert done["total_marks"] == 3 and "correct_option" not in r.text
        # Finished = score/total only: questions/answers are not served again.
        assert done["questions"] == [] and done["answers"] == []
        again = (await client.get(_parent(w, qid), headers=w.parent)).json()
        assert again["score"] == 1 and again["questions"] == [] and again["answers"] == []
        # Finished: no more saving, no restart.
        assert (
            await client.put(f"{_parent(w, qid)}/answers", headers=w.parent, json={"answers": []})
        ).status_code == 409
        assert (await client.post(_parent(w, qid), headers=w.parent)).status_code == 409
        # Results: author + office see the score; Bilal (not author) 404.
        for headers in (w.sara, w.principal):
            rows = (await client.get(f"{Q}/{qid}/attempts", headers=headers)).json()
            assert len(rows) == 1 and rows[0]["score"] == 1
            assert rows[0]["student_name"] == "Ali"
        assert (await client.get(f"{Q}/{qid}/attempts", headers=w.bilal)).status_code == 404
        # Unpublish blocked once attempts exist; close works.
        assert (await client.post(f"{Q}/{qid}/unpublish", headers=w.sara)).status_code == 409
        assert (await client.post(f"{Q}/{qid}/close", headers=w.sara)).json()["status"] == "closed"


async def test_expiry_and_window(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    school, _ = two_schools
    w = await _world(owner_engine, school)
    ids = await _setup(owner_engine, school, w)
    async with _flags_on(owner_engine, school, *FLAGS):
        # Upcoming quiz cannot be started.
        r = await client.post(
            Q,
            headers=w.principal,
            json=_quiz(w, ids, opens_at="2999-01-01T00:00:00Z"),
        )
        upcoming = r.json()["id"]
        await client.post(f"{Q}/{upcoming}/publish", headers=w.principal)
        rows = (await client.get(_parent(w), headers=w.parent)).json()
        assert rows[0]["window"] == "upcoming"
        assert (await client.post(_parent(w, upcoming), headers=w.parent)).status_code == 409
        # Open quiz: start, save the correct MCQ, then time runs out.
        r = await client.post(Q, headers=w.sara, json=_quiz(w, ids))
        qid = r.json()["id"]
        await client.post(f"{Q}/{qid}/publish", headers=w.sara)
        attempt = (await client.post(_parent(w, qid), headers=w.parent)).json()
        qq = {q["qtype"]: q["id"] for q in attempt["questions"]}
        await client.put(
            f"{_parent(w, qid)}/answers",
            headers=w.parent,
            json={"answers": [{"quiz_question_id": qq["mcq"], "selected_option": "B"}]},
        )
        async with owner_engine.begin() as conn:
            await set_context(conn, school.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "UPDATE online_quiz_attempts SET started_at = now() - interval '11 minutes',"
                    " expires_at = now() - interval '1 minute'"
                    " WHERE quiz_id = :q"
                ),
                {"q": qid},
            )
        # Late submit payload is ignored; saved answers auto-mark (2 of 3).
        r = await client.post(
            f"{_parent(w, qid)}/submit",
            headers=w.parent,
            json={"answers": [{"quiz_question_id": qq["true_false"], "selected_option": "true"}]},
        )
        assert r.status_code == 200, r.text
        assert r.json()["status"] == "expired" and r.json()["score"] == 2
        assert r.json()["questions"] == [] and r.json()["answers"] == []
        rows = (await client.get(_parent(w), headers=w.parent)).json()
        mine = [x for x in rows if x["id"] == qid][0]
        assert mine["attempt_status"] == "expired" and mine["score"] == 2


async def test_cross_tenant_isolation(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    a, b = two_schools
    wa = await _world(owner_engine, a)
    ids = await _setup(owner_engine, a, wa)
    wb = await _world(owner_engine, b)
    await _setup(owner_engine, b, wb)
    async with _flags_on(owner_engine, a, *FLAGS), _flags_on(owner_engine, b, *FLAGS):
        r = await client.post(Q, headers=wa.sara, json=_quiz(wa, ids))
        qid = r.json()["id"]
        await client.post(f"{Q}/{qid}/publish", headers=wa.sara)
        # School B staff/parent cannot see school A's quiz by id.
        assert (await client.get(f"{Q}/{qid}", headers=wb.principal)).status_code == 404
        assert (await client.get(_parent(wb, qid), headers=wb.parent)).status_code == 404
        assert (await client.get(_parent(wb), headers=wb.parent)).json() == []


async def test_stale_quiz_page_cannot_put_back_old_questions(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    """A quiz edit page loaded before another save changed the draft's
    questions must not silently restore the old snapshot on Save."""
    school, other = two_schools
    w = await _world(owner_engine, school)
    await _world(owner_engine, other)
    ids = await _setup(owner_engine, school, w)
    async with _flags_on(owner_engine, school, *FLAGS), _flags_on(owner_engine, other, *FLAGS):
        created = await client.post(Q, headers=w.sara, json=_quiz(w, ids))
        assert created.status_code == 201, created.text
        qid = created.json()["id"]
        url = f"{Q}/{qid}"
        fields = {k: v for k, v in _quiz(w, ids).items() if k not in ("class_id", "subject_id")}
        # Another save drops the true/false question.
        resp = await client.patch(
            url,
            headers=w.sara,
            json={
                **fields,
                "question_ids": [ids["mcq"]],
                "expected_question_ids": [ids["mcq"], ids["tf"]],
                "expected_fields": _meta(fields),
            },
        )
        assert resp.status_code == 200, resp.text
        # The stale page (loaded both questions) saves: refused, and
        # the typed title change is not written either.
        stale = {
            **fields,
            "title_en": "Stale title",
            "expected_question_ids": [ids["mcq"], ids["tf"]],
            "expected_fields": _meta(fields),
        }
        resp = await client.patch(url, headers=w.sara, json=stale)
        assert resp.status_code == 409 and "reload" in resp.json()["detail"]
        detail = (await client.get(url, headers=w.sara)).json()
        assert [q["question_id"] for q in detail["questions"]] == [ids["mcq"]]
        assert detail["title_en"] == "Fractions quiz"
        # Repeat stale Save keeps refusing; missing expected 422;
        # reordered/tampered expected 409 — snapshot untouched.
        assert (await client.patch(url, headers=w.sara, json=stale)).status_code == 409
        assert (await client.patch(url, headers=w.sara, json=fields)).status_code == 422
        resp = await client.patch(
            url,
            headers=w.sara,
            json={**fields, "expected_question_ids": [ids["tf"], ids["mcq"]], "expected_fields": _meta(fields)},
        )
        assert resp.status_code == 409
        detail = (await client.get(url, headers=w.sara)).json()
        assert [q["question_id"] for q in detail["questions"]] == [ids["mcq"]]
        # Scope order unchanged: Bilal teaches nothing (404, no 409
        # oracle); cross-school staff hold no quiz permission in this
        # school (403 before any compare); accountant 403.
        resp = await client.patch(url, headers=w.bilal, json=stale)
        assert resp.status_code == 404
        resp = await client.patch(url, headers=other.headers(), json=stale)
        assert resp.status_code == 403
        resp = await client.patch(url, headers=w.accountant, json=stale)
        assert resp.status_code == 403
        # Reloaded save works, then publish freezes with its own 409.
        resp = await client.patch(
            url, headers=w.sara, json={**fields, "expected_question_ids": [ids["mcq"]], "expected_fields": _meta(fields)}
        )
        assert resp.status_code == 200, resp.text
        assert (await client.post(f"{url}/publish", headers=w.sara)).status_code == 200
        resp = await client.patch(
            url,
            headers=w.sara,
            json={**fields, "expected_question_ids": [ids["tf"]], "expected_fields": _meta(fields)},
        )
        assert resp.status_code == 409 and "draft" in resp.json()["detail"]


async def test_stale_quiz_page_cannot_put_back_old_details(
    client: httpx.AsyncClient,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    """Title/window full-replace: a page loaded before another save
    renamed the quiz must not silently restore the old details."""
    school, _ = two_schools
    w = await _world(owner_engine, school)
    ids = await _setup(owner_engine, school, w)
    async with _flags_on(owner_engine, school, *FLAGS):
        created = await client.post(Q, headers=w.sara, json=_quiz(w, ids))
        assert created.status_code == 201, created.text
        url = f"{Q}/{created.json()['id']}"
        fields = {k: v for k, v in _quiz(w, ids).items() if k not in ("class_id", "subject_id")}
        loaded = _meta(fields)
        # Another save renames + lengthens the quiz.
        resp = await client.patch(
            url,
            headers=w.sara,
            json={
                **fields,
                "title_en": "Fractions quiz v2",
                "duration_minutes": 20,
                "expected_question_ids": [ids["mcq"], ids["tf"]],
                "expected_fields": loaded,
            },
        )
        assert resp.status_code == 200, resp.text
        # Stale page saves old details: refused, nothing written, repeat too.
        stale = {
            **fields,
            "expected_question_ids": [ids["mcq"], ids["tf"]],
            "expected_fields": loaded,
        }
        for _ in range(2):
            resp = await client.patch(url, headers=w.sara, json=stale)
            assert resp.status_code == 409 and "reload" in resp.json()["detail"]
        detail = (await client.get(url, headers=w.sara)).json()
        assert detail["title_en"] == "Fractions quiz v2" and detail["duration_minutes"] == 20
        # Missing expected_fields (old cached page) 422; reloaded save works.
        blind = {**fields, "expected_question_ids": [ids["mcq"], ids["tf"]]}
        assert (await client.patch(url, headers=w.sara, json=blind)).status_code == 422
        resp = await client.patch(
            url,
            headers=w.sara,
            json={
                **fields,
                "title_en": "Fractions quiz v2",
                "duration_minutes": 20,
                "expected_question_ids": [ids["mcq"], ids["tf"]],
                "expected_fields": {**loaded, "title_en": "Fractions quiz v2", "duration_minutes": 20},
            },
        )
        assert resp.status_code == 200, resp.text
