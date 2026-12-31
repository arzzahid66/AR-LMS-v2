"""Phase 3 question bank + paper maker v1.

Teachers author English/Urdu questions for a class + subject they
teach; draft -> pending -> approved/rejected, never self-approved;
papers compose approved questions only, total marks computed, print
data carries no answers, and no parent/student/accountant route can
reach a correct answer.
"""

import asyncio
from dataclasses import dataclass
from typing import Any
from uuid import UUID

import httpx
import pytest
from sqlalchemy import text
from sqlalchemy.exc import DBAPIError
from sqlalchemy.ext.asyncio import AsyncEngine

from app.modules.questionbank.common import composition_weight, dup_hash, normalize_text
from tests.conftest import TEST_USER_ID, School, set_context
from tests.test_attendance_api import _flags_on, _h, _one, _user

pytestmark = pytest.mark.anyio

Q = "/api/v1/questionbank"
FLAGS = ("question_bank",)


@dataclass
class World:
    school: School
    cls: str  # branch 0 Grade 5
    far_cls: str  # branch 1 Grade 5
    math: str
    english: str  # not taught in Grade 5
    sara: dict[str, str]  # subject teacher (Math, section A)
    nadia: dict[str, str]  # class teacher of section A
    bilal: dict[str, str]  # teacher of nothing
    principal: dict[str, str]  # approver, all branches
    principal_far: dict[str, str]  # approver, branch 1 only
    viewer: dict[str, str]  # questionbank.view only
    approver_only: dict[str, str]  # questionbank.approve only
    accountant: dict[str, str]
    parent: dict[str, str]
    student: dict[str, str]


async def _world(owner: AsyncEngine, school: School, *, module: bool = True) -> World:
    b0, b1 = school.branch_ids
    async with owner.begin() as conn:
        await set_context(conn, school.id, TEST_USER_ID)
        if module:
            await conn.execute(
                text(
                    "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                    " VALUES (:t, 'questionbank', true) ON CONFLICT DO NOTHING"
                ),
                {"t": school.id},
            )
        cls = await _one(
            conn, "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 5') RETURNING id", b=b0
        )
        far_cls = await _one(
            conn, "INSERT INTO classes (branch_id, name) VALUES (:b, 'Grade 5') RETURNING id", b=b1
        )
        math = await _one(conn, "INSERT INTO subjects (name) VALUES ('Math') RETURNING id")
        english = await _one(conn, "INSERT INTO subjects (name) VALUES ('English') RETURNING id")
        for class_id in (cls, far_cls):
            await conn.execute(
                text("INSERT INTO class_subjects (class_id, subject_id) VALUES (:c, :s)"),
                {"c": class_id, "s": math},
            )

        async def staff_user(role: str, branch: UUID, name: str) -> tuple[UUID, UUID]:
            uid = await _user(conn, role)
            staff = await _one(
                conn,
                "INSERT INTO staff (user_id, branch_id, employee_no, name)"
                " VALUES (:u, :b, :no, :n) RETURNING id",
                u=uid,
                b=branch,
                no=f"E-{name}",
                n=name,
            )
            return uid, staff

        sara_id, sara_staff = await staff_user("teacher", b0, "Sara")
        nadia_id, nadia_staff = await staff_user("teacher", b0, "Nadia")
        bilal_id, _ = await staff_user("teacher", b0, "Bilal")
        sec_a = await _one(
            conn,
            "INSERT INTO sections (class_id, name, class_teacher_id) VALUES (:c, 'A', :t)"
            " RETURNING id",
            c=cls,
            t=nadia_staff,
        )
        await conn.execute(
            text(
                "INSERT INTO teaching_assignments (staff_id, section_id, subject_id)"
                " VALUES (:st, :sec, :sub)"
            ),
            {"st": sara_staff, "sec": sec_a, "sub": math},
        )
        principal_id = await _user(conn, "principal")
        principal_far_id = await _user(conn, "principal", b1)

        async def custom_user(key: str, permission: str) -> UUID:
            uid = await _user(conn, "parent")  # bare login; role below is the only grant
            await conn.execute(text("DELETE FROM user_roles WHERE user_id = :u"), {"u": uid})
            role = await _one(
                conn, "INSERT INTO roles (key, name) VALUES (:k, :k) RETURNING id", k=key
            )
            await conn.execute(
                text("INSERT INTO role_permissions (role_id, permission_key) VALUES (:r, :p)"),
                {"r": role, "p": permission},
            )
            await conn.execute(
                text("INSERT INTO user_roles (user_id, role_id) VALUES (:u, :r)"),
                {"u": uid, "r": role},
            )
            return uid

        viewer_id = await custom_user("qb_viewer", "questionbank.view")
        approver_only_id = await custom_user("qb_approver", "questionbank.approve")
        accountant_id = await _user(conn, "accountant")
        parent_id = await _user(conn, "parent")
        student_id = await _user(conn, "student")
    return World(
        school=school,
        cls=str(cls),
        far_cls=str(far_cls),
        math=str(math),
        english=str(english),
        sara=_h(school, sara_id),
        nadia=_h(school, nadia_id),
        bilal=_h(school, bilal_id),
        principal=_h(school, principal_id),
        principal_far=_h(school, principal_far_id),
        viewer=_h(school, viewer_id),
        approver_only=_h(school, approver_only_id),
        accountant=_h(school, accountant_id),
        parent=_h(school, parent_id),
        student=_h(school, student_id),
    )


