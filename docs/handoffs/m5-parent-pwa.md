# Handoff: M5 parent PWA (bottom-nav + offline shell + branded install)

- **Milestone:** Phase 1 · M5 (dashboard + parent PWA v1) — last M5 slice; dashboard, announcements, parent views done
- **Branch:** feature/m5-parent-pwa (stacked on feature/m5-announcements `f155b22`, migration head 0030; this slice is 0031). Not merged; push to AR-LMS-v2 only, never source repo, never develop/main. Untracked `apps/web/AGENTS.md` is not part of this slice.
- **Feature flag:** new `parent_pwa`, starts off for all schools, pilot-first (RULES R9.4), **on top of** `parent_portal` (alerts/leave pattern). Either off = today's parent app exactly (top pill nav, push-only worker, no install card, no caching).
- **Goal (one line):** a parent installs the school's own branded app, moves with a thumb-friendly bottom nav, and gets a clear branded offline page instead of a browser error when the connection drops.
- **Status:** backend ☑ · frontend ☑ · pwa-mobile ☑ · security ☑ · qa ☑ READY FOR OWNER · owner ☐

Each agent appends its section below. Don't delete earlier sections. ≤ 40 lines per section; verdict first; bullets, not prose.

## Scope / spec (lead, 2026-12-27)

PLAN.md M5: "parent app: login, child switcher, home, fees, attendance calendar, announcements; school-branded install". PROGRESS.md next: "parent PWA bottom-nav + offline + branded install". No doc defines sub-slices, so this is ONE slice covering all three, conservatively (offline = app shell only, see Privacy). PARENT-PORTAL.md puts install in Phase 2, but push already shipped in M3 and PROGRESS is the authority — owner may re-scope.

**Already exists (do not rebuild):** per-school manifest `app/manifest/[school]/route.ts` (name/short_name/theme from branding, `start_url /?school=<slug>`, standalone) + PNG icons 180/192/512/maskable/badge drawn from branding (`icon/[size]/route.tsx`), root-layout metadata (manifest link, apple icon, theme-color, branding CSS vars); parent routes home/attendance/fees/announcements/more, module+flag-gated menu built in `app/(parent)/layout.tsx` (max 5 items, `keepParam="child"`); push-only `public/sw.js` (deliberately **no fetch handler, no caches** — "nothing about a child is ever kept on the phone"), registered only for alerts with owner in the script URL (`lib/parent/push.ts`); sign-out already ends push + clears own queue/attempts (`components/sign-out-form.tsx`); offline-attendance queue pattern (owner-scoped localStorage, ids only, sign-out clears).

1. **Bottom nav (mobile only, flag on):** replaces the top scrollable pill row for parents below `md`; desktop sidebar and every other role unchanged. Same dynamic menu (Home · Attendance · Fees · Announcements · More, only what modules/flags allow), icon + label, ≥44px targets, `aria-current`, chosen child carried in every link, active section stays lit on sub-pages (fees detail, leave). Fixed bottom with safe-area inset; main content padded so nothing hides behind it; `print:hidden`.
2. **Offline shell (flag on):** service worker gains a fetch handler **only** when registered with `pwa=1` (below). Navigations are network-first; on network failure the parent sees a precached branded `/offline` page (school name/logo/colours, plain words, "Try again" link to `/parent`), readable even if JS chunks are missing. In-app offline banner when the connection drops while the app is open. **No parent data is cached** (Privacy section).
3. **Branded install (flag on):** install card on parent home + More page — Chromium: captured `beforeinstallprompt`, one tap installs with the school's name/icon/theme; iOS Safari: short Share → Add to Home Screen steps (reuse `needsHomeScreen`); hidden when already installed/standalone, dismissible for 30 days (school-scoped localStorage timestamp, no personal data). Small screens only. Manifest/icon gaps closed only if trivial (e.g. `lang`/`dir`); `start_url` stays role-neutral `/`.
4. **Registration lifecycle:** one worker, one scope `/`, one script URL built by a single helper carrying `s=<slug>` + `pwa=1` and, when alerts are on, the existing `o/n/b` owner params — pwa registration must never drop the owner params (that would unsubscribe alerts) and alerts registration must never drop `pwa=1`. Flag turned off → next parent visit deletes shell caches and re-registers push-only (or unregisters if no push subscription): R9 "switch off instantly" must reach phones that already installed.

