# Handoff: School logo / monogram

- **Milestone:** Phase 2 (white-label branding, same release as salaries & expenses)
- **Branch:** `feature/phase2-salaries-expenses` (on QA READY 44773eb)
- **Feature flag:** none — core branding like the five colours (no module/flag)
- **Goal (one line):** a school uploads its logo in Settings → Branding & colours (Super Admin can too, per school); everywhere else the logo shows, and without one an initials monogram in the school colours shows instead.
- **Scope / out of scope:** logo only. HD hero/gallery images (R5.5) still wait for object storage; no crop editor; SVG logos get monogram PNG PWA icons (no SVG rasteriser) while the SVG itself is the manifest any-size icon.
- **Status:** backend ☑ · frontend ☑ · pwa-mobile ☑ · security ☑ (self-check below) · qa ☑ · owner ☐

## Storage decision (owner, 2026-12-27)

No object storage exists yet, so the optimised logo bytes live in the DB: migration `0038_school_logo` adds `tenant_logo` (one row per school: content_type, bytea ≤512 KB by CHECK, width/height, sha256, audit columns; RLS enable+force + tenant_isolation, stamp trigger, metadata-only `tenant_logo_audit()` audit_log trigger — the generic trigger would copy the bytea into audit_log; grants fss_app + fss_platform SELECT/INSERT/UPDATE/DELETE). Recorded in RULES R5.5. Moving to S3 later changes only where bytes are read; the URL `/branding/logo?v=<sha256[:16]>` stays.

## Backend

- `app/core/logo.py`: magic-byte sniffing (declared type/filename ignored), 512 KB cap, 16–4096 px per side + 16 MP bomb guard, Pillow decode + re-encode (raster fit 512×512, metadata/polyglot stripped, JPEG/WebP q85, PNG optimize, animated = first frame), SVG parse with DOCTYPE/ENTITY refused, tag allow-list (script/foreignObject/image/a/animate refused), event handlers + external href/CSS stripped, internal `#fragment` paint kept, reserialised. Monogram + PWA icon PNG generation (initials on primary→gradient, logo centred maskable-safe). Pillow declared as a direct dependency (already locked 13.0.0 via WeasyPrint).
- School API: `PUT/DELETE /api/v1/tenant/branding/logo` (settings.manage, school-wide; raw bytes, capped while reading, 413/422 plain reasons), `GET /tenant/branding` + public `GET /tenant` gain `logo_url`/`has_logo`/`logo_content_type` (uploaded wins over legacy `logo_key`). Public `GET /tenant/logo` (bytes, ETag/304, immutable cache on versioned URL, nosniff + CSP sandbox) and `GET /tenant/logo/icon/{96,180,192,512}` (PNG logo-on-gradient or monogram), both RLS-scoped to the resolved school — no cross-school read, nothing else exposed.
- Platform API: `PUT/DELETE/GET /platform/v1/schools/{id}/branding/logo` (super admin; explicit tenant filter, platform audit `school.logo`/`school.logo_remove` with metadata only, tenant audit_log via trigger). Detail branding gains `has_logo`/`logo_content_type`; preview `logo_url` is the console route. Legacy `logo_url`/`clear_logo` PATCH still works and drops any uploaded logo.
- Fee challan PDF: uploaded raster/WebP/SVG rendered to PNG (monogram for SVG and for no-logo schools), legacy path fetch only when no upload.

## Frontend / PWA

- `SchoolLogo` component (logo img or monogram span, theme colours or explicit) now used in: portal header/sidebar shell, home header, login + auth pages, result card + roll slip sheet header, payslip sheet, challan print sheet + challan/receipt/report print headers, timetable print, Super Admin school detail. Print colour-adjust exact on the monogram.
- Upload UI (`LogoUpload`: preview incl. picked file, replace, remove, client size/type pre-check) in school Settings → Branding & colours and in the Super Admin per-school branding card (legacy logo-URL text input removed; saving colours no longer clears the logo). Server actions forward raw bytes; API is the real gate.
- Web proxy routes: `/branding/logo` (school cookie/host → API public logo) and `/platform/schools/{id}/logo` (platform host + admin token). Manifest: uploaded logo icon with its real type + 192/512/maskable PNGs; icon route proxies the API icon when a logo is uploaded, else draws the monogram (mock mode unchanged). Layout favicon already used `logo_url`.

## Security self-check (upload/SVG XSS)

- Type by magic bytes only; HTML-as-PNG refused (test). Raster re-encode kills polyglots/metadata. SVG: no DOCTYPE/ENTITY (XXE), script/foreignObject/image/link/animation tags refused, `on*` + external href/CSS stripped, served `image/svg+xml` with `Content-Security-Policy: default-src 'none'; sandbox` + nosniff, and only ever in `<img>` (no script context) in the UI.
- Permissions: school upload/remove = settings.manage school-wide (teacher + branch-scoped principal 403, tested); platform = super-admin token (401 without, tested). Public endpoints expose only the resolved school's logo/icon (school B 404 for A's logo, tested); leak test covers `tenant_logo` RLS + definer-function allow-list.
- Size/dimension/pixel caps before and after processing; body capped while streaming (413). Audit metadata only (no bytes in audit_log/platform audit). No filename stored. Cache: versioned URL immutable, unversioned 300 s + ETag.

## Tests

- API: `tests/test_school_logo.py` (validation/SVG/monogram unit + upload/serve/ETag/replace/remove/isolation/audit + permission/413/422), platform logo test in `test_platform.py`, isolation + branding-colours + tenancy shape updated. Full suite + counts in PROGRESS entry.
- Web: `lib/branding/monogram.test.ts` + tenant-map; full web unit, tsc, eslint.
- E2e-api spec 53 (3 passed, production build): monogram login/settings/manifest → SVG upload in settings → logo on login/header/manifest/result card → remove → monogram returns; legacy `logo_key`, exams module/flag restored, QA exam + test logo deleted (verified 0 tenant_logo rows, flag off).
- Screenshots: `~/workspace/AR-LMS-v2-screenshots/school-logo-monogram/` 01–08 (login/settings monogram desktop+360, branding upload desktop+360, login logo, result card logo desktop+360).

## Known gaps

- SVG logo PNG icons (192/512/maskable, fee PDF) are the monogram, not a rasterised SVG — needs a rasteriser (cairosvg/resvg) decision.
- DB storage is the interim R5.5 exception above; HD images still need object storage.
- Upload body is read inside the request transaction (capped at 512 KB while streaming); the body-first gate pattern used by student import was not adopted for this core route.

## Release (2026-12-27)
- Same release as salaries & expenses: merged to `develop` (head `edd5ef1`), snapshot-pushed to GitHub `arzzahid66/AR-LMS-v2` `develop` (`6e64c28`); `main`/source repo untouched.
- Neon migration 0038 applied before the deploy in the same guarded transaction as 0037 (offline SQL over HTTPS, 0036 → 0038), verified: `tenant_logo` RLS enable+force + `tenant_isolation`, audit stamp + metadata-only audit triggers, SELECT/INSERT/UPDATE/DELETE for `fss_app` and `fss_platform`, 0 rows (no logo uploaded yet).
- Core branding, no flag/module. Live: tenant `logo_url`/`logo_content_type` null, `GET /api/v1/tenant/logo` + web `/branding/logo` 404 `no logo` (monogram fallback), manifest icon 192 PNG 200, test-school login 200 with TS monogram and no demo text. Upload in school Settings → Branding & colours or Super Admin per-school branding card.