def _mcq(w: World, text_en: str = "What is half of 10?") -> dict[str, Any]:
    return {
        "class_id": w.cls,
        "subject_id": w.math,
        "topic": "Fractions",
        "qtype": "mcq",
        "difficulty": "easy",
        "marks": 1,
        "text_en": text_en,
        "text_ur": "10 کا نصف کیا ہے؟",
        "options": [
            {"key": "A", "text_en": "2", "text_ur": "2"},
            {"key": "B", "text_en": "5", "text_ur": "5"},
            {"key": "C", "text_en": "20", "text_ur": "20"},
        ],
        "correct_option": "B",
    }


def _short(w: World, text_en: str = "Explain a fraction with an example.") -> dict[str, Any]:
    return {
        "class_id": w.cls,
        "subject_id": w.math,
        "topic": "Fractions",
        "qtype": "short",
        "difficulty": "medium",
        "marks": 5,
        "text_en": text_en,
        "model_answer_en": "A part of a whole, e.g. 1/2 of a roti.",
    }


async def _approved(client: httpx.AsyncClient, w: World, payload: dict[str, Any]) -> dict[str, Any]:
    created = await client.post(f"{Q}/questions", headers=w.sara, json=payload)
    assert created.status_code == 201, created.text
    qid = created.json()["id"]
    assert (await client.post(f"{Q}/questions/{qid}/submit", headers=w.sara)).status_code == 200
    decided = await client.post(f"{Q}/questions/{qid}/approve", headers=w.principal, json={})
    assert decided.status_code == 200, decided.text
    result: dict[str, Any] = decided.json()
    return result


async def test_module_and_flag_gating(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a, module=False)
    async with _flags_on(owner_engine, a, *FLAGS):
        # Flag on, module off: refused.
        assert (await client.get(f"{Q}/questions", headers=w.sara)).status_code == 403
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        await conn.execute(text("DELETE FROM feature_flag_tenants"))
        await conn.execute(
            text(
                "INSERT INTO tenant_modules (tenant_id, module_key, enabled)"
                " VALUES (:t, 'questionbank', true) ON CONFLICT DO NOTHING"
            ),
            {"t": a.id},
        )
    # Module on, flag off (pilot-first default): refused.
    assert (await client.get(f"{Q}/questions", headers=w.sara)).status_code == 403
    async with _flags_on(owner_engine, a, *FLAGS):
        resp = await client.get(f"{Q}/questions", headers=w.sara)
        assert resp.status_code == 200 and resp.json() == []
        assert resp.headers["cache-control"] == "no-store"


