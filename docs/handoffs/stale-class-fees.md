# Stale class-fees page cannot restore a removed fee head

Audit of full-list replace endpoints after the stale role-permission guard
(`expected_permissions`): user roles and chat participants are single
add/remove, platform school modules and flag pilots are single toggles,
teaching assignment is a single-row replace — all safe. Real gaps remain in
class subjects (`PUT /classes/{id}/subjects`), exam grade bands, plan
modules and class fees. Chosen: **class fees** — it is money. The setup form
sends the whole charged list, so a page loaded before another admin removed a
head silently charged it again on save, zeroed a head that was just added,
and put back an old amount. No migration, no new flag/permission/table.
Owner residuals untouched (online-fees proof decision, Fatima pilot flags,
VPS/domain/secrets).

## Backend
- `PUT /fees/structures/{class_id}` now requires `expected_items` (the charged
  head+amount list the editor loaded; both lists capped at 100). Required, not
  optional, so no caller can save blind over a newer edit. Set compare
  (order/duplicates tolerated) of `(fee_head_id, amount_minor)` pairs against
  the stored charged list, under a new class-row `FOR UPDATE` lock held to
  commit: a racing second save waits, then sees the new list and gets 409.
  Mismatch → 409 `someone else changed this class's fees; reload the page`,
  nothing written. Missing list → 422.
- Check order: session, branch-scope 404, duplicate head 422, unknown head
  404, then stale 409. Cross-school/other-branch ids still 404 before any
  compare (no oracle).
- All in-repo callers updated (web action, `test_fees_api`,
  `test_fees_discounts`, `test_student_import`, e2e-api specs 16–23, 30, 38;
  reused-class specs 16/20 load the current list first). OpenAPI + TS client
  regenerated. New test
  `test_stale_class_fees_page_cannot_restore_a_removed_head`: remove+lower →
  stale full save 409 + fees unchanged → reloaded save 200 → missing expected
  422 → wrong-amount expected 409 + unchanged.
- Verified on isolated throwaway PG16 :55492 (fresh migrate to head 0071 +
  seed, Neon/`.env` untouched): fees api+discounts **20 passed**, import
  lock test **1 passed**; ruff check/format + mypy touched clean.

## Frontend
- Class-fees form carries the loaded charged list in a hidden
  `expected_items` field (`headId:amountMinor` pairs, already visible as
  amount boxes — no secret). The server action parses it; a page cached from
  before this guard (field missing/unreadable) is refused with the reload
  message instead of saving blind.
- New `fd.err.classFeesChanged` in EN/Roman/Urdu, mapped from the API detail
  in `lib/fee-desk/errors.ts`, answered via `getServerT()` (cookie locale):
  bare `getT()` in a server action is always English. Other fee-action errors
  keep the existing pattern (systemic, not this slice).
- Web unit full **93 files/709 passed**, tsc clean, eslint touched clean,
  prod `next build` clean (via e2e webServer).

## PWA / Mobile + UI/UX
- **Verdict PASS.** Screenshots `docs/handoffs/screenshots/stale-class-fees/`
  01–02 desktop + 360 viewed native (dummy QA class/head, seeded
  city-grammar): setup form with loaded amount, stale-save refusal alert
  readable at both widths, profile pill top-right only, no language/sign-out
  in top bar, no help box, overflow X = 0, save button 44px. Seed branding
  (blue) shown; no branding code touched.

## Security
- **Verdict PASS.** No new access: `fees.manage` + branch scope unchanged and
  checked before the compare; 409 reveals only "changed since you loaded" to
  someone who can already read the class fees. Tampered/unknown expected
  pairs → 409, no write; oversized lists 422 (cap 100); strict paisa amounts
  unchanged. Refused saves write nothing; successful saves audited as before.
  Class-row lock is held only to commit and taken after scope checks; no new
  lock ordering against challan/payment row locks (different rows, fee save
  never touches challans). Hidden field holds own-class amounts already
  rendered in the form. Error detail is a static string. Diff secret scan
  clean.
- Deploy note: web + API ship together from `develop`. API-first window: old
  web saves get 422 (visible refusal, self-heals). Web-first window: old API
  ignores the extra field (pre-fix behaviour until API lands). No data risk
  either way.

## QA
- **Verdict READY FOR OWNER.** Real journey on the throwaway stack (API
  :8052, platform :8053, web prod :3252, dummy data): admin opens QA class
  (Rs 1,500.50 loaded) → other admin removes the head via API (200) → stale
  page Save → refusal shown desktop + 360, stored items still `[]` →
  reloaded save works (e2e spec 25 new test). Backend 20+1, web unit 93/709
  above.
- e2e-api spec 25: tests 1, 3 and new 4 passed (3+4 run together after a
  rerun); test 2 (form before script loads) fails on this stack because the
  held `_next/static` route does not hold hydration here — inputs already
  present (class_id + amount existed before this slice; expected 0 already
  violated), pre-existing environment flake, not this change.
- Residuals unchanged: owner items above; real-device rendering unverified;
  class subjects / grade bands / plan modules still full-list without a
  guard (next candidates, lower value than money).
- Next: coordinator merge/push; no push from this slice, no migration.
