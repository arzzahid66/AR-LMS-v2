# Handoff: Phase 2 Online Fees

- **Milestone:** Phase 2
- **Branch:** `feature/phase2-online-fees` (isolated clone, from `develop` head with certificates; Syllabus 0041 in progress in main checkout)
- **Feature flag:** module `fees` + flag `online_fees` (off; pilot-first). Online fees lives inside the fees module so verification writes the same payments/allocations ledger (no cross-module internals, RULES R5.1); pilot = fees module on + flag pilot for one school.
- **Goal (one line):** parents pay a challan by JazzCash/Easypaisa/bank transfer to the school's own account and upload proof; the office verifies it into the fee ledger or rejects with a reason.
- **Scope / out of scope:** school payment accounts per method, parent submission with proof image/PDF, office verify/reject/reverse queue, parent status + receipt print. No merchant/gateway account, no auto-verification, no WhatsApp channel.
- **Status:** backend ☑ · frontend ☑ · pwa-mobile ☑ · security ☑ · qa ☑ READY FOR OWNER · owner ☐ (merge after Syllabus push/Neon 0041)
- **Sequencing:** migration `0042` revises Syllabus `0041`; merge/push/Neon only after Syllabus lands on develop. Local work on isolated DB `fss_ofees` (portable Postgres 5433); main checkout/DB untouched.

## Backend (2026-12-28)

- Verdict: done, not pushed/merged/deployed; Neon untouched (migration applied only to isolated local DB `fss_ofees` on portable Postgres 5433; main checkout/DB untouched).
- Migration `0042_online_fees` (revises Syllabus `0041`, additive): `online_payment_accounts` (one per method/school, enable/disable, account number audit-redacted), `online_payment_submissions` (immutable claim, guard trigger pending→verified|rejected, verified→reversed, partial unique reference per school+method while pending/verified, reference/payer/reason audit-redacted), `online_payment_proofs` (insert-only bytes, audit-redacted). All tenant_id + composite PK/FKs + RLS enable/force + audit cols/triggers, no DELETE grants. `payments.method` grows to cash/bank/jazzcash/easypaisa (reference required non-cash). Flag `online_fees` seeded `off`.
- Module: inside fees (`app/modules/fees/online.py`) so verification writes the same ledger; office router `/api/v1/fees/online/*` (module+flag), parent router `/api/v1/parent/children/{id}/online-fees` (module+parent_portal+flag, MyChild). Permissions: accounts write `fees.approve` school-wide (accountant cannot redirect money), queue read `fees.view` branch-scoped, verify/reject `fees.manage`, reverse `fees.reverse`.
- Parent submit: enabled method only, own child's open challan, amount ≤ balance (strict paisa), paid_on not future/>1y, reference format, proof base64 ≤2 MB (magic-byte sniff, image decode+re-encode ≤1600px, PDF header/EOF + no active content), idempotency key, duplicate-reference 409, max 5 pending/child, submit rate limit. Body read before DB transaction.
- Verify: submission row lock (double verify = same receipt, parallel test), challan lock + balance re-check (overpay 409), inserts payment (method/reference, idempotency key = claim id) + allocation to the chosen challan only. Reject/reverse need reason; reverse inserts reversing ledger entry; a ledger-side reversal also shows the claim reversed. Proof served no-store/nosniff/CSP-sandbox, image inline, PDF attachment.
- Tests: `tests/test_online_fees.py` 5 passed (gating/permissions, partial verify+reverse, reject frees reference, overpay guards, proof validation, cross-tenant 404, audit redaction, parallel verify allocates once). Leak test tables + seeded rows added; conftest teardown updated. OpenAPI + TS client regenerated.

## Frontend (2026-12-28)

- Verdict: done, not pushed/merged/deployed; Neon untouched. Nav: admin/accountant "Online payments" (`/admin/fees/online`), parent "Pay online" (`/parent/fees/online`), both module+flag gated (flag off = no links, routes 404). Method labels added to fee desk/parent/collection report.
- Office: account settings forms (admin/principal; others read-only cards), queue with status filters/paging, proof image/link, verify, reject/reverse with reason, receipt print (school logo/colours, print-slip portal).
- Parent: enabled accounts only with instructions, submit form (challan picker with balances, amount Rs, reference, date, optional payer, proof file) via route handler (server-action body cap), own submissions with status/reason/receipt print.
- Tests: web unit rules 3 new, tsc/eslint clean on touched files. E2e-api spec 57 (360px, isolated stack/DB): see QA.