async def test_authoring_validation_and_duplicate_guard(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, *FLAGS):
        created = await client.post(f"{Q}/questions", headers=w.sara, json=_mcq(w))
        assert created.status_code == 201, created.text
        body = created.json()
        assert body["status"] == "draft" and body["author_name"] == "Sara"
        assert body["correct_option"] == "B" and body["text_ur"]
        # Same text, different case/punctuation/spacing: duplicate guard.
        dup = _mcq(w, "  what IS half of 10 !! ")
        resp = await client.post(f"{Q}/questions", headers=w.nadia, json=dup)
        assert resp.status_code == 409
        # A teacher of nothing cannot author here (404, no leak).
        resp = await client.post(f"{Q}/questions", headers=w.bilal, json=_short(w))
        assert resp.status_code == 404
        # Subject not taught in the class: approver hears 422.
        bad_subject = {**_short(w), "subject_id": w.english}
        resp = await client.post(f"{Q}/questions", headers=w.principal, json=bad_subject)
        assert resp.status_code == 422
        # Shape rules per type.
        for payload in (
            {**_mcq(w, "One option?"), "options": [{"key": "A", "text_en": "x"}]},
            {**_mcq(w, "Wrong key?"), "correct_option": "D"},
            {**_short(w, "No model answer?"), "model_answer_en": None},
            {**_short(w, "No text?"), "text_en": None},
            {
                **_short(w, "True or false?"),
                "qtype": "true_false",
                "correct_option": "maybe",
                "model_answer_en": None,
            },
        ):
            resp = await client.post(f"{Q}/questions", headers=w.sara, json=payload)
            assert resp.status_code == 422, payload
        # Urdu-only and true/false questions are welcome.
        urdu_tf = {
            "class_id": w.cls,
            "subject_id": w.math,
            "topic": "Fractions",
            "qtype": "true_false",
            "difficulty": "easy",
            "marks": 1,
            "text_ur": "نصف کا مطلب دو برابر حصوں میں سے ایک ہے۔",
            "correct_option": "true",
        }
        assert (
            await client.post(f"{Q}/questions", headers=w.sara, json=urdu_tf)
        ).status_code == 201
        # No permission, no answers: accountant/parent/student all refused.
        for headers in (w.accountant, w.parent, w.student):
            assert (await client.get(f"{Q}/questions", headers=headers)).status_code == 403
            assert (
                await client.post(f"{Q}/questions", headers=headers, json=_short(w))
            ).status_code == 403


