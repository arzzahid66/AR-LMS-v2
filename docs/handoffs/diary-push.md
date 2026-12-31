# Handoff: Daily Diary phone push (parents)

- **Branch:** `feature/diary-push` in clone `~/workspace/AR-LMS-v2-alerts-home` (from `develop` 80342fa). Local only: NOT pushed/merged/deployed; **migration 0065 NOT applied to Neon** (coordinator/owner step); no pilot/flag state changed anywhere live (Fatima pilot untouched).
- **Goal:** a teacher/office writes a section's homework diary and the phones of exactly that section's parents ring once for the day with a generic push.
- **Status:** backend ☑ · frontend ☑ · pwa-mobile ☑ · security ☑ · qa ☑ · owner ☐

## Backend (2026-12-31)

- Verdict: done, mirroring announcement push (0064). Migration `0065_diary_push` (revises 0064, additive): `diary_notifications` queue — tenant_id + composite PK/FKs (section, recipient) + RLS enable/force + audit cols/triggers (log=False), unique (tenant, section, entry_date, recipient), send_count check ≤3, due + recipient indexes, column-scoped UPDATE grant, DELETE purge-only. Leak test: `diary_notifications` added to `test_tenant_isolation.py` ACADEMICS_TABLES with a seeded row per school (dynamic forced-RLS test covers it too) + conftest drop-list.
- `modules/diary/notifications.py` + PUT upsert hook in `office.py` (same transaction; `FLAG` moved to new `diary/common.py`, announcements pattern): recipients = exactly the parent diary's audience in one shared SQL fragment (parent role + `parent_portal` + guardian link to an active student enrolled in the section in the current session; active login, temp password not expired), deduped per login, author not special (parents only). No homework text/subject/child data enters the queue.
- Coalesce/flood: unique (section, entry_date, recipient) — first subject queues the day's one ring, later subjects/edits find the row pending (due time kept, flood delay not reset/pushed out) or sent (never re-rings); a row that ended without ringing (skipped/no_phone/failed/expired) is requeued by the next write that day with lifetime send_count kept. Worker cron :17/:47 (no clash: 0/30, 15/45, 7/37, 22/52, 12/42) + nightly 90-day purge: SKIP LOCKED + lease, per-school advisory lock, in-batch coalesce across sections/days, ≤1 ring/recipient/10m anchored on queue sent_at/claim (delayed, not lost), MAX_SENDS=3, expiry 3 days after due.
- Send-time recheck (same fragment): module `diary` + flag `daily_diary` + `parent_portal` still on, school not suspended, an entry still exists for that section-day, guardian/enrollment/role/login standing, phone on current token_version. Payload: school name + "New homework diary has been posted. Open the app to see it.", url `/parent/diary` (verified web route; no child id — screen picks the child), tag per section-day.
- Yesterday decision: yesterday-dated entries DO notify. The PUT only ever writes today/yesterday (future 422, older locked 409), so no old-backfill spam is possible and no extra date gate is needed; a late-written yesterday entry is usually parents' first word of that homework, due date still ahead. Its row is separate from today's, still ring-cap bound.
- Subscribe surface: `("diary","daily_diary")` added to `core/push.PUSH_FEATURES`. Diary-only school parents can subscribe (tested). By the shared-gate design it also opens the staff API gate (website-pair precedent), but the sender only rings parents — staff web gate must NOT widen for it.
- Verified isolated throwaway Postgres (own cluster :55445, fresh migrate to 0065, Neon untouched, torn down after): new `test_diary_push.py` 5 passed (targeting matrix right-section-only + other-section/far/inactive/left/unenrolled/no-role/disabled/no-child excluded + dedupe + cross-school empty + generic payload/no PII + diary-only subscribe; multi-subject coalesce + edit no re-ring + yesterday rings after cap; flood cap exact due + coalesce + lifetime cap; guardian revoked + flag/portal/module off + stale token_version drop at send, edit requeues; portal-off queues nothing + flag-off write refused). Diary 8, related announcement-push/announcements/coverage/staff-alerts/guards/openapi/modules-flags 48, isolation/parent-views/roles/inquiry-push/live-reminders 50; downgrade 0064 → upgrade head ok, RLS enable+force verified; ruff/format/mypy clean on touched. API shape unchanged — no OpenAPI/client regen (openapi test green).
- Frontend contract: widen ONLY the parent web gate — `apps/web/lib/parent/alerts.ts` `PUSH_PAIRS += ["diary","daily_diary"]` (portal already required; update its unit test); do NOT widen `lib/staff/alerts.ts`. Hint suggestion: quiet one-line hint on `/parent/diary` while gate on + sending configured + no phone, linking to the existing card home (parent More/Home `#phone-alerts`), new i18n key EN/Roman/Urdu (chat/announcement hint pattern in `components/parent/api-alerts.tsx`). No new API fields; push deep link above.
- Residuals/unverified: real-device/iOS push untested (fake push only, pre-existing); portal switched on after writing does not retro-queue (next subject/edit that day queues); flag/portal/module off at send drops rows terminally (0064 precedent — next write requeues); edit during in-flight claim can still ring once generic (at-least-once precedent, bounded by cap/MAX_SENDS); a parent eligible only after the day's ring, with no later write that day, is not rung.