## PWA / Mobile (2026-12-28)

- Verdict: PASS pending QA screenshots. 360px: office settings/queue and parent submit/status/receipt checked by spec 57 `noSideScroll`; controls min-h-11 (44px), file input 44px, account number break-all, cards stack. Nothing stored in local/session storage; proof/status are no-store; service worker never touches POSTs. Parent bottom nav gains "Pay online" only while flag+module on (bar scrolls past eight tabs, syllabus fix).

## Security (2026-12-28)

- Verdict: **PASS** (self-review of full diff; money/uploads/new tables/endpoints). Next: QA, then owner merge after Syllabus lands.
- PASS: RLS+composite FKs on all three tables (leak test seeded), no DELETE grants, claim immutability + status transitions enforced by DB guard trigger, duplicate reference unique per school+method (never cross-school), verify row-lock + claim-id idempotency key + challan lock/balance re-check (parallel verify allocates once, tested), bigint paisa strict, destination accounts writable only `fees.approve` school-wide, branch scope 404s, parent guardian-link per request, proof magic-byte + re-encode/PDF active-content refusal + size/pixel caps, proof serving no-store/nosniff/sandbox/attachment-for-PDF, audit redaction (account number, reference, payer, reason, proof bytes — asserted in tests), flag+module gating on every route, submit rate limit + pending cap.
- Residuals (accepted, record before pilot): proof bytes in DB until object storage (tenant_logo precedent, ≤2 MB, re-encoded); PDF active-content check is marker-based (hex-escaped names could slip — served as attachment+sandbox, never inline); submit limiter per-process; pending-cap race can exceed 5 by parallel submits (office queue only); reversing via the old payments endpoint shows the claim reversed without a parent-visible reason; branch snapshot at submit (transferred student decided by old branch); collection "bank" total includes JazzCash/Easypaisa (by-method report separates them).
- Owner decisions (non-blocking): account settings admin/principal only; one account per method; rejected/reversed reference can be resubmitted; verified amount counts in collection on verification day, not paid_on.

## QA (2026-12-28)

- Verdict: **READY FOR OWNER** (isolated clone/DB `fss_ofees` only, Neon untouched, not merged/pushed/deployed). Merge sequencing: Syllabus QA READY and on local `develop` in the main checkout, but not yet snapshot-pushed/deployed with Neon `0041` at QA time — merge/push/Neon `0042` only after that lands, then rebase/merge develop (expect conflicts in nav/messages/OpenAPI/TS client/PROGRESS; spec renumbered 56→57 because Syllabus took 56).
- Full API suite in 4 chunks on the isolated DB: all green after one guards fix (S608 noqa removed; guards+online re-run 18 passed). Web unit **61 files / 466 passed**, tsc + eslint clean, ruff/format/mypy clean on touched backend files (3 pre-existing ruff errors in untouched certificates/modules code). Migration `0042` downgrade→upgrade verified.
- E2e-api spec 57 **4 passed** (production build, 360px, isolated API/web ports): flag off (403/401, no links, 404s) → pilot al-noor → admin sets JazzCash account (accountant 403) → parent partial payment with proof → accountant verifies (ledger +Rs 1,000 exactly) → parent receipt print → admin reverse with reason → flag off hides everything. Screenshots 01–07 in `~/workspace/AR-LMS-v2-screenshots/phase2-online-fees/` verified visually (office settings/queue/proof, parent submit/pending/receipt/reversed; no side scroll). Flag/module restored off (0 pilots, QA rows deleted).
- QA fixes along the way: proof PNG fixture, label `id`s (a11y), parent submit refresh after success, receipt number on the office card, cleanup column name.
- Owner decisions carried from security (non-blocking): accounts admin/principal only, one account per method, rejected/reversed reference resubmittable, collection counts on verification day, proof bytes in DB until object storage.