async def test_approval_workflow_and_visibility(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, *FLAGS):
        qid = (await client.post(f"{Q}/questions", headers=w.sara, json=_mcq(w))).json()["id"]
        # Draft: author only, not even the approver.
        assert (await client.get(f"{Q}/questions/{qid}", headers=w.nadia)).status_code == 404
        assert (await client.get(f"{Q}/questions/{qid}", headers=w.principal)).status_code == 404
        assert (await client.get(f"{Q}/questions?mine=true", headers=w.sara)).json()[0]["id"] == qid
        # Only the author submits/edits.
        assert (
            await client.post(f"{Q}/questions/{qid}/submit", headers=w.nadia)
        ).status_code == 404
        assert (await client.post(f"{Q}/questions/{qid}/submit", headers=w.sara)).status_code == 200
        # Pending: approver queue, branch-scoped; other teachers still blind.
        queue = (await client.get(f"{Q}/questions?status=pending", headers=w.principal)).json()
        assert [q["id"] for q in queue] == [qid]
        assert (
            await client.get(f"{Q}/questions?status=pending", headers=w.principal_far)
        ).json() == []
        assert (await client.get(f"{Q}/questions/{qid}", headers=w.nadia)).status_code == 404
        assert (
            await client.post(f"{Q}/questions/{qid}/approve", headers=w.principal_far, json={})
        ).status_code == 404
        # A teacher has no approve permission at all.
        assert (
            await client.post(f"{Q}/questions/{qid}/approve", headers=w.nadia, json={})
        ).status_code == 403
        # Reject needs a note; the author sees it, edits, resubmits.
        assert (
            await client.post(f"{Q}/questions/{qid}/reject", headers=w.principal, json={})
        ).status_code == 422
        rejected = await client.post(
            f"{Q}/questions/{qid}/reject",
            headers=w.principal,
            json={"note": "Make the options harder."},
        )
        assert rejected.status_code == 200 and rejected.json()["status"] == "rejected"
        mine = (await client.get(f"{Q}/questions/{qid}", headers=w.sara)).json()
        assert mine["review_note"] == "Make the options harder."
        edited = {
            k: v
            for k, v in _mcq(w, "What is half of 30?").items()
            if k not in ("class_id", "subject_id")
        }
        assert (
            await client.patch(f"{Q}/questions/{qid}", headers=w.sara, json=edited)
        ).status_code == 200
        assert (await client.post(f"{Q}/questions/{qid}/submit", headers=w.sara)).status_code == 200
        approved = await client.post(
            f"{Q}/questions/{qid}/approve", headers=w.principal, json={"note": "Good."}
        )
        assert approved.status_code == 200 and approved.json()["status"] == "approved"
        # Approved is bank-visible in branch scope and immutable.
        assert (await client.get(f"{Q}/questions/{qid}", headers=w.nadia)).status_code == 200
        assert (
            await client.patch(f"{Q}/questions/{qid}", headers=w.sara, json=edited)
        ).status_code == 409
        assert (await client.post(f"{Q}/questions/{qid}/submit", headers=w.sara)).status_code == 409
        # The author can never approve their own, even with the permission.
        own = (await client.post(f"{Q}/questions", headers=w.principal, json=_short(w))).json()[
            "id"
        ]
        assert (
            await client.post(f"{Q}/questions/{own}/submit", headers=w.principal)
        ).status_code == 200
        resp = await client.post(f"{Q}/questions/{own}/approve", headers=w.principal, json={})
        assert resp.status_code == 403 and "your own" in resp.json()["detail"]
        # Withdraw returns a pending question to draft.
        assert (await client.post(f"{Q}/questions/{own}/withdraw", headers=w.principal)).json()[
            "status"
        ] == "draft"


async def test_paper_compose_print_and_answer_key(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, *FLAGS):
        mcq = await _approved(client, w, _mcq(w))
        short = await _approved(client, w, _short(w))
        draft = (
            await client.post(f"{Q}/questions", headers=w.sara, json=_short(w, "Still a draft?"))
        ).json()
        paper = await client.post(
            f"{Q}/papers",
            headers=w.sara,
            json={
                "class_id": w.cls,
                "subject_id": w.math,
                "title": "Fractions test",
                "exam_label": "First Term",
                "duration_minutes": 40,
                "instructions_en": "Attempt all questions.",
                "instructions_ur": "تمام سوالات حل کریں۔",
            },
        )
        assert paper.status_code == 201, paper.text
        pid = paper.json()["id"]
        assert paper.json()["total_marks"] == 0
        # Draft papers: author + approver only.
        assert (await client.get(f"{Q}/papers/{pid}", headers=w.nadia)).status_code == 404
        assert (await client.get(f"{Q}/papers/{pid}", headers=w.principal)).status_code == 200
        # Empty paper cannot finalize.
        assert (await client.post(f"{Q}/papers/{pid}/finalize", headers=w.sara)).status_code == 409
        # Only approved questions of this class + subject may be composed.
        for bad_id in (draft["id"],):
            resp = await client.put(
                f"{Q}/papers/{pid}/composition",
                headers=w.sara,
                json={
                    "sections": [{"title_en": "A", "questions": [{"question_id": bad_id}]}],
                    "expected_sections": [],
                },
            )
            assert resp.status_code == 422
        resp = await client.put(
            f"{Q}/papers/{pid}/composition",
            headers=w.sara,
            json={
                "sections": [
                    {"title_en": "Section A", "questions": [{"question_id": mcq["id"]}]},
                    {
                        "title_en": "Section B",
                        "title_ur": "حصہ ب",
                        "questions": [{"question_id": short["id"], "marks_override": 10}],
                    },
                ],
                "expected_sections": [],
            },
        )
        assert resp.status_code == 200, resp.text
        detail = resp.json()
        assert detail["total_marks"] == 11 and detail["question_count"] == 2  # 1 + override 10
        assert [s["section_marks"] for s in detail["sections"]] == [1, 10]
        assert [q["number"] for s in detail["sections"] for q in s["questions"]] == [1, 2]
        # Print data never carries answers.
        printed = await client.get(f"{Q}/papers/{pid}/print", headers=w.sara)
        assert printed.status_code == 200
        assert "correct_option" not in printed.text
        assert "model_answer" not in printed.text
        assert printed.headers["cache-control"] == "no-store"
        # Answer key is staff-only.
        key = await client.get(f"{Q}/papers/{pid}/answer-key", headers=w.sara)
        assert key.status_code == 200
        items = key.json()["items"]
        assert items[0]["correct_option"] == "B"
        assert "part of a whole" in items[1]["model_answer_en"]
        for headers in (w.accountant, w.parent, w.student):
            assert (
                await client.get(f"{Q}/papers/{pid}/answer-key", headers=headers)
            ).status_code == 403
            assert (await client.get(f"{Q}/papers/{pid}/print", headers=headers)).status_code == 403
        # Finalize locks the composition; final papers are branch-visible.
        assert (await client.post(f"{Q}/papers/{pid}/finalize", headers=w.sara)).status_code == 200
        resp = await client.put(
            f"{Q}/papers/{pid}/composition",
            headers=w.sara,
            json={"sections": [], "expected_sections": []},
        )
        assert resp.status_code == 409
        assert (await client.get(f"{Q}/papers/{pid}", headers=w.nadia)).status_code == 200
        # Branch scope: the far-branch approver sees neither list nor paper.
        assert (await client.get(f"{Q}/papers", headers=w.principal_far)).json() == []
        assert (await client.get(f"{Q}/papers/{pid}", headers=w.principal_far)).status_code == 404


