# Final demo polish (2026-12-30)

Audit of remaining demo gaps on `develop` 422894c (Fatima pilot ON, snapshot
25843b2 live). AI fix review per change: root cause, not one case; a teammate
would approve; blast radius checked by the tests below.

## Findings + fixes
1. **Stale docs**: PROGRESS + Fatima handoff still said staff late rules were
   undeployed (push approval expired, late-settings 404). Live check:
   health/db 200, `GET /api/v1/attendance/staff/late-settings` unauthenticated
   **401** (deployed), web login 307, Super Admin 200. Both docs corrected.
2. **Manifest short_name**: live `/manifest/test-school` had
   `short_name: "Fatima School and College"` (25 chars; phones cut it
   mid-word under the icon). Root cause: platform onboarding defaulted
   `short_name` to the full name (`name[:60]`) and a school admin cannot edit
   it. Fix, general for every school: whole-words-up-to-12 derivation in web
   `pwaShortName` (manifest + Apple title + applicationName; Fatima -> "Fatima",
   full name stays in manifest `name`) and the same rule as the API onboarding
   default `default_short_name`. No stored data changed, no migration.
3. **Phone 360 top bar**: language pill clipped at the right edge on key
   screens (full-test screenshots). Root cause: menu search `basis-40` +
   shrink-0 switcher left no slack at 360px. Search basis 40->28, switcher
   mobile padding px-2.5->px-2; new e2e assertion keeps the pill inside the
   viewport with all 3 languages tappable.
4. **Broken links / empty states**: 171 page routes vs every href literal in
   web code: 0 broken. No TODO/FIXME/lorem/"coming soon"/`href="#"` in the
   web UI. Empty states present and helpful on exams, diary, messages,
   timetable (checked in full-test 1440+360 screenshots). Desktop staff/fees
   have spare width below short lists; left as-is (content-capped, not a
   defect worth a layout change before demo).

## Verified
- Web unit: short-name + monogram + nav 38 passed; tsc clean; eslint clean
  on changed files. API: `test_short_name.py` 3 passed; ruff + format + mypy
  clean on `schools.py`.
- E2E `responsive.spec.ts` (prod build, mock mode): 10 passed incl. new
  360 top-bar test, desktop 1440 sidebar, tablet rail, drawer.
- Screenshots `~/workspace/AR-LMS-v2-screenshots/final-polish-2026-12-30/`
  (dashboard 360 + 1440, login 360), visually checked, 0px horizontal
  overflow. Local mock manifest: `short_name: "Al-Noor"`, name full.
- Live (pre-push code): health/db ok, late-settings 401, Fatima manifest 200
  with the long short_name this fix replaces after deploy.

## Blockers / owner
- Snapshot push to GitHub AR-LMS-v2 `develop` needs owner approval; not
  pushed by the agent. After push + Vercel deploy, re-check live
  `/manifest/test-school` short_name = "Fatima".
- Source `AR-LMS`/`main` untouched. Fatima pilot switches unchanged.
