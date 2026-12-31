# Handoff: Home-only staff can open My profile (own-account pages exempt) (`fix/home-only-my-profile`)

- **Verdict:** implemented + verified locally (isolated throwaway stack); not pushed/deployed — coordinator does that. Source AR-LMS/`main` untouched. No backend change. This closes the disclosed residual from `my-profile-alerts-home` QA/security/UI verdicts.
- **Root cause:** the admin layout redirects to `/home` when the permission menu shrinks to Home alone — including `/admin/my-profile`, so a staff login with no menu permission (chat pair on, no `chat.view`) clicking My profile on `/home` bounced straight back and phone-alerts turn-on was unreachable (turn-off card on `/home` still covered a stranded phone).
- **Fix at the root:** own-account pages are not menu features. Pure `adminOwnPage(pathname)` (`lib/school/permissions.ts`) matches `/admin/my-*`; the layout guard skips the redirect only for those (each my-* page keeps its own flag/permission guard, API stays the real check). Pathname reaches the layout via `x-pathname`, set/overwritten by `proxy.ts` on every pass-through branch (platform, prefetch, mock, refresh paths incl. cookie-rotation) — a client-sent `x-pathname` is always overwritten, and an absent header keeps the old redirect (fail-closed).

## Files changed
- `apps/web/lib/school/permissions.ts` + `school.test.ts` — `adminOwnPage` + matrix tests (2 new).
- `apps/web/proxy.ts` — `nextWithPath()` overwrites `x-pathname`; cookie-rotation branch carries mutated cookie header + pathname.
- `apps/web/app/(admin)/layout.tsx` — guard exempts own-account pages only.
- `apps/web/e2e-api/70-push-alerts-coverage-api.spec.ts` — new home-only journey (below).
- Screenshot: `docs/handoffs/screenshots/home-only-my-profile/17-home-only-my-profile-360.png`, visually checked, no side scroll.

## How to test / results (exact)
- Isolated stack: own PG cluster :5436 (UTF8, roles script), fresh migrate 0062 + seed + generated VAPID, fake push; API :8010 / platform :8011 (`DEV_MODE=true`) / web :3210 prod build. Neon untouched.
- Web unit: 90 files / 691 passed. `tsc --noEmit` clean. ESLint on touched files clean. No new i18n keys.
- e2e-api 70: **6 passed** — new journey: teacher role permissions stripped + announcements flag off (menu = Home alone), chat pair on, `staff_profile` off → `/home` My profile link lands on account page → Turn on works (phones 1) → `/admin/students` still bounces to `/home`, also with spoofed `x-pathname: /admin/my-profile` header → turn off from account page; permissions/flags restored in `finally`.
- Live baseline (fix not live until push): API `/health` + `/health/db` 200, web login `?school=test-school` 307, Super Admin login 200.
- **Unverified:** real-device/iOS push (pre-existing); refresh-cookie rotation path with new header plumbing is code-reviewed + unit/e2e sign-in passed, but an expired-access-token rotation was not separately exercised.

## 5-agent verdicts (lead-run, 31 Dec 2026)
- **fss-backend:** PASS — zero backend/API/flag/permission/migration diff; subscribe gate (`require_staff` + active + whole pair) unchanged and proven by e2e status checks.
- **fss-frontend:** PASS — pure decision fn + tests mirroring `staffAlertsCard` style; shell/menu rendering unchanged for every other login.
- **fss-pwa-mobile:** PASS — 360 screenshot checked: account card + alerts card fit, bottom nav Home/More only, no side scroll/clipping, 44px targets unchanged.
- **fss-security:** PASS — header spoofing closed by proxy overwrite (e2e-proven), absent header fail-closed, exemption is own-account pages only (own guards + API authz unchanged), no other-user data reachable, parent-only redirect untouched.
- **fss-qa:** READY FOR OWNER — full spec 70 (6/6) + full web unit (691) + tsc/eslint clean on isolated stack; residuals above disclosed.

## AI-fix review (owner rule)
- Root cause or one case? Root: the guard's job is "nothing to open in the menu" — own-account pages were never menu items, so the whole `/admin/my-*` class is exempt, not a my-profile special case; my-leave/my-payslips home links get the same fix.
- Would I approve a teammate's? Yes: pure fn + matrix, fail-closed default, spoof test in e2e, no API surface change.
- What else could break? Proxy header plumbing touches every pass-through (incl. token rotation) — mitigated by carrying the mutated cookie header and full spec-70 sign-in journeys passing; a Home-only login now sees the admin shell (Home/More) on its account page instead of bouncing — intended.
