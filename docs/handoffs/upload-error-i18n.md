# Handoff: Upload error wording in the user's language

- **Branch:** `fix/upload-error-i18n` from `develop` d713da9 (local; coordinator pushes/merges).
- **Status:** backend ☑ (N/A, below) · frontend ☑ · qa ☑ (self) · owner ☐. Residual from `refusal-mapping.md`: "logo/photo-too-large and upload cut-off details".

## Audit — every school-facing upload path

Only four file inputs exist in the web app; there is **no** student/staff photo upload, no shop/website image upload (website shows the branding logo), and no diary/chat attachments (chat is text-only v1).

| Path | Client check | Server/API refusal before | Verdict |
|---|---|---|---|
| School logo (Settings → Branding) | size/type/pick specific, translated | sniffed type, unreadable, SVG-not-allowed, too small/big px, complex, empty, 413/408 unmapped → plain generic in Urdu/Roman; 408/413 discarded as "may have saved" | **broken, fixed** |
| Background photo | size/type/no-photo specific, translated | same class as logo (640x360, compression, unreadable) unmapped | **broken, fixed** |
| Online-fees proof (parent) | missing/size/type collapsed into one message | all proof/image/PDF details collapsed into one message; cut-off/too-long generic | **broken specificity, fixed** |
| Student CSV import | specific, translated | specific mapping already; only "upload was cut off" fell to generic failed | **one gap, fixed** |
| Platform console logo | shared component | English detail by design | untouched (owner residual) |

## Backend

- **Verdict N/A — no backend change.** API details were already plain and specific; the web layer discarded or collapsed them. No endpoint, permission, flag, migration or proof-read access changed (who can read proof untouched — owner decision still pending). Fatima pilot/flags untouched.

## Frontend

- Root causes: (1) `schoolErrorKey` had no upload mappings, so API upload refusals fell through to `detailOrPlain` (plain generic in Urdu/Roman); (2) `scall` treated 408/413 as `unavailable`, so too-slow/too-large read "may or may not have been saved" — now `invalid` with detail, like 400/409/422; (3) proof client + `onlineErrorKey` collapsed missing/size/type/unreadable/not-allowed into one key.
- 17 detail→key mappings in `lib/school/errors.ts` (logo, background, empty, cut-off, too-long), 7 specific proof branches in `lib/online-fees/rules.ts` (before the generic proof collapse), cut-off in `lib/students/import.ts` `uploadError`; proof client now says pick vs too-large vs wrong-type; empty logo/photo files say "file is empty" client-side.
- 17 new keys EN/Roman Urdu/Urdu, limits named in every language (512 KB / 8 MB / 2 MB / 16x16 / 4096 px / 640x360); i18n-diff **4233/4233 both, 0 missing/extra/placeholder-mismatch**. English mode keeps specific wording (mapped keys are the English sentences; unmapped detail still English-only via `detailOrPlain`).
- Guard test `lib/upload-error-i18n.test.ts` (+32): every upload detail above pins to a specific non-generic key with real Urdu + Roman wording, size keys name the limit in all three languages, `scall` 408/413 source guard.

## Verification

- Isolated throwaway PG16 :55501 (migrate 0071 + seed, API :8051, web prod :3251, dummy seed data, Neon/`.env` untouched, torn down): oversize logo → specific too-large alert Urdu desktop + Roman 360; wrong-type logo (passes client MIME, sniffed by API) → specific Urdu type refusal 360, proving the server mapping live. Overflow X 0 all. Screenshots `screenshots/upload-error-i18n/01–03`, viewed.
- Tests: web unit **95 files / 767 passed** (was 94/735), `tsc --noEmit` clean, eslint on touched files clean, prod build clean. Backend untouched, no backend tests run.
- AI-fix review: root cause (mapping table + status classification + collapsed proof branch), not named-message patches; blast radius = error wording only, plus 408/413 now reported as refusals instead of "maybe saved" on school actions (correct: nothing was saved); no auth/permission/money/flag logic.
- Residuals: platform console uploads stay English (owner residual); client first-HTML English flash; real-device/PWA unverified; logo/background stream disconnect at the API itself (no body-first guard on those two routes) still surfaces as the translated maybe-saved message rather than cut-off wording.