async def test_cross_tenant_audit_redaction_and_grants(
    client: httpx.AsyncClient,
    app_engine: AsyncEngine,
    owner_engine: AsyncEngine,
    two_schools: tuple[School, School],
) -> None:
    a, b = two_schools
    w = await _world(owner_engine, a)
    await _world(owner_engine, b)
    async with _flags_on(owner_engine, a, *FLAGS), _flags_on(owner_engine, b, *FLAGS):
        mcq = await _approved(client, w, _mcq(w))
        # School B's admin cannot reach school A's question.
        assert (
            await client.get(f"{Q}/questions/{mcq['id']}", headers=b.headers())
        ).status_code == 404
        assert (await client.get(f"{Q}/questions", headers=b.headers())).json() == []
    # Audit history never holds the answer key.
    async with owner_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        rows = (
            await conn.execute(
                text(
                    "SELECT coalesce(before::text, '') || coalesce(after::text, '')"
                    " FROM audit_log WHERE table_name = 'qb_questions'"
                )
            )
        ).scalars()
        blob = " ".join(rows)
        assert blob and "correct_option" not in blob and "model_answer" not in blob
    # The app role cannot delete questions or move them to another class.
    async with app_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        with pytest.raises(DBAPIError):
            await conn.execute(text("DELETE FROM qb_questions"))
    async with app_engine.begin() as conn:
        await set_context(conn, a.id, TEST_USER_ID)
        with pytest.raises(DBAPIError):
            await conn.execute(text("UPDATE qb_questions SET class_id = class_id"))


async def _paper_with(
    client: httpx.AsyncClient, w: World, question_id: str, title: str = "Fractions test"
) -> str:
    paper = await client.post(
        f"{Q}/papers",
        headers=w.sara,
        json={"class_id": w.cls, "subject_id": w.math, "title": title},
    )
    assert paper.status_code == 201, paper.text
    pid: str = paper.json()["id"]
    resp = await client.put(
        f"{Q}/papers/{pid}/composition",
        headers=w.sara,
        json={
            "sections": [{"title_en": "A", "questions": [{"question_id": question_id}]}],
            "expected_sections": [],
        },
    )
    assert resp.status_code == 200, resp.text
    return pid


