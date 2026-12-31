# Handoff: Pilot friction fixes (mobile-first)

- **Milestone:** Fatima pilot readiness
- **Branch:** `fix/pilot-friction-mobile`
- **Feature flag:** none (existing screens only; no new table/endpoint/permission)
- **Goal (one line):** a parent/teacher/admin on a phone lands on useful work, in their language, without hunting.
- **Scope:** staff landing, language switch + profile dropdown, parent bottom tabs, password hint, demo teacher assignments.
- **Out of scope:** live Fatima data changes, push worker/VPS, real-device install test (owner phone).
- **Status:** merged to develop (fa539e5 with reel UI) · e2e-api expectations updated (953f0ce) · QA/security/UI send-backs addressed · owner phone test pending

## Frontend
- Root cause 1: every login landed on `/home`, a menu-of-menus. `lib/auth/landing.ts` now sends parent → `/parent`, classroom teacher → `/teacher`, office → `/admin` (or first useful area when the dashboard is off); `/home` remains only for a login with no work area yet, so its account/phone-alerts card is never stranded.
- Root cause 2: language pick used `router.refresh()`, which updated the shell but left the page segment in the old language (parent fees stayed English under a Roman shell, persona journey 2026-12-31), and the profile dropdown stayed open over the page. Pick now closes the dropdown and reloads, re-rendering html lang/dir, shell and page together.
- Parent phone bar: Diary (today's homework, a daily check) takes a tab; attendance today already shows on Home, full history under More. Still 4 daily tabs + More.
- Password hint now states the full rule up front (length, 4 different characters, no username/common password) in EN/Roman/Urdu; Roman "Sign out karen".
- Backend: dev seed gives the demo teacher subject assignments (English/Urdu, Grade 5-A) so My classes/diary/live classes open with real work. Seed-only, idempotent `ON CONFLICT DO NOTHING`.
- Tests so far: web unit 96 files / 774 passed, tsc clean, eslint touched clean. Prod build: see QA section.
- Live check (fetch only, no sign-in): API `/health` + `/health/db` 200, Fatima login 200, manifest name "Fatima School and College", short_name "Fatima", standalone.
- Screenshots (before, persona journey 360px): `~/workspace/AR-LMS-v2-screenshots/persona-journey-2026-12-31/` (10 Roman fees half-English, 06 diary under More, 31/39 teacher `/home` dead-end). After-screenshots need a live-browser pass on the deployed build.

## PWA / Mobile
- Parent 360 bar Home/Diary/Fees/Messages/More; attendance re-enters when diary/chat off, else first under More. Staff header bell+profile row one, search own row. No post-fix screenshots yet (live-browser pass pending); before shots linked above.

## Security
- SEND BACK first pass: landing redirect stranded the staff phone-alerts card when My profile is off. Fixed: explicit `?alerts=1` arrival (`staffAlertsHref`) is exempt from the landing redirect; hint e2e hrefs updated. Otherwise clean: hardcoded internal targets from roles/permissions/flags only, must-change-password gate unchanged, parent nav only reorders flag-gated menu, password hint matches API policy, seed dev-only + tenant-scoped.

## QA
- REQUEST CHANGES first pass, same alerts blocker (fixed as above) + own-account pages losing their only entry (fixed: My leave/My classes/My payslips in admin profile menu) + Home-tab bounce (fixed: teacher menu one Home item opening /teacher; admin menu drops Home when dashboard off, empty menu still → /home) + fallback /home and change-password now carry language/profile controls; form hint stays visible beside errors at readable size.
- Web unit 96/774, targeted landing/bottom-menu/alerts/i18n pass, tsc/eslint touched clean, prod build clean (first build before send-back fixes; rebuild pending).
- e2e-api `/home` expectations updated contextually (78 files): seed landings are admin/principal → `/admin/attendance` (dashboard flag off in seed), accountant → `/admin/fees`, teacher → `/teacher`, parent → `/parent`; forbidden-access and home-card clicks follow the landing; profile-off alerts gotos use `/home?alerts=1`. Full e2e-api not run (needs live API stack); `--list` parses 503 tests.
- Landing bug found by QA and fixed at root: a classroom teacher with the teacher area closed (attendance module off) fell through on incidental `students.view` to `/admin/students`, stranding the app-off turn-off card on `/home`. `landingHref` now keeps a non-office, non-academics-manage teacher on `/home` without `attendance.view`; office-capable teachers unchanged. Unit tests pin all three.
- Sign-out e2e sites stale since the profile dropdown (02/06/17/32/34/auth) now open the dropdown first; one sign-out per screen.
- Residuals: seed assignments only help fresh seeds; Fatima live sign-in + real phone install/push are the owner's device test; full e2e-api run needs the API stack.
