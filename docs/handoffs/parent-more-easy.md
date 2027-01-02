# Handoff: Parent More page easy grouping (easy UX)

Branch `fix/parent-more-easy` from develop `e8ca9fd`. Owner: Fatima School
& College admin/parent flows easy to use/understand, plain words, daily
tasks first. Closes the `parent-desktop-width.md` residuals: More flat row
grid, odd row leaving an empty cell, signed-in card stretched to its pair,
tablet rows wrapping awkwardly.

## Frontend (backend: no change)
- `lib/parent/more-groups.ts` (pure, presentation only): sorts the rows
  `parentMoreMenu(parentMenu(...))` already produced under plain headings —
  **Every day** (attendance, announcements, timetable, lessons, live
  classes), **Study & results** (exams, syllabus, quizzes, AI tutor,
  certificates), **Other things** (namaz + any future/unknown section, in
  menu order). Menu builder, flag gating and hrefs untouched; every row
  appears exactly once, unknown hrefs are never dropped, empty groups are
  left out. Chosen child still carried by the same `navHref(..., "child")`.
- `components/parent/api-pages.tsx`: one `<section>` + `h2` per group
  (announcements/diary heading style), rows `sm:grid-cols-2` so tablet 768
  pairs rows (252px, labels one line) instead of one long single column;
  360 stays single column. An odd last row spans full width — no empty
  cell. Chevron flips in RTL (`rtl:rotate-180`).
- Install + alerts cards: `items-start` (neither stretches to the other's
  height), `empty:hidden` so the row leaves no gap when both render
  nothing (install is phone-only, alerts can be off). Signed-in is now a
  small muted line under the cards, not a stretched card. Account actions
  stay in the top-right profile dropdown only; no help box, no box around
  the school title, neutral background, tenant accents only.
- `RowLink` gained an optional `className` (grid span only, PageHeader
  precedent).
- i18n: 3 new keys × EN/Roman Urdu/Urdu (`pp.more.group.daily/study/other`
  = Every day / Roz ke kaam / روز کے کام, Study & results / Parhai aur
  result / پڑھائی اور نتیجہ, Other things / Aur cheezen / دوسری چیزیں).
  Parity test green.

## Verified
- Web unit full: **105 files / 834 passed** (was 104/829; new
  `lib/parent/more-groups.test.ts` 5: full-menu group order, every More
  href exactly once across all 2^16 on/off combinations of the full menu,
  unknown section kept under Other, empty groups omitted, child param on
  every grouped row). tsc + eslint (touched) clean. `next build` clean.
- Throwaway stack (own PG16 :55511, migrations to 0072, seed al-noor, all
  parent modules + flags on in throwaway DB only, generated VAPID so the
  alerts card shows, Neon/`.env` untouched, torn down after; API :8095,
  prod web :3295): parent journey **28/28** — desktop 1440, tablet 768,
  mobile 360, Urdu RTL 360 + 1440 each assert the 3 headings in order, all
  11 rows in grouped order with `?child=` of the second child, overflowX
  = 0, signed-in line ≤44px; desktop/tablet rows paired, odd last row
  full width, tablet labels one line; click Exams & results lands on
  `/parent/exams?child=<same child>`.
- Screenshots viewed native: `screenshots/parent-more-easy/` 01 desktop
  1440, 02 tablet 768, 03 mobile 360, 04 Urdu RTL 360, 05 Urdu RTL 1440.
  Daily group first, alerts card its natural height, signed-in quiet line,
  profile pill top-right (mirrored RTL), bottom bar mobile-only. Seed
  data only (Al-Noor demo school, not Fatima School & College).

## Residuals / next
- QA / security / UI-UX review, then coordinator merge to `develop`,
  snapshot-push, live verify. Owner real-phone + desktop test still owed.
- Install card not seen in the journey (headless Chromium fires no
  `beforeinstallprompt`; it is phone-only `md:hidden` and unchanged) —
  its pairing with alerts is by the same `items-start` grid.