**Out of scope / remains after this slice:** offline viewing of attendance/fees/announcements or any cached parent data (separate owner decision, privacy section); offline writes/leave queue; teacher/admin bottom nav; student portal; uploaded-logo PNG resizing (icons stay initials-on-brand-colour until R5.5 object storage); manifest screenshots/shortcuts; Urdu UI (strings translatable only); real-device install proof is QA/owner, not code.

## Flag / migration / backend (lead)

- **Migration 0031** (`0031_parent_pwa_flag.py`, revises 0030, mirror 0029): insert flag row `parent_pwa`, stage `off`, description; `ON CONFLICT DO NOTHING`; no table/column/permission/module; downgrade keeps the row. No pilot rows.
- **No new API endpoint.** Manifest + icons are already web routes fed by tenant branding; the flag reaches the web via existing `feature_flags` on the tenant payload. No OpenAPI/client change expected — if backend touches any schema, regenerate and say why.
- **Web gate helper** `lib/parent/pwa-flags.ts` (mirror `lib/announcements/flags.ts`): `parentPwaEnabled(school)` = flags include `parent_pwa` **and** `parent_portal`. Mock mode has no flags → prototype unchanged.
- Backend tests: flag row exists/off after migration (mirror dashboard flag test); `enabled_flags` pilot on/off for one school only. Full suite is QA's (R10.4).
- Rollout: off → pilot one school (al-noor locally) → general; turning off must restore today's behaviour on next visit incl. already-registered phones (scope 4).

## Frontend / PWA plan (lead)

