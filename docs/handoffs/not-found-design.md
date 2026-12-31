# Not-found page design + Urdu RTL visual check (`develop`, local)

## Frontend (this slice)
- **Owner ask:** the root not-found was a bare top-aligned block with most of
  the viewport empty below it (true-404 UI/UX note). Now one vertically +
  horizontally centred premium card: tenant-gradient top strip + compass
  medallion + "Go to start" (`min-h-11`, full width at 360), soft primary
  radial tint behind the card, existing `app.notFound*`/`app.goHome` copy
  only — no new i18n strings, no flat/cartoon, no hard-coded brand colour
  (`--primary-gradient`: deep violet → indigo on the pilot school, each
  school's own colours elsewhere, platform console stays neutral).
- **Files:** `apps/web/app/not-found.tsx` (shared `NotFoundCard`),
  `apps/web/app/(platform)/platform/(console)/not-found.tsx` (`inShell`).
  The card sizes itself for both render contexts: standalone (layout-thrown
  flag-off / unknown route, `min-h-dvh`) and inside a shell `<main>`
  (page-thrown 404s keep their layout; `[main_&]` variants centre in the
  remaining space, no second viewport height, no scroll).
- **Urdu fix found by the visual check:** the old page used a bare `getT()`,
  which on the server always returns English — Urdu users got English text
  under `dir=rtl`. Now `getServerT()` (device cookie), and no leading
  utilities override the Nastaleeq line-height rules in globals.css.
- **Profile dropdown:** no code change — visual check only (below).

## Verified (prod build + dummy stub API, violet tenant, torn down; Neon/`.env` untouched)
- Web unit 93 files/709 passed, tsc clean, eslint touched clean, prod
  `next build` clean.
- Screenshots `docs/handoffs/screenshots/not-found-design/` 01–07, all
  viewed: 01 desktop + 02 360 not-found (true 404, card centred, no empty
  space below), 03 Urdu RTL 360 + 04 Urdu RTL desktop not-found (Urdu copy,
  `dir=rtl`, Nastaleeq unclipped), 05 Urdu RTL profile dropdown desktop +
  06 360 (pill at the RTL end side, menu inside the viewport, My profile /
  Change password / language / Sign out all Urdu, language switcher shows
  Urdu selected, no clipping), 07 platform console not-found desktop
  (centred in shell content, neutral theme). Measured overflow X and Y = 0
  on all seven.
- **Residuals unchanged:** platform page-thrown 404 still soft-404 HTTP 200
  under its loading boundary (pre-existing scope); proof readable with
  `fees.view` owner decision untouched; Fatima pilot untouched; real-device
  rendering unverified.
- **Next:** coordinator push; no push from this slice.

## QA (independent, 31 Dec 2026) — READY FOR OWNER
- **Verdict READY** (one defect found + fixed + re-verified, below). Prod build,
  mock mode (`API_URL=""`, dummy al-noor/platform data, Neon/`.env` untouched),
  own Playwright measurement script, screenshots 01–07 viewed + own qa-01..04.
- **Defect found:** in-shell page-thrown 404 (e.g. unknown student id) scrolled
  25px desktop / 39px at 360 — the `100dvh` calc guessed shell chrome and
  missed the breadcrumb row (48px) + powered-by footer (40px). **Root fix:**
  no guessed heights — `data-not-found` wrapper + globals.css
  `main:has(> [data-not-found])` flex column, wrapper `flex-1 min-h-0`, so the
  card fills exactly the remaining height for any chrome. Re-measured:
  overflow X/Y = 0 in all contexts below.
- **Measured:** standalone unknown route true 404, EN + Urdu, desktop + 360 —
  card centre delta 0/0, button 44px, overflow 0, Urdu `dir=rtl lang=ur`
  Nastaleeq unclipped. In-shell school EN desktop / Urdu desktop+360 and
  platform console desktop+360 — centred in remaining space, button 44px,
  overflow 0 (platform page-thrown still soft-404 200, known residual).
  Profile dropdown Urdu RTL desktop + 360: menu fully inside viewport
  (desktop x24–312, 360 x12–300), Urdu language/sign-out, no clipping
  (mock menu has no profile/password links; stub shots 05/06 cover those).
- **Tests:** web unit 93 files/709 passed (pre- and post-fix), tsc clean,
  eslint touched clean, prod build clean; mock e2e shell + platform +
  responsive + 60-ui-shell **59 passed / 3 skipped** (`FSS_ENV=local`).
  Spec 80 (API stack) not rerun — this slice changes no status/flag logic.
- **Residuals unchanged:** Fatima pilot, proof `fees.view` decision,
  real-device rendering. Next: coordinator push; no push from QA.

## Security review (independent, 31 Dec 2026) — PASS
- **Verdict PASS, docs only.** Diff fa67e4a + 91cab5a: presentation + locale
  only. No data leak / tenant info: no fetch, no school name/slug/id/flag
  rendered; colour comes from the already-applied `--primary-gradient` CSS
  variable (own tenant's, platform neutral). No XSS: static i18n strings
  React-escaped, inline SVG constant, no `dangerouslySetInnerHTML`. No open
  redirect: `href="/"` fixed, no query/returnTo read. No flag oracle: same
  card/copy for unknown route, flag-off and page-thrown 404; status/flag
  logic untouched by this slice.
- **`getServerT()` safe:** `server-only` module, reads `fss_locale` cookie
  through `resolveLocale` allowlist (`ur`/`roman`, anything else English) —
  a tampered cookie changes only the requester's own language, no injection
  into markup/headers. Fixes English-under-RTL without new trust surface.
- **`globals.css :has` side effect:** `main:has(> [data-not-found])` matches
  only a `<main>` whose direct child is the 404 wrapper (sole setter:
  `app/not-found.tsx`); flex-column + `flex-1/min-height:0` confined to 404
  pages, siblings (breadcrumb/footer) stack as before (QA overflow 0). No
  visibility/data change; worst case a future page reusing the attribute
  gets centred layout, not exposure.
- **Secret scan:** diff grep for key/secret/password/token/DATABASE_URL/
  private-key patterns — clean. Residuals unchanged (Fatima pilot, proof
  `fees.view` decision, platform soft-404 200). No push.

## UI/UX review (independent, 31 Dec 2026) — PASS
- **Verdict PASS, docs only, no defect found.** All 11 screenshots viewed
  native: 01–07 + qa-01..04 (desktop 1280 + 360).
- **Premium/centred:** one centred card, gradient top strip + compass
  medallion + gradient button, soft radial tint, pop shadow — deep
  violet→indigo on pilot shots 01–06, green→blue tenant colours qa-01..03
  (proves tenant-driven, not hard-coded), neutral platform 07/qa-04. No
  flat/cartoon. Balanced space above/below (centred, not empty-below);
  in-shell qa-01/qa-02/qa-04 centred between breadcrumb/search, powered-by
  footer and bottom nav.
- **360 + touch:** card full-width with margins, "Go to start" full-width
  `min-h-11` (44px, QA-measured), no clipping/side scroll in any shot.
- **Urdu RTL:** 03/04 + qa-02 Nastaleeq title/body/button unclipped, centred;
  dropdown 05/06 + qa-03 pill at RTL end side (top-left), menu fully inside
  viewport both widths, My profile / Change password / language (Urdu
  selected) / Sign out all Urdu (qa-03 mock lacks profile links, 05/06 cover
  them), language + sign-out inside dropdown only, no help box.
- Residual: real-device rendering unverified. No push; coordinator push next.