## Security review (fss-security) — PASS

- **Scope verified:** diff vs develop is web-only (components, error-mapping
  libs, message catalogs, one test) + docs/screenshots. `apps/api` diff is
  empty: no endpoint, permission, tenancy/RLS, migration or money logic
  changed. No flag or Fatima pilot change (only handoff/progress prose
  mentions them as untouched).
- **Proof READ permission untouched:** office proof read stays
  `guard(VIEW)` + `_in_scope` in `modules/fees/online.py`, parent proof read
  unchanged; the slice only rewords submit refusals. Owner decision on who
  may read proof remains pending, not pre-empted.
- **No leak in new wording:** the 17 keys name only public limits/types
  (512 KB / 8 MB / 2 MB, px floors, allowed formats, "scripts or outside
  references" for SVG). No internal detail, PII, tenant data or secrets.
  Unmapped details still fall through the pre-existing `detailOrPlain`
  (English-mode API detail only) — no new exposure class. Client-side
  empty/size/type checks are UX only; server sniffing/validation unchanged,
  so no validation bypass.
- **408/413 reclassification is safe:** in the API these statuses are raised
  only pre-write — `core/body.py` refuses while reading the body before any
  DB work (online-fees submit, student import, parents), and logo/background
  413 fires while streaming the body, before `store_logo`/`store_background`.
  So "nothing was saved, upload again" is accurate, not a guess. `scall`
  `invalid` only renders the refusal; no auto-retry/resubmit anywhere.
- **Online-fees resubmit cannot double-record:** a cut-off/too-long/too-large
  proof never reached the handler, so no submission exists; and even a raced
  or repeated submit hits the existing guards unchanged — idempotency-key
  replay returns the original claim, duplicate reference is refused
  ("already submitted", checked before the new proof branches in
  `onlineErrorKey`, after 403). No duplicate-save or money path opened.
- **Verdict: PASS.** No findings; nothing to send back.

## QA + UI/UX review (independent, f4b81b2)

- **Verdict: READY FOR OWNER.**
- Tests re-run by QA (deps borrowed via symlink from a same-lockfile worktree, removed after):
  guard `lib/upload-error-i18n.test.ts` **32/32 passed**; full web unit suite
  **95 files / 767 passed** (matches handoff claim); `tsc --noEmit` clean.
- i18n counted independently: **EN 4233 = Roman 4233 = Urdu 4233**, 0 missing/extra,
  0 duplicate EN keys; all 17 new keys present and non-empty in all three languages,
  limits named (512 KB / 8 MB / 2 MB / 16x16 / 4096 / 640x360).
- Mapping spot-check vs diff: logo (empty, size, type, unreadable x2, SVG, too-small,
  too-big, complex), background (size, type, unreadable, too-small, too-big, complex),
  cut-off/too-long shared; proof 7 specific branches ahead of the generic collapse;
  import cut-off; `scall` 408/413 now `invalid` with detail. Client proof wrong-type
  still uses `of.err.proof`, which itself names types + 2 MB in all languages — acceptable.
- Screenshots viewed (01–03): Urdu desktop alert specific, RTL correct, readable leading,
  no clipping/overflow; Roman 360 alert wraps cleanly inside the card, premium gradient
  button, bottom nav clear; Urdu 360 server wrong-type refusal specific and readable,
  no horizontal overflow, no unmanaged empty space. Minor pre-existing (not this slice):
  broken-image glyph in the empty logo placeholder on all three shots.
- AI-fix review: root cause fixed (mapping table + status classification + collapsed
  proof branch), no special-case patching; blast radius error wording only; no
  auth/permission/money/flag change. Residuals in the handoff stand (platform console
  English, real-device/PWA unverified).
- Owner check: Settings → Branding, upload a >512 KB logo in Urdu and Roman — the alert
  names the 512 KB limit in your language; a renamed non-image logo gets the type refusal.
