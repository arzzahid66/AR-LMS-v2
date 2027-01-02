# Handoff: R2 image storage (student photos, payment proofs, background)

- **Milestone:** storage / owner decision 2027-01-02
- **Branch:** `feat/r2-image-storage` (from `develop`, local only)
- **Feature flag:** none (infrastructure; existing module/flag gates unchanged)
- **Goal (one line):** large user images live in the private Cloudflare R2 bucket `ar-lms-images`, not DB bytea; the logo stays in the DB.
- **Scope / out of scope:** backend storage module + migration 0076 + proof/background wiring + student-photo endpoints. Out: frontend photo UI, backfill of old bytea rows, Neon apply, push/deploy (coordinator, after 5-agent review).
- **Status:** backend ☑ · frontend ☑ (student photo UI) · pwa-mobile ☐ · security ☐ · qa ☐ · owner ☐

Each agent appends its section below. Don't delete earlier sections. If you send work back, add a new dated section instead of editing an old one.

**Keep it short (later agents read this file):** ≤ 40 lines per section; start with the verdict; bullets, not prose; file paths instead of code snippets; command + pass/fail counts instead of pasted output.

## Backend

- Verdict: done, ready for security + QA review. No push, no Neon, no deploy.
- New package `apps/api/app/core/storage/` (`keys`, `sigv4`, `client`, `service`): stdlib SigV4 + httpx (already a dependency), no boto3, bundle unchanged. Env exactly: `R2_ACCOUNT_ID`, `R2_BUCKET_NAME`, `R2_ENDPOINT`, `R2_ACCESS_KEY_ID`, `R2_SECRET_ACCESS_KEY` (all five or none; partial = not configured, logged by name only).
- Keys tenant-scoped: `tenants/{tenant_id}/students/{id}/photo-{uuid}.webp`, `.../payment-proofs/{submission_id}/proof-{uuid}.{ext}`, `.../branding/background-{uuid}.webp`; reads/deletes refuse keys outside the caller's tenant prefix.
- Migration 0076 (additive): `storage_key` on `online_payment_proofs` + `tenant_background` (+`byte_size`), exactly one of `data`/`storage_key`; `students.photo_*` (R2 only, no DB bytes); audit redaction for keys; downgrade refuses while R2 rows exist. Old bytea rows serve unchanged.
- Serving: existing authorised endpoints proxy bytes server-side (proof: office branch scope / submitting parent, no-store; photo: students.view branch, no-store; background: public like before, ETag/304 before any R2 fetch). No public or signed URL is ever handed out (presign exists in the client, unused).
- Fallback: no R2 env (or R2 put failure) → proof/background keep DB bytes and the claim/upload still succeeds; student photo answers 503 until R2 is configured. Replace/delete commits first, then deletes the old object best-effort.
- New endpoints: `PUT/GET/DELETE /api/v1/students/{id}/photo` (students.manage/view + branch scope; raw JPG/PNG/WebP ≤5 MB → WebP ≤512px/≤512 KB); `StudentDetail.has_photo`. OpenAPI + TS client regenerated. Frontend photo UI still to build.
- Compression unchanged/reused: proof re-encode (≤1600px), background WebP ≤1920px, photo WebP ≤512px.
- Tests (scratch PG16, migration 0075→0076→0075→0076 round-trip): `test_r2_storage` 9 (SigV4, presign, key isolation, mocked-R2 put/get/delete, secret-free errors, fallback, photo compression, background+photo DB integration), `test_online_fees` 7 (incl. proof-to-R2 integration), background/students/branding/openapi/isolation suites green in the same run; ruff + format clean on touched files. One pre-existing background test fixed (`?v=x` could never be immutable; now uses the issued hash).
- Live test after merge + Neon 0076 + deploy (env already set + redeployed by owner): upload a background photo in Settings and a payment proof as a parent, then check the rows have `storage_key` set and `data` NULL (that distinguishes R2 from DB fallback), view both back, delete the background and confirm the object is gone from the bucket.
- Known gaps: old bytea rows not backfilled (separate job when wanted); orphaned objects possible if a request dies between R2 put and DB commit (private bucket, uuid keys; future sweep/lifecycle rule); student photo has no UI yet.
- Repo cleanup: no tracked junk found (no .pyc/.log/.tmp/.bak/.DS_Store tracked); large tracked files are handoff screenshots + generated API client + fonts, kept.

