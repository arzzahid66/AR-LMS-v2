# Handoff: Staff turn-off alerts when the teacher area is closed (`fix/staff-alerts-app-off`)

- **Verdict:** implemented + verified locally (isolated throwaway stack); not pushed/merged/deployed — coordinator does that. Source AR-LMS/`main` untouched.
- **Root cause (investigated, differs from parent):** no staff app-off screen exists. Attendance module off strips `attendance.view` from `/auth/me` (`permission_module` filter), the teacher layout guard (`app/(teacher)/layout.tsx:60`) redirects the whole area (chat + My profile + Live classes) to `/home`, while API status/unsubscribe stay reachable — registered staff phone stranded in UI.
- **Fix at the root:** `/home` is the screen every closed-area guard lands on, so it mounts `<StaffAlerts appOff />` when the login has no `attendance.view`. Turn-off-only whenever a phone is registered (even chat/live pair still enabled/sending), no Turn on, no error card, nothing when no phone / no staff record. Decision extracted to pure `staffAlertsCard()` in `lib/staff/alerts.ts`, mirroring `parentAlertsCard()`; usual homes' behaviour unchanged.
- **Admin-area check:** admin layout redirects to `/home` only when its menu shrinks to Home alone, which implies no `attendance.view` — same gate covers admin-closed staff. Admin area otherwise stays open on attendance-off and My profile is reachable when `staff_profile` + `students` are on.
- **Residual (separate root, not fixed):** with `attendance.view` present but `staff_profile` flag or `students` module off, both My profile routes 404, so a chat-only staff login still has no card home (chat hint links to the 404). Needs its own slice/owner call.
- **Copy:** new `al.staff.introAppOff` EN/Roman/Urdu (neutral "still registered… turn off here"); i18n-diff 4179/4179 = 100%.

## Files changed
- `apps/web/app/home/page.tsx` — mount appOff card when no `attendance.view` (Suspense, below account card).
- `apps/web/components/staff/api-alerts.tsx` — `StaffAlerts appOff` mode (turn-off-only, no public key/manage link/error card).
- `apps/web/lib/staff/alerts.ts` + `alerts.test.ts` — `staffAlertsCard()` decision + matrix tests (4 new).
- `apps/web/messages/{en,roman,ur}.ts` — `al.staff.introAppOff`.
- `apps/web/e2e-api/70-push-alerts-coverage-api.spec.ts` — new staff app-off journey (chat pair on → turn on at profile → no card on /home while area open → attendance module off → /teacher/chat redirects /home → turn-off-only card 360/desktop/Urdu RTL → turn off → row+card gone, nothing with no phone).
- `apps/web/e2e-api/39-attendance-alerts-api.spec.ts` — test-only: Sign out via top-right profile dropdown (flag-off assertion + sign-out helper).
- Screenshots: `docs/handoffs/screenshots/staff-alerts-app-off/` 01–04 (360, desktop 1280, 360 Urdu RTL, no-phone), visually checked, no side scroll.

## How to test / results (exact)
- Isolated stack: own portable PG cluster :5434, fresh migrate 0062 + seed + generated VAPID, fake push; Neon untouched. API :8010/platform :8011/web :3210 prod build.
- Web unit: 90 files / 684 passed. `tsc --noEmit` clean. ESLint on touched files clean. i18n-diff 4179/4179.
- e2e-api 70: 4 passed (incl. new staff journey). e2e-api 39: 7 of 8 passed across runs (flag-off, home/More, sign-out incl. expired session, next-login, blocked/unsupported/iPhone, office panel).
- **Unverified/failing:** spec 39 "real service worker shows a pushed alert" fails deterministically in this headless Chromium (`getNotifications()` empty after CDP `deliverPushMessage`); no parent/SW code touched by this slice, and it blocks the serial file completing in one run (remaining tests verified via `-g`). Real-device/iOS push untested (pre-existing).

## AI-fix review (owner rule)
- Root cause, not one case: the card mounts where the guard actually sends people, gated on the guard's own condition (`attendance.view` absent) — any module/permission change that closes the teacher/admin area inherits the turn-off home; no attendance-module special case.
- Teammate-approve: mirrors the shipped parent `appOff` shape (pure decision fn + unit matrix + neutral copy); reuses `AlertsCard`/staff endpoints; no API/flag/permission/migration change, subscribe surface not widened.
- Blast radius: one extra cached status read on `/home` only for logins without `attendance.view` (failure/forbidden renders nothing); staff with the teacher area open see no change (asserted in e2e); no sync mounted, so nothing re-registers from /home.

