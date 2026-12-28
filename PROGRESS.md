# PROGRESS

Where we are and what is next. Keep this file short: **current status + open items + log of the current milestone only.** When a milestone closes, move its log entries to [docs/progress-archive.md](docs/progress-archive.md) (history of Phase 0A/0B is there).

Entry format: date · milestone · what changed · decisions · next step (5 bullets max).

---

### 2026-12-28: Phase 3 AI tutor merged + pushed live, Neon 0050 (`develop`)
- Merged `feature/phase3-ai-tutor` (d966fc2) into develop (merge 5bc9daf, only PROGRESS conflict, both kept); merged-tree tests on fresh isolated `fss_release_aitutor` DB (full chain to 0050): API aitutor+aiquiz+onlineexams+questionbank+isolation+roles 53 passed, web unit aitutor/ai-rules/nav/tenant-map/sw 73 passed
- Neon migration 0050 applied via Neon HTTP SQL batch transaction (offline-generated SQL + per-tenant role backfill): 0049 -> 0050, flag `ai_tutor` stage off, 0 pilot tenants, 0 `aitutor` module rows, 0 usage/settings rows, both ai_tutor tables RLS enabled+forced, aitutor.view/manage backfilled to admin/principal/teacher in both schools
- AI tutor snapshot-pushed 45 text files to GitHub AR-LMS-v2 develop `5320a22` (PNG screenshots excluded); live verified after Vercel deploy: API `/health` + `/health/db` 200, web login 200, `GET /api/v1/aitutor/usage` + `/settings` + `/my-tutor` unauthenticated 401 (routes deployed, flag off); source AR-LMS/main untouched
- Visual QA (all 10 screenshots viewed, 360 + desktop): labels/flows plain, empty/off/limit states clear, spacing/colours consistent; fixed by-subject list missing heading, citation heading duplicating the answer's source line (now "Where this came from"), and Ask staying active at the daily limit (now disabled with the limit note up front)
- Next owner: pilot decision (module `aitutor` on, flag `ai_tutor` pilot one school; parents also need `parent_portal`)

