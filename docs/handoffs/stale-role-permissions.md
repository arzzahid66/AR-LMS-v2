# Stale role page cannot restore a removed permission (W2) (`develop`, local)

Chosen from PROGRESS open items (M4 list, ex-`m4-fees-discounts.md` W2): the role
editor sends the full permission list, so a page loaded before another admin
removed a right silently put that right back on save (confirmed at API level in
the fees slice; saver must hold the right, audited — still a real access defect,
not owner-blocked). Fix as W2 prescribed: send the loaded list too, 409 if changed.
No migration, no new flag/permission/table. Owner residuals untouched (proof
`fees.view` decision, Fatima pilot, VPS/domain/secrets).

## Backend
- `PUT /roles/{id}/permissions` now requires `expected_permissions` (the list the
  editor loaded; both lists capped at 256). Required, not optional, so no caller
  can save blind over a newer edit. Set compare (order/duplicates tolerated)
  under the existing role-row `FOR UPDATE` lock, held to commit: a racing second
  save waits, then sees the new list and gets 409. Mismatch → 409
  `someone else changed this role's permissions; reload the page`, nothing written.
- Check order unchanged where it matters: cross-school 404 (RLS) first, admin
  role 403, unknown wanted key 422, parent-role 403, then stale 409, then the
  existing `can_grant` escalation guard on the changed set.
- All in-repo callers updated (web action, `test_roles`, `test_parent_logins`,
  e2e spec 00). OpenAPI + TS client regenerated. New test
  `test_stale_role_page_cannot_restore_a_removed_permission`: remove → stale full
  save 409 + role unchanged → reloaded save 200 → missing expected 422 → unknown
  expected key 409 + unchanged.
- Verified on isolated throwaway PG16 :55481 (fresh migrate to head 0071 + seed,
  Neon/`.env` untouched, torn down): `test_roles` + `test_parent_logins`
  **28 passed**; ruff check/format + mypy `app/iam.py` clean.

## Frontend
- Permission matrix carries the loaded list in a hidden `expected_permissions`
  field (comma-joined keys, already visible as checkboxes — no secret). The
  server action parses it and sends it; a page cached from before this guard
  (field missing) is refused with the reload message instead of saving blind.
- New `sch.err.roleChanged` in EN/Roman/Urdu, mapped from the API detail in
  `lib/school/errors.ts`. This action answers it via `getServerT()` (cookie
  locale): bare `getT()` in a server action is always English — the same bug the
  not-found slice fixed on its surface. Other school-action errors keep the
  existing English pattern (systemic, not this slice).
- Web unit full **93 files/709 passed**, tsc clean, eslint touched clean, prod
  `next build` clean.

## PWA / Mobile + UI/UX
- **Verdict PASS.** Screenshots `docs/handoffs/screenshots/stale-role-permissions/`
  01–05 viewed native (dummy QA role, seeded school, tenant branding set to deep
  violet→indigo on the throwaway DB only): role page desktop + 360, stale-save
  refusal desktop + 360 + Urdu RTL 360. Premium gradient buttons/sidebar, profile
  pill top-right only, no language/sign-out in top bar, no help box, no empty
  space, overflow X = 0 at 360 in all states, save button 44px.
- Defect found + fixed: multi-line Urdu alert overlapped itself (`text-sm`
  line-height overrides the Urdu body leading) — `html[lang="ur"] [role="alert"]`
  line-height 2.1 in globals.css; re-shot 05, lines separated, Nastaleeq unclipped,
  RTL mirrored incl. bottom nav.

## Security
- **Verdict PASS.** No escalation added: a `roles.manage` holder could already
  read the current list and save it; `can_grant` still gates every added/removed
  right. 409 reveals only "changed since you loaded" to someone who can view the
  role anyway; cross-school ids still 404 before any compare (no oracle).
  Tampered/unknown expected keys → 409, no write; oversized lists 422 (cap 256).
  Refused saves write nothing (no audit row); successful saves audited as before.
  Hidden field holds own-role permission keys already rendered as checkboxes.
  Error detail is a static string. Diff secret scan clean.
- Deploy note: web + API ship together from `develop`. API-first window: old web
  saves get 422 (visible refusal, self-heals). Web-first window: old API ignores
  the extra field (pre-fix behaviour until API lands). No data risk either way.

## QA
- **Verdict READY FOR OWNER.** Real journey on the throwaway stack (API :8041,
  web prod :3241, dummy data, torn down): principal opens QA role
  (`fees.view,roles.view` loaded, hidden field verified) → other admin removes
  `fees.view` via API (200) → stale page Save → EN refusal shown, role still
  `["roles.view"]` → reload → hidden list fresh, Save → "Saved." → Urdu cookie,
  other admin adds `users.view`, stale Save → Urdu refusal, `dir=rtl`, role
  unchanged. Overflow X 0, button 44px (measured in-page).
- Committed e2e-api spec 00 on the same stack: **10 passed** (incl. new stale
  test + missing-expected 422 + admin 403). Backend 28, web unit 93/709 above.
- Residuals unchanged: owner items above; real-device rendering unverified;
  other server-action errors still English-only (pre-existing pattern).
- Next: coordinator push (with the not-found slice); no push from this slice,
  no migration to apply.