## fss-security review (1a2ab66 vs develop) — PASS
- Scope checked: diff is web/docs/tests only; zero `apps/api`/migration/flag/permission changes, so API enforcement is byte-identical.
- Subscribe surface not widened: appOff forces `turn-off-only` + `publicKey=null` (`api-alerts.tsx`), `alertsView` hides Turn on, `enable()` early-returns, no `StaffAlertsSync` on `/home`, and `phoneState()` is read-only (`getRegistration`/`getSubscription`, no register/subscribe) — nothing re-registers or resurrects a phone from `/home`.
- Direct-invocation note (not a bypass): the `saveStaffPhone` server-action ref rides along when a phone exists, but UI hiding was never the gate — `PUT /staff/alerts/phone` still requires token-derived staff login (`require_staff`), active record, and a whole (module, flag) pair on (`push_gate`); attendance-off alone never blocked subscribe while a chat/live pair is on, before or after this slice. Save also keeps the `isOwner` stale-tab check.
- No leak: status returns only own `phones` count/`enabled`/`sending_configured`; endpoint/`p256dh`/`auth` never leave the server, and appOff withholds even the (non-secret) VAPID public key from the client payload. Serialized `worker` carries only own user id, school name/slug, fallback copy — same as My profile. `/home` is `requireUser`-gated, parent-only redirected; non-staff logins without `attendance.view` get one status read → 403 → render nothing.
- Another login's phone cannot be turned off: card shows only when this login has `phones>0` (count scoped `user_id`+`token_version`) AND this browser's subscription owner matches this login (`phoneState` "on"; another login's sub reads "off" → card hidden). Server-side, `POST /phone/off` deletes with `only_user=` token user id in the tenant/RLS transaction — a supplied endpoint belonging to another login deletes nothing.
- Module/flag gating intact: the `!attendance.view` mount condition is a UI placement gate, not authZ; showing turn-off while all pairs are off is the pre-existing intended unsubscribe-reachable design, and senders recheck eligibility at send time.
- Stranded/wrong-delivery: no new risk. Pre-existing own-device limits unchanged (phone registered only on another device, or permission now blocked/unsupported, shows no turn-off here; local unsubscribe precedes server delete, so a failed delete leaves a dead-endpoint row the sender prunes). Residual in handoff above (`staff_profile`/`students` off 404s My profile) is availability, not security.
- Verdict: **PASS** — no findings requiring changes; proceed to fss-qa.

## QA (fss-qa + UI/UX, independent, @1a2ab66)
- **Verdict: READY FOR OWNER.** No blocking defects; not pushed/merged/deployed.
- Screenshots 01–04 viewed: 360 + desktop 1280 professional, consistent cards, full-width touch target, no side scroll/clipping; no-phone shot correctly card-free. Empty lower page is the pre-existing `/home` account layout (max-w-md, footer anchored), not waste added by this slice — the card improves density.
- Urdu RTL 03: alerts card fully Urdu, correct RTL, no clipping. Non-blocking pre-existing: surrounding `/home` server strings (Your account / Signed in as / Sign out) stay English under Urdu locale (`getT()` server default in `lib/i18n.ts`); not introduced here, own i18n slice if owner wants it.
- Copy honest: "still registered… turn off here" claims neither stopped nor sending; true while chat pair still sends. No Turn on / manage link (would redirect); `publicKey=null` in appOff so enable is impossible, not just hidden.
- Re-run by QA: web unit 90 files / 684 passed (staff alerts 9); `node scripts/i18n-diff.mjs` roman+ur 4179/4179, 0 missing/extra/placeholder; `tsc --noEmit` clean.
- e2e-api 70 new journey read, not re-run (throwaway PG/migrate/seed/VAPID/prod-build stack not quick to rebuild): logic sound — chat pair on (enabled stays true), no duplicate card while area open, module off → `/teacher/chat` redirects `/home`, turn-off-only + noSideScroll at 360/desktop/Urdu, turn off → phones 0 + card gone, no-phone → nothing, `finally` restores attendance module. Handoff counts (70: 4 passed; 39: 7/8, SW-push headless failure pre-existing, untouched code) not independently reproduced.
- AI-fix review: root cause, not one case — gate is the teacher guard's own condition (`!attendance.view`, layout.tsx:60), no module/school special case; pure `staffAlertsCard()` mirrors parent, unit matrix proves usual-home shapes unchanged. Blast radius small: one per-request-cached status read only for logins without `attendance.view`, error/forbidden renders nothing, no sync mounted (nothing re-registers), no API/flag/permission/migration change. Would approve as a teammate's diff.
- Carried residual (disclosed, separate root, owner call): `attendance.view` present but `staff_profile`/`students` off → My profile 404s, chat-only staff still has no turn-off home. Not a regression from this slice.