### 2026-12-28: Phase 3 AI tutor chatbot v1 frontend+pwa+security+QA READY FOR OWNER (`feature/phase3-ai-tutor`)
- Parent `/parent/tutor`: plain how-it-works (school material only, source shown, no medical/religious/exam answers, question not stored), subject + EN/Roman-Urdu pickers, cited answer/not-in-material/safety-redirect, daily limit + count, school-off card; staff `/admin/tutor` + `/teacher/tutor`: aggregate usage only (never a child's question), Rs 0 cost, by-subject counts, teacher off/on switch (two-tap confirm off); nav/parent tab gated module+flag off, no-store pages
- PWA PASS: questions/answers/usage never SW-cached/stored (explicit SW tests), offline plain-fail keeps typed question; security PASS no fixes (class-only scope, draft/inactive/unapproved excluded, bank key/model never selected, hash-only + audit redaction, advisory-locked limits); residuals: narrow guardrail spellings, 200-doc/source scan bound, school-wide aggregate counts, no student web screen yet
- QA full gate isolated `fss_qa_aitutor` DB (migration 0050 scratch + downgrade/upgrade, Neon untouched): API 609, web unit 77/603, tsc/eslint/ruff/mypy clean, e2e-api spec 66 4 passed 360px + desktop, screenshots 01-10 verified; cleanup flag off/0 pilots/module disabled/0 QA rows
- Next coordinator merge/push + Neon 0050 after AI-quiz release -> owner pilot decision (module `aitutor` on, flag `ai_tutor` pilot one school, parents need `parent_portal`); not merged/pushed (handoff `docs/handoffs/phase3-ai-tutor.md`)

### 2026-12-28: Phase 3 AI tutor chatbot v1 backend, NO external AI key (`feature/phase3-ai-tutor`)
- Parent/student ask only from own class's published lessons + active syllabus + approved question-bank topics (extractive cited answers, key/model never served, honest not-in-material fallback, medical/religious/personal/self-harm/cheating guardrails, EN/Roman-Urdu); module `aitutor` + flag `ai_tutor` off pilot-first, teacher aggregate usage + school off switch
- Usage/cost ledger insert-only (question hash only, provider rule_based, 0 tokens/cost, ready for future provider); daily limits 20/student, 30/asker, 500/school -> 429
- Migration 0050 on isolated `fss_aitutor` DB only (full chain + downgrade/upgrade, Neon untouched); aitutor tests 3, isolation+roles+modules 48 passed, ruff/format/mypy clean, OpenAPI+TS regen; next frontend -> pwa -> security -> QA, no merge/push yet (handoff `docs/handoffs/phase3-ai-tutor.md`)

### 2026-12-28: Phase 3 Online Exams pushed live + AI quiz generator merged, Neon 0049 (`develop`)
- Online Exams snapshot push approved and done: 49 text files to GitHub AR-LMS-v2 develop `6fd7e75` (PNG screenshots excluded); live verified after Vercel deploy: API `/health` + `/health/db` 200, web login 200, `GET /api/v1/onlineexams/quizzes` unauthenticated 401 (route deployed, flag `online_exams` off); source AR-LMS/main untouched
- Merged `feature/phase3-ai-quiz-generator` (ef89bfb) into develop (merge e5186da, only PROGRESS conflict, both kept); merged-tree tests on fresh isolated `fss_release_aiquiz` DB (full chain to 0049): API aiquiz+onlineexams+questionbank+isolation+roles 50 passed, web unit aiquiz/onlineexams/nav/tenant-map/sw 79 passed
- Neon migration 0049 applied via Neon HTTP SQL batch transaction (offline-generated SQL): 0048 -> 0049, flag `ai_quiz_generator` stage off, 0 pilot tenants, 0 `questionbank` module rows, 0 drafts/generations, both ai_quiz tables RLS enabled+forced
- AI quiz snapshot-pushed 26 text files to GitHub AR-LMS-v2 develop `3e6183f` (PNG screenshots excluded); live verified after Vercel deploy: API `/health` + `/health/db` 200, web login 200, `GET /api/v1/questionbank/ai-drafts` + `/ai-drafts/usage` and `GET /api/v1/onlineexams/quizzes` unauthenticated 401 (routes deployed, flags off)
- Next owner: pilot decision (module questionbank+onlineexams on, flags question_bank + ai_quiz_generator + online_exams pilot one school)

### 2026-12-28: Phase 3 AI quiz generator frontend+pwa+security+QA READY FOR OWNER (`feature/phase3-ai-quiz-generator`)
- "AI quiz drafts" tab inside Question bank (admin+teacher, module + both flags + teacher pen only, flag off hides tab and `view=ai` falls back): plain copy (server-made drafts, no outside AI, pasted text not stored, nothing auto-approved), daily limits plain (10/teacher, 20/school, 200 drafts) + usage meter, paste text (200-20,000, live count, cleared after success) or pick a lesson of the class+subject, count/types/difficulty/marks, own draft cards with source sentence, edit, accept into bank as normal draft question / reject (two-tap, plain consequences), status filters
- PWA PASS: no-store pages/API (asserted), SW never touches `?view=ai`/drafts API/writes (explicit tests), prefetch off, no browser storage, offline writes plain-fail keeping typed text; security PASS after S1 audit redaction extended to model answers + source sentence in migration 0049 (not deployed anywhere) + deterministic draft order; residuals: no generate idempotency (retry can spend a second daily generation, copy warns), generator CPU before limit check (bounded)
- QA full gate isolated `fss_qa_aiquiz` DB (migration 0049 scratch + downgrade/upgrade, Neon untouched): API 606, web unit 75/595, tsc/eslint/ruff/mypy clean, e2e-api spec 65 6 passed 360px + desktop, screenshots 01-09 verified; cleanup flags off/0 pilots/modules disabled/0 QA rows
- Next coordinator merge/push + Neon 0049 -> owner pilot decision (module questionbank on, flags question_bank + ai_quiz_generator pilot one school; lesson picker also needs lms module+flag, paste works without); not merged/pushed (handoff `docs/handoffs/phase3-ai-quiz-generator.md`)

### 2026-12-28: Phase 3 AI quiz generator backend, NO external AI key (`feature/phase3-ai-quiz-generator`)
- Rule-based templates on our server (definition/cloze MCQ, true/false, short with source-sentence model answer) from pasted lesson/topic text or an LMS lesson; zero per-question cost, text never leaves the school, deterministic; drafts author-private, teacher edits then accepts into question bank as normal draft (bank submit/approve still applies), reject path; flag `ai_quiz_generator` off on top of questionbank module+flag
- Usage limits (Asia/Karachi day, insert-only ledger, advisory-locked): 10 generations/teacher, 20/school, 200 drafts/school -> 429; pasted source text never stored (hash + per-draft source sentence only)
- Migration 0049 on isolated `fss_aiquiz` DB only (full chain + downgrade/upgrade, Neon untouched); aiquiz tests 4, questionbank 9, isolation+roles 33 passed, ruff/format/mypy clean, OpenAPI+TS regen; next frontend -> pwa -> security -> QA, no merge/push yet (handoff `docs/handoffs/phase3-ai-quiz-generator.md`)

### 2026-12-28: Phase 3 Online Exams merged + Neon 0048; snapshot push BLOCKED on approval (`develop`)
- Merged `feature/phase3-online-exams` (6fb8a1a) into develop in release clone `AR-LMS-v2-release-exams` (merge f8c3079); snapshot push of 49 text files to GitHub AR-LMS-v2 develop NOT done: egress approval card timed out (action not performed, needs Abdul approval, do not retry unasked); source AR-LMS/main untouched
- Neon migration 0048 applied via Neon HTTP SQL batch transaction (direct Postgres egress intercepted in VM; offline-generated SQL + equivalent per-tenant role backfill): 0047 -> 0048, flag `online_exams` stage off, 0 `onlineexams` module rows, 0 quizzes, all 4 online_quiz tables RLS enabled+forced
- Live check: API `/health` + `/health/db` 200, web login 200, Super Admin 307, but `GET /api/v1/onlineexams/quizzes` 404 = code NOT deployed until snapshot push is approved and Vercel deploys; then re-verify route 401 unauthenticated
- Next owner: approve snapshot push -> live verify -> pilot decision (modules questionbank+onlineexams on, flags pilot one school)

### 2026-12-28: Phase 3 Online Exams/Quiz frontend+pwa+security+QA READY FOR OWNER (`feature/phase3-online-exams`)
- Staff `/admin/quizzes` + `/teacher/quizzes`: builder ticks approved MCQ/true-false only (key stripped server-side, live count/marks, EN/UR, duration/window), detail publish/unpublish/close + draft edit + author/office results; parent `/parent/quizzes`: window/status list, start warning, countdown from server expiry, save-on-tap + offline retry, submit confirm, score-only result; module key/nav/role labels wired, flag off
- PWA PASS: questions/answers/scores never SW-cached/stored (explicit SW tests, no-store pages+API, prefetch off, no browser storage), offline = branded page/plain retry, timer keeps running; security PASS after S1 finished attempt score-only (no questions/answers served again) + S2 parent-list expiry finalise scoped to own child
- QA full gate isolated `fss_qa_onlineexams` DB (migration 0048 + downgrade/upgrade, Neon untouched): API 602, web unit 74/587, tsc/eslint/ruff/mypy clean, e2e-api spec 64 5 passed 360px, mock e2e 100/3 skipped; screenshots 01-11 verified; cleanup flags off/0 pilots/0 module rows/0 quizzes
- Next coordinator merge/push + Neon 0048 -> owner pilot decision (modules questionbank+onlineexams on, flags pilot one school); student-login attempt still owner decision; not merged/pushed (handoff `docs/handoffs/phase3-online-exams.md`)

### 2026-12-28: Phase 3 Online Exams/Quiz backend (`feature/phase3-online-exams`)
- Quiz per class+subject built only from approved MCQ/true-false question-bank questions, snapshotted (text/options/key/marks, key audit-redacted and never served staff or parent); draft->published->closed, published frozen, unpublish only before any attempt; teacher pen `onlineexams.write` taught class+subject + own quizzes/results only, office `onlineexams.manage` branch scope; module `onlineexams` + flag `online_exams` off pilot-first
- Parent phone: published quizzes of child's current class (upcoming/open/closed window), ONE attempt per child (DB-unique, second start 409), server time limit (expiry = start + duration, capped by close time), save answers during attempt, submit auto-marks; expiry auto-marks saved answers (late payload ignored), result score/total only, no answer key
- Migration 0048 on isolated `fss_online_exams` DB only (full chain + downgrade/upgrade verified, Neon untouched, flag off/0 pilots/0 module rows/0 quizzes after); onlineexams tests 4, related isolation/roles/modules-flags 50, lms+questionbank+openapi 22 passed, ruff/format/mypy clean, OpenAPI+TS regen; next frontend -> pwa -> security -> QA, no merge/push yet (handoff `docs/handoffs/phase3-online-exams.md`)

### 2026-12-28: Phase 3 LMS basics merged + deployed (`develop`)
- Merged `feature/phase3-lms-basics` (4e858e9) into develop in release clone (merge 59cf1c0); snapshot-pushed 47 text files to GitHub AR-LMS-v2 develop `eb33456` (PNG screenshots excluded); source AR-LMS/main untouched
- Neon migration 0047 applied (0046 -> 0047 head); flag `lms_basics` stage off, 0 pilot tenants, 0 `lms` module rows, 0 lessons, `lms_lessons` RLS enabled+forced, no DELETE grant
- Live verified after Vercel deploy: API `/health` + `/health/db` 200, `GET /api/v1/lms/lessons` + `/my-lessons` + parent lessons unauthenticated 401 (routes deployed), web login + `/admin/lessons` 200, Super Admin root 307
- Next owner: pilot decision (module `lms` on + flag `lms_basics` pilot for one school); student screen still owner decision; next Phase 3 slice Online Exams/Quiz backend started separately, flag off

### 2026-12-28: Phase 3 LMS basics pwa+security+QA READY FOR OWNER (`feature/phase3-lms-basics`)
- PWA PASS: lessons never SW-cached/stored (explicit SW tests staff/parent nav+RSC+API+writes untouched, offline parent-lessons = branded offline page), no-store pages, offline writes plain-fail keep values; fix parent bottom-bar Lessons icon (was "more" dots); 360px + desktop 1280 no side scroll incl. long unbroken title
- Security PASS after fixes: S1 link validation (IP literals any spelling/bad port/backslash/control/empty labels rejected API+web, uppercase HTTPS normalised not 500), S2 staff/student API no-store, S3 duplicate student login fail-closed 403 not 500, S4 search cap 100 + parent list LIMIT 500; parent guardian scope/teacher pen/branch scope verified; residuals: teacher publishes any https link without approval (v1 design), links not checked live
- QA full gate fresh isolated `fss_qa_lms` DB (migration 0047 scratch + downgrade/upgrade, Neon untouched): API 598 passed, web unit 73 files/577, tsc/eslint/ruff/mypy clean, e2e-api spec 63 4 passed 360px+desktop (no-store asserted), mock e2e 100 passed/3 skipped; screenshots 01-06 verified; cleanup flag off/0 pilots/0 module rows/0 lessons
- Next coordinator merge/push + Neon 0047 -> owner pilot decision (module on + flag pilot one school); student screen still owner decision; not merged/pushed (handoff `docs/handoffs/phase3-lms-basics.md`)

### 2026-12-28: Phase 3 LMS basics frontend (`feature/phase3-lms-basics`)
- Staff `/admin/lessons` + `/teacher/lessons`: class/subject/status/search/mine filters, add/edit EN+UR title/description with video/PDF https links, publish/unpublish/archive (two-tap confirm, archive final/locked), teacher pickers narrowed to own slots, office manage vs teacher own-lessons only; parent `/parent/lessons` published-only grouped by subject with child switcher; sidebar Academics entry + parent tab gated module `lms` + flag `lms_basics` (off), Super Admin can switch module on, role labels `lms.view/write/manage`, no-store lesson pages
- Tests (isolated `fss_lms_basics` DB, Neon untouched, flag/module restored off, 0 lessons): web unit 73 files/577, tsc/eslint clean, e2e-api spec 63 4 passed at 360px (flag off, principal draft→publish→parent→edit→unpublish→archive, teacher own publish, accountant denied); screenshots `docs/handoffs/screenshots/phase3-lms-basics/` 01-05 verified, no side scroll
- Next pwa-mobile -> security -> QA -> owner; student screen still owner decision (no student-login area in web); no merge/push/Neon yet (handoff `docs/handoffs/phase3-lms-basics.md`)

### 2026-12-28: Phase 3 LMS basics backend (`feature/phase3-lms-basics`)
- Lessons per class+subject with external video/PDF links (https only, no upload/fetch), English/Urdu title+description, draft->published->archived (archive locks, never deleted); teacher pen `lms.write` taught class+subject + own lessons only, office `lms.manage` branch scope, published = `lms.view` branch scope; module `lms` + flag `lms_basics` off pilot-first
- Parent view (guardian link) + student view (own record, `/my-lessons`) see published lessons of the current class grouped by subject only; draft/archived never reach them
- Migration 0047 on isolated `fss_lms_basics` DB only (full chain + downgrade/upgrade verified, Neon untouched); lms tests 4, related isolation/roles/modules-flags/openapi 55 passed, ruff/format/mypy clean, OpenAPI+TS regen; next frontend -> pwa -> security -> QA, no merge/push yet (handoff `docs/handoffs/phase3-lms-basics.md`)

### 2026-12-28: Phase 3 question bank + paper maker merged + deployed (`develop`)
- Merged `feature/phase3-question-bank` (fb1b4c4) into develop with teacher-assign fix (only PROGRESS conflict, both kept); snapshot-pushed GitHub AR-LMS-v2 develop `425b023`; source AR-LMS/main untouched
- Merged-tree tests: API questionbank+isolation+roles 42 passed (fresh isolated DB, migration 0046 from scratch), web unit questionbank/nav/tenant-map/sw/class-teacher 80 passed, tsc clean (QA full gate pre-merge: API 594, web 566, e2e spec 62 6 passed)
- Neon migration 0046 applied (0045 -> 0046 head); flag `question_bank` stage off, 0 pilot tenants, 0 `questionbank` module rows, 0 qb rows
- Live verified: API `/health` + `/health/db` 200, `GET /api/v1/questionbank/questions` + `/papers` unauthenticated 401 (routes deployed), web login 200, Super Admin login 200
- Next owner: pilot decision (module on + flag pilot for one school); next Phase 3 slice LMS basics backend started separately, flag off

### 2026-12-28: Teacher-assign UX + principal demo merged, deployed, seeded live (`develop`)
- Merged `feature/teacher-assign-ux` (fd352bd) into develop, snapshot-pushed GitHub AR-LMS-v2 develop `ed9a082` (+ demo-seed Tuition-fee case fix); source AR-LMS/main untouched; Vercel web/api/admin live verified (health/db ok, test-school login 200, name unchanged "Test School")
- Test school only: modules students/attendance/fees/diary/timetable/exams/announcements on, flags teaching_assignments/staff_profile/daily_diary/timetable/exams_results/announcements/parent_portal pilot (all already on, verified in Neon 0045)
- `seed_demo_school.py` run against live test-school DB: Grade 5/6 A, 6 subjects, Ayesha/Bilal/Fatima assigned class+subject, DEMO-001..006, tuition challans Dec 2026 + Rs 3,500 cash payment, today attendance, diary, Monday timetable, First Term Exam marks published, parents-meeting announcement, parent login demo.parent1; admin password reset easy for demo handover
- Principal demo flows verified on live data: dashboard (8 students, 71% attendance, Rs 3,500 collected), students, teachers-assign chips, classes, staff, attendance, fees, diary, timetable, exams, announcements, parent view; screenshots ~/workspace/AR-LMS-v2-screenshots/demo-flow-live/ (Chromium egress to vercel.app blocked in VM, so UI verified via local web build against live Neon DB; live site HTTP-verified)
- Next owner: principal demo with admin + demo.parent1 logins handed over on WhatsApp

### 2026-12-28: Teacher-assign UX fix + principal demo seed (`feature/teacher-assign-ux`)
- Owner live test root cause: Teachers tab dead-end with `teaching_assignments` flag off, class-teacher assign only a bare Sections dropdown with no visible assigned chip, Classes cards/staff list showed no teacher/assign entry, Assigned-classes links 404 with `staff_profile` off
- Fix (web only): visible chip "Class teacher: Name" / amber "No teacher assigned" + clear Assign/Change class teacher button in Teachers + Sections tabs (works flag-off; subject part stays flag-gated), Classes card teacher chips + Assign teachers, staff list Assign classes, staff profile Assign buttons/empty chips, plain labels
- Demo seed `apps/api/scripts/seed_demo_school.py`: API-driven idempotent, school name unchanged; Grade 5/6 + sections, 6 subjects, 3 teachers assigned class+subject, 6 students DEMO-001..006, fees/challans/payment, attendance, diary, timetable, exam+marks published, announcement, parent login demo.parent1; module/flag-off flows SKIP and re-run completes them
- Tests (isolated `fss_assign_fix` DB, Neon/live untouched): web 70 files/546, tsc/eslint clean, API relevant 25, e2e-api 62 full owner flow 3 passed, 09+11+45+60 passed, principal demo walkthrough 13 screens PASS; screenshots teacher-assign-fix/ + demo-flow/
- Next coordinator: merge/deploy, enable demo modules/flags for test school only, run seed script (handoff `docs/handoffs/teacher-assign-ux-demo.md`), hand Abdul admin + demo.parent1 temp password; not merged/pushed
### 2026-12-28: Phase 3 question bank + paper maker QA READY FOR OWNER (`feature/phase3-question-bank`)
- Full gate on fresh isolated `fss_qa_qb` DB (portable Postgres 5433, migration 0046 from scratch + downgrade/upgrade, Neon untouched): API 594 passed, web unit 71 files/566, tsc/eslint/api-client clean, ruff/format/mypy clean touched, e2e-api spec 62 6 passed (360px + desktop, no-store print/key assertions), mock e2e 75 passed/3 skipped
- Linked-teacher pass done: Grade 5 pen 201 / Grade 6 untaught 404, submit, own-approve 403, paper compose/finalize/print-no-answers, UI picker narrowed to Grade 5, screenshot 09; screenshots 01-09 re-shot + visually verified
- QA fix: answer-key table 360px column squeeze (Marks/Section wrapped fragments) fixed, spec 62 re-run 6 passed; cleanup flag off/0 pilots/0 module rows/0 qb rows, not merged/pushed
- Next coordinator merge/push + Neon 0046 -> owner pilot decision (module on + flag pilot one school)

### 2026-12-28: Phase 3 question bank security re-review PASS S1-S3 (`feature/phase3-question-bank`)
- S1 draft key author/approver-in-branch only (non-author manage 404), final manage/approve-in-branch, view-only 403, approve-only works, web link mirrors; S2 one paper-row `FOR UPDATE` lock order (metadata/composition/finalize, re-read under lock) + status-guarded writes + question PATCH 409 on 0 rows; S3 composition weighted `1+(sections+questions)//10` of 60/min (max 53, 20th 20-section replace 429) — all verified in code, no regression/new hole
- Re-ran limiter/weight probes + web rules 17 passed; API DB suite not re-run (fix reported questionbank 9 + related 84 isolated DB); docs only, flag stays off, not merged/pushed, Neon untouched
- Residuals for QA/owner: S3 counts new rows only (emptying pre-built max drafts = 1 credit each, one-minute delete burst possible, sustained ~1k audit rows/min; follow-up `max(old,new)`); approve-only final key by id without detail/list (intentional); earlier residuals stand
- Next QA (spec 62 incl. no-store assertions, linked-teacher pass if possible) -> owner

### 2026-12-28: Phase 3 question bank security fixes S1-S3 (`feature/phase3-question-bank`)
- S1 draft answer key now author/approver-in-branch only (non-author manage 404), final key manage/approve-in-branch, view-only 403, approve-only allowed; web key link mirrors API
- S2 paper-row `FOR UPDATE` lock first in metadata/composition/finalize (re-read under lock, finalize judges locked composition), status-guarded metadata update, question PATCH 409 on 0 rows; held-lock race tests (finalize vs replace, empty vs finalize, submit vs edit)
- S3 composition PUT weighted `1+(sections+questions)//10` of 60/min write budget (max paper 53, fits fresh window; repeated 20-section replaces 429 on 20th) via weighted `FixedWindowLimiter`
- Tests isolated `fss_questionbank` DB only (Neon untouched, flag off/0 pilots/0 qb rows after): questionbank 9, related isolation/flags/roles/openapi/hardening 84, namaz+hardening 30, web rules 17, tsc/eslint/ruff/mypy clean touched, OpenAPI+TS regen; next security re-review -> QA, no merge/push

### 2026-12-28: Phase 3 question bank + paper maker pwa-mobile PASS (`feature/phase3-question-bank`)
- Answers/papers never cached/stored: SW allowlist verified + explicit tests (admin/teacher list/review/composer/print/answer-key nav, RSC, API, POST all untouched), `Cache-Control: no-store` headers for both question-bank areas (incl. print/key/RSC), `prefetch={false}` on every question-bank link so answers are not pulled into router cache unvisited, no local/session/IndexedDB storage; offline writes plain-fail on same screen (keepOnFailure, values kept, nothing queued)
- 360px/print fixes: composer reorder buttons 44x44, `.qb-sheet` overflow-wrap anywhere (long unbroken word/model answer cannot push sheet sideways/off page; 30-question harness 360 no h-scroll, A4 PDF 3 pages clean breaks); touch targets/16px fields already 44px, print shell hidden A4 portrait
- Web 71 files/565 tests, tsc/eslint clean; e2e spec 62 gained no-store assertions on print/answer-key for QA run (not re-run here, isolated DB stack); next security -> QA, no merge/push, Neon untouched

### 2026-12-28: Phase 3 question bank + paper maker frontend (`feature/phase3-question-bank`)
- Academics sidebar (module+flag gated, staff only), questions list/filter class/subject/topic/difficulty/status, create/edit EN/UR MCQ/true-false/short/long with correct/model answer, submit/withdraw, approve/reject queue (never own), papers list/create, composition picker approved-only with sections/reorder/marks override/live total, finalize lock, A4 student print with school logo/colours and no answers, separate staff answer-key print; 360px + translatable
- Web 70 files/560 tests, tsc/eslint clean, e2e-api spec 62 **6 passed** on isolated `fss_questionbank` DB (flag/module restored off, 0 qb rows, Neon untouched), screenshots `~/workspace/AR-LMS-v2-screenshots/phase3-question-bank/` 01-08; next pwa-mobile -> security -> QA, no merge/push yet

### 2026-12-28: Phase 3 question bank + paper maker backend (`feature/phase3-question-bank`)
- English/Urdu questions (MCQ/short/long/true-false, topic/difficulty/marks, options + staff-only correct/model answer, audit-redacted), approval draft->pending->approved/rejected (author never approves own, DB check too), duplicate guard (normalised-text hash unique per class+subject), papers composed in sections from approved questions only, total/section marks computed, print data carries no answers, separate staff answer key; module `questionbank` + flag `question_bank` off pilot-first, no parent/student route
- Migration 0046 on isolated `fss_questionbank` DB only (full chain + downgrade/upgrade verified, Neon untouched); questionbank tests 6, related isolation/flags/roles/openapi 58 passed; next frontend -> pwa -> security -> QA, no merge/push yet

### 2026-12-28: Owner feedback build merged + deployed (`develop`)
- Professional left sidebar nested groups + top bar/breadcrumbs school portal + Super Admin, password eye every field, academics tabs Classes/Sections/Subjects/Teachers + guided stepper, Teachers nav, Staff easy-open + Assigned classes, school domains (Super Admin Settings dynamic base/pattern/custom verify, auto subdomain, custom host resolution, ?school= preserved)
- Pipeline frontend->pwa PASS->security SEND BACK S1-S6->fix->security PASS->QA READY (API 584, web 543, mock e2e 100, e2e-api 31); merged develop pushed `b3467a7`, Neon 0045 applied (base unset, custom switch off), live verified health/db + domains settings 401 + logins 200; test-school admin password reset easy for owner retest

### 2026-12-28: Combined shell+domains QA READY FOR OWNER (`feature/phase2-school-domains-ui`)
- Full gate on isolated `fss_qa_shell_domains` DB (portable Postgres 5433, migration 0045 fresh + downgrade/upgrade, Neon untouched): API 584 passed, web unit 69 files/543, tsc/eslint clean, mock e2e 100 passed/3 skipped, e2e-api 09+11+45+60+61 31 passed (new API-mode specs 60 shell/eye/academics/staff + 61 domains/settings/custom-host with stubbed DNS)
- Verified: nested sidebar/active/collapse/drawer, topbar search/bell/breadcrumbs, Super Admin shell, password eye all fields, academics tabs/stepper/Add/class→sections, Teachers nav, staff View + Assigned classes add/remove, domains base/pattern/example/backfill, auto subdomain, custom pending TXT/verify/activate, duplicate/reserved blocked, ?school= unchanged + cannot switch on school domain, custom/platform host resolution + manifest, flag/permission gating; screenshots ui-shell 01-17 + domains 01-05 desktop/360 visually verified
- QA fixes: assigned-classes long pill wrapped (360 h-scroll), breadcrumb Settings/Settings duplicate deduped, demo switcher hidden on school domains, spec 11 drawer nav; cleanup switch off/base restored/flags off/0 QA rows
- Next coordinator merge/push + Neon 0045 -> owner (domain purchase/DNS/Vercel/env sync per runbook, custom switch stays off); not merged/pushed/deployed

### 2026-12-28: Combined shell+domains security re-review PASS S1-S6 (`feature/phase2-school-domains-ui`)
- S1 shared validator both paths (settings+env namespaces, deployment/platform hosts) + creation custom switch-gated pending-TXT, no fake verified_at, platform subdomain active+primary; S2 shared/public-suffix apexes rejected as custom/base + settings pattern-vs-deployment and deployment-vs-school-domain 409s; S3 disabled school backfills disabled; S4 DNS one total 3s deadline; S5 host selection no-secret fail-closed null, slug unchanged; S6 web shared suffixes mirror API incl. amazonaws/azurewebsites — all verified at `2c4ee2f`, no regression/new hole
- Re-ran web internal-tenant unit 11 + API validator/normaliser probes; API DB suite not re-run (fix reported domains 15 + related 94 isolated DB, web 543); docs only, Neon untouched, untracked owner files excluded
- Residuals for QA/owner: SA trusted/old hosts/disabled-verified re-activate/pending squat/per-instance limiter; curated PSL gaps (sch.uk/gov.uk pass, TXT still required); future-slug pattern host = deployment host not refused at creation (SA-only, follow-up guard recommended); no-base creation custom = pending only fail-closed; switch gates add/creation only; shared apex itself fail-closed on web; env hosts must stay bare ASCII
- Next QA (API-mode 0045 stack, custom-host manifest/offline) -> owner; not merged/pushed/deployed, custom domains switch stays off

### 2026-12-28: Combined shell+domains security fix S1-S6 (`feature/phase2-school-domains-ui`)
- S1 shared custom-host validator for add-custom + school creation (settings AND env base namespaces + deployment/platform hosts blocked, creation custom gated on switch and recorded pending-TXT with no fake verified_at, platform subdomain active+primary); S2 shared-hosting/public-suffix apexes (vercel.app, github.io, amazonaws.com, co.uk, edu.pk, com.pk) rejected as custom/base domain + settings PUT 409 pattern-host vs web/api/admin/platform collision; S3 base change backfills disabled for a school with no active domain; S4 DNS one total 3s deadline (UDP junk + CNAME + TCP drip); S5 web host selection without secret fails closed null (slug unchanged); S6 web shared-host list mirrors API incl. amazonaws/azurewebsites
- Tests: API domains 15 + related 94 passed on isolated `fss_domains_secfix` DB (Neon/main local untouched), web 69 files/543, tsc/eslint full clean, ruff/format clean touched, mypy clean touched (2 pre-existing test_platform errors); runbook + new-school hint updated, OpenAPI/TS regenerated
- Next security re-check -> QA; not merged/pushed/deployed, custom domains switch stays off

### 2026-12-28: Combined shell+domains security SEND BACK S1-S6 (`feature/phase2-school-domains-ui`)
- S1 Medium env-base namespace claimable as custom + creation-asserted custom bypasses switch/TXT/blocked-suffix validation with false verified_at; S2 Medium shared-hosting/public-suffix apexes (vercel.app, co.uk, edu.pk) accepted as custom/base domain + pattern host can collide with web/api/admin/platform host; S3 Low base change resurrects all-disabled school; S4 Low DNS verify junk-flood/drip can hang holding DB transaction (no total deadline); S5 Low custom-host forwarding with no secret returns {} (API Host) not fail-closed; S6 Low web shared-host list misses amazonaws/azurewebsites
- Checked OK: duplicate/reserved, token hash+expiry+redacted audit, DNS resolver-only no SSRF/rebinding, resolve_tenant pending/disabled blocks + suspended 403, ?school= stripping, settings auth/audit/no secrets, password eye, nav gating with API recheck, assigned-classes permissions/masking, SW allowlist cache; web targeted 73 tests passed, docs only, Neon untouched
- Next backend fix S1-S4 + frontend S5-S6 -> security re-check -> QA; not merged/pushed/deployed, custom domains switch stays off

### 2026-12-28: Combined shell+domains pwa-mobile PASS (`feature/phase2-school-domains-ui`)
- 360px PASS after layout/PWA fixes: drawer nav item/child links 40/36→44px, academics/staff-assigned small actions 36→44px, stepper phone arrows hidden, secret-value eye cannot be pushed off-screen, long-host wrapping in domain result/confirm/guidance; topbar search full-width row + bell 44px, academics tabs 2x2, domain settings/card stack no h-scroll, parent bottom nav unchanged
- Custom-host PWA was broken (hostname shell key rejected by SW slug check: no offline shell, push icon `/manifest/host/...`): SW now accepts slug-or-hostname, precaches hostname offline/manifest/icons, sign-out keeps hostname shell via `ownerSchoolKey()`; SW still allowlist-only, platform/academics/domain screens never cached
- Web 69 files/542 tests, tsc/eslint clean, mock e2e specs 60+61 11 passed/3 skipped; not merged/pushed, Neon untouched; next security -> QA (API-mode custom-host manifest/offline on 0045 stack)

### 2026-12-28: Phase 2 school domains frontend (`feature/phase2-school-domains-ui`)
- Merged UI shell (`081df32`) + domains backend (`256538e`, merge `7d9baae`, PROGRESS both kept); Super Admin Settings → Domains live in the grouped sidebar (base domain/pattern with fatimaschool.fslms.com example, env-vs-saved source, custom switch, display-only deployment/hosting + SSL, wildcard/Vercel guidance, no secrets, base-change confirmation + backfill result)
- School Domains card: automatic platform subdomain, status chips, add custom with one-time TXT _fss-verify + CNAME/ALIAS copy records/token, Verify now plain results, activate/deactivate/primary/remove/regenerate with confirmations, audit hint; web custom-host tenant picking (exact host forwarded secret-guarded, ?school= kept on shared hosts and cannot switch schools on a school domain, platform isolation + unknown-host not-found preserved, SCHOOL_WEB_HOSTS for extra shared hosts)
- Web 69 files/538 tests, tsc/eslint clean, mock e2e full suite 100 passed/3 skipped (spec 61 new), screenshots 01-05 desktop+360 in ~/workspace/AR-LMS-v2-screenshots/phase2-school-domains/; not merged to develop/pushed, Neon untouched; next pwa -> security -> QA (API-mode run on 0045 stack)

### 2026-12-28: UI shell + password eye + academics tabs (`feature/ui-shell-password-eye`)
- Owner live feedback: grouped left sidebar (Overview/People/Attendance/Fees & finance/Academics/Exams/Communication/Settings; platform grouped + Settings domains placeholder) with expand/collapse, mobile drawer, top bar search/bell/user, breadcrumbs; parent bottom-nav unchanged; show-password eye on every password field + temp-password displays
- Classes & subjects tabs Classes/Sections/Subjects/Teachers with Session→Class→Section→Subject→Teacher stepper, plain Grade labels, one Add per tab, class card opens sections; People nav Teachers + Staff (View button); staff profile Assigned classes (class teacher + subject add/remove, existing APIs/flag)
- Web 68 files/520 tests, tsc/eslint clean, mock e2e 94 passed/3 skipped (spec 60 new), screenshots 01-17 in ~/workspace/AR-LMS-v2-screenshots/ui-shell/; not merged/pushed/deployed — coordinator releases (domains branch, test credentials, live deploy + WhatsApp retest)
### 2026-12-28: Phase 2 school domains backend (`feature/phase2-school-domains`)
- Super Admin domain/deployment settings (platform base domain + pattern, custom-domain switch, hosting/web/api/admin display hosts, deployment/SSL status+notes, no secrets), auto school subdomain on creation + backfill on base save, verified custom domains (TXT proof, pending/verified/active/disabled, only active routes), tenant resolution exact-row-first + pattern fallback; current Vercel hosts and ?school= links unchanged, custom domains off by default
- Migration 0045 on isolated `fss_domains` DB only (downgrade/upgrade verified, Neon untouched); domains tests 10, related suites 89 passed; runbook `docs/domains-runbook.md` (wildcard DNS, Vercel attach/SSL, env sync = owner steps when domain bought); next frontend -> pwa -> security -> QA, no merge/push yet

### 2026-12-28: Phase 2 namaz tracker merged + deployed (`develop`)
- Parent gentle prayer log (Fajr-Isha prayed/missed/qaza, week/month, streak, no shaming/ranking/ruling content), teacher aggregate-only summary school opt-in suppressed below 5 participating families, office settings; module `namaz` + flag `namaz_tracker` off pilot-first, audit redacts prayer/status/date, SW never caches
- Pipeline backend->frontend->pwa PASS->security SEND BACK S1-S3->fix->security PASS->QA READY (API 569, web 508, e2e spec 59 4 passed); merged develop, pushed `a9bc840`, Neon 0044 applied, live verified flag off (namaz settings/class-summary 401 unauth, health/db + admin login 200)

### 2026-12-28: Phase 2 namaz tracker QA READY FOR OWNER (`feature/phase2-namaz-tracker`)
- Full API 569 passed, web 66 files/508 passed, e2e-api spec 59 4 passed (360px) + desktop 1280px pass, screenshots 01-12 verified (gentle streak/summary no missed-shaming, week/month, teacher disabled + suppressed aggregate, office settings); flag off hidden/404 verified, cleanup flag off/0 pilots/0 QA rows on isolated `fss_namaz` DB, Neon untouched
- QA fixes: prayer row shows only latest action's note (clear+re-mark stacked two "Saved"), spec 59 shot helper waits network-idle (skeleton capture); next coordinator merge/push + Neon 0044, owner pilot decision

### 2026-12-28: Phase 2 namaz tracker security re-review PASS S1-S3 (`feature/phase2-namaz-tracker`)
- S1 suppression >=5 participating incl. enrolled null + truthful copy, S2 write/summary limiters + no-op audit, S3 log_date body-only all verified at 405e1b2; no regression/new hole; residuals: threshold differencing, per-instance limiter, student_id/anchor-date in URLs
- Docs only, flag stays off, not merged/pushed, Neon untouched; next QA (spec 59 suppressed state) -> owner

### 2026-12-28: Phase 2 namaz tracker security fix S1-S3 (`feature/phase2-namaz-tracker`)
- S1 teacher aggregate suppressed whole (nulls + `suppressed`) below 5 participating families, plain "too few families" card + truthful office/teacher copy; S2 per-(tenant,user) rate limits (writes 30/min shared, class-summary 60/min, plain 429 + web copy) and no-op upserts write no audit row; S3 `log_date` moved from URL path into PUT/clear request bodies, OpenAPI/TS client regenerated, web actions + spec 59 updated (suppressed-state expectation)
- Tests: namaz 7 + related API 83 passed (isolated `fss_namaz` DB), web 508 passed, tsc/eslint/ruff/format/mypy clean on touched; flag stays off, not merged/pushed, Neon untouched; next security re-check -> QA

### 2026-12-28: Phase 2 namaz tracker security SEND BACK (`feature/phase2-namaz-tracker`)
- S1 High small-cohort teacher aggregate re-identification (participating=1 = exact child count; suppress below 5), S2 Medium no write rate limit (audit-log flood), S3 Low log_date+student_id in URL path leak to access logs; tenant/RLS, guardian-link, gating, audit redaction/clear-scrub, no-store/SW, window, accountant-none all checked OK
- Docs only, flag stays off, not merged/pushed, Neon untouched; next backend/frontend fix S1-S3 -> security re-check -> QA

### 2026-12-28: Phase 2 namaz tracker pwa-mobile PASS (`feature/phase2-namaz-tracker`)
- 360px/offline fixes: Namaz bottom tab moved into the daily cluster (was off-screen in a crowded 12-tab bar), day-dots no longer squish, prayer/clear/settings writes fail plainly offline on the same screen (keepOnFailure, nothing queued/stored, no optimistic mark) with a Saving note; SW verified network-only for namaz (RSC/API/POST untouched, offline nav → branded offline page) with explicit tests; manifest/install untouched
- Web 508 passed (66 files, +3 namaz offline), tsc/eslint clean on touched; flag stays off, not merged/pushed, Neon untouched; next security → QA

### 2026-12-28: Phase 2 namaz tracker frontend (`feature/phase2-namaz-tracker`)
- Parent `/parent/namaz` (child picker, gentle summary/streak, week+month grids, 5-prayer Prayed/Missed/Qaza toggles + clear, 7-day edit window, older view-only), teacher aggregate-only summary (plain disabled message when off), office teacher-summary switch at `/admin/namaz`; module+flag gated nav/routes (parent also `parent_portal`), `namaz` in web MODULE_KEYS, translatable `namaz.*` copy, no shaming/ranking
- Web 505 passed (namaz rules 11 + nav 1 new), tsc/eslint clean on touched; e2e-api spec 59 written for QA (not run); flag stays off, not merged/pushed, Neon untouched; next pwa-mobile → security → QA

### 2026-12-28: Phase 2 namaz tracker backend (`feature/phase2-namaz-tracker`)
- Parent prayer log for linked child (today + past 7 days, gentle weekly counts + streak, no ranking/shaming); office switch gates teacher aggregate-only class summary (default off); module `namaz` + flag `namaz_tracker` off, migration 0044, audit redacts prayer/status/day, clear scrubs status
- Backend done on isolated local DB `fss_namaz` (Neon untouched, not merged/pushed): namaz tests 6, related isolation/flags/roles/guards/openapi 71 passed; next frontend → pwa → security → QA (see docs/handoffs/phase2-namaz-tracker.md)

### 2026-12-28: Phase 2 teacher-parent chat merged + deployed (`develop`)
- In-app chat parent↔class/subject teacher/office about linked child only, unread/Seen, quiet hours, report/block/moderation, push queue; module `chat` + flag `teacher_parent_chat` off pilot-first, no student chat, text-only v1
- Pipeline backend→frontend→pwa PASS→security SEND BACK S1-S7→fix→security PASS→QA READY (API 562, web 493, e2e spec 58 6 passed); merged develop, pushed `dff6e56`, Neon 0043 applied, live verified flag off

## Current status
- **Phase:** 1. M1 slices done; demo-sprint cores of M2/M3/M4 done; deferred M4 fee items done; rest of M2/M3 in progress
- **Now:** demo sprint + `m4-demo-fixes` READY FOR OWNER (see [docs/demo-sprint.md](docs/demo-sprint.md)). M4 deferred slices `m4-fees-discounts`, `m4-fees-reports`, `m4-fees-pdf` and `m4-fees-integrity` (nightly check, R4.6) all READY FOR OWNER. M3 `m3-staff-attendance` READY FOR OWNER; M2 `m2-import`, `m2-owner-decisions`, `m2-parent-login`, `m2-class-parent-logins` READY FOR OWNER. M5 `m5-parent-views` (parents see attendance and fees) and M3 `m3-attendance-alerts` (phone alerts to parents) READY FOR OWNER. M3 `m3-leave-requests` (parent asks, school decides) READY FOR OWNER. M3 `m3-offline-attendance` (teacher save-queue, flag `attendance_offline` off) READY FOR OWNER on `feature/m3-offline-attendance` in AR-LMS-v2. M3 `m3-staff-leave` (staff ask, office decides, flag `staff_leave` off) READY FOR OWNER on `feature/m3-staff-leave` (stacked on offline attendance). M2 `m2-registration-wizard` (4-step student registration, flag `registration_wizard` off) READY FOR OWNER on `feature/m2-registration-wizard` (stacked on staff leave). M2 `m2-staff-profile` (staff profile page + email/address + masking, flag `staff_profile` off) READY FOR OWNER on `feature/m2-staff-profile` (stacked on registration wizard). M2 `m2-teaching-assignments` (subject teacher per section+subject, teacher My classes, profile Teaches, flag `teaching_assignments` off) READY FOR OWNER on `feature/m2-teaching-assignments` (stacked on staff profile). M5 `m5-admin-dashboard` (real admin dashboard: people/attendance/fees KPIs, flag `admin_dashboard` off) READY FOR OWNER on `feature/m5-admin-dashboard` (stacked on teaching assignments). M5 `m5-announcements` (office posts whole-school/branch/class/section/role notices, targeted parent + staff-inbox lists, scheduled publish, flag `announcements` off on top of the module) READY FOR OWNER on `feature/m5-announcements` (stacked on admin dashboard). M5 `m5-parent-pwa` (parent bottom-nav + offline shell + branded install, flag `parent_pwa` off on top of `parent_portal`) READY FOR OWNER on `feature/m5-parent-pwa` (stacked on announcements) — last M5 slice. All eight stacked slices (`m3-offline-attendance` → `m5-parent-pwa`, migrations 0024–0031) merged into `develop` 2026-12-27 on owner instruction; every feature flag stays off. **Next:** M6 production + pilot (owner decisions: server/deploy, pilot school)
- **Owner decisions pending:** (1) may a principal grant/remove the admin role (now yes, R2.3 same level; security L1)? (2) keep login counters (`last_login_at`, `failed_login_count`) out of the `users` audit log? (3) should branch-scoped staff with `users.view` see only their branch's users, and should phones be masked (R8)? (now: whole school, unmasked; `m1-school-ui` security L3)
- **Branch:** `feature/m3-leave-requests` ← `feature/m3-attendance-alerts` ← `feature/m5-parent-views` (parent views + merged class logins) ← `feature/m2-class-parent-logins` ← `develop` = `feature/m2-parent-login` (parent logins + merged `feature/m2-owner-decisions`) ← `feature/m2-import` (student import + merged `feature/m3-staff-attendance`) ← `feature/m4-fees` ← `feature/m2-academics` ← `feature/m1-auth` ← `feature/phase-0b-foundation` ← `feature/phase-0a-prototype`. Owner wants every finished phase on GitHub (2026-12-25) and pushes it; up to `m2-import`, `m3-staff-attendance` and `m2-parent-login` is pushed, `m2-class-parent-logins`, `m5-parent-views`, `m3-attendance-alerts` and `m3-leave-requests` are not
- **Blocked on owner:** `git push` of `feature/m2-class-parent-logins`, `feature/m5-parent-views`, `feature/m3-attendance-alerts` and `feature/m3-leave-requests`; three `VAPID_*` values in `.env` (and empty in `.env.example`) for phone alerts; check that the untracked `.env.example` holds no real secrets before it is committed (agents may not read it)

## Phase checklist
- [x] Phase 0A: clickable UI prototype approved by owner (2026-12-22)
- [x] Phase 0B: backend foundation (tenant middleware, RLS, audit, leak test, CI); testing deploy after M1
- [ ] M1: Auth, roles, branches
- [ ] M2: Academics & people
- [ ] M3: Attendance + parent alerts
- [ ] M4: Fees
- [ ] M5: Dashboard + parent PWA v1
- [ ] M6: Production + pilot
- [ ] Phase 2
- [ ] Phase 3

## Open items carried forward
**Before any non-local deploy:** `m2-parent-login` security: S1 pass the real visitor address from our edge (trusted only from that peer, API port private) and count waiting logins per address across all schools (today every visitor looks like the web server, so 20 waiting logins is a whole school's cap and 200 the total); S2 per-IP limit at the edge for all requests (not only sign-in, incl. the web's `/login`) plus a limit per signed-in user: one parent's 60 parallel reads slow every school (`m5-parent-views` V1); platform: encrypt TOTP secrets at rest (M1), locked-email 429 leak / lock DoS (L2), set `PLATFORM_HOST` (no trailing dot), keep the platform service behind VPN/IP allow-list, CORS explicit origins (see `docs/handoffs/m1-platform-api.md`); add `FSS_PLATFORM_PASSWORD`, `PLATFORM_DATABASE_URL`, `PLATFORM_JWT_SECRET` to `.env.example` (owner); `m1-auth` security M3 per-IP rate limits on login/forgot/reset + invalidate older reset links; L1–L5 and the two re-check lows (dummy hash at startup, login `lock_timeout`), see `docs/handoffs/m1-auth.md`; C2 school from visited host only + trusted host forwarding (see `docs/handoffs/0b-api-client.md`); C4 close `/docs`, `/redoc`, `/openapi.json` outside local; S1/S2 pin CI actions by SHA + `persist-credentials: false`; S4 narrower Makefile export; SecretStr DB URL; Redis password.

**M4/attendance open items:** per-user limit on CSV downloads (before go-live); deploy: run migration 0012 with the API outside school hours, set `LOGO_BASE_URL` for production, Pango in the image, size the server for class PDFs; DB-level guard on attendance `section_id`; stale role page can restore a removed right (`iam.py`); effect of a branch transfer on reports + store branch on challans/payments; generate does not re-check previewed amounts; defaulters not paged; one class print per school at a time; a closed browser does not stop a PDF render; Urdu names small/light on PDFs; browser Back drops unsaved attendance taps; module `students` off sends office users to `/teacher`; no school theme/branding settings screen yet. **Fee check:** separate `fss_worker` DB role and a private, password-protected Redis before the first live school (security S7, S3); keep the PgBouncer pool well above the number of parallel checks (R1); no way to mark a counter gap as explained (R2); Arq is in maintenance-only mode, review before adding more jobs; late-approved discount wording; `auth unavailable` seen once under heavy load, not reproduced; no alert outside the app.

**Import / staff attendance open items:** on routes with the short lock wait any lock over 2.5 s says "an import is running"; attendance is refused with that message for the seconds an import runs (idea: a weaker section lock); import slows as the school grows (12 → 26 s at ~20,000 students); fee reports may wait for worker threads (not measured); at deploy: proxy body and time limits, DB pool vs. processes × import turns; feature flags for import and staff attendance before the first live school (R9; parent logins have `parent_portal`); imported rows in backups (retention); nightly jobs do not catch up after downtime; night shifts across midnight, leaving dates and holidays not supported; out of scope: second guardian, XLSX, updating existing students by file. Specs 11/14 need `PLATFORM_URL` on a private stack.

**Import lows (owner):** semicolon file gets an unclear message; Excel plain "CSV" turns Urdu into "????" and still says Ready; a phone without its leading zero is accepted; searched names are in API access logs.

**Parent login open items (low):** an admin-disabled login can be re-enabled by the office, and a guardian record can be edited into another person while the login stays (P8); a parent with children in two families gets two logins; a guardian unlinked from their only child is on no student page (relink from a sibling); queue limits are per process; `POST /users` and platform login still hash while holding a DB connection; no offline page or bottom nav for parents yet (M5).

**Parent views open items (low):** parent PDF lane answers 503 when parents of several schools print at once, resize before many schools (V3); if a token is revoked early the chosen child is lost (W1, accepted); attendance shows the current session only.

**Attendance alerts open items (low):** real phone test; school icon is redrawn on every request and an Urdu/emoji short name may fetch a font from outside (W3, before go-live); no "turn off on all my phones" (L5); a worker without the private key is not shown to the office; ten schools with hanging pushes at once fill the send slots; `pillow` CVE-2026-137940 has no fixed version yet; clearing a mark sends no correction (no screen can clear one).

**Leave requests open items (low):** a teacher who is also a parent is recognised by login, phone or CNIC, so with none of these on record they could decide their own child's request, and the refusal lets staff guess a match (N1); after sign out the old page's data stays in the browser document until a full reload, not on screen (N4); run `ANALYZE` after a bulk import or restore (L4); leave reasons stay in `audit_log` (retention, owner); a request for a child not yet enrolled cannot be decided; `test_parallel_resets_leave_other_schools_alone` and spec 40 are timing-sensitive on a busy PC. Delete by hand: `apps/api/tests/env.sh`, `apps/web/e2e-api/fake-push/cacert.pem/` (worktree `m5-parent`).

**Lead defaults 2026-12-26, owner may change:** alert text has a time only when saved before 11:00; alert rows are kept 90 days; no alert for leave.

**Answered 2026-12-25 (RULES R11):** cap, discount reasons, reversals, family slip, staff attendance and its report. Still open: only principal/admin approve discounts, never their own request; a one-branch manager sees the whole school's student count.

**Owner questions:** product name (placeholder `FSS LMS` in `apps/web/lib/platform.ts`); may accountants register students (now yes); may schools read audit history (now no).

**Later (non-blocking):** slice 3 must call `seed_system_roles` when creating a school (+ test); `m1-school-ui` lows (cap unknown API error text; per-permission branch scope; user display name, `/users` paging, single-session GET); e2e leaves "E2E …" branches/roles/sessions in al-noor (SQL DELETE blocked by `audit_stamp`; current session is an E2E one); `make seed` doesn't reset dev users' password/lock (optional backend change); delete untracked `apps/web/pw.manual.tmp.config.ts` (QA temp file; agents can't `rm`); `pnpm e2e:api` webServer timeout (240 s) too short on this machine; API-mode e2e can't run twice in a row (locks `city-grammar/principal`, changes dev passwords, creates schools/plans/flags the API can't delete): needs a dev reset script; spec 05 failed once at the TOTP step (not reproduced); delete unused `apps/web/components/area-home.tsx`; `/health/db` timeout when Postgres is down behind PgBouncer; platform audit log for module/flag changes (M1 slice 3); a11y notes in `0a-*` handoffs.

---

## Log (current milestone)

### 2026-12-28: Phase 2 teacher-parent chat QA (`feature/phase2-teacher-parent-chat`)
- QA **READY FOR OWNER** on head `6eecf5c` + QA fix `5c85fa6`, flag/module OFF, not merged/pushed/deployed, Neon untouched (isolated local DB `fss_chat`, portable Postgres 5433): full API **562 passed**, web **64 files / 493 passed**, tsc/eslint/api-client clean, ruff/format/mypy clean on chat-touched files (pre-existing repo-wide ruff/format/mypy errors in untouched certificates/logo/test files left as-is), e2e-api spec 58 **6 passed** (360px) + desktop 1280px pass, screenshots 01–19 in `~/workspace/AR-LMS-v2-screenshots/phase2-teacher-parent-chat/` verified visually (parent contacts/thread, teacher inbox/thread, office moderation/settings/reports, no side scroll).
- QA found + fixed 5 small defects: resolve-report confirmation never showed (list re-render unmounted the form; now redirects with a notice), block/unblock confirmation said the opposite action, parent contacts duplicated pill text as subtitle, "1 open reports" grammar, spec 58 first-run cleanup parsing (empty SELECT read as tenant id). Cleanup verified: flag `off`, 0 pilots, 0 `chat` module rows, 0 chat rows/QA users. Handoff: `docs/handoffs/phase2-teacher-parent-chat.md`. Next: coordinator merge/push + Neon `0043`, owner pilot decision; staff push-subscribe UI still missing (residual).

### 2026-12-28: Phase 2 teacher-parent chat security re-review (`feature/phase2-teacher-parent-chat`)
- Security re-review **PASS** on fix commit `9c1590a`, flag/module OFF, not merged/pushed/deployed, Neon untouched: S1–S7 verified closed in code + tests (branch-keyed threads/old history, inactive staff 404, party-only Seen, push claim eligibility, report dedupe + 10/hour limiter + moderator open-report count + push coalescing, manage-only office role, moderation notice); no regression/new hole in the fix diff. Residuals for owner/QA in handoff (deduped repeat reason discarded, claimed/sent push can ring once more per worker cycle, old-branch block/reports stay old-branch and new thread starts unblocked, office Seen can un-see on manage revocation, staff push-subscribe UI still missing).
- Probes rerun: chat API 14 passed, isolation/flags/roles/guards/openapi 64 passed, web chat/nav/SW/tenant-map 5 files/56 passed, ruff/format/mypy + eslint/tsc clean, unique-index definitions checked on isolated `fss_chat`. Handoff: `docs/handoffs/phase2-teacher-parent-chat.md`. Next: QA spec 58 + screenshots → owner; pilot only after QA READY.

### 2026-12-28: Phase 2 teacher-parent chat security fixes S1–S7 (`feature/phase2-teacher-parent-chat`)
- S1–S7 fixed, flag/module OFF, not merged/pushed/deployed, Neon untouched: S1 branch in one-thread unique indexes + get-or-create/contacts on current branch, old-branch threads read-only history (transfer test); S2 inactive staff lose teacher threads (404); S3 moderation out of staff inbox scope, party-only mark-read/report + party-only Seen receipt; S4 push worker rechecks recipient eligibility at claim (parent link/role/`parent_portal`, teacher assignment/`chat.view`, office `chat.manage`); S5 report dedupe (API + partial unique index) + 10/hour limiter, moderator `open_report_count`, push coalesced per recipient+conversation; S6 `chat.manage`-only office role works inbox/settings GET (`chat.view` OR `chat.manage`); S7 "school office can read these conversations for safety" line on parent + teacher screens. Migration 0043 amended in place (never deployed), downgrade→upgrade verified on isolated `fss_chat`.
- Tests: chat API 14 passed (6 new), related API 78 + 31 passed, web 64 files/493 passed, ruff/format/mypy + tsc/eslint clean touched, OpenAPI/TS client regenerated. Handoff: `docs/handoffs/phase2-teacher-parent-chat.md`. Next: security re-review → QA spec 58; no pilot until re-review passes.

### 2026-12-28: Phase 2 teacher-parent chat security (`feature/phase2-teacher-parent-chat`)
- Security **SEND BACK** to coordinator, flag/module OFF, no code changed: S1 Medium branch transfer leaves old-branch office/moderator in charge of the live office thread (unique indexes ignore branch; new branch blind), S2 Medium inactive staff still read own teacher threads (`own.active` unchecked), S3 Medium moderator mark-read fakes parent "Seen", S4 Medium-low push worker does not recheck recipient eligibility/`parent_portal` at claim, S5 Medium-low unlimited report spam + per-message push amplification (no dedupe/coalescing), S6 Low `chat.manage`-only office role 403s on inbox/settings GET, S7 Low moderation visibility not disclosed on parent/teacher screens.
- Passed: no student chat, parent link + live teacher eligibility rechecked on send, branch-scoped office/moderation, school-wide settings PUT, module+flag (+`parent_portal`) gating every route/nav, RLS/composite FK/leak rows, immutable messages, audit redaction, text-only/no attachments, XSS-safe rendering, capped paging, send rate limit, generic quiet-delayed push + strict SW URL/tag validation, chat never cached. Probes: web chat/nav/SW 50 passed. Handoff: `docs/handoffs/phase2-teacher-parent-chat.md`. Next: coordinator fixes S1–S7 → security re-review → QA spec 58; not merged/pushed/deployed, Neon untouched.

### 2026-12-28: Phase 2 teacher-parent chat PWA-mobile (`feature/phase2-teacher-parent-chat`)
- PWA-mobile PASS with fixes, flag/module OFF: Messages moved up with the daily parent tabs (11-tab crowded bottom bar scrolls at 360px; unread badge now visible unscrolled), sticky thread composer above the bottom bar/home indicator, offline writes fail plainly (typed text kept, nothing queued/stored), SW now accepts the generic chat push (`/parent/chat?child=…`, per-thread tag) while chat pages/APIs stay network-only and never cached; manifest/install untouched.
- Tests: chat offline 3 + SW chat-push/cache cases; web suite 64 files/493 passed, tsc/eslint clean touched, `next build` ok. Spec 58 gained Messages-on-screen + offline-send assertions for QA. Handoff: `docs/handoffs/phase2-teacher-parent-chat.md`. Next: security/QA; not merged/pushed/deployed, Neon untouched.

### 2026-12-28: Phase 2 teacher-parent chat frontend (`feature/phase2-teacher-parent-chat`)
- Frontend slice done, flag/module OFF: parent `/parent/chat` contacts (class/subject teachers + office per child) + conversations + thread (send, read-on-open, Seen, quiet notice with next opening, blocked/cannot-send states, thread/per-message report); teacher `/teacher/chat` + admin-area `/admin/my-chat` inbox (unread filter/badges) + thread; office `/admin/chat` inbox, `/admin/chat/settings` office hours/quiet, `/admin/chat/moderation` read-only + block/unblock, `/admin/chat/reports` resolve. Nav permission+flag gated (manage→office, moderate→moderation, view→my-chat) with server-rendered unread badge (no polling); flag off = no nav + 404. School branding, 360px, 44px targets, `chat.*` strings, text-only, no student chat.
- Staff push-subscribe UI not included: no staff subscribe endpoint (parent phone endpoint is parent-role only) — backend residual, then reuse parent push pattern. Tests: chat rules 11 + nav/tenant-map cases, web suite green, tsc/eslint clean touched, `next build` compiles 12 chat routes. E2E spec `58-teacher-parent-chat-api.spec.ts` written for QA (flag off, parent↔teacher, unread/read, quiet, moderation/block/report, 360px screenshots), not run here. Handoff: `docs/handoffs/phase2-teacher-parent-chat.md`. Next: pwa-mobile/security/QA; not merged/pushed/deployed, Neon untouched.

### 2026-12-28: Phase 2 teacher-parent chat backend (`feature/phase2-teacher-parent-chat`)
- Backend slice done, flag/module OFF: module `chat` + flag `teacher_parent_chat`, migration 0043 (`chat_settings` office hours, `chat_conversations` one thread per parent+child+teacher/office, immutable text-only `chat_messages`, `chat_reads`, `chat_reports`, `chat_notifications` push queue; RLS/audit-redacted bodies/reasons, no DELETE grants, permissions view/manage/moderate — teacher view, admin/principal all, accountant none). Live eligibility every request (guardian link, current enrollment, class/subject teacher assignment); history readable after eligibility ends, sending stops. Quiet hours: accepted + marked quiet + push delayed to next opening. Worker cron sends generic push only. Handoff: `docs/handoffs/phase2-teacher-parent-chat.md`.
- Tests: chat 8 passed; related isolation/flags/roles/guards/openapi/parent-views/diary/announcements/syllabus/teaching suites green; ruff/format/mypy clean on touched files; OpenAPI + TS client regenerated. Migration on isolated local DB `fss_chat` only (downgrade→upgrade verified), Neon untouched, not merged/pushed/deployed. Next: frontend/PWA/security/QA pipeline steps; lead merges/pushes and applies Neon 0043.

### 2026-12-28: Phase 2 online fees merged + deployed (`develop`)
- Merged `feature/phase2-online-fees` (isolated clone, owner-approved separate folder) into `develop` after Syllabus landed; conflicts in PROGRESS/conftest/leak-test resolved keeping both modules, OpenAPI + TS client regenerated (syllabus + online both present). Retest on merged code: API online-fees + syllabus + tenant-isolation **29 passed**, web **62 files / 477 passed**, tsc clean.
- Snapshot-pushed 30 files to AR-LMS-v2 `develop` remote head `5e092d7`. Neon migration 0042 applied and verified: `alembic_version` 0042; `online_payment_accounts`/`submissions`/`proofs` RLS enabled+forced with `tenant_isolation` policies, guard + audit triggers present, payments method check includes jazzcash/easypaisa, no DELETE grant for `fss_app`, flag `online_fees` stage `off`, 0 pilots, 0 rows.
- Vercel auto-deploy live-verified: health/db 200, `GET /api/v1/fees/online/submissions` 401 unauthenticated (route live), web `/admin/fees/online` 200, syllabus topics 401, certificates verify 403 flag-off, Super Admin login 200. Flag stays OFF. Next: owner pilot decision (fees module on + flag `online_fees` pilot for one school); recommended next module WhatsApp / teacher-parent chat.

### 2026-12-28: Phase 2 syllabus merged + deployed (`develop`)
- Snapshot-pushed 44 files to AR-LMS-v2 `develop` remote head `3028392` (owner approved 28 Dec; untracked Next-generated `apps/web/AGENTS.md` excluded; a parallel syllabus snapshot `0611195` landed seconds earlier during the approval wait). Local `develop` fast-forward merged to `6c79ec6`. Neon migration 0041 applied BEFORE the code deploy (offline-generated SQL over HTTPS, one batch transaction, guarded on 0040) and verified: `alembic_version` 0040 → 0041; `syllabus_topics`/`syllabus_coverage` RLS enabled+forced with `tenant_isolation` policy, no DELETE grant on topics (coverage DELETE = unmark), column-UPDATE only, flag `class_syllabus` stage `off`, 0 pilots, no `syllabus` tenant_modules row, 0 rows in both tables, role backfill correct on both live schools (admin/principal view+manage+write, teacher view+write).
- Vercel auto-deploy live-verified: API root/health/health-db ok, `GET /api/v1/syllabus/topics` + `/progress` + parent syllabus 401 unauthenticated (routes live, were 404 before deploy), `/api/v1/tenant` modules/flags contain no `syllabus`/`class_syllabus`, web `/`, `/admin/syllabus`, `/teacher/syllabus`, `/parent/syllabus` 200, Super Admin login 200. Flag stays OFF, 0 pilots. Next: owner pilot decision (module on + flag `class_syllabus` pilot for one school).

### 2026-12-28: Phase 2 online fees QA (`feature/phase2-online-fees`, isolated clone)
- QA **READY FOR OWNER**: parents pay the school's own JazzCash/Easypaisa/bank account and upload proof (image/PDF, magic-byte + re-encode), office verifies into the fee ledger (partial/full, duplicate-reference guard, double-verify safe) or rejects/reverses with a reason; parent status + receipt print with school branding. Flag `online_fees` + fees module, both off; migration `0042` revises Syllabus `0041`. Handoff: `docs/handoffs/phase2-online-fees.md`.
- Tests: API suite green in chunks on isolated DB `fss_ofees` (online-fees 5 new), web **61 files / 466 passed**, tsc/eslint/ruff/format/mypy clean on touched files, e2e-api spec 57 **4 passed** (360px, screenshots `~/workspace/AR-LMS-v2-screenshots/phase2-online-fees/` 01-07, flag restored off, 0 pilots). Security PASS.
- Not merged/pushed/deployed; Neon untouched. Next: after Syllabus is snapshot-pushed + Neon `0041` applied, merge develop into this branch (spec already renumbered 57), re-run checks, merge to develop, snapshot-push, Neon `0042`, live-verify flag off, owner pilot decision.
### 2026-12-28: Phase 2 syllabus QA (`feature/phase2-syllabus`)
- **READY FOR OWNER**: full API **543 passed**, web unit **61 files / 474 passed**, tsc/eslint clean, ruff/format/mypy clean on touched backend files, e2e-api spec 56 **4 passed** (production build, 360px, API restarted onto HEAD). Screenshots 01–03 verified; flag restored `off`, 0 pilots, 0 module rows, 0 topics/coverage on al-noor; local alembic `0041`, API health ok. Pre-existing repo-wide ruff: 2 errors in untouched certificates code. Not pushed/merged; Neon untouched. Next: owner merge/push + Neon 0041 + pilot decision. Handoff: `docs/handoffs/phase2-syllabus.md`.

### 2026-12-28: Phase 2 syllabus pwa-mobile (`feature/phase2-syllabus`)
- PASS with one fix `edb1e9a`: syllabus makes 10 possible parent bottom-bar tabs (36px each at 360px, labels clipped, syllabus/certificates on the "More" dots icon) — bar now scrolls sideways past 8 tabs (≥68px/tab, whole 10px labels, active tab scrolled into view, ≤8 unchanged) with real syllabus/certificates icons. 360px office/parent screenshots re-checked, all controls min-h-11, all five writes `keepOnFailure`, no syllabus data in web storage or the service-worker cache, manifest/install untouched. Handoff: `docs/handoffs/phase2-syllabus.md`.
- Tests: tsc/eslint clean on touched file; e2e-api spec 56 re-run **4 passed** (production build, 360px, local portable Postgres only), flag/module verified restored off. Not pushed/merged; Neon untouched. Next: security -> QA -> owner merge/push + Neon 0041.

### 2026-12-28: Phase 2 syllabus frontend (`feature/phase2-syllabus`)
- Web slice on backend `ad4bf48`/`4e7d272`: module `syllabus` in web MODULE_KEYS/nav/mocks/platform schemas + permission labels; flag `class_syllabus` + module gating (flag off = no links, routes 404). Shared office/teacher screen `/admin/syllabus` + `/teacher/syllabus`: class/subject/section pickers (teacher pickers narrowed to own assignments), chapter-grouped topics in teaching order, add/edit/switch-off, up/down reorder (full id list), mark/change/unmark covered per section with date+note, per-section progress bars, view-only banner, no-access/not-yours cards. Parent `/parent/syllabus`: child switcher, per-subject progress + covered ticks, bottom-nav entry when on. Handoff: `docs/handoffs/phase2-syllabus.md`.
- Tests: web unit 61 files / 474 passed (syllabus rules 9), tsc/eslint clean; e2e-api spec 56 **4 passed** (production build, 360px, local portable Postgres only). Screenshots `~/workspace/AR-LMS-v2-screenshots/phase2-syllabus/` 01-03; pilot data deleted, flag/module restored off. Not pushed/merged; Neon untouched. Next: pwa-mobile -> security -> QA -> owner merge/push + Neon 0041.

### 2026-12-28: Phase 2 certificates merged + deployed (`develop`)
- Snapshot-pushed 46 files to AR-LMS-v2 `develop` remote head `aeb3ac4` (owner approved 28 Dec; untracked Next-generated `apps/web/AGENTS.md` excluded). Neon migration 0040 applied BEFORE the code deploy (offline-generated SQL over HTTPS, one batch transaction, guarded on 0039) and verified: `alembic_version` 0039 → 0040; `certificate_templates`/`issued_certificates` RLS enabled+forced, no DELETE grant for `fss_app`, flag `student_certificates` stage `off`, 0 pilots, no `certificates` tenant_modules row, 0 rows in both tables.
- Vercel auto-deploy live-verified: API root/health/health-db ok, `POST /api/v1/certificates/verify` 403 (route live, flag/module off), `GET /api/v1/certificates/issued` 401 unauthenticated, `/api/v1/tenant` modules/flags contain no `certificates`/`student_certificates`, web `/admin/certificates` and `/verify/certificate` 200, Super Admin login 200. Flag stays OFF, 0 pilots. Next: owner pilot decision; next Phase 2 module Syllabus started.

### 2026-12-28: Phase 2 certificates QA (`feature/phase2-certificates`)
- QA **READY FOR OWNER** on head `60d4ede` + route-auth allowlist fix for the public verify route: full API **537 passed + 1 allowlist failure fixed and re-run green (6 passed)**, web **60 files / 463 passed**, tsc/eslint/ruff/mypy clean, e2e-api spec 55 **4 passed** (360px, flag off → pilot → template/issue/print 1-page A4 → public verify genuine/tampered → parent own-child → accountant no access → revoke → flag off). Screenshots 01-07 verified, flag/module restored off (0 pilots/module rows/templates/issued), local DB only, Neon untouched. Handoff: `docs/handoffs/phase2-certificates.md`.
- Next: owner merge/push + Neon 0040 + pilot decision. Owner notes: verify code in QR URL shows printed facts to its holder, JWT_SECRET rotation invalidates printed QRs, no bulk issue.

### 2026-12-28: Phase 2 certificates frontend + PWA (`feature/phase2-certificates`)
- Web slice: module `certificates` in web MODULE_KEYS/nav/mocks + TS client regen (schema names namespaced Certificate* to avoid the idcards IssueIn collision); flag `student_certificates` + module gating (office/parent, flag off = no links, routes 404). Office `/admin/certificates`: issue with student search + print sheet, templates add/edit/switch, issued list search/filters/paging, print + revoke-with-reason; A4 landscape/portrait print in school colours with QR verify link. Parent `/parent/certificates` own-child list + print; public `/verify/certificate` logged-out check (genuine/revoked/not-found, printed facts only). 360px template-summary squeeze fixed. Handoff: `docs/handoffs/phase2-certificates.md`.
- Tests: web unit 60 files, tsc/eslint clean; e2e-api spec 55 **4 passed** (production build, 360px, local portable Postgres only). Screenshots `~/workspace/AR-LMS-v2-screenshots/phase2-certificates/` 01-07; pilot data deleted, flag/module restored off. Not pushed/merged; Neon untouched. Next: security -> QA -> owner merge/push + Neon 0040.

### 2026-12-28: Phase 2 certificates backend (`feature/phase2-certificates`)
- Backend slice done, flag/module OFF: module `certificates` + flag `student_certificates`, migration 0040 (`certificate_templates` school-wide wording with {placeholders}, `issued_certificates` rendered snapshots + per-school serial `CERT-YYYY-NNNNNN`, revoke-only updates; RLS/audit/composite FKs, permissions view/manage backfilled to admin/principal). Public QR verify on the school host (HMAC code, printed facts only, failure rate limit), parent own-child list (revoked hidden). Handoff: `docs/handoffs/phase2-certificates.md`.
- Tests: certificates 5 passed; related isolation/roles/modules-flags/openapi/guards green (69 together), ruff/mypy clean. Migration on local portable Postgres only (downgrade→upgrade verified), Neon untouched. Next: frontend/PWA/security/QA pipeline steps; lead merges/pushes and applies Neon 0040.

### 2026-12-28: Phase 2 ID cards + QR merged + deployed (`develop`)
- Snapshot-pushed 47 files to AR-LMS-v2 `develop` remote head `c42c594` (owner approved 28 Dec morning; untracked Next-generated `apps/web/AGENTS.md` excluded). Vercel auto-deploy live-verified: API root/health/health-db ok, `/api/v1/idcards/cards` 401 unauthenticated (route live), web `/admin/idcards` 200, admin login 200. Flag `id_cards_qr` stays OFF, 0 pilots. Next: owner pilot decision; next Phase 2 module Certificates started.

### 2026-12-28: Phase 2 ID cards + QR QA (`feature/phase2-id-cards-qr`)
- QA **READY FOR OWNER** on head `bd73569` + 1 QA edge test (already-present keeps manual mark, exit-first no staff row, revoke idempotent, inactive refused): full API **533 passed**, web **59 files / 456 passed**, tsc/eslint/ruff clean, e2e-api spec 54 **6 passed** (360px, flag off → pilot → issue/bulk/print → gate duplicate/exit/regenerate/revoke → offline NOT-recorded → teacher/gate-role scan-only → flag off). Screenshots 01-09 verified, flag/module restored off (0 pilots/module rows/cards/scans), local DB only, Neon untouched. Handoff: `docs/handoffs/phase2-id-cards-qr.md`.
- Next: owner merge/push + Neon 0039 + pilot decision. Owner notes: static bearer QR, any-hour entry correction, JWT_SECRET rotation invalidates cards, strict card branch, student late waits for start-time setting.

### 2026-12-28: Phase 2 ID cards + QR, security SEND BACK fixes F1–F4 (`feature/phase2-id-cards-qr`)
- Manual code now keyed HMAC at rest + audit trigger redacts both hashes (amended unapplied 0039); scan failure limiter 20/5 min per tenant+login (429 + Retry-After, plain frontend wording); regenerate needs manage scope on current branch, transferred staff scan refused with no write, staff entry clears check-out; scan-guarded `/idcards/pickers` for the gate, teacher seed/backfill scan-only. Handoff: `docs/handoffs/phase2-id-cards-qr.md`.
- Tests: API idcards 10 + related 66 passed, web unit 456, tsc/eslint clean, e2e spec 54 6 passed (local DB only, Neon untouched, flag off). Next: security re-check → QA → owner merge/push + Neon 0039.

### 2026-12-27: Phase 2 ID cards + QR attendance, backend (`feature/phase2-id-cards-qr`)
- Backend slice done, flag/module OFF: module `idcards` + flag `id_cards_qr`, migration 0039 (`id_cards` hash-only signed tokens + manual code, append-only `qr_scan_log`, RLS/audit/composite FKs, permissions view/manage/scan backfilled). Gate scan marks student present in enrolled section (absent corrected, parent alert queued if alert flags on) and staff present with check-in/late minutes; exit logs/stamps check-out; 120 s duplicate guard. Handoff: `docs/handoffs/phase2-id-cards-qr.md`.
- Next: frontend/PWA/security/QA pipeline steps; lead merges/pushes and applies Neon 0039. Student late (`L`) waits for a school start-time setting.

### 2026-12-27: Phase 2 salaries & expenses + school logo merged + deployed (`develop`)
- Head `edd5ef1` (payroll QA READY `44773eb` + logo) fast-forward merged into `develop` and snapshot-pushed to GitHub `arzzahid66/AR-LMS-v2` `develop` (`6e64c28`, 91 files; untracked `apps/web/AGENTS.md` and PNG screenshots excluded) for the Vercel redeploy. `main`/source repo untouched.
- Neon migrations 0037 + 0038 applied BEFORE the code deploy (offline-generated SQL over HTTPS, one transaction, guarded on 0036) and verified: `alembic_version` 0036 → 0038; `salary_structures`/`payslips`/`salary_payments`/`expense_categories`/`expenses`/`tenant_logo` RLS enabled+forced with `tenant_isolation` policy and audit triggers (guard triggers on payslips/payments/expenses, metadata-only `tenant_logo_audit()`), no DELETE grant on the five payroll tables (column-UPDATE only where the workflow needs it), `tenant_logo` SELECT/INSERT/UPDATE/DELETE for `fss_app` + `fss_platform`, payroll role backfill correct on both live schools (admin/principal view+manage+approve+reverse, accountant view+manage), 0 rows in all six tables.
- Flag/module stay OFF: `salaries_expenses` stage `off`, 0 pilots, no `payroll` tenant_modules row anywhere. Logo is core branding (no flag/module); no logo uploaded yet, so the initials monogram shows. No pilot enabled; owner testing undisturbed.
- Live verified after redeploy: API `/`, `/health`, `/health/db` 200 ok; `GET /api/v1/payroll` and `/api/v1/payroll/my-payslips` unauthenticated 401 (routes deployed, were 404 before push); `/api/v1/tenant` modules/flags contain no `payroll`/`salaries_expenses` and `logo_url`/`logo_content_type` are null; `GET /api/v1/tenant/logo` and web `/branding/logo` 404 `no logo` (monogram fallback), manifest icon 192 PNG 200; school login (`ar-lms-web.vercel.app/login?school=test-school`) 200 "Test School" with TS monogram, no demo/payroll text; Super Admin login (`ar-lms-admin.vercel.app/platform/login`) 200.
- Screenshots: `~/workspace/AR-LMS-v2-screenshots/phase2-salaries-expenses/` 01-12 and `~/workspace/AR-LMS-v2-screenshots/school-logo-monogram/` 01-08. Next: owner pilot decision (enable `payroll` module + `salaries_expenses` flag pilot for one school when ready; upload a logo in Settings → Branding & colours or Super Admin per-school branding).

### 2026-12-27: School logo / monogram (`feature/phase2-salaries-expenses`, same release)
- Logo upload (PNG/JPG/WebP/SVG, 512 KB, magic-byte + dimension/pixel caps, raster re-encoded ≤512px, SVG sanitised/refused) in school Settings → Branding & colours (`settings.manage`) and Super Admin per-school branding card, with preview/replace/remove; initials monogram in school colours wherever no logo (login, portal header, result card/roll slip, challan print + fee PDF, payslip, timetable, PWA manifest/icons 96/180/192/512). Storage: no object storage yet, so optimised bytes in new `tenant_logo` (migration 0038, RLS + metadata-only audit; RULES R5.5 exception recorded) served versioned `/branding/logo?v=<hash>` with ETag/cache/CSP-sandbox; public endpoints expose only the resolved school's logo/icon. Legacy `logo_key` still honoured under an uploaded logo.
- Tests: full API 519 passed + 3 route-allowlist/guards failures fixed and re-run green (guards, parent-logins, auth route declaration, openapi/fees-pdf 44, logo 19); web 58 files / 442 passed, tsc/eslint/ruff/format clean (mypy: only pre-existing untouched-test errors); e2e-api spec 53 **3 passed** (monogram → upload → logo on login/manifest/result card → remove; legacy logo + exams flag/module restored, test logo/QA exam deleted, 0 tenant_logo rows). Migration 0038 downgrade→upgrade verified on local portable Postgres only, Neon untouched. Screenshots `~/workspace/AR-LMS-v2-screenshots/school-logo-monogram/` 01-08. Handoff: `docs/handoffs/school-logo-monogram.md`. Not pushed/merged/deployed. Next: owner merge/pilot decisions (incl. SVG rasteriser for PNG icons if wanted).

### 2026-12-27: Phase 2 salaries & expenses QA (`feature/phase2-salaries-expenses`)
- QA **READY FOR OWNER** on head 63b13e6 + QA mypy test fix (2 casts in `tests/test_payroll.py`; 4 mypy errors remain pre-existing in untouched test files): full API **515 passed**, web **57 files / 439 passed**, ruff/format/eslint/tsc/api-client clean (local portable Postgres only, Neon untouched; stale API restarted onto HEAD first). E2e-api spec 52 **6 passed** (production build, 360px, flag off → pilot al-noor → structure/generate → partial/overpay-refused/reverse/pay-full/print 1-page A4 → expense approve/reject/cancel with accountant 403s → teacher own slip only → flag off). Independent exact P&L probe PASS (net −5,525,050 paisa; reversal cash-basis by its paid_on month). Handoff: `docs/handoffs/phase2-salaries-expenses.md`.
- Screenshots `~/workspace/AR-LMS-v2-screenshots/phase2-salaries-expenses/` 01-12 verified, no refresh needed. Flag/module restored off (0 pilots, 0 payroll rows/QA users). Not pushed/merged/deployed. Next: owner merge/pilot decisions.

### 2026-12-27: Phase 2 salaries & expenses security (`feature/phase2-salaries-expenses`)
- Security **PASS** after fixes: expense decision race loser now 409s, P&L income = payroll.view ∩ fees.view branches, generate needs view+manage (intersection scope), idempotency key re-checked under the slip lock + payload match, reverse-only cancel of approved expenses, invented branch ids 404, period capped 19xx-21xx. Accountant pickers fixed without seeding `staff.view` (would open staff attendance/private leave reasons): new `GET /payroll/pickers` in manage scope, web uses it; OpenAPI/TS client regenerated. Handoff: `docs/handoffs/phase2-salaries-expenses.md`.
- Tests: payroll 10 passed (races + P&L scope new); related isolation/roles/modules-flags/openapi/guards/dashboard 82 passed; ruff/format/mypy, web rules/nav/tenant-map 32, tsc/eslint clean. Not pushed/merged; Neon untouched. Next: pwa-mobile -> qa -> owner.

### 2026-12-27: Phase 2 salaries & expenses frontend (`feature/phase2-salaries-expenses`)
- Web slice: module `payroll` in web MODULE_KEYS/nav/mocks + TS client regen; flag `salaries_expenses` + module gating (office/accountant/teacher, flag off = no links, routes 404). Office `/admin/payroll`: month/branch picker, P&L summary cards (net hero, income, approved/pending expenses, salaries due/paid/balance, by-category), generate with counts notice, payslips, salary structures with version history + add/new-version form, expenses approve/reject/cancel, categories add/switch; payslip detail with record payment (idempotency key, bank reference) + reverse-with-reason, A4 print sheet in school colours; own payslips `/teacher/payslips` + `/admin/my-payslips` (detail + print, Home link only for linked staff). Handoff: `docs/handoffs/phase2-salaries-expenses.md`.
- Tests: web 57 files / 439 passed (rules 18 new), tsc/eslint clean, api-client check clean; e2e-api spec 52 **6 passed** (production build, 360px, local portable Postgres only). Screenshots `~/workspace/AR-LMS-v2-screenshots/phase2-salaries-expenses/` 01-12; pilot data deleted, flag/module restored off. Not pushed/merged; Neon untouched.
- Gap for owner: default accountant lacks `staff.view`/`branches.view`, so first structure/expense pickers need admin help (UI says so plainly; seeding those two permissions would fix it). Next: pwa-mobile -> security -> qa -> owner.

### 2026-12-27: Phase 2 salaries & expenses backend (`feature/phase2-salaries-expenses`)
- Backend slice only: module `payroll` + flag `salaries_expenses` (off), migration 0037 (`salary_structures` insert-only versions, `payslips` snapshot + void-only update, `salary_payments` insert/reverse with DB overpay guard, `expense_categories`, `expenses` approval workflow; RLS/audit, no DELETE grants), structures/generate (idempotent, unpaid-only regenerate, paid slips immutable)/partial payments + reverse, own-payslip staff reads, expense approve/reject/cancel, monthly P&L summary (fee income read-only, null without fees module/`fees.view`). Handoff: `docs/handoffs/phase2-salaries-expenses.md`.
- Tests: payroll 8 passed; related isolation/roles/modules/openapi/guards/dashboard green after one S608 fix (re-run 26 passed); ruff/format clean, mypy clean on touched files. Migration applied to local portable Postgres only (downgrade→upgrade verified), not Neon; not pushed/merged.
- Next: frontend (incl. web MODULE_KEYS `payroll` + TS client regen) -> pwa-mobile -> security -> qa -> owner.

### 2026-12-27: Phase 2 exams & result cards merged + deployed (`develop`)
- QA READY head `796d7e5` fast-forward merged into `develop` and snapshot-pushed to GitHub `arzzahid66/AR-LMS-v2` `develop` (`4d44be7`, 64 files; untracked `apps/web/AGENTS.md` and PNG screenshots excluded) for the Vercel redeploy. `main`/source repo untouched.
- Neon migration 0036 applied BEFORE the code deploy (offline-generated SQL over HTTPS, one transaction, guarded on 0035) and verified: `alembic_version` 0035 → 0036, `exams`/`exam_grade_bands`/`exam_papers`/`exam_marks` RLS enabled+forced with `tenant_isolation` policy, audit triggers, `fss_app` SELECT/INSERT/column-UPDATE/DELETE (bands: no UPDATE), role backfill correct on both live schools (admin/principal view+manage+marks, teacher view+marks), 0 rows in all four tables.
- Flag/module stay OFF: `exams_results` stage `off`, 0 pilots, no `exams` tenant_modules row anywhere. No pilot enabled; owner testing undisturbed.
- Live verified after redeploy: API `/`, `/health`, `/health/db` 200 ok; `GET /api/v1/exams` unauthenticated 401 (route deployed, was 404 before push); `/api/v1/tenant` modules/flags contain no `exams`/`exams_results`; school login (`ar-lms-web.vercel.app/login?school=test-school`) 200 with no Exams link, Super Admin login (`ar-lms-admin.vercel.app/platform/login`) 200.
- Screenshots: `~/workspace/AR-LMS-v2-screenshots/phase2-exams-results/` 01-16. Next: owner pilot decision (enable module + flag for one school when ready; security owner-decision low: view-holder unpublished preview / school-wide exam listing).

### 2026-12-27: Phase 2 exams & result cards QA re-run (`feature/phase2-exams-results`)
- QA **READY FOR OWNER** on head ef217bd (fix 5327d28, security re-check PASS): e2e-api spec 51 **8 passed** (production build, 360px, local portable Postgres only, stale API restarted onto HEAD first) — flag off → pilot al-noor → office exam/date sheet, duplicate 409, over-total refused, bulk marks + absent → teacher scoped to assigned paper → parent nothing before publish, office print preview 1 page A4 → publish lock, 137/150 91.33% A+ 1st, parent own-child only → 8-tab bottom bar whole → sibling direct result-card + roll-slip now 404 while published, unpublish hides, delete, flag off hides everything.
- Restore verified by before/after SQL snapshot: exams_results/timetable/daily_diary/announcements/parent_pwa off, 0 pilots, al-noor modules attendance/fees/students (4 disabled module rows the spec left were deleted), 0 exams/QA users/assignments, staff link restored. Not pushed/merged; Neon untouched. Handoff: `docs/handoffs/phase2-exams-results.md`.
- Next: owner merge/pilot decisions (security owner-decision low: view-holder unpublished preview / school-wide exam listing).

### 2026-12-27: Phase 2 exams & result cards QA (`feature/phase2-exams-results`)
- QA **SEND BACK to backend** on head 8a7a1d0: one bug — a parent whose child sat no papers in a published exam (sibling, other section) gets 200 with an empty-subject card from the direct result-card/roll-slip URLs while the parent list hides the exam (`_published_exam_section` lacks the list's papers-for-section check). No other students' marks leak. Fix + same-parent-sibling backend test, then security re-check and QA re-run.
- New e2e-api spec 51: 7 passed, 1 failed (the bug) — production build, 360px, flag off → pilot al-noor (teaching assignment seeded for temp teacher) → office create exam/date sheet via forms, duplicate 409, over-total refused plainly, bulk marks + absent → teacher scoped to assigned paper (other sheet 404) → parent nothing before publish, office print preview 1 page A4 → publish lock (UI + API 409), 137/150 91.33% A+ 1st, parent own-child only, print 1 page → 8-tab bottom bar labels whole → sibling card 200 (bug); unpublish/flag-off verified by API probe. Full API 504 passed; web 56 files / 420 passed, tsc/eslint/ruff clean. Screenshots 06/16 re-shot (nowrap fix verified). Flag/module restored off, QA data cleaned. Not pushed/merged; Neon untouched. Handoff: `docs/handoffs/phase2-exams-results.md`.
- Next: backend fix -> security -> qa -> owner.

### 2026-12-27: Phase 2 exams & result cards frontend (`feature/phase2-exams-results`)
- Web slice: module `exams` in web MODULE_KEYS/nav/mocks + TS client regen; flag `exams_results` + module gating (office/teacher/parent, parent bottom bar + home card, 8-tab labels kept whole at 360px). Office exam list/create (session, position toggle, grade-bands editor), exam detail date sheet papers CRUD, publish/unpublish confirm + locked state, section results table, bulk marks sheet (obtained/absent, over-total refused in plain words), teacher scoped papers/results, parent published-only list/detail, A4 portrait result-card + roll-slip print in school colours. Handoff: `docs/handoffs/phase2-exams-results.md`.
- Tests: web 56 files / 420 passed (16 new exams rules), tsc/eslint/api-client clean; live UI flow on local stack (pilot al-noor on then restored off, seed exam/marks/temp teacher cleaned) PASS incl. publish lock + parent view + flag-off; screenshots 01-16 + 2 one-page print PDFs in `~/workspace/AR-LMS-v2-screenshots/phase2-exams-results/`. Not pushed/merged; Neon untouched.
- Next: pwa-mobile -> security -> qa -> owner.

### 2026-12-27: Phase 2 exams & result cards backend (`feature/phase2-exams-results`)
- Backend slice only: module `exams` + flag `exams_results` (off), migration 0036 (`exams`, `exam_grade_bands`, `exam_papers`, `exam_marks`, RLS/audit), office exam/date-sheet CRUD + publish/unpublish lock, subject-teacher bulk marks (assigned section+subject only), computed section results (percentage/grade/standard-ranking position), result-card + roll-slip print data, parent published-only reads. Handoff: `docs/handoffs/phase2-exams-results.md`.
- Tests: exams 7 passed; related isolation/roles/modules/openapi/guards/diary/timetable green after one S608 fix; ruff/format clean, mypy clean on touched files. Migration applied to local portable Postgres only (downgrade→upgrade verified), not Neon; not pushed/merged.
- Next: frontend (incl. web MODULE_KEYS `exams` + TS client regen) -> pwa-mobile -> security -> qa -> owner.

### 2026-12-27: Phase 2 timetable merged + deployed (`develop`)
- QA READY head `803a7f6` fast-forward merged into `develop` and snapshot-pushed to GitHub `arzzahid66/AR-LMS-v2` `develop` (`b8af28e`, 53 files; untracked `apps/web/AGENTS.md` and PNG screenshots excluded) for the Vercel redeploy. `main`/source repo untouched.
- Neon migration 0035 applied BEFORE the code deploy (offline-generated SQL over HTTPS, one transaction, guarded on 0034) and verified: `alembic_version` 0034 → 0035, `timetable_entries` RLS enabled+forced with `tenant_isolation` policy, audit triggers, section/teacher exclusion constraints, `fss_app` SELECT/INSERT/column-UPDATE/DELETE, role backfill correct on both live schools (admin/principal view+manage, teacher view), 0 entries.
- Flag/module stay OFF: `timetable` stage `off`, 0 pilots, no `timetable` tenant_modules row anywhere. No pilot enabled; owner testing undisturbed.
- Live verified after redeploy: API `/`, `/health`, `/health/db` 200 ok; `GET /api/v1/timetable` unauthenticated 401 (route deployed, was 404 before push); school login (`ar-lms-web.vercel.app/login?school=test-school`) 200 with no Timetable link, Super Admin login (`ar-lms-admin.vercel.app/platform/login`) 200, unauthenticated timetable web routes redirect to login.
- Screenshots: `~/workspace/AR-LMS-v2-screenshots/phase2-timetable/` 01-15. Next: owner pilot decision (enable module + flag for one school when ready; security low: teacher view sees whole branch timetable).

### 2026-12-27: Phase 2 timetable QA (`feature/phase2-timetable`)
- QA **READY FOR OWNER** on head 275a4e2: API relevant 65 passed, full API suite 496 passed (one clean run, local portable Postgres only, Neon untouched); web vitest 55 files / 403 passed, tsc/eslint/api-client clean, ruff clean (mypy only 4 pre-existing untouched-file errors); new e2e-api spec 50: 8 passed (production build, 360px, flag off -> pilot al-noor -> office build/edit/break/delete + Sunday chips -> section/teacher/period clashes in plain words -> teacher today/week -> parent per-child isolation, no staff id -> view-only cannot write, print 1 page A4 landscape -> 7-tab parent bottom bar whole -> flag off). No QA bugs in the app (2 spec-side fixes; print at period 19 paginated to 2 pages in a probe, verified 1 page at periods 1-9).
- Flag/module restored exactly (timetable/diary/announcements/parent_pwa off, 0 pilots, al-noor modules attendance/fees/students), QA data cleaned, 42 demo periods intact. Not pushed/merged/deployed. Handoff: `docs/handoffs/phase2-timetable.md`.
- Next: owner merge/pilot decisions (security low: teacher view sees whole branch timetable).

### 2026-12-27: Phase 2 timetable backend (`feature/phase2-timetable`)
- Backend slice only: module `timetable` + flag `timetable` (off), migration 0035 `timetable_entries` (weekly periods per section: weekday/period_no/times/subject/teacher/room/break+label; DB exclusion constraints refuse section + teacher overlaps, back-to-back OK), office CRUD branch-scoped (`timetable.manage`), teacher my week/today, parent linked-child section week, section-week print payload. Handoff: `docs/handoffs/phase2-timetable.md`.
- Tests: timetable 7 passed; related isolation/roles/modules/openapi/diary/guards 78 passed together; ruff clean, mypy clean on touched files (4 pre-existing errors in untouched test files). Migration applied to local portable Postgres only, not Neon; not pushed/merged.
- Next: frontend (incl. web MODULE_KEYS `timetable` + TS client regen) -> pwa-mobile -> security -> qa -> owner.

### 2026-12-27: Phase 2 timetable frontend (`feature/phase2-timetable`)
- Web slice: `timetable` in all web MODULE_KEYS + regenerated API client; office weekly grid per section with add/edit/delete periods + clash alerts (`/admin/timetable`), A4-landscape print sheet, teacher today/week (`/teacher/timetable`, `/admin/my-timetable`), parent child week + home card (`/parent/timetable`, PWA bottom-nav entry); nav gated module+flag+permission, strings translatable, 360px. Handoff: `docs/handoffs/phase2-timetable.md`.
- Tests: 18 new timetable unit tests; web suite 55 files / 403 passed, tsc + eslint clean. Screenshots `~/workspace/AR-LMS-v2-screenshots/phase2-timetable/` (local pilot toggled on, then restored off). Not pushed/merged/deployed.
- Next: pwa-mobile -> security -> qa -> owner.

### 2026-12-27: Phase 2 timetable pwa-mobile (`feature/phase2-timetable`)
- PASS with layout fixes, checked live at 360px with announcements+diary+timetable+parent_pwa on for al-noor (restored exactly after): 7-tab parent bottom nav no longer truncates labels or overflows the active pill (short label "Present" for attendance, tighter padding/pill at 7 tabs); seven office day chips (Sunday used) form a 4+3 grid instead of a lone wrapped chip. No side scroll, tap targets ≥44px, print still 1 page A4 landscape. Handoff: `docs/handoffs/phase2-timetable.md`.
- Tests: vitest timetable/nav/parent-pwa 39 passed, tsc + eslint clean. Screenshots `~/workspace/AR-LMS-v2-screenshots/phase2-timetable/` 11-15. Not pushed/merged/deployed.
- Next: security -> qa -> owner.

### 2026-12-27: Phase 2 daily diary merged + deployed (`develop`)
- QA READY head `459ad05` fast-forward merged into `develop` and snapshot-pushed to GitHub `arzzahid66/AR-LMS-v2` `develop` (`2583970`, 52 files; untracked `apps/web/AGENTS.md` and PNG screenshots excluded) for the Vercel redeploy. `main`/source repo untouched.
- Neon migration 0034 applied BEFORE the code deploy (SQL-over-HTTPS, one transaction, guarded on 0033) and verified: `alembic_version` 0033 → 0034, `diary_entries` RLS enabled+forced with `tenant_isolation` policy, audit triggers, `fss_app` SELECT/INSERT + column UPDATE (homework/note/due_date) only, indexes in place, role backfill correct on both live schools (admin/principal view+manage+write, teacher view+write), 0 entries.
- Flag/module stay OFF: `daily_diary` stage `off`, 0 pilots, no `diary` tenant_modules row enabled. No pilot enabled; owner testing undisturbed.
- Live verified after redeploy: API `/`, `/health`, `/health/db` 200 ok; `GET /api/v1/diary` unauthenticated 401 (route deployed, was 404); `/api/v1/tenant` modules/flags contain no `diary`/`daily_diary`; web login (`ar-lms-web.vercel.app/login`) and Super Admin login (`ar-lms-admin.vercel.app/platform/login`) 200.
- Screenshots: `~/workspace/AR-LMS-v2-screenshots/phase2-daily-diary/` 01-07. Next: owner pilot decision (enable module + flag for one school when ready).

### 2026-12-27: Phase 2 daily diary QA (`feature/phase2-daily-diary`)
- QA **READY FOR OWNER** on head 1e16f84: API relevant 62 passed, full API suite 489 passed (one clean run, local portable Postgres only, Neon untouched); web vitest 54 files / 384 passed, tsc/eslint/api-client clean; new e2e-api spec 49: 6 passed (production build, 360px, flag off → pilot al-noor → teacher write/edit same entry → office write/filter → parent per-child isolation, no author id → view-only cannot write → flag off). No QA bugs in the app (2 spec-side fixes; stale pre-fix API restarted on HEAD).
- Screenshots refreshed `~/workspace/AR-LMS-v2-screenshots/phase2-daily-diary/` 01-07; 360px no side scroll, 44px day chips, 6-tab parent bottom bar (Notices/Diary short labels) unclipped with announcements+diary+parent_pwa on. Flag/module restored off, 0 pilots, test data cleaned, demo entries intact. Not pushed/merged/deployed.
- Next: owner merge/pilot decisions.

### 2026-12-27: Phase 2 daily diary backend (`feature/phase2-daily-diary`)
- Backend slice only: module `diary` + flag `daily_diary` (off), migration 0034 `diary_entries` (one entry per section+subject+day, upsert, edit window day+next day then 409 lock, no delete), teacher assignment/class-teacher writes, office `diary.manage` branch scope, parent child-section list. Handoff: `docs/handoffs/phase2-daily-diary.md`.
- Tests: diary 6 passed; related isolation/roles/modules/openapi/announcements green after enabling `diary` in roles matrix; ruff+mypy clean. Migration applied to local portable Postgres only, not Neon; not pushed/merged.
- Next: frontend (incl. web MODULE_KEYS `diary`) -> pwa-mobile -> security -> qa -> owner.

### 2026-12-27: Phase 2 daily diary frontend (`feature/phase2-daily-diary`)
- Web slice: `diary` in all web MODULE_KEYS + regenerated API client; teacher day screen (`/teacher/diary`, `/admin/my-diary`), office list/filters/edit (`/admin/diary`), parent diary + home card (`/parent/diary`, PWA bottom-nav entry); nav gated module+flag+permission, strings translatable, 360px. Handoff: `docs/handoffs/phase2-daily-diary.md`.
- Tests: 16 new diary unit tests; web suite 54 files / 384 passed, tsc + eslint clean. Screenshots `~/workspace/AR-LMS-v2-screenshots/phase2-daily-diary/` (local pilot toggled on, then restored off). Not pushed/merged/deployed.
- Next: pwa-mobile -> security -> qa -> owner.

### 2026-12-27: M6 security hardening merged + deployed (`develop`)
- Security re-review PASS, QA READY FOR OWNER; `feature/m6-security-hardening` fast-forward merged into `develop` and snapshot-pushed to GitHub `arzzahid66/AR-LMS-v2` `develop` for the Vercel redeploy.
- Neon migration 0033 applied BEFORE the code deploy and verified: `alembic_version` 0032 → 0033, `super_admins.totp_secret_encrypted` boolean NOT NULL default false, CHECK `super_admins_totp_encrypted_matches` in place, `fss_platform` UPDATE grant on both secret columns, 1 super_admin row unchanged, existing TOTP secret untouched (still legacy, encrypted flag false).
- `TOTP_ENCRYPTION_KEY` intentionally NOT set yet — owner must generate and back up the key first, then set it in the Vercel platform API env; until then the legacy plaintext login path stays live and encrypts on next login once the key exists. Sentry DSNs optional (still off). Next: owner Super Admin login test, VPS/domain/pilot decisions.

### 2026-12-27: M6 security hardening SEND BACK fix (`feature/m6-security-hardening`)
- All 3 mediums fixed: TOTP OLD key decrypt-only (old-only/bad-current never encrypts, CLI warns); Sentry scrubbers API+web cover undashed CNIC, spaced +92, opaque tokens, argon2, base32 TOTP, dashed UUIDs, transaction/culprit/pathname, all `data_collection` categories off, web DSN https-only; platform per-IP failure block removed (shared-address owner lockout), queue resized (per_source=12, per_key/total=60, wait=4s, running=2) with pre-queue cheap checks, per-email+DB lockout authoritative. Lows: runbook 0033-before-deploy + key backup/rotation/rollback, web Sentry §4/§11, browser print §9, no x-real-ip fallback in proxy mode.
- Tests: API unit 15 + monitoring/openapi 7 passed, ruff/format/mypy clean; web 367 passed, tsc/eslint clean. DB integration not re-run (`.env` = Neon, untouched). Next: security re-review → qa → owner.

### 2026-12-27: M6 security hardening backend (`feature/m6-security-hardening`)
- Forgot-password rate limits (per identifier/IP/school, same generic 202); platform login/TOTP queue + per-IP/per-email failure limiters; locked platform account now generic 401 (429 email leak closed); trusted `x-internal-client-ip` only with `INTERNAL_TENANT_SECRET` (XFF never trusted).
- TOTP secrets AES-256-GCM at rest (migration 0033, fail-safe: no `TOTP_ENCRYPTION_KEY` = legacy plaintext keeps working, encrypts on next login/CLI create/reset; wrong key = generic 401, no lockout). CLI `reset` command added. Sentry worker wiring + `before_send` scrubber + restricted collection, still DSN-gated off.
- Tests: new `test_security_hardening.py` + monitoring/internal-tenant/openapi 26 passed; platform+auth suites 55 passed/1 intentional grant-test update then passing; ruff/format clean, mypy clean on touched files (pre-existing test-file mypy errors untouched).
- Next: frontend (web Sentry, browser-print challan, forward visitor IP), security + QA. Owner: apply migration 0033 to Neon BEFORE deploying this branch; set `TOTP_ENCRYPTION_KEY` on platform API to enable encryption.

### 2026-12-27: M6 production readiness (`feature/m6-production-readiness`)
- Runbook `docs/m6-production-runbook.md` (backup/restore, monitoring, VPS Caddy/PgBouncer + Vercel/Neon, secrets rotation, pilot onboarding, worker/VAPID, PDF path) + backup/restore-drill scripts.
- Sentry env-gated off by default (school+platform APIs, no bodies/tracing); security headers + school cookie httpOnly/Secure; challan PDF unavailable message with Print guidance (allow-listed detail only); Render worker env names.
- Audit: API 456 pass/1 fail (stale branding allowlist, fixed), web 345 pass. Worker/push/nightly fee check cannot run on Vercel - VPS or paid always-on Render+Redis.
- Next: owner decisions VPS/domain/pilot school/secrets rotation; browser-print challan sheets.

### 2026-12-27: Live QA fixes + white-label colours (`feature/live-qa-fixes`)
- Fixes: challan preview timeout (queries merged + 20s web signal), demo switcher fail-closed (local only), bulk parent temp passwords shown once with Copy, class-teacher dropdown saved value, dashboard Getting started checklist, small UX wins. Security PASS after demo-switcher fix.
- 5 brand colours (Primary #1E40AF, Gradient #3B82F6, Background #EFF6FF, Success #10B981, Warning #F59E0B defaults): migration 0032, Super Admin per-school Branding card, school `/admin/settings/branding`, theme tokens portal/PWA/manifest, contrast warning, reset defaults. No platform-default table (defaults for new schools).
- Tests: API relevant 66 passed, web 345/49 files, tsc/lint/ruff/format clean. Neon 0032 applied+verified.
- Next: owner creates school live and tests full flow.

### 2026-12-27: Vercel backend 404 fix (`develop`)
- Live `ar-lms-api.vercel.app` returned Vercel's own 404: a function under `api/` only receives `/api/*` by default. `apps/api/vercel.json` now rewrites `/(.*)` → `/api/index.py` (original path preserved), and the entrypoint answers `GET /` with a status JSON instead of 404.
- Entrypoint tests 5/5 (root status, rewrite config, health, platform routing, docs closed); ruff/format clean.
- Next: Vercel redeploys `develop` automatically; root should show `{"status":"ok",...}` once secret env vars are set (lifespan needs them).

### 2026-12-27: Vercel backend option (`feature/deploy-vercel-backend`, from `develop`)
- Combined API also runs as one Vercel Python function: `apps/api/api/index.py` wraps `app.combined_main` in a FastAPI instance (both lifespans), `vercel.json` (60 s cap, tests/migrations excluded), pinned `requirements.txt` from `uv.lock` (~157 MB prod deps, under the 500 MB Python bundle limit), `.vercelignore`. Local TestClient: `/health` ok, `/platform/v1/*` routed, docs 404; entrypoint + internal-tenant tests pass.
- Limits: migrations/Super Admin run separately (one-off Railway/Render deploy or owner's machine; never owner credentials on the function), Neon pooler URLs required, PDF challans 503 on Vercel (no Pango), worker still deferred. Steps in `docs/deploy-live-testing.md` §1B.
- Next: owner creates the third Vercel project (Root Directory `apps/api`) if he wants this instead of Railway; merge decision his.

### 2026-12-27: Vercel backend chosen, merged into `develop` (M6 live testing)
- Owner chose the Vercel backend over Render/Railway (no card/verification). `feature/deploy-vercel-backend` fast-forward merged into `develop`; `docs/deploy-live-testing.md` rewritten with Vercel backend as the chosen path (three Vercel projects: backend `apps/api`, school portal + Super Admin `apps/web`), Render kept as fallback note only.
- Entrypoint tests pass (3/3: health, platform routing, docs closed). Migrations + Super Admin creation run once from the owner's machine (§0 of the guide); PDF challans 503 on Vercel, worker deferred — testing only.
- Next: owner runs §0 commands, creates the three Vercel projects with the guide's env vars, creates pilot school, enables modules/flags.

### 2026-12-27: Live-testing deploy prep (`chore/deploy-live-testing` merged into `develop`, AR-LMS-v2)
- Trusted internal tenant-host forwarding (shared `INTERNAL_TENANT_SECRET`, constant-time compare; dev X-Tenant unchanged) so Vercel web can call a separately hosted API; fss-security review still owed before real school data.
- Free testing shape: one Railway service (`app.combined_main`, both APIs one port, worker deferred) + two Vercel projects (school portal, Super Admin host) + Neon; `docs/deploy-live-testing.md` has the steps. Render `render.yaml` fallback.
- Next: owner connects Railway + Vercel accounts and enters env vars in their UIs; then pilot school + flags.

### 2026-12-27: M2/M3/M5 slices merged into `develop` (AR-LMS-v2)
- Owner instruction: the eight stacked QA READY slices — `m3-offline-attendance`, `m3-staff-leave`, `m2-registration-wizard`, `m2-staff-profile`, `m2-teaching-assignments`, `m5-admin-dashboard`, `m5-announcements`, `m5-parent-pwa` (migrations 0024–0031) — merged into `develop` (fast-forward); every feature flag stays off, nothing deployed
- Verified on merged `develop`: local DB at migration 0031 (head); API full suite 442 passed; web vitest 329/46 files; typecheck + lint clean
- Next: M6 production + pilot (owner decisions: server/deploy target, pilot school, production secrets rotation)

### 2026-12-27: M5 parent PWA (`m5-parent-pwa`, AR-LMS-v2)
- Parent installs the school's own branded app and moves by thumb: mobile bottom nav (Home · Attendance · Fees · Announcements · More, only what modules/flags allow, child carried across sections, desktop sidebar unchanged), install card on home + More (Chromium prompt, iOS Share → Add to Home Screen steps, hidden standalone, 30-day dismissal), offline = branded offline page + banner only — **no child/parent data is ever cached** (shell allowlist: offline page, own manifest/icons, `/_next/static/*`). Flag `parent_pwa` (off, pilot-first) on top of `parent_portal`; migration 0031 (flag row only); flag off = today's pill nav, and phones that already registered clean up on next visit (caches deleted, worker push-only or unregistered)
- Pipeline: backend → frontend + pwa-mobile → security PASS (3 mediums fixed: subscription takeover via registrar owner write, flag-off cleanup reach, alerts sync dropping slug/pwa) → qa **READY FOR OWNER** (live pilot on al-noor only at 390x844 + 360px, bottom nav/install/offline/sign-out/flag-off cleanup verified, flag restored off, 0 pilots, no test data; no QA bugs)
- Tests: API full suite 442 passed (one clean run); vitest 329/46 files; e2e-api spec 48: 7 passed (production build, 360px); typecheck/lint/ruff/format/mypy/api-client clean
- Not tested: real Android/iOS install + installed-app offline launch, production HTTPS/subdomain. Next: M6 production + pilot

### 2026-12-27: M5 announcements (`m5-announcements`, AR-LMS-v2)
- Office posts a notice once — whole school, one branch, a class, a section, or one role — and exactly the targeted parents/staff see it: office list/create/edit/delete with audience chips + scheduled pill, staff inbox (`/teacher/announcements`, `/admin/my-announcements`, no permission needed, linked staff only), parent per-child list + home card. Flag `announcements` (off, pilot-first) on top of the existing module — both must be on; migration 0030 (`announcements` table, RLS, shape CHECKs); scheduled `publish_at` hidden from parents/staff until due; no expiry/draft/attachments/push/read receipts in v1
- Branch-scoped managers post/see only their branches (school-wide write needs an all-branches manage grant; other branch = 404); `role=student` stored with no reader yet; seeded roles unchanged (teacher/accountant get no announcements permission) — owner may change
- Pipeline: backend → frontend + pwa-mobile → security PASS (2 mediums fixed: staff-inbox role-branch leak, retarget race) → qa **READY FOR OWNER** (live pilot on al-noor only at 390x844 + 360px, targeting/scheduled/view-only verified against API, flag restored off, 0 pilots, module restored, test data cleaned; no QA bugs)
- Tests: API full suite 440 passed (one clean run); vitest 301/45 files; e2e-api spec 47: 6 passed; typecheck/lint/ruff/format/mypy/api-client clean
- Not tested: real phone/PWA install, Urdu-script titles, production deploy. Next: parent PWA bottom-nav + offline + branded install

### 2026-12-27: M5 admin dashboard (`m5-admin-dashboard`, AR-LMS-v2)
- Office opens `/admin` and sees today at a glance: active students/staff, attendance today (present %, unmarked separate, sections still to mark), fees (collected this month vs billed, cash today, outstanding, overdue + defaulters count), today + current session; every card links to the screen that owns the number. Flag `admin_dashboard` (off, pilot-first); migration 0029 (flag row only, no new table/permission/module); one core endpoint `GET /dashboard/summary`, per-block module+permission+branch gating (accountant students+fees, teacher students+own attendance, parent 403), flag off = today's redirect/mock and summary 403
- No calendar events (no calendar table yet), no pending-leave/staff-attendance KPI, no defaulter names — owner may change
- Pipeline: backend → frontend → pwa-mobile PASS → security PASS (4 lows fixed) → qa **READY FOR OWNER** (live pilot on al-noor only at 390x844 + 360px, numbers match API, flag restored off, 0 pilots, test data cleaned). QA found+fixed 1 bug: dashboard route lacked the permission marker for the route-coverage guard test
- Tests: API full suite 436 passed (one clean run); vitest 289/44 files; e2e-api spec 46: 5 passed; typecheck/lint/ruff/format/mypy clean
- Not tested: real phone/PWA install, production deploy. Next: M5 announcements, then parent PWA bottom-nav + offline + branded install

### 2026-12-27: M2 teaching assignments (`m2-teaching-assignments`, AR-LMS-v2)
- Office assigns one subject teacher per section + subject on Academics (assign/change/remove with confirm, "Not assigned" + still-need-a-teacher count); teacher sees own class-teacher sections + subject classes read-only on My classes (`/teacher/my-classes`, `/admin/my-classes`); staff profile gains Teaches list. Flag `teaching_assignments` (off) + module `students`; migration 0028 (`teaching_assignments`, RLS, unique section+subject); flag off = today's screens, my-classes routes 404
- Removing a subject from a class is blocked (409) while teachers are assigned to it; duplicate assignment 409; wrong-branch/inactive teacher and subject-not-in-class 422; cross-branch/cross-school 404. Subject teachers still cannot mark attendance and teacher `academics.view` is unchanged (owner decisions pending)
- Pipeline: backend → frontend → pwa-mobile PASS → security PASS (3 lows, non-blocking) → qa **READY FOR OWNER** (live pilot on al-noor only at 390×844, assign → My classes → change → remove → flag off; flags restored off, 0 pilots, test data cleaned; no QA bugs)
- Tests: API full suite 427 passed (one clean run); vitest 280/43 files; e2e-api spec 45: 5 passed; typecheck/lint/ruff/format/mypy clean
- Not tested: real phone/PWA install, Urdu-script names, production deploy. Next: M5

### 2026-12-27: M2 staff profile (`m2-staff-profile`, AR-LMS-v2)
- Office opens a staff member's full profile (contact / employment / school-role cards, class-teacher summary), edits every field incl. new email + address; linked staff login sees own profile read-only (`/admin/my-profile`, `/teacher/my-profile`). Flag `staff_profile` (off) + module `students`; migration 0027 (email/address columns + flag row); flag off = today's staff list/add screens
- Masking always on (not flag-gated): view-without-manage sees CNIC/phone/email masked, address + username hidden, phone search only in manage branches; masked values cannot be saved back (security fix in-slice)
- Pipeline: backend → frontend → pwa-mobile PASS → security PASS (1 low fixed) → qa **READY FOR OWNER** (live pilot on al-noor, flag restored off, test data cleaned; 360px checked, no horizontal scroll; no QA bugs)
- Tests: API full suite 420 passed (one clean run); vitest 272; e2e-api spec 44: 4 passed; typecheck/lint/ruff/mypy clean
- Not tested: real phone/PWA install, Urdu-script names/addresses, production deploy. Next: teaching assignments, then M5
- Pushed to AR-LMS-v2 `feature/m2-staff-profile` remote head `ea0dc0b` (snapshot push, 25 text files excl. PNG screenshots, 27 Dec 2026); not merged

### 2026-12-26: M2 student registration wizard (`m2-registration-wizard`, AR-LMS-v2)
- Office registers a student in 4 steps on the same page (student → family/guardians → class → review), values kept Back/Next, per-step validation reusing the long form's schema, Save sends one existing create-student call (family+guardians+student+enrollment atomic); sibling mode via family search. Flag `registration_wizard` (off) + module `students`; migration 0026 (flag row only); flag off = today's long form unchanged
- Pipeline: backend → frontend → pwa-mobile PASS (360px layout fixes) → security PASS (1 low: `<bdi>` on review values) → qa **READY FOR OWNER** (live pilot on al-noor, flag restored off, test data cleaned; 360px checked, no horizontal scroll). QA found+fixed 2 bugs live: Next auto-submitting on review, sibling creating a new family; regression spec 43 added
- Tests: API 413 collected all pass (not one clean run: stack restart + shared-DB contention, reruns green); vitest 265; typecheck/lint/ruff/mypy clean
- Not tested: real phone/PWA install, Urdu-script names on review, plan-cap notice live, production deploy

### 2026-12-26: M3 staff leave (`m3-staff-leave`, AR-LMS-v2)
- Staff member asks for own leave (dates + reason, withdraw own pending/approved-until-first-day); office with `staff.manage` in the person's branch approves or rejects with a note; nobody decides their own, even admin/principal. Approved leave pre-selects On Leave on the staff sheet, office Save writes it (saved marks never changed by a decision). Flag `staff_leave` (off) + module `attendance`; migration 0025 (`staff_leave_requests`, overlap refused by DB)
- Reason/note are redacted from `audit_log` (security fix in-slice). Same exposure in student leave 0023 needs an owner decision + separate migration; existing audit rows keep their copies
- Pipeline: backend → frontend/PWA → security PASS (1 medium fixed) → qa **READY FOR OWNER** (live pilot on al-noor, flag restored off, test data cleaned; 360px checked, no horizontal scroll)
- Tests: API full suite 412 passed; vitest 257; typecheck/lint/ruff/mypy clean
- Not tested: real phone/PWA install, Urdu/long-text wrapping, production build

### 2026-12-26: M3 offline attendance (`m3-offline-attendance`, AR-LMS-v2)
- Teacher sheet loaded online, Save with no connection queues on the phone (enrollment ids + statuses only, no names, owner-scoped) and auto-sends same school day on reconnect/app open; banner shows waiting/failed with Retry/Discard; sign-out warns + clears own queue. Flag `attendance_offline` (off); migration 0024 (flag row only, no schema change)
- Conflict guard: save may carry `base_records` (statuses shown when marked); if the sheet changed since (e.g. office correction) the whole save is refused 409, nothing written, no alerts; repeat sync is a no-op. Flag off = today's behaviour exactly. Next-day sync refused (office corrects past days); alerts/undo window start at sync
- Pipeline: backend → frontend → security PASS → qa **READY FOR OWNER** (pwa-mobile browser check pending)
- Tests: API attendance+alerts+flags 65 passed (full API suite 396 passed on develop before slice); vitest 252; typecheck/lint/ruff/mypy clean; live local stack health 200, pilot flag exercised then restored off
- Not tested: real phone offline flow in browser, iOS, offline app launch/roster cache (out of scope by design)

### 2026-12-26: M3 student leave requests (`m3-leave-requests`)
- Parent asks for leave per child and may withdraw it; office or class teacher approves, or rejects with a note; the marking sheet starts an approved child on Leave. Flag `leave_requests` (off); migration 0023 (`student_leave_requests`, `btree_gist`)
- Unusable text (lone surrogates) and NaN/Infinity now give 422 instead of 500 on the school API (the platform API still gives 500)
- Pipeline: security PASS, mobile PASS, qa **READY FOR OWNER**
- API suite 396 passed; vitest 241; mock e2e 89; API-mode 327 passed + 3 skipped (API and API-mode not in one pass: setup errors and slow-PC timeouts rerun green)
- Not tested: a real phone, iOS, a screen reader, load

### 2026-12-26: M3 attendance alerts to parents (`m3-attendance-alerts`)
- Saving today's sheet queues one alert per child and parent login; the worker sends it by Web Push after the undo window (0-30 min, default 5), corrections after that; parents turn alerts on per phone and may mute "present" only; office sees waiting/sent/failed/not reached. Flag `attendance_alerts` (off); migration 0022; `VAPID_*` env
- Pipeline: security PASS (teacher scope and one school delaying others fixed), mobile PASS, qa **READY FOR OWNER**
- API suite 369 passed; vitest 233; mock e2e 89; API-mode 307 passed + 3 skipped (3 test/setup failures rerun green). Real chain tested with a fake push service (`e2e-api/fake-push`)
- Not tested: a real phone or push service, iOS, https

### 2026-12-26: M5 parents see attendance and fees (`m5-parent-views`)
- Parent home per child (today's mark, dues), attendance month, challans, payments, challan PDF; read only, linked children only, same figures as the office. Flag `parent_portal` + modules `attendance` / `fees`; no migration
- Pipeline: security PASS (API and web), mobile PASS, qa **READY FOR OWNER** on the code merged with class logins
- API suite 328 passed; vitest 200; mock e2e 89; API-mode 283 passed + 3 skipped (2 test-side failures fixed and rerun). The "no current session" text on Parent logins was seen in a browser
- Not tested: real phone, installed app, offline, load

### 2026-12-26: M2 parent logins for a whole class (`m2-class-parent-logins`)
- Office picks a section, makes logins for all its parents (10 per request, result per parent) and prints slips, 8 per A4; temporary passwords expire after 14 days (closes P7). Flag `parent_portal`; migration 0021, not applied to dev yet
- Pipeline: security PASS after C1-C4 (parents could slow other schools' batches; lock order in refresh); mobile PASS; qa **READY FOR OWNER**
- API suite 320 passed; vitest 195; mock e2e 89; API-mode 268 passed, 3 failed on test setup (rerun 14/14), 3 skipped.
- Not tested: real phone, Android/iOS print dialog, Android Back with slips on screen (may leave without asking)

### 2026-12-25: M2 parent logins (`m2-parent-login`)
- Office creates, resets, disables and enables a guardian's login (one-time password, print slip), links siblings, removes a wrong guardian; the parent gets `/parent` with only their own children. Flag `parent_portal` (off); migrations 0019, 0019a
- Pipeline: security BLOCK (a one-branch manager could take over a parent with a child in another branch; parallel resets/logins stalled every school) → fixed, PASS; login answers and timing no longer show whether a phone has an account; mobile PASS; qa **READY FOR OWNER**
- On the merged code: API suite 308 passed + 2 skipped; vitest 190; mock e2e 89; all API-mode specs pass (two spec faults fixed and rerun). Not tested: real phone, installed PWA, real print dialog, several API processes

### 2026-12-25: Owner decisions (`m2-owner-decisions`, RULES R11)
- Student cap warns and never blocks (school, import, Super Admin console); discount reasons only with `fees.waive`/`fees.approve` in the student's branch; staff report "only absent or late" filter + desktop table; switching a module keeps its limits. Migration 0020
- Pipeline: security PASS (low O1 fixed), mobile PASS, qa **READY FOR OWNER**

### 2026-12-25: M2 student import from CSV (`m2-import`)
- Upload → check every row → confirm → all or nothing, up to 2,000 rows; families matched by CNIC / family number, unsure matches are asked; error file, template, rows deleted after import/discard/expiry; 20 uploads/hour, 60/day. Migration 0017; heavy requests queue (`core/gate.py`); 3 MB body cap app-wide
- Pipeline: security BLOCK twice (DB connections held by uploads) → fixed, PASS; mobile PASS; QA SEND BACK (forms during an import said "could not reach the server" although saved) → writes now answer in 2.5 s with nothing saved (`core/locks.py`), screens say so; security PASS → qa **READY FOR OWNER** (browser: 6 during a live import, 97 regression, mock 89)
- Full API suite 287 passed + 2 skipped; vitest 186. 2,000 rows: check 1-2 s, import 8-14 s. Not tested: a real Excel program, real phones, several API processes

### 2026-12-25: M3 staff attendance (`m3-staff-attendance`)
- Office sheet per branch and day, in/out times, late from the person's shift, nobody marks themselves without a visible "self-marked" note, monthly report + CSV; migration 0018
- Pipeline: security PASS, mobile PASS, qa **READY FOR OWNER** (47 browser tests; numbers checked by hand). Not tested on a real phone

### 2026-12-25: M4 nightly fee integrity check (`m4-fees-integrity`)
- New `worker` process (Arq, 02:00 Asia/Karachi) and `make fee-check`: re-adds every challan, payment, reversal and discount per school, stores the result, never repairs; migrations 0015, 0016. School: banner, "Last checked" line, findings page. Super Admin: status per school, counts only
- Pipeline: security PASS with 4 medium findings, fixed, re-check PASS; mobile PASS; qa **READY FOR OWNER** (api 234 passed + 2 skipped; vitest 163; mock e2e 89; API e2e 200 passed + 3 skipped). A scheduled run was seen on a throwaway worker
- Also: fee setup page builds a class's form only when opened (was unusable with 140 classes); a skipped challan number is handed back
- Limit: proves the ledger adds up, not that nobody altered it (`audit_log` is the evidence). Not tested: real phones, a run killed half-way

### 2026-12-24: M4 deferred slices, discounts + reports + PDF (`m4-fees-discounts`, `m4-fees-reports`, `m4-fees-pdf`)
- **Discounts + previous balance:** requests with maker ≠ checker, school approval limit (default 0), discount as a negative challan line, printed arrears lines; migrations 0013, 0014
- **Reports:** daily collection, month summary, defaulters, fee list, CSV downloads. **PDF:** three-copy challan, class print, family slip, receipt, school logo (WeasyPrint, killable workers, per-school limits)
- Pipeline: security BLOCK on reports (unbounded session length) → fixed, all three PASS; mobile PASS; QA SEND BACK on discounts (B1 lost reason after a dropped connection) → fixed → qa **READY FOR OWNER** for all three (API e2e 195 passed + 3 skipped; api 202 passed + 2 skipped on the host, PDF + report timing tests 15 passed in the image; mock e2e 89; vitest 145)
- Timing: class of 60 PDF 6-8 s on a quiet PC, 32-59 s under load; reports for 1,500 students under 1 s. Not tested: real printer/phone, installed PWA, Safari/Firefox, CSV in Excel, class near the 100-challan limit
- Not built: write-off of part-paid challans, sibling discount automation, late fees

### 2026-12-24: Demo sprint fixes (`m4-demo-fixes`)
- Fees: a refused cashier sees "Nothing was saved" with the other receipt; an unanswered payment survives a reload and can be checked, saved or forgotten; "Paid today" on the collect page; 20+ matches hint. Migration 0012: attendance keeps the section it was marked in. 10 s clock leeway for tokens
- Owner decisions: full guardian phone in defaulters for `fees.manage` (RULES R4.7), attendance stays with its section (R7.5)
- Dropdowns fell back to the old value after saving (section, school plan and others): fixed. Seed gives every demo school a current session. Dev DB reset; old one kept as `fss_backup_20261224`
- Pipeline: backend → security PASS → frontend → pwa-mobile PASS → qa SEND BACK (dropdown bug) → fixed, full suite re-run by the lead: **READY FOR OWNER** (api 172, web 118, mock e2e 89, API-mode e2e 147 + 3 skipped)
- Open: DB-level guard on `section_id` (security S2); deploy 0012 together with the API, outside school hours (S3); a cashier who ignores the warnings can still save an old attempt

### 2026-12-24: Demo sprint day 3, fees core (`m4-fees-core`)
- Migrations 0010, 0011 + module `fees`: fee heads, class fees, monthly challans, collection (oldest challan first, no over-payment), receipts, reversal, void, defaulters; insert/reverse-only ledger enforced by DB triggers and grants; new permission `fees.reverse` (admin/principal); fee screens in API mode
- Pipeline: backend → security PASS (S1, S4 fixed) → frontend → pwa-mobile PASS → qa **READY FOR OWNER** (api 164, web 112, mock e2e 89, API-mode e2e 139 + 3 skipped)
- **Fixed in `m4-demo-fixes`:** Q1 the second of two cashiers saving the same balance is not told that nothing was saved; Q2 a part payment repeated after a lost connection + reload is recorded twice (the idempotency key is lost on reload)
- Open lows: security S3 (store branch before any student branch change), S5, S6; frontend B1; defaulters not paged. Deferred: arrears lines (R4.5), nightly integrity check (R4.6)

### 2026-12-24: Demo sprint day 2, attendance core (`m3-attendance-core`)
- Migration 0009 `student_attendance`; module `attendance`: teacher marks own class (all present, tap absentees, save, same-day edit), office day view, past-day correction, monthly report; "office" = also `academics.manage` in the branch; school-timezone dates; unmarked is never shown as absent
- Also: M2 lows L6 and L7 fixed; unsaved-marks warning on in-app links; e2e specs 00/06 restore the current session; API e2e port configurable (`PORT=3210 pnpm --filter web e2e:api`, 3200 may be taken)
- Pipeline: backend → security PASS (L1 fixed) → frontend → pwa-mobile PASS → qa **READY FOR OWNER** (api 150, web 106, mock e2e 89, API-mode e2e 106 + 3 skipped)
- Open: security L3; B1 (module `students` off sends the office link to `/teacher`); Back button drops unsaved taps

### 2026-12-23: Demo sprint day 1, academics core (`m2-academics-core`)
- Migration 0008 + module `students`: classes, sections, subjects, families, guardians, students, enrollments, staff (RLS, audit, branch scope); API-mode screens for students, academics setup and staff; module off by default, on for al-noor in the seed
- Pipeline: backend → security → frontend → pwa-mobile → fixes → qa **READY FOR OWNER** (api 141, web 101, mock e2e 89, API-mode e2e 89 + 3 skipped); security re-check 2 PASS; QA-1 (long-name overflow) fixed afterwards, specs 10 + 11 re-run: 10 passed
- Open lows for fss-backend: **L6** families without students are unmasked for view-only users (fix before any import, student delete or family move); **L7** staff branch change does not re-check the linked login; also L1, L3, L4. Teachers see all sections, not only their own
- `make dev` / `make test-api` need `FSS_PLATFORM_PASSWORD`, `PLATFORM_DATABASE_URL`, `PLATFORM_JWT_SECRET` in the root `.env` (owner); until then the API suite runs on a throwaway Postgres with the CI values

### 2026-12-23: M1 slice 5, school settings screens (`m1-school-ui`)
- `/admin/settings`: users (create with one-time temp password, roles per branch, disable/enable), roles (permission matrix, system roles locked), branches, academic sessions (set current); menus/buttons from `/auth/me` permissions, branch pickers from `allowed_branch_ids`; API mode only (mock prototype unchanged)
- Pipeline: frontend → pwa-mobile PASS (spec 07, 360–1280) → security PASS (lows: raw unknown API error text, branch picker uses all-permission scope, `GET /users` not branch-limited) → qa **READY FOR OWNER** (api 131, web 93, e2e 89, API-mode e2e 74 + 3 skipped; specs 06–08)
- API gaps for later: no user display name, `/users` not paged, no single-session GET, per-permission branch scope in `/auth/me`

### 2026-12-23: M1 slice 4, Super Admin console (`m1-platform-ui`)
- Console wired to the platform API: 2-step login (password + TOTP), schools list/create (temp password shown once)/detail, plans + modules, flags, suspend/reactivate, audit log; own cookies (`Path=/platform`, SameSite=Strict)
- Host gating in `proxy.ts`: `/platform` only on `PLATFORM_HOST` (404 elsewhere), `/` there → 307 `/platform`; platform server actions refuse school hosts, school actions refuse the platform host (incl. forwarded actions)
- Pipeline: frontend → pwa-mobile PASS → security BLOCK (H1 platform actions on school hosts; M1/L3 fixed; re-check PASS) → qa **READY FOR OWNER** (api 131, web 85, e2e 89, API-mode e2e 62 + 3 skipped; new owner-flow spec 05)

### 2026-12-23: M1 slice 3, Super Admin platform API (`m1-platform-api`)
- Separate service `app.platform_main` on :8001, DB role `fss_platform` (BYPASSRLS, minimal + column-level grants, no access to password hashes), own JWT secret/audiences; school API mounts no platform routes
- Super admins (CLI/seed only) with mandatory TOTP; schools list/create/onboard (first admin, Main Campus, roles, session, plan)/branding/suspend/reactivate; plans + per-school module overrides; flags off → pilot → general → retired; append-only `platform_audit_log` (incl. failed logins). Migrations 0006, 0007
- Pipeline: backend → security PASS (L1 column grants, M2 secret check, L3 reserved names, L4 failed-login audit fixed; re-check PASS) → qa **READY FOR OWNER** (api 131, web 73, e2e 89, API-mode e2e 33 + 2 skipped)
- Dev super admin `super@fss.localhost` / `fss-dev-super-2026`; TOTP code: `cd apps/api && python -m scripts.platform_admin totp super@fss.localhost`

### 2026-12-23: M1 slice 2, roles + branches + sessions (`m1-roles`)
- Migration 0005: `roles`, `role_permissions`, `user_roles` (branch_id NULL = all), `academic_sessions` (one current), `branches.is_active`; `users` audit with `password_hash` redacted
- Permission catalog `<area>.view|manage` in code; 6 seeded system roles; `require_permission` + branch scope on every route (out-of-scope id → 404); escalation, self-change and last-admin guards; disable kills sessions; `/auth/me` returns roles/permissions/branches. Core, no flag. Backend only (UI in slice 5)
- Pipeline: backend → security PASS (M1 role-permission removal escalation, L2 system role rename, L3 branch activation scope fixed; re-check PASS) → qa **READY FOR OWNER** (api 107, e2e 89, API-mode e2e 22 + 1 skipped)

### 2026-12-23: M1 slice 1, users + login per school (`m1-auth`)
- Users/refresh/reset tables (RLS, per-school usernames), argon2id, JWT access + rotating refresh (httpOnly cookies), first-login password change, forgot/reset link (dev: API log), lockout, auth by default (T1 done)
- Pipeline: backend → frontend → pwa-mobile PASS → security PASS (M1 argon2 off event loop, M2 `FOR UPDATE` lockout race fixed; re-check PASS) → qa **READY FOR OWNER** (api 93, web 73, e2e 89, API-mode e2e 13 + 1 skipped)
- No `.env` yet: lead/QA ran with dev placeholders exported in the shell (scratchpad script), as in 0B
- Env note: `pnpm e2e:api` webServer can exceed 240 s on this machine; QA ran `next start` by hand

### 2026-12-22: Token-saving setup
- Old log entries → `docs/progress-archive.md`; this file now holds status + open items + current milestone only
- Subagents run on Sonnet (security stays on the main model); agents read only what the task needs; handoff sections capped (see `docs/handoffs/_TEMPLATE.md`)
- Pipeline lite for small changes (AGENTS.md); owner decision recorded in RULES.md

### 2026-12-22: Start M1
- Owner: start next phase; testing deploy (Vercel + Neon) after M1
- Branch `feature/m1-auth`, stacked on `feature/phase-0b-foundation`
- M1 slices: (1) `m1-auth` users + login + password change/reset + auth by default (T1) (2) `m1-roles` custom roles, permissions, branch-scoped user roles, branches + academic sessions (3) `m1-platform-api` platform role/DB access, super admins with TOTP 2FA, platform audit log, schools onboard/branding/plans/modules/flags/suspend (4) `m1-platform-ui` wire the Super Admin console (5) `m1-school-ui` login, users/roles/branches screens
- Defaults until the owner says otherwise: seeded roles per RULES R2.2; reset by email link (dev: link printed in the API log, no real email/SMS provider yet)