## QA (independent, 2027-01-02): READY FOR OWNER
- Diff review `e8ca9fd..78c0a66`: web-only (api-pages, bits RowLink optional
  className, new pure more-groups, 3 i18n keys ×3, test, docs/screenshots).
  No `apps/api`/`packages` change, no auth/flag/menu-builder/href change;
  `parentMenu`/`parentMoreMenu`/`navHref(..., "child")` called exactly as
  before, grouping is presentation over their output. No hard-coded school
  name (seed Al-Noor in screenshots only; Fatima School & College unaffected).
- Re-ran: slice test 5/5 (incl. all 2^16 menu combinations, every More href
  exactly once); full web unit **106 files / 841 passed** (105/834 claimed +
  QA probe); tsc clean; eslint touched files clean; i18n parity
  `lib/i18n.test.ts` 19/19.
- QA probe `lib/parent/more-groups.qa-probe.test.ts` 7/7: few-section school
  (bottom bar absorbs all, More empty, no headings), only-namaz More (single
  Other row = odd-span case), single-section groups omit empty headings,
  unknown hrefs keep menu order in Other, bar sections handed in directly
  kept under Other, 2-child param per row + bare href when none chosen,
  3 heading keys present EN/Roman/Urdu.
- Screenshots 01–05 viewed native: 1440/768 rows paired, odd last rows
  (Live classes, Certificates, Namaz) full width, no empty cell; 360 single
  column + bottom bar; Urdu RTL 360/1440 headings right-aligned readable,
  chevron flipped, profile pill mirrored; alerts card natural height,
  signed-in quiet muted line, no help/title box. (Bottom bar mid-image on
  360 shots is full-page stitching, not layout.)
- Own journey not re-run: page is API-mode only (no mock route), frontend
  throwaway stack already torn down; replicating PG/seed/flags/VAPID for a
  presentation-only regroup is disproportionate against 28/28 + native
  screenshots + exhaustive unit/probe evidence. Neon/secrets untouched.
- Residuals (non-blocking): section + inner nav share the same aria-label
  (redundant landmark naming); install-card pairing still unseen headless
  (unchanged `md:hidden`, same `items-start` grid). Owner real-phone +
  desktop test still owed. No push/merge by QA; source AR-LMS/main untouched.

## Security (fss-security, 2027-01-02): PASS
- Diff vs develop web-only presentation: `more-groups.ts` (new pure),
  `api-pages.tsx`, `bits.tsx` RowLink optional className, 3 i18n keys ×3,
  tests/docs/screenshots. Zero diff in `apps/api`, `packages`,
  `lib/parent/menu.ts`, `pwa.ts`/`pwa-flags.ts`, alerts/install components
  (verified `git diff develop...HEAD -- <those>` = 0 lines): no auth,
  tenancy, money, endpoint, flag or permission change.
- No access widening: rows still come solely from
  `parentMoreMenu(parentMenu(school, t))`, where every section is gated by
  its module/flag check (`enabledModules`, `*Enabled(school)`).
  `parentMoreGroups` only partitions that already-gated array by exact
  href match — it constructs no item/href/label, so a disabled section
  cannot appear. Unknown/future hrefs land in Other only if the gated
  menu already emitted them; they are never invented or un-hidden.
  Taken-index set guarantees each row exactly once (no duplicate exposure).
- Child scoping unchanged: same `navHref(item.href, "child", child ?? null)`
  (URLSearchParams-encoded) on every grouped row; no new param, identifier
  or data fetched. Destination pages' own child/tenant authorization is
  untouched — the param remains a hint, as before.
- RowLink `className`: merged via existing `cn()`; sole caller passes the
  literal `sm:col-span-2` or undefined — no user/tenant input reaches it,
  href handling unchanged, React escaping of label/username unchanged.