async def test_answer_key_draft_visibility_s1(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S1: a draft key follows draft visibility (author/approver);
    a final key is manage/approve in branch; view-only never."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, *FLAGS):
        mcq = await _approved(client, w, _mcq(w))
        pid = await _paper_with(client, w, mcq["id"])
        key = f"{Q}/papers/{pid}/answer-key"
        # Draft: non-author manage (even a teacher of nothing) is
        # blind, exactly as for detail/print; author + approvers see it.
        for headers in (w.bilal, w.nadia):
            assert (await client.get(key, headers=headers)).status_code == 404
        assert (await client.get(key, headers=w.sara)).status_code == 200
        assert (await client.get(key, headers=w.principal)).status_code == 200
        assert (await client.get(key, headers=w.approver_only)).status_code == 200
        assert (await client.get(key, headers=w.principal_far)).status_code == 404
        assert (await client.get(key, headers=w.viewer)).status_code == 403
        # Final: manage in branch may read the key; view-only and
        # far-branch still may not.
        assert (await client.post(f"{Q}/papers/{pid}/finalize", headers=w.sara)).status_code == 200
        for headers in (w.bilal, w.nadia, w.sara, w.approver_only):
            assert (await client.get(key, headers=headers)).status_code == 200
        assert (await client.get(f"{Q}/papers/{pid}", headers=w.viewer)).status_code == 200
        assert (await client.get(key, headers=w.viewer)).status_code == 403
        assert (await client.get(key, headers=w.principal_far)).status_code == 404


async def test_paper_and_question_lock_races_s2(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S2: finalize vs composition and submit vs edit are race-safe.

    Each scenario holds the row lock in a second transaction (the
    winning write, uncommitted), starts the losing request, and
    proves it waits and then answers 409 with nothing changed —
    never a final paper emptied after finalization, never a lost
    question edit reported as saved."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, *FLAGS):
        mcq = await _approved(client, w, _mcq(w))

        # Finalize wins: the author's composition replace waits, then 409s.
        pid = await _paper_with(client, w, mcq["id"])
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("UPDATE qb_papers SET status = 'final', finalized_at = now() WHERE id = :id"),
                {"id": pid},
            )
            replace = asyncio.create_task(
                client.put(
                    f"{Q}/papers/{pid}/composition",
                    headers=w.sara,
                    json={
                        "sections": [],
                        "expected_sections": [
                            {"title_en": "A", "questions": [{"question_id": mcq["id"]}]}
                        ],
                    },
                )
            )
            await asyncio.sleep(0.5)
            assert not replace.done()  # blocked on the paper row lock
        assert (await replace).status_code == 409
        detail = (await client.get(f"{Q}/papers/{pid}", headers=w.sara)).json()
        assert detail["status"] == "final" and detail["question_count"] == 1

        # Composition wins (emptied): finalize waits, then judges the
        # emptied paper and 409s instead of finalizing it empty.
        pid2 = await _paper_with(client, w, mcq["id"], "Second test")
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text("SELECT id FROM qb_papers WHERE id = :id FOR UPDATE"), {"id": pid2}
            )
            await conn.execute(
                text("DELETE FROM qb_paper_questions WHERE paper_id = :id"), {"id": pid2}
            )
            await conn.execute(
                text("DELETE FROM qb_paper_sections WHERE paper_id = :id"), {"id": pid2}
            )
            finalize = asyncio.create_task(
                client.post(f"{Q}/papers/{pid2}/finalize", headers=w.principal)
            )
            await asyncio.sleep(0.5)
            assert not finalize.done()
        assert (await finalize).status_code == 409
        detail = (await client.get(f"{Q}/papers/{pid2}", headers=w.sara)).json()
        assert detail["status"] == "draft" and detail["question_count"] == 0

        # Submit wins: the author's edit waits, then 409s; text is
        # the submitted text, not the lost edit.
        qid = (
            await client.post(f"{Q}/questions", headers=w.sara, json=_short(w, "Race me?"))
        ).json()["id"]
        edited = {
            k: v
            for k, v in _short(w, "Edited while submitting?").items()
            if k not in ("class_id", "subject_id")
        }
        async with owner_engine.begin() as conn:
            await set_context(conn, a.id, TEST_USER_ID)
            await conn.execute(
                text(
                    "UPDATE qb_questions SET status = 'pending', submitted_at = now()"
                    " WHERE id = :id"
                ),
                {"id": qid},
            )
            patch = asyncio.create_task(
                client.patch(f"{Q}/questions/{qid}", headers=w.sara, json=edited)
            )
            await asyncio.sleep(0.5)
            assert not patch.done()
        assert (await patch).status_code == 409
        mine = (await client.get(f"{Q}/questions/{qid}", headers=w.sara)).json()
        assert mine["status"] == "pending" and mine["text_en"] == "Race me?"