## AI-fix review (owner rule)

Root cause, not one case: diary had no notification leg and its pair was missing from the shared subscribe gate — both fixed at their shared points (queue in the write transaction keyed section+day+parent, so subjects/edits coalesce by construction; recipient SQL mirrors the parent diary and is shared by queue + send recheck; pair added once to `PUSH_FEATURES`). Teammate-approve: queue/claim/coalesce/cap mirror 0064; no new flag/permission/endpoint; payload generic. Blast radius: diary writes now also write one queue row per section parent in the same transaction (a queue failure fails the write — deliberate, no silent loss; single INSERT…SELECT…ON CONFLICT); subscribe surfaces open at diary-only schools (own device, senders recheck); `FLAG` moved to `diary/common.py` (office/parent imports updated, behaviour identical). What else could break: worker cron added (offset :17/:47, no clash); claim transactions for one school serialise (short, 30s cron).

## Frontend (2026-12-31)

- Verdict: done. ONLY the parent web gate widened: `lib/parent/alerts.ts` `PUSH_PAIRS += ["diary","daily_diary"]` (portal still required), so diary-only parents get sync + Home/More card (no attendance mute). Staff gate NOT widened (`lib/staff/alerts.ts` untouched; unit test now asserts the diary pair alone keeps it closed — sender rings parents only).
- Audit: no other hardcoded push-pair list in web app code (grep of all six flag keys: only the parent `PUSH_PAIRS` and the staff gate; nav/per-feature flags files are not push gates). Note: the staff card itself follows the API status (pre-existing "status is source of truth" design, backend disclosed the shared API gate opens for staff-linked logins); staff sync/hints stay gated by `staffAlertsEnabled`, which diary does not open.
- Quiet hint on `/parent/diary` (`ParentDiaryAlertsHint`, shared `parentAlertsHint` helper + new pure `parentAlertsHintVisible` in `lib/parent/alerts.ts`, unit-tested): only while gate on + status enabled + sending configured + no phone registered, linking to `/parent/more#phone-alerts`, gone once any phone is on. Copy `al.diaryHint` EN/Roman Urdu/Urdu, i18n-diff 4182/4182 both (100%, 0 missing/extra). Reuses tenant tokens, `min-h-11` (44px) link; profile dropdown untouched.
- Tests: web unit full 90 files/693 passed (gate pair on/off matrix incl. diary-only, portal/module/flag missing, attendance gate stays closed, hint visibility matrix, staff diary-closed), tsc clean, eslint touched clean. New `e2e-api/73-diary-push-api.spec.ts` 2 passed on isolated throwaway PG :55446 (fresh migrate to 0065 + seed + generated VAPID fake push, API :8017/platform :8018/web prod build :3217, Neon/`.env` untouched, stack torn down; run via headless-shell copy minus `channel:"chromium"`, committed spec unchanged): diary-only parent (hint 360 + Urdu RTL + desktop → Home/More card → turn on → hint gone desktop → turn off) and office writes diary (parent queued in `diary_notifications`, principal/teacher not, entry visible on `/parent/diary`).
- Screenshots `docs/handoffs/screenshots/diary-push/` 01–07 (360 + desktop 1280 + Urdu RTL), viewed native size: quiet two-line hint, clear underlined link, tenant green→blue gradient (no platform violet), no side scroll/clipping (asserted in-spec per screen), hint gone once on (05), Urdu hint fully Urdu/RTL (English diary headings pre-existing server-side, as announcements).
- Residuals/unverified: real-device/iOS push untested (fake push only, pre-existing); second phone sees no hint once one is registered (card still on More/Home, chat precedent); staff card follows API status as noted above.