- Signed-in line shows the same `me.username` (from unchanged
  `parentUser("/parent/more")` auth gate) to the signed-in parent only,
  just restyled from card to muted line — no new disclosure. Install card
  still behind `parentPwaEnabled(school)`, alerts component unchanged;
  `items-start`/`empty:hidden` are layout only.
- i18n keys are static plain strings in EN/Roman/Urdu, no interpolation of
  tenant/user data. Diff secret scan: only the words password/secrets in
  comments/docs, no credential values. Neon/secrets untouched.
- Re-ran slice+probe+i18n: 3 files / 31 tests passed (incl. all 2^16 menu
  combinations exactly-once, unknown href kept in Other, child param).
  No push/merge; source AR-LMS/main untouched.

## UI/UX (fss-pwa-mobile, 2027-01-02): PASS
- Screenshots 01-05 viewed native. Headings plain and scannable: Every day
  first (attendance, announcements, timetable, lessons, live classes —
  daily order sensible, time-sensitive announcements high), then Study &
  results (exams first), then Other things. Small muted h2 over floating
  white rows on neutral ground gives clear hierarchy without a title/help
  box; tenant header accent only, profile pill top-right (mirrored in RTL).
- Odd last row (Live classes / Certificates / Namaz) spans full width at
  1440 and 768 and in Urdu RTL — reads as intentional, no empty cell,
  chevron flipped correctly in RTL, first item correctly on the right.
- Tablet 768 pairing works: sidebar + two columns, every label one line,
  rows roomy (well over 44px; min-h-11 in code), nothing cramped. 360
  single column, bottom bar mid-shot is full-page stitching. Overflow 0
  per journey at 1440/768/360/Urdu RTL, consistent with the shots.
- Signed-in is now a quiet muted line under the cards, not a stretched
  card — right weight for a note; account actions stay in the profile
  dropdown only. Minor duplication with header/profile wording is
  pre-existing and harmless.
- Alerts/install grid: alerts keeps natural height, full width at 768/360,
  half width at 1440 aligned to the left row column with calm whitespace
  beside it (install is phone-only, so the two never truly sit side by
  side at lg; the half-width card still reads better than a stretched
  full-width one). Install card itself unseen headless — unchanged
  component, owner phone test still owed. Non-blocking.
- Urdu RTL 360/1440: headings right-aligned and readable, rows mirrored,
  signed-in line mixes username LTR into Urdu acceptably. Seed school is
  Al-Noor demo only; Fatima School & College name/branding untouched.
- No code change. Next: coordinator merge to develop, snapshot-push, live
  verify; owner real-phone + desktop test. No push/merge by UI/UX.

## Backend (fss-backend, 2027-01-02): PASS — no backend work needed
- Diff vs develop (`e8ca9fd...HEAD`, 15 files) is web/docs only:
  `apps/web` (api-pages, bits RowLink className, new pure
  `lib/parent/more-groups.ts` + tests, 3 i18n keys ×3), `PROGRESS.md`,
  this handoff + screenshots. Verified zero diff in `apps/api/`,
  `packages/` (incl. `api-client` OpenAPI/generated client), migrations/
  Alembic/SQL, and zero `.py`/config/env files changed — no endpoint,
  schema, RLS, tenancy, auth, permission, money or feature-flag change.
- No new data need: `more-groups.ts` is a pure partition of rows the
  existing flag-gated `parentMoreMenu(parentMenu(...))` already emitted;
  it adds no fetch/API call, param or identifier (only added "flag" line
  is a comment). Child scoping stays the existing `navHref(..., "child")`
  hint; destination authorization untouched. No new flag required —
  grouping follows whatever sections the school's existing modules/flags
  already enable, unknown/future sections fall under Other things.
- Backend tests/migrations not re-run: nothing backend changed, so no
  API contract to re-verify; QA READY, security PASS, UI/UX PASS stand.
- Next: coordinator merge to develop, snapshot-push, live verify; owner
  real-phone + desktop test. No push/merge/Neon/secrets by backend;
  source AR-LMS/main untouched.