async def test_composition_write_limit_is_weighted_s3(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """S3: one composition PUT costs by rows replaced, so repeated
    20-section replaces hit 429 long before 60 requests."""
    assert composition_weight(0, 0) == 1
    assert composition_weight(1, 1) == 1
    assert composition_weight(20, 1) == 3
    assert composition_weight(20, 500) == 53  # largest paper fits a fresh window
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, *FLAGS):
        mcq = await _approved(client, w, _mcq(w))  # principal: 1 write (approve)
        paper = await client.post(
            f"{Q}/papers",
            headers=w.principal,
            json={"class_id": w.cls, "subject_id": w.math, "title": "Flood test"},
        )
        assert paper.status_code == 201, paper.text
        pid = paper.json()["id"]  # principal: 2 writes so far
        sections = [
            {"title_en": "A", "questions": [{"question_id": mcq["id"]}]},
            *[{"title_en": f"S{i}", "questions": []} for i in range(19)],
        ]
        body = {"sections": sections, "expected_sections": []}
        statuses = []
        refused = None
        for _ in range(25):  # each PUT costs 3 of 60: 19 fit, the 20th refuses
            resp = await client.put(f"{Q}/papers/{pid}/composition", headers=w.principal, json=body)
            body = {"sections": sections, "expected_sections": sections}
            statuses.append(resp.status_code)
            if resp.status_code == 429:
                refused = resp
                break
        assert statuses == [200] * 19 + [429], statuses
        assert refused is not None and int(refused.headers["retry-after"]) >= 1


async def test_duplicate_normalisation() -> None:
    assert normalize_text("  What IS half of 10?! ") == "what is half of 10"
    assert dup_hash("What is half of 10?", None) == dup_hash("what is half of 10", None)
    assert dup_hash("Half of 10?", "نصف؟") != dup_hash("Half of 10?", None)


