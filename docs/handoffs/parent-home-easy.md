# Handoff: Parent home admission/campus below daily tasks (easy UX)

Branch `fix/parent-home-easy` from develop `264e594`. Owner: everything easy
to use/understand, expert + original-user testing. This closes the residual
recorded in `teacher-parent-easy.md`: "Parent admission-number/campus block
still leads the home (identity, not action)".

## Audit (original user)
- Parent home led with a full identity card: child name, class, then a
  two-column Admission number / Campus grid — reference facts a parent
  rarely needs — pushing Attendance today, Fees and the action tiles down
  the first phone screen.

## Frontend (backend: no change)
- `components/parent/api-parent-home.tsx` only. Top card (`data-testid=
  "child-card"`, unchanged for e2e) is now identity only: name, class,
  non-active status pill/note — who this screen is about, so a multi-child
  parent never acts on the wrong child. Selected-child switch unchanged.
- New quiet `ChildDetails` section (`data-testid="child-details"`, muted
  small text, no card) renders admission number + campus **after**
  today/fees/task tiles/announcements/diary/timetable/exams, before the
  install/alerts cards. Same server-loaded `child` object, same fields —
  no new fetch, flag, permission or route; nothing widened.
- i18n: no new strings. Existing `pp.admissionNo` / `pp.campus` keys
  reused, so EN/Roman/Urdu stay 100% (parity test green). Campus name
  wrapped in `<bdi>` for RTL.
- Order guard: `lib/parent/home-order.test.ts` (2 tests, source-order
  pattern like `flag-routes.test.ts`) pins identity → today → fees →
  tiles → announcements → diary → details, and admission/campus absent
  from the top card.

## Verified
- Web unit full: **103 files / 823 passed** (was 102/821; +1 file, +2
  tests). tsc + eslint (touched) clean. `next build` clean.
- Throwaway stack (own PG16 :55495, migrations to 0072, seed al-noor,
  announcements/diary/timetable/exams/chat modules + flags on in throwaway
  DB only, Neon/`.env` untouched, torn down after; API :8085, prod web
  :3285): parent journey **19/19** — desktop 1440, mobile 360, Urdu RTL
  360 each assert identity < today < fees < admission/campus by rendered
  position, admission absent from top card and present in details,
  overflowX = 0, Urdu `dir=rtl`.
- Screenshots viewed native: `screenshots/parent-home-easy/`
  01 parent desktop 1440 (full page), 02 parent 360, 03 parent Urdu RTL
  360. Daily cards/tiles first; admission/campus one muted line at the
  bottom; profile pill top-right (mirrored RTL), no help box, no box
  around school title. Seed data only.

## 5-agent verdicts (2027-01-01)
- Backend: **PASS** — no API change.
- Frontend: done (above; web unit 103 files / 823 passed).
- QA: **READY FOR OWNER** — 103/823.
- Security: **PASS**.
- UI/UX (pwa-mobile): **PASS** — screenshots 01–03 (1440/360/Urdu RTL).

## Residuals / next
- Coordinator merge to `develop`, snapshot-push, live verify.
  Owner real-phone test still owed (as for the tiles slice).
- Parent desktop narrow column (pre-existing) unchanged.
