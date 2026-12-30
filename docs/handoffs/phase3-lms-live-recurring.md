# Phase 3 LMS live-class weekly series (`feature/lms-live-recurring`)

Owner approval 2026-12-30: "Recurring + late rules repo YES" — build/test in AR-LMS-v2.

## What
- Weekly series: create 2–52 occurrences one week apart (`POST /lms/live-classes/series`), each an ordinary session sharing `series_id`/`series_index` (migration 0060, no new table/flag/permission; module `lms` + flag `lms_live_classes` still OFF).
- Recipients (whole section / selected students) and join attendance are per occurrence, unchanged; join window still 15 minutes.
- Edit this-and-future (`PATCH /lms/live-classes/{id}/series`): title/link/notes/recipients apply to this + later scheduled occurrences; a time change shifts each by the same delta. Cancel single occurrence (existing) or this-and-future (`POST .../cancel-series`). Past/cancelled/earlier occurrences untouched. All-or-nothing on teacher overlap.
- Web: Repeat (one time / every week + weeks count) on create, "Apply this edit to" scope on series edit, Weekly · i of N chip, Cancel this-and-future button. i18n 12 keys EN/Roman/Urdu (4152/4152 = 100%).

## Verified (isolated local DB `fss_recurring`, seeded al-noor for screens)
- API: `test_lms_live.py` + `test_tenant_isolation.py` 27 passed (new series test: create/bounds/scope, later-week overlap all-or-nothing, selected-parent visibility, per-occurrence join attendance, cancel single, edit-future shift+recipients, other-teacher 404, cancel-future, one-off 409).
- Migration fresh upgrade to 0060 + downgrade 0059 + upgrade head clean.
- Web: live-rules vitest 11 passed, tsc + eslint clean; API ruff/mypy clean.
- Screenshots desktop 1440 + mobile 360 (no side scroll) in `~/workspace/AR-LMS-v2-screenshots/phase3-lms-live-recurring/`, visually checked.

## AI-fix review (owner rule)
Root-cause design: occurrences are real session rows, so recipients/join/attendance/overlap/RLS reuse existing paths — no special-casing. Blast radius: additive columns + 3 endpoints behind the existing flag.
