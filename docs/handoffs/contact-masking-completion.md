# Contact masking completion (backend slice, local branch)

## Why this slice (audit)
After student/guardian/staff/user masking, an audit of every API output
field carrying a phone/email/CNIC found two remaining surfaces giving a
view-only caller the whole number: online-fees `payer_phone`
(`fees.view`, branch scope) and admission-inquiry `phone`
(`website.view`, school-wide). Everything else is already masked,
manage-guarded, parent-own, or platform-only. This closes the masking
series. Owner-blocked items (pilot, VPS, domain, secrets, financial
reasons redaction) untouched; `decision_reason`/discount reasons and
the proof file were deliberately left as-is.

## Backend (fss-backend) — done on `feature/contact-masking-completion`
- `app/core/identity.py`: shared `mask_tail(value, keep)` (same shape as
  the existing copies: last 3 digits kept, dashes stay).
- `fees/online.py` `_out`: office answers mask `payer_phone` unless the
  caller holds `fees.manage` in that submission's branch (R4.7
  precedent). Parent paths pass no access — own submissions stay whole;
  verify/reject (manage-guarded) stay whole; reverse-only is masked.
- `website/office.py` `list_inquiries`: `phone` masked unless
  school-wide `website.manage` (`has_global`); a branch-scoped manage
  grant stays masked, matching the PATCH guard. PATCH answer whole.
- No migration, no schema/permission change; OpenAPI + TS client
  regenerated for the one changed endpoint description.
- Tests (isolated throwaway PG16 :55491, fresh migrate to 0071, roles
  via `infra/postgres/init/01-roles.sh`, torn down after; Neon/`.env`
  untouched): new `test_payer_phone_masked_for_fees_view_only`
  (view-only + manage-in-other-branch masked in list+detail,
  accountant/admin/parent whole) and
  `test_inquiry_phone_masked_for_website_view_only` (view-only +
  branch-scoped manage masked, admin whole in inbox+PATCH, view-only
  PATCH 403). Counts: online_fees+website 9, fees_api+roles+
  website_inquiry_push 28, isolation+openapi+guards+flags 50 (after
  regen), ruff/format/mypy clean on touched files.

## Frontend contract (next step)
- Values arrive already masked (`****-****567` style); no client logic
  needed to hide anything. Optional quiet note where a masked number
  shows, mirroring the user-detail note: online-fees office queue
  (`components/online-fees/office.tsx` prints `payer_phone`) and the
  website inbox screen. A masked value must never be offered as a
  `tel:` link or copy target.
- No shape change: same fields, same types.

## Residuals
- Proof screenshots remain readable with `fees.view` (may show payer
  details inside the image) — restricting that is a workflow decision
  for the owner, not taken here.
- Existing mask-helper copies in students/iam left untouched
  (surgical); new callers use `core.identity.mask_tail`.
- Local branch only: no push, no Neon change. Coordinator merges to
  develop; security/QA steps still to run in the pipeline.

## Frontend (fss-frontend) — done on `feature/contact-masking-completion`
- `lib/masked-contact.ts` (+ unit test): `isMaskedContact` — a value with
  stars is display-only, never a `tel:` link, copy target, or edit value.
- Online-fees office queue: masked `payer_phone` stays plain text
  (`dir="ltr"`) with a quiet muted note under the meta line
  (`of.maskedNote`, testid `payer-phone-masked-note`); whole numbers and
  the receipt print are unchanged (receipt never printed the phone).
- Website inquiry inbox: masked `phone` now renders as plain text + quiet
  note (`website.maskedNote`, testids `inquiry-phone-masked` /
  `inquiry-masked-note`) instead of the previous `tel:` call link — that
  link would have dialled the last 3 digits. Manage callers keep the
  whole number as the underlined `inquiry-call` link, no note.
- i18n: both notes in EN / Roman Urdu / Urdu, parity 4194/4194.
- Tests: web unit 91 files / 700 passed, tsc clean, eslint clean on
  touched files. New `e2e-api/79-contact-masking-api.spec.ts` (QA_PSQL
  gated, dummy data, flags/modules + QA rows restored/deleted after):
  view-only masked + note + no tel: on both screens, admin whole + call
  link + no note — **2 passed** on isolated throwaway PG16 :55492 (fresh
  0071 + seed, API :8045/platform :8046/web prod :3245, Neon/`.env`
  untouched, torn down). Regression 78 passed; 77 fails on a fresh seed
  because the seeded teacher still must change password (pre-existing,
  unrelated screens).