## AI-fix review (frontend)

Root cause, not one case: the diary pair was missing from the one shared parent web gate — added once there, so sync, Home and More cards all follow; no per-screen gate copies, and the staff gate deliberately stays closed for diary (parents-only sender). Teammate-approve: hint reuses the established chat/announcement pattern and status rules (visibility extracted to one pure, unit-tested function shared by all three parent hints), one new i18n key at 100% parity, no new API/flag/permission. Blast radius: diary-only schools now show the existing alerts card/hint to parents (own-device subscribe, backend rechecks at send); chat/announcement hints now share the extracted visibility function (behaviour identical, unit + e2e green). What else could break: an extra status read on `/parent/diary` (per-request cached, renders nothing when off/forbidden).

## Security (2026-12-31)

- **Verdict: PASS** (reports only, no product code). Reviewed diff develop..HEAD (cdb97c0/568fcab, 27f752b/ad13b68), notifications.py, migration 0065, `PUSH_FEATURES` pair, parent web-gate widening.
- Targeting exact: one `_ELIGIBLE` fragment shared by queue + send recheck mirrors parent diary read (main mount module `diary` + `parent_portal`, router `daily_diary`, `require_parent` role, `MyChild` guardian link, active student enrolled in section in current session); login active + temp-password unexpired is stricter than read, safe direction. Deduped per login; author not special (parents only).
- Send-time drops verified in code: module/flag/portal off, school suspended, entry gone, guardian/enrollment/role/login revoked → `skipped`; phones filtered on current `token_version`; claim→send race can ring once generic (at-least-once precedent, cap-bounded).
- Tenancy: 0065 composite PK/FKs (section, recipient), tenant_id GUC default, RLS enable+force USING/WITH CHECK, column-scoped UPDATE (no tenant/section/recipient/date), DELETE purge-only by code (RLS-scoped, 0064 precedent), audit log=False; leak test seeded + forced-RLS dynamic test cover it.
- Payload generic: school name + fixed body, fixed `/parent/diary` deep link (no child id), tag carries opaque section UUID + date only; no homework/subject/child in queue, payload or logs (logs: tenant_id + error type only; endpoint/keys never logged).
- Flood cannot be beaten: unique (section, entry_date, recipient) coalesces subjects/edits, pending due time kept, sent never re-rings, requeue keeps lifetime `send_count` ≤3 (DB check), in-batch coalesce across sections/today+yesterday, ≤1 ring/recipient/10m anchored on sent_at/in-flight claim under per-school advisory lock, capped row delayed not dropped; PUT today/yesterday-only (422/409) blocks backfill spam.
- Subscribe widening safe: diary-only parent needs role + portal + whole pair; staff API gate opens by shared design but sender rings parents only, staff web gate stays closed (unit-asserted), own-device only; unsubscribe reachable with feature/portal off (parent-role loss strands a subscription that can no longer ring — pre-existing, all features).
- Queue failure semantics: same transaction as the upsert — a queue error rolls back the diary write (fail-closed, no silent loss); deploy must apply 0065 before/with this code or diary writes fail. Worker cron :17/:47 no clash, SKIP LOCKED + lease, nightly 90-day purge per school.
- AI-fix lens: root cause fixed at shared points (pair once in `PUSH_FEATURES`, one eligibility fragment, coalesce by queue key), mirroring 0064; blast radius bounded to diary writes + subscribe surfaces, no new flag/permission/endpoint.
- Residuals/unverified: real-device/iOS push untested (fake push only); portal-on after write does not retro-queue; flag/portal/module off at send drops terminally until next write; eligible-after-ring parent not rung without a later write. Next: qa → owner; push/merge/deploy + Neon 0065 only on coordinator/owner go-ahead.

## QA (2026-12-31)

- **Verdict: READY FOR OWNER.** No product code edited, no test fixes needed
  (nothing stale/wrong found), nothing pushed/merged; Neon/`.env`/secrets
  untouched, no pilot/flag live change.