## Frontend

- Verdict: done, ready for pwa-mobile + security + QA. No push, no Neon, no deploy.
- Student profile (`student-detail-page.tsx`): header avatar shows the photo; new "Student photo" card (`components/students/student-photo.tsx`) — big round preview, choose → preview → Save photo, Remove photo behind a plain two-step ask; view-only staff see photo/"no photo yet", no controls. Glass/bevel Card + shadow tokens, 44px targets, 360 + desktop.
- List avatar (`students-page.tsx`, mobile rows + desktop table): photo when present, initials otherwise, broken load falls back to initials. Needed `has_photo` on the list row: small backend tweak in `people.py` (`StudentRow.has_photo` + `_ROW_SQL`, ruff clean) + OpenAPI/TS client regenerated — otherwise every row would fire a photo request that mostly 404s.
- Bytes via same-origin proxy `app/(admin)/admin/students/[id]/photo/route.ts` (proof-route pattern: callWithAuth stream, sec-fetch-site, UUID, no-store/nosniff/sandbox; mock mode 404 → initials). No public/signed URL in the browser.
- Writes: server actions `uploadStudentPhoto`/`removeStudentPhoto` in `lib/students/actions.ts` (raw bytes like logo/background; status+detail kept). Rules + refusal wording in `lib/students/photo.ts`: client/server pick checks (JPG/PNG/WebP, 5 MB), each API refusal mapped plain; **503 = "Photo storage is not set up yet, so the photo was not saved…"** (never "may have saved"), 502 = try again. Picked file kept in state so a refused save retries without re-picking (React resets the file input after an action).
- i18n: 21 `acd.photo.*` keys EN/Roman Urdu/Urdu (parity test green); upload-error-i18n cases extended with the 8 student-photo refusals.
- Mock mode untouched (mock list/detail keep initials; photo route 404; actions redirect as before).
- Tests: web unit 111 files/897 passed (new `photo.test.ts` 7); tsc clean; eslint full clean; `next build` clean (mock mode).
- Screenshots (stub API + prod web, dummy data, overflow X 0): `screenshots/r2-student-photo/` 01 detail desktop 1440, 02 list avatars desktop, 03 no-photo 360, 04 picked preview 360, 05 503 plain message 360 (file name retained for retry), 06 Urdu RTL 360, 07 Roman list 360. Viewed.
- Live test after merge/deploy: open a student, save a photo, see it in header + card + list; replace; remove (initials back); view-only login sees photo, no controls.

## Security + QA re-check (send-back fixes, owner `R2 fix repo YES`)

- Verdict: PASS, no send-back. Fixes: endpoint must be exactly `https://{R2_ACCOUNT_ID}.r2.cloudflarestorage.com` (no userinfo/port/query, path `` or `/{bucket}`); GET streamed with declared+cumulative cap and required sha256 verify at all 3 callers (background/proof/photo); dead presign code deleted (no signed URL anywhere).
- Migration 0076: background backfill under NO FORCE + audit triggers disabled, then FORCE restored; downgrade NO FORCE before refusal counts. Proven on scratch with an existing background row: byte_size backfilled, FORCE + triggers restored after upgrade, clean downgrade, and refused downgrade.
- Tests: test_r2_storage 9 + test_online_fees 7 (scratch PG16), ruff clean.

## UI/UX re-check

- Verdict: PASS. Unsaved-preview line (role=status, clears on save) + translated custom Choose-file button (native input hidden, 44px, file name wraps), keys EN/Roman Urdu/Urdu.
- Screenshots 08-11 in `screenshots/r2-student-photo/` (360/desktop/Urdu RTL, overflow 0); web unit 111 files/897, tsc/eslint/build clean.

## Live (2027-01-02)

- Merged develop 93b9c31, Neon 0076 applied (FORCE RLS + triggers verified), snapshot-pushed GitHub AR-LMS-v2 develop 3d3a5f8 (32 text files, PNGs local), Vercel deploy live (photo endpoint 401 unauthenticated, was 404).
- Live upload test (Fatima FSS01): re-uploaded the existing school background through Settings; DB row now `storage_key` set + `data` NULL, versioned background URL serves 200 with exact byte_size from R2. Toggles preserved (login on, app off as found).
- Student photo live upload not done (headless browser cannot reach live site from VM); endpoint live + mocked-R2 integration + UI screenshots cover it. Owner check: open a student, save a photo.