- Screenshots `~/workspace/AR-LMS-v2-screenshots/contact-masking-completion/`
  01–07 viewed: viewer masked + note 360/desktop both screens, admin
  whole 360/desktop; 360 no side scroll (asserted in spec), profile
  avatar top-right only, no empty-space regression.
- Next: pwa-mobile → security → qa → owner; merge/push coordinator/owner
  only. Residuals unchanged (proof image readable with `fees.view`).

## Security (fss-security) — PASS, reports only, no product code changed
- Scope correct: payer masked in the single `_out` unless `fees.manage` in the submission's branch (global
  manage counts; manage in another branch, view-only and reverse-only all masked; verify/reject are manage-
  guarded in-branch so whole; parent paths pass no access and stay own-whole). Inquiry masked unless school-
  wide `website.manage` (`has_global`); branch-scoped manage masked and PATCH 403, matching the school-wide
  PATCH guard, whose answer stays whole.
- Bypass sweep clean: no other reader of either table/field exists (grep over API+web) — no
  search/export/CSV/print surface carries either number (receipt print never had the phone; fee reports/PDFs
  read neither table); list filters are status/page only, so search params are ignored and cannot oracle
  digits; frontend masked values are plain text + note, never `tel:`/copy/edit (`isMaskedContact`, whole
  values cannot contain `*` per the validators).
- Masked write-back impossible: no submission edit endpoint, inquiry PATCH schema has no phone field (extra
  field ignored, stored value untouched — probed), DB grants are column-scoped UPDATE without the phone
  columns, masked payer resubmit is 422.
- Audit/logs/push clean: both tables' audit triggers redact the phone since creation (0042 `payer_phone`, 0051
  `phone`; no later migration drops it — probed `audit_log` carries no whole number); no logger in either
  office module; inquiry push payload is generic (school name + fixed body, no parent data), online fees sends
  no push; SW treats all `/api/*` as network-only, website inbox explicitly so.
- Enumeration/timing: cross-tenant, out-of-branch and random ids all return the identical 404 body (probed
  byte-equal); masking is a fixed last-3 tail with no per-digit branching or query difference.
- Probes (temporary test file, deleted after; isolated throwaway PG16 :55493, fresh migrate 0071, dummy data,
  Neon/`.env` untouched, torn down): 2 probe tests passed covering search-oracle params, decide 403s without
  leak, reverse-only masked answer, branch scope, cross-tenant list/detail/proof/PATCH, other-parent 404s,
  write-back attempts and audit-log absence; existing `test_online_fees` + `test_website` 9 passed,
  `test_tenant_isolation` 19 passed, web `masked-contact` unit 2 passed.
- Residuals: (1) known owner residual CONFIRMED — proof file readable with `fees.view` in branch (probed 200),
  may show payer details in the image; restricting it stays the owner's workflow call, not a send-back for
  this slice. (2) Info, pre-existing: mask shape reveals length + last 3 (accepted guardian/user precedent);
  public inquiry per-phone rate limit can confirm a fully-guessed number was used 3×/day at that school (429
  vs 409/201) — outside this slice.
- Next: qa → owner; merge/push coordinator/owner only.

## QA (fss-qa) — READY FOR OWNER (2026-12-31)
- **Verdict READY FOR OWNER** (tests/docs only, no product code; one stale-test
  fix below). Isolated throwaway PG16 :55494 (fresh migrate 0001→0071 + seed,
  API :8047/platform :8048/web prod :3247, Neon/`.env` untouched, torn down;
  dummy data only). A runtime restart mid-QA wiped the stack; regression
  70–78 was re-run on a rebuilt throwaway stack (PG18 binaries, same
  migrate 0071 + seed) — journey/spec 79 ran on the PG16 stack.
- Journey 13/13 (own script, QA rows deleted + flags/modules restored):
  parent submit + own list whole; view-only (`fees.view`+`website.view`)
  queue/detail/inbox masked (`****-****567`, `********`+last3), admin whole
  both; viewer inquiry PATCH + submission verify 403 with no whole number in
  the body; cross-school (city-grammar, modules on) queue/inbox empty,
  detail 404, al-noor viewer token rejected 401 there.