- Isolated throwaway stack only: own PG cluster :55447 (fresh migrate to
  0065 + seed), generated VAPID (fake push), API :8019/platform :8020/web
  prod build :3219; torn down after (cluster deleted, ports confirmed down).
- Journey verified: office writes a section diary -> exactly that section's
  parents queued/rung once with the generic payload (no homework/subject/
  child), other-section/far-branch/cross-school/inactive/left/unenrolled/
  no-role/disabled/no-child parents not rung, dedupe per login; three
  subjects + edit coalesce to one ring, edit after ring never re-rings;
  yesterday-dated entry rings as its own row, held only by the 10-minute
  cap; flood cap exact due + lifetime send_count cap; guardian revoked and
  flag/portal/module off + stale token_version drop at send (edit requeues);
  portal-off queues nothing, flag-off write refused; diary-only parent hint
  -> turn on -> hint gone -> turn off.
- Counts (exact): `test_diary_push.py` 5 + diary suite 8 = 13 passed;
  related announcement-push/announcements/coverage/staff-alerts/isolation/
  openapi 41 passed; guards/modules-flags/parent-views/website-inquiry-push/
  live-reminders 43 passed; web unit full 90 files/693 passed; e2e-api 73
  **2 passed**, regression 70/71/72 **9 passed** (5+1+3; headless-shell
  copies minus `channel:"chromium"`, committed specs unchanged, copies
  deleted); ruff + format clean on 10 touched py files, mypy clean on 6
  touched source files, tsc clean, eslint clean on 9 touched web files.
- Migration: downgrade 0065 -> 0064 (table gone) -> upgrade head 0065 ok;
  `diary_notifications` RLS enable+force verified (relrowsecurity/
  relforcerowsecurity both true, tenant_isolation policy present).
- Screenshots 01-07 in `docs/handoffs/screenshots/diary-push/` viewed at
  native size: quiet two-line hint 360/desktop, Urdu RTL fully Urdu, More
  card diary-only, hint gone once on (05), posted diary entry parent 360
  already present (07) — no gap, none added; no side scroll/clipping.
- Residuals/unverified: real-device/iOS push untested (fake push only,
  pre-existing); backend/frontend/security residuals stand (portal-on after
  write does not retro-queue; off-at-send drops until next write; eligible-
  after-ring parent not rung without a later write). Next: owner;
  push/merge/deploy + Neon 0065 only on coordinator/owner go-ahead.

## UI/UX (pwa-mobile, 2026-12-31)

- **Verdict: PASS** (docs only, no product code edited). Screenshots 01–07 in
  `docs/handoffs/screenshots/diary-push/` viewed at native size (360×800 /
  1280×800).
- 360px (01/04/07): no side scroll or clipping; hint is two quiet muted
  lines under the child switch, link primary/underlined with `min-h-11`
  (44px) target and `-my-2.5` line-height guard, so it reads as a hint,
  not a second card. Posted-entry screen (07) keeps the same rhythm.
- Card home: exactly one `#phone-alerts` anchor (More; Home card carries no
  id, app-off is turn-off-only fallback), both card variants `scroll-mt-24`
  so the hint link lands clear of the sticky header. Hint gone once a
  phone is on (05 vs 03), card shows on-state with turn-off (06).
- Desktop (03/05/06): hint wraps to two lines inside the content column,
  no unmanaged empty space introduced by this slice (shell column + footer
  anchored at bottom, same as sibling parent screens).
- Urdu RTL (02): header/nav/chips/hint mirror correctly; hint + link fully
  Urdu. Nastaleeq glyph overhang reaches the screen edges but stays fully
  visible with no scroll (font metrics, same as chat/announcement hints) —
  accepted, not patched. English diary headings are pre-existing
  server-side copy, out of this slice.
- Branding/premium: tenant green→blue gradient + primary/muted tokens
  throughout; diff adds no hard-coded colour/violet in school UI. Diff
  check (80342fa..HEAD): no header/profile/topbar/nav file touched, so the
  profile dropdown (language/sign-out only there) is untouched.
- Residuals/unverified: real-device/iOS push and installed-PWA rendering
  untested (fake push/headless only, pre-existing); Home card not
  screenshotted in this set (shared component, More 04/06 shown).
  Next: owner; push/merge/deploy + Neon 0065 only on coordinator/owner
  go-ahead.