async def test_stale_composition_page_cannot_put_back_old_sections(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """A composer page loaded before another save changed the paper
    must not silently restore the old sections/questions on Save."""
    a, b = two_schools
    w = await _world(owner_engine, a)
    await _world(owner_engine, b)
    async with _flags_on(owner_engine, a, *FLAGS), _flags_on(owner_engine, b, *FLAGS):
        mcq = await _approved(client, w, _mcq(w))
        short = await _approved(client, w, _short(w))
        pid = await _paper_with(client, w, mcq["id"])  # stored: A[mcq]
        loaded = [{"title_en": "A", "questions": [{"question_id": mcq["id"]}]}]
        url = f"{Q}/papers/{pid}/composition"
        # Another save (author's second tab) renames the section and
        # adds the short question with an override.
        newer = [
            {
                "title_en": "A renamed",
                "questions": [
                    {"question_id": mcq["id"]},
                    {"question_id": short["id"], "marks_override": 10},
                ],
            }
        ]
        resp = await client.put(
            url, headers=w.sara, json={"sections": newer, "expected_sections": loaded}
        )
        assert resp.status_code == 200, resp.text
        # The stale page saves its old composition: refused, nothing written.
        resp = await client.put(
            url, headers=w.sara, json={"sections": loaded, "expected_sections": loaded}
        )
        assert resp.status_code == 409 and "reload" in resp.json()["detail"]
        detail = (await client.get(f"{Q}/papers/{pid}", headers=w.sara)).json()
        assert detail["question_count"] == 2 and detail["total_marks"] == 11
        assert detail["sections"][0]["title_en"] == "A renamed"
        # Repeat stale Save keeps refusing; missing expected is 422;
        # tampered expected is 409 — stored composition untouched.
        assert (
            await client.put(
                url, headers=w.sara, json={"sections": loaded, "expected_sections": loaded}
            )
        ).status_code == 409
        assert (await client.put(url, headers=w.sara, json={"sections": loaded})).status_code == 422
        assert (
            await client.put(
                url, headers=w.sara, json={"sections": loaded, "expected_sections": []}
            )
        ).status_code == 409
        detail = (await client.get(f"{Q}/papers/{pid}", headers=w.sara)).json()
        assert detail["question_count"] == 2
        # Scope/author order unchanged: a non-author teacher who cannot
        # see the draft gets 404 (no 409 oracle), cross-school 404.
        for headers in (w.bilal, b.headers()):
            resp = await client.put(
                url, headers=headers, json={"sections": [], "expected_sections": []}
            )
            assert resp.status_code == 404, resp.text
        # Reloaded save works; an override equal to the question's own
        # marks (mcq = 1) is the same loaded state as no override.
        resp = await client.put(
            url,
            headers=w.sara,
            json={
                "sections": [
                    {
                        "title_en": "A renamed",
                        "questions": [{"question_id": mcq["id"], "marks_override": 1}],
                    }
                ],
                "expected_sections": newer,
            },
        )
        assert resp.status_code == 200, resp.text
        resp = await client.put(
            url,
            headers=w.sara,
            json={
                "sections": loaded,
                "expected_sections": [
                    {"title_en": "A renamed", "questions": [{"question_id": mcq["id"]}]}
                ],
            },
        )
        assert resp.status_code == 200, resp.text
        # Final paper: the final 409 (its own wording) precedes the compare.
        assert (await client.post(f"{Q}/papers/{pid}/finalize", headers=w.sara)).status_code == 200
        resp = await client.put(url, headers=w.sara, json={"sections": [], "expected_sections": []})
        assert resp.status_code == 409 and "final" in resp.json()["detail"]


async def test_stale_paper_page_cannot_put_back_old_details(
    client: httpx.AsyncClient, owner_engine: AsyncEngine, two_schools: tuple[School, School]
) -> None:
    """Paper metadata full-replace: a stale edit page must not restore
    the old title/duration over another save."""
    a, _ = two_schools
    w = await _world(owner_engine, a)
    async with _flags_on(owner_engine, a, *FLAGS):
        loaded = {
            "title": "Fractions test",
            "exam_label": "First Term",
            "duration_minutes": 40,
            "instructions_en": "Attempt all questions.",
            "instructions_ur": None,
        }
        paper = await client.post(
            f"{Q}/papers",
            headers=w.sara,
            json={"class_id": w.cls, "subject_id": w.math, **loaded},
        )
        assert paper.status_code == 201, paper.text
        url = f"{Q}/papers/{paper.json()['id']}"
        resp = await client.patch(
            url,
            headers=w.sara,
            json={**loaded, "title": "Fractions test v2", "duration_minutes": 60,
                  "expected_fields": loaded},
        )
        assert resp.status_code == 200, resp.text
        stale = {**loaded, "expected_fields": loaded}
        for _ in range(2):
            resp = await client.patch(url, headers=w.sara, json=stale)
            assert resp.status_code == 409 and "reload" in resp.json()["detail"]
        detail = (await client.get(url, headers=w.sara)).json()
        assert detail["title"] == "Fractions test v2" and detail["duration_minutes"] == 60
        assert (await client.patch(url, headers=w.sara, json=loaded)).status_code == 422
        resp = await client.patch(
            url,
            headers=w.sara,
            json={**loaded, "title": "Fractions test v2", "duration_minutes": 60,
                  "expected_fields": {**loaded, "title": "Fractions test v2",
                                      "duration_minutes": 60}},
        )
        assert resp.status_code == 200, resp.text