- Counts: full API suite **679 passed, 3 failed** — all three accounted for
  and none from this slice: 2 student-import failures were my first
  cluster's SQL_ASCII encoding (Urdu/combining marks, 22P05; both pass on
  the rebuilt UTF8 cluster), 1 was the stale sweep below. After the fix:
  parent_logins+online_fees+website **21 passed**; fees_api+roles+
  inquiry-push+isolation+openapi+guards+modules-flags **78 passed**.
  Web unit **91 files/700 passed**, tsc clean, eslint spec 79 clean,
  ruff/format clean on the touched test.
- Test fix (only change): `test_parent_gets_nothing_from_any_other_route`
  allowlist now includes the parent's own `/parent/alerts/phone` — the
  fixture turns fees+parent_portal on, which became a push pair in the
  fee-challan slice, so subscribe is legitimately open there (422 on an
  empty body, not 403); gated-off case stays covered in
  test_modules_flags. Pre-existing, unrelated to masking.
- E2E: spec **79: 2 passed** (view-only masked + quiet note + no `tel:` on
  both screens 360/desktop; admin whole + call link + no note). Screenshots
  `~/workspace/AR-LMS-v2-screenshots/contact-masking-completion-qa/` 01–07,
  viewed native: masked+note at 360 both screens, admin whole 360/desktop,
  no side scroll (also asserted in spec), avatar top-right only.
- Regression 70–78: **20 passed, 1 failed** — spec 70 "home-only staff"
  (pre-existing, unrelated: it sets staff_profile off then expects a
  My profile link/page, but /home carries no such link and the page 404s
  while that flag is off; slice diff touches neither). Spec 77 passed in
  sequence; its known fresh-seed-alone failure is the seeded teacher's
  must-change-password landing (spec 70's teacher sign-in clears it first)
  — student-masking/seed behaviour, unrelated to this slice. Spec 78 passed.
- Residuals unchanged: proof file readable with `fees.view` (owner workflow
  call), mask reveals length+last 3 (precedent). Next: owner; merge/push
  coordinator/owner only.

## UI/UX — PASS (2026-12-31, docs only, no product code)
- **Verdict PASS.** Viewed all 14 screenshots native (frontend
  `contact-masking-completion/` 01–07 + QA `contact-masking-completion-qa/`
  01–07, dummy data): viewer masked + note on both screens at 360 and
  desktop, admin whole number + underlined call link + no note.
- Masked note is quiet and professional: one `text-sm
  text-muted-foreground` line under the meta/phone, no banner, icon or
  colour, wording says why ("partly hidden because you can view … but
  not manage …"). Masked phone is plain text, not styled as a link;
  admin call link keeps its underline, so affordance matches permission.
- 360px: no side scroll (also asserted in spec 79) and nothing clipped —
  filter chips wrap, long transaction id wraps, cards stay inside the
  gutter. Touch targets 44px by class (`min-h-11`): chips, buttons,
  call link, profile pill, checkbox label rows, "Turn on alerts" link;
  the masked note/phone are non-interactive, correctly no fake target.
- Desktop: content is full-width and managed (3-col payment accounts,
  2-col form fields, inquiry card stretches); no unmanaged empty space
  introduced by this slice. Profile avatar pill top-right only at 360
  and desktop; no language/sign-out in the bar and no bottom-left help
  box — code confirms both live only inside `ProfileMenu` dropdown.
- Urdu RTL: no Urdu screenshot in either set, so not visually verified
  here; verified by construction — `html dir=rtl` for `ur`, masked phone
  spans carry `dir="ltr"`, note inherits RTL alignment, profile menu
  uses logical `ps/pe/end`, and both notes exist in EN/Roman/Urdu
  (parity 4194/4194 per frontend). Same muted-note pattern as the
  already-verified user/student masking notes.
- Premium look holds: tenant green→blue gradient CTAs/avatar/nav pill,
  shadowed rounded cards, no flat/cartoon regression (slice adds only
  muted text). Pre-existing notes, not this slice, no SEND BACK:
  student name/id wraps to 3 lines at 360, bottom nav stamps over
  content in full-page captures, desktop proof image letterboxes with
  white side bands, viewer sidebar is sparse below its two menu groups.
- Next: owner; merge/push coordinator/owner only. Real-device rendering
  unverified.