- `app/(parent)/layout.tsx`: compute gate once; flag on → bottom-nav shell variant + mount PWA registrar/offline banner; flag off but `parent_portal` on → mount cleanup (scope 4); parent-app-off card state gets neither nav nor registrar. Menu building unchanged.
- `components/app-shell.tsx`: optional `bottomNav` prop (default off = today for all roles); renders bottom bar instead of mobile pill row, adds bottom padding to main. `components/nav-links.tsx`: bottom variant (icon+label, same active/`keepParam` logic — extract, don't fork). Icons: small inline SVG `currentColor` in the component (no icon library in deps; no new dependency), `aria-hidden`, labels from existing `nav.*`/`pp.more` keys.
- New `components/parent/pwa.tsx` (client): registers worker (unified URL helper in `lib/parent/push.ts`, extended — `workerUrl` gains slug/pwa, existing callers updated), offline banner (`online`/`offline` events), install card (`beforeinstallprompt` capture, `appinstalled`, standalone check, dismissal), flag-off cleanup. Keep pure helpers in `lib/parent/pwa.ts` for unit tests, mirroring `push.ts` (no Next imports).
- New `app/offline/page.tsx`: branded via existing tenant/branding + theme vars, translatable strings, plain `<a href="/parent">` retry, works without JS; must not read session/child data. Reached only via worker fallback (direct visit online is harmless).
- `public/sw.js`: fetch handler added **only** if `pwa=1` param; push/notificationclick/pushsubscriptionchange behaviour byte-for-byte as today when `pwa` absent. Cache policy in Privacy section. Versioned cache name `fss-shell-v<N>-<slug>`; activate deletes every other `fss-shell-*` (shared-origin dev must never serve another school's branded shell).
- `components/sign-out-form.tsx`: on sign-out also delete non-shell caches + install dismissal for the owner's school; `endPhone` must not unregister the worker when `pwa=1` (unsubscribe only; server drops the endpoint via existing sign-out action).
- Strings: new `pp.pwa.*` / `pp.offline.*` in `messages/en.ts`; reuse `nav.*`, `pp.more`, alerts iOS wording where it fits. Design: existing design system + school branding tokens only, professional/latest, easy, not traditional; 360px first, no horizontal scroll, long school names truncate, `<bdi>` on school name.

## Privacy / security risks (lead — security review mandatory)

- **Decision: no authenticated data caching in v1.** Parent pages are server-rendered with child names/attendance/fees; caching HTML/RSC/API responses would put one child's data on a possibly shared phone, visible to the next login/school. Offline = shell + offline page only; say so in the UI ("connect to see attendance and fees"), never imply stale data is shown.
- **Cache allowlist (only these):** precache `/offline?school=<slug>`, `/manifest/<slug>`, its icons; runtime cache-first same-origin `/_next/static/*` (hashed, immutable, no personal data) and manifest/icon routes. Everything else network-only: navigations (fallback to offline page on network failure only, never on HTTP error), RSC payloads, `/api/*`, `/parent/*` data, PDFs, POSTs. Denylist covered by tests, not just code review.
- **Cross-child / cross-school:** shell cache holds public branding + static assets only, keyed by slug; activate purges other slugs' shell caches; offline page contains no child/session data; install dismissal is a timestamp. Sign-out clears non-shell caches + dismissal and ends push as today; shell cache may stay (public branding, keeps installed app launchable offline) — owner may choose full clear instead.
- **Worker-URL params** carry slug/user/school name as today for push; adding `s`/`pwa` adds nothing personal. Registration only from signed-in parent layout (flag on), never on platform host, never for other roles in this slice.
- **Risks to review:** fetch handler accidentally caching a navigation/RSC response; pwa registration clobbering push owner params (alerts silently off) or vice versa; flag-off cleanup unregistering a live push subscription; stale shell after deploy (version bump + `updateViaCache:"none"` already set); offline fallback masking real server errors; `beforeinstallprompt` card shown to signed-out/other-role users; SW scope `/` intercepting admin/teacher navigations on the same phone (fallback page is parent-worded — scope fallback to `/parent*` + `/` navigations only, others network-only).

## Done criteria / QA plan (lead)

- Done: flag off = today exactly (pill nav, no registrar, no install card, worker push-only, no caches); pilot on: bottom nav at 360px with child preserved across sections, install card (Chromium prompt + iOS steps, dismissal, hidden standalone), offline reload of `/parent` shows branded offline page with no child data, back online recovers, sign-out leaves no personal cache, flag off again cleans the phone. PROGRESS.md updated by lead after QA READY FOR OWNER.
- Unit (vitest): `sw.test.ts` extended — no `pwa` param = listeners exactly as today; `pwa=1` fetch allowlist/denylist (navigation fallback, static cache-first, API/RSC/PDF/POST untouched), activate purge, push paths unchanged; `push.test.ts` unified URL preserves owner+pwa both ways; `pwa.test.ts` dismissal expiry, standalone/iOS detection, bottom-nav active/child-param helpers.
- API: migration 0031 flag off/pilot test; touched-area suite + lint/mypy by backend, full suite by QA once (R10.4).
- E2E API-mode spec 48 (mirror 47): flag off (pill nav, no bottom nav, no SW registration, no install card) → pilot al-noor only (bottom nav 360px + desktop sidebar unchanged, section taps keep child, manifest name/theme/icons branded, SW registered `pwa=1`, Playwright offline → offline page, online → recovery, sign-out cache check) → flag restored off + cleanup verified, 0 pilots, test data cleaned.
- Not provable locally (say so, don't claim): real Android install prompt + iOS home-screen install, real phone offline launch, production HTTPS/subdomain start_url. QA lists these for owner device check.

## Screenshots plan (lead)

- `docs/handoffs/screenshots/m5-parent-pwa/` + `~/workspace/AR-LMS-v2-screenshots/m5-parent-pwa/` (PNGs not committed to git, prior-slice precedent).
- 390×844 and 360px: parent home with bottom nav + install card; attendance/fees/announcements/More with active tab; offline page (branded); offline banner; iOS install steps card (emulated UA); flag-off home (pill nav, unchanged) for comparison. One desktop shot proving sidebar unchanged.
- Check each shot: no horizontal scroll, labels not clipped at 360px, safe-area gap under bottom bar, school branding (not platform) throughout, no child data on offline shots.

**Owner decisions / ambiguities (lead chose conservatively; owner may change):** (a) Offline v1 caches shell only, never parent data — cached attendance/fees is a later, separate decision. (b) New flag `parent_pwa` on top of `parent_portal`, pilot-first; bottom nav/install/offline move together, not three flags. (c) Bottom nav replaces the mobile pill row for parents only; desktop sidebar stays. (d) Sign-out keeps the public branded shell cache (installed app still opens offline to the offline page); full clear on sign-out is the alternative. (e) Install card on home + More, dismissible 30 days, small screens only. (f) Icons stay initials on brand colour; uploaded-logo icons wait for R5.5 storage.

## Backend

**Verdict: DONE** — flag only, no endpoint, no schema change (2026-12-27).

- `apps/api/migrations/versions/0031_parent_pwa_flag.py` (revises 0030, mirrors 0029):
  inserts `parent_pwa` at stage `off`, `ON CONFLICT DO NOTHING`, no pilot rows;
  downgrade keeps the row. No table/column/permission/module.
- No flag registry/seed/validation list exists in the API to register in: flags are
  `feature_flags` rows only (recent flags are not in `scripts/seed_dev.py` FLAGS
  either — precedent followed). Platform console reads rows dynamically, so the new
  flag is pilot-controllable there with no code change.
- No new endpoint, no OpenAPI/client change: the flag reaches the web via the existing
  `feature_flags` list on `GET /api/v1/tenant` (`enabled_flags`). Web gate must still
  require `parent_portal` too (`lib/parent/pwa-flags.ts`, frontend).
- `apps/api/tests/test_parent_pwa_flag.py` (2 tests): row exists, stage `off`, 0
  pilots; off hides the flag from both schools' tenant payloads, pilot + tenant row
  exposes it to that school only (stage/pilots restored after, staff-profile mirror).
- Local DB: `alembic upgrade head` 0030 → 0031 applied; verified `parent_pwa` stage
  `off`, 0 pilots, still so after the test run.
- Checks: `pytest tests/test_parent_pwa_flag.py tests/test_modules_flags.py
  tests/test_api_tenancy.py` — 25 passed. `ruff check` + `ruff format --check` +
  `mypy` on both touched files — clean. Full suite is QA's (R10.4).
- How to pilot (QA/owner): set stage `pilot` + insert `feature_flag_tenants` row for
  al-noor (platform console or SQL as owner); restore `off` + delete the row after.

## Frontend

**Verdict: DONE** — bottom nav + install card + offline banner, flag-gated (2026-12-27).

- Gate `lib/parent/pwa-flags.ts`: `parent_pwa` AND `parent_portal`; mock mode unchanged.
- `app/(parent)/layout.tsx`: gate once; on → `bottomNav` shell + `ParentPwa` registrar/banner;
  off but `parent_portal` on (and parent app usable) → `ParentPwaCleanup`; off-card state gets
  neither. `generateViewport` adds `viewport-fit=cover` only when the gate is on.
- `components/app-shell.tsx` optional `bottomNav` (default off = today for every role): pill row
  replaced on phones, content padded `4rem + safe-area` (md/print reset), desktop sidebar intact.
- `components/nav-links.tsx` bottom variant: same dynamic menu, inline SVG icons (no new dep),
  ≥56px targets, icon pill + label, `aria-current`, child param + sub-page active via pure
  helpers in `lib/parent/pwa.ts` (shared with the pill/sidebar variants, no fork).
- `components/parent/pwa.tsx`: registrar + offline banner (`online`/`offline`, role=status);
  install card on home + More (`api-parent-home.tsx`, `api-pages.tsx`), small screens only,
  school icon/name, Chromium `beforeinstallprompt` captured by the layout registrar,
  iOS Share steps via `needsHomeScreen`, hidden standalone, 30-day school-scoped dismissal.
- Strings `pp.pwa.*` / `pp.offline.*` in `messages/en.ts`; branding tokens only, `<bdi>` school
  name, 360px no h-scroll (live-checked).
- Checks: web vitest 323/323 (46 files), `tsc --noEmit`, `eslint .` clean.

## PWA / Mobile

**Verdict: DONE** — shell-only offline, unified worker, lifecycle cleanup (2026-12-27).

- `public/sw.js`: install/activate/fetch listeners ONLY with `pwa=1` + valid slug; without it
  the worker is the M3 alerts worker (push paths unchanged, unit-tested both ways).
- Cache allowlist only: precache `/offline?school=<slug>`, `/manifest/<slug>`, icons 180/192/512
  into `fss-shell-v1-<slug>`; runtime cache-first same-origin `/_next/static/*` + this school's
  manifest/icon routes. Navigations network-first, offline fallback scoped to `/` + `/parent*`,
  network failure only (HTTP errors pass through). RSC/API/PDF/POST/cross-origin/other-school
  manifest untouched (no `respondWith`) — all denylist cases unit-tested.
- Activate purges every other `fss-shell-*`; `clients.claim()`; versioned cache name.
- Unified URL helper in `lib/parent/push.ts` (`workerUrl`/`mergedWorker`/`registerWorker`):
  alerts registration carries explicit `slug+pwa` from the server (`api-alerts.tsx`), PWA
  registration preserves existing `o/n/b`; explicit `pwa:false` is the only deliberate drop.
- `app/offline/page.tsx`: branded (name/icon/colours, inline styles so it reads without JS/CSS
  chunks), plain `<a href="/parent">` retry, no session/child data. `proxy.ts` exempts `/offline`
  like `/sw.js` so the precache fetch can never switch school or delete auth cookies.
- Sign-out (`sign-out-form.tsx` + `clearPhoneCaches`): deletes non-shell caches + install
  dismissal, keeps public shell; `endPhone` unsubscribes only, never unregisters a `pwa=1` worker.
- Flag off next visit (`cleanupPwa`): shell caches deleted; live subscription → re-register
  push-only with owner; none → unregister; never-had-shell registration untouched.
- Manifest: added `lang`/`dir` only; `start_url` unchanged.
- Live (local stack, al-noor pilot, then restored off/0 pilots): flag off = pill nav, no SW, no
  card, plain viewport; on = bottom nav (child preserved, Fees lit), SW `?s=al-noor&pwa=1`,
  shell cache exactly the 5 allowlist entries, offline reload = branded offline page (no child
  data), banner while open, iOS-emulated install steps + dismissal stored, back online recovers;
  off again = bottom nav gone, caches empty, SW unregistered. Announcements absent locally
  (module/flag off) — menu stayed dynamic. Real-device install = QA/owner.

## Security

**Verdict: PASS** — 3 mediums + lows fixed in `7c16078`, regression tests added (2026-12-27).

- Verified clean: cache allowlist only (offline page, own manifest/icons, `/_next/static/*`);
  no authenticated HTML/RSC/API/PDF/POST/cross-origin/other-school caching, navigation
  fallback network-failure-only scoped `/` + `/parent*`, fetch handler only `pwa=1` + valid
  slug, slug-keyed shell + activate purge, proxy `/offline` exemption (exact path, no school
  switch/cookie deletion/token rotation, no open redirect), dismissal = school-keyed
  timestamp only, offline page no session/child data, colours hex-sanitised, name escaped.
- **Medium fixed — subscription takeover:** the PWA registrar wrote the current login as
  worker owner on every load, defeating syncPhone's foreign-login check: a previous login's
  live subscription (shared phone, expired session, school switch without sign-out) could be
  re-saved to the next login without a tap. Registrar now never writes owner; it drops a
  foreign login/school subscription (close shown alerts, unsubscribe, unregister) and only
  preserves this login's owner. Cleanup likewise drops foreign subscriptions.
- **Medium fixed — flag-off cleanup reach:** cleanup mounted only when `parent_portal` was on
  and the parent app usable; portal/module off left the shell + fetch handler on installed
  phones (R9 switch-off). Cleanup now mounts whenever the PWA gate is off, incl. off card,
  scoped to this school's shell/worker (another school's on a shared origin untouched).
- **Medium fixed — alerts sync dropped explicit `slug/pwa`:** `PhoneAlertsSync` passed only
  `o/n/b`, so flag-off sync could merge-resurrect `pwa=1` racing cleanup. Now explicit both ways.
- **Low fixed:** unsubscribe failure unregisters even a PWA worker (live child alerts on a
  shared phone beat the offline shell; re-registers next visit); sign-out always awaits cache
  clearing (was racing navigation when push unsupported) and purges other schools' shells,
  keeping only own public shell; offline branding only from the request's own tenant
  (`?school=` is a cache key, never a tenant selector — head/body cannot disagree, no
  cross-school brand/XSS via slug); SW never caches redirected/HTML answers as shell assets.
- Deferred low / owner: shell assets cache-first until SW version bump (rebrand staleness);
  signed-out phones clean up at next parent sign-in (public branding only meanwhile);
  `beforeinstallprompt` capture is parent-layout/flag-on only but module-global within the
  SPA session; sign-out deletes all non-shell origin caches by design (future caches must
  expect it) and keeps own shell (owner decision d); generic `?school=` GET switch and
  `start_url` school-switch on a shared origin are pre-existing/by design.
- Checks: web vitest 329/329 (46 files; parent push/pwa/sw 61), `tsc --noEmit`, `eslint .`
  clean; API `test_parent_pwa_flag.py` 2 passed (local-test DB), flag verified `off`, 0 pilots.
  No pilot run by security; nothing to clean up. QA: re-check flag-off cleanup from the off
  card and foreign-login subscription drop on a real phone if available.

## QA

**Verdict: READY FOR OWNER** — no QA bugs found (2026-12-27).

- Suites, one clean run each: API full suite **442 passed**; web vitest **329/329 (46 files)**;
  `tsc --noEmit`, `eslint .`, ruff check + format check, mypy (150 files), api-client check — all clean.
- New e2e `e2e-api/48-parent-pwa-api.spec.ts`: **7 passed** (production build, 360px) — flag off
  (pill nav, no bottom nav/install card/worker/caches, tenant payload without `parent_pwa`) →
  pilot al-noor only (city-grammar untouched; bottom nav Home/Attendance/Fees/More, child carried
  across sections, `aria-current`, desktop 1280px sidebar unchanged + bottom bar hidden; manifest
  name/short_name/theme/icons/lang branded; worker `s=al-noor&pwa=1`; shell cache
  `fss-shell-v1-al-noor` allowlist-only, no `/parent` or `/api/` entries) → install card from a
  synthetic `beforeinstallprompt` (headless offers no real prompt) + Not-now dismissal stored and
  honoured on reload → iOS-UA context Share → Add to Home Screen steps, no Install button →
  offline banner while open, offline reload = branded offline page (school name/icon, Try again,
  **no child name**), back online recovers → sign-out keeps only the public shell, dismissal
  cleared → flag off again in the same phone context (pill nav back, caches `[]`, workers `[]`,
  DB stage `off`, 0 pilots). Run: `QA_PSQL=<psql cmd> pnpm e2e:api e2e-api/48-parent-pwa-api.spec.ts`
  (needs `PLAYWRIGHT_BROWSERS_PATH=~/workspace/tools/ms-playwright` here).
- Live flow repeated on the production build at 390×844 + 360px for screenshots
  (`~/workspace/AR-LMS-v2-screenshots/m5-parent-pwa/`, 8 PNGs, visually verified): login, parent
  home bottom nav + install card, attendance tab lit, fees tab lit, 360px home (no h-scroll,
  labels unclipped), branded offline page, iOS install steps, flag-off home (pill nav, no bottom
  nav). Announcements tab absent locally (module off) — menu stayed dynamic, as designed.
- Cleanup verified: `parent_pwa` stage `off`, **0 pilots**; tenant payload flags back to
  `dashboard_v2, parent_portal`; no test data created (spec makes none); seeded parent password
  unchanged (login re-verified); QA prod server on :3200 stopped, local stack left running.
- Not tested (owner device check): real Android install prompt + installed-app launch, real iOS
  home-screen install, real phone offline launch, production HTTPS/subdomain `start_url`,
  foreign-login subscription drop on a shared real phone (unit-tested in security fix).
