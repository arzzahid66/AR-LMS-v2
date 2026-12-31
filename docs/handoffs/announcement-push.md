# Handoff: Announcement phone push (parents + staff)

- **Branch:** `feature/announcement-push` in clone `~/workspace/AR-LMS-v2-alerts-home` (from `develop` bd4d147). Local only: NOT pushed/merged/deployed; **migration 0064 NOT applied to Neon** (coordinator/owner step).
- **Goal:** principal posts a holiday notice (now or scheduled) and the phones of exactly the parents/staff who may read it ring with a generic push.
- **Status:** backend ☑ · frontend ☑ · pwa-mobile PASS · security PASS · qa SEND BACK (E501, fixed 1db2b99) · owner ☐

## Backend (2026-12-31)

- Verdict: done, mirroring website inquiry push (0063). Migration `0064_announcement_push` (revises 0063, additive): `announcement_notifications` queue — tenant_id + composite PK/FKs + RLS enable/force + audit cols/triggers (log=False), unique (tenant, announcement, recipient), `recipient_kind` parent/staff, send_count check ≤3, due + recipient indexes, column-scoped UPDATE grant, DELETE purge-only. `announcement_id` nullable: delete cancels pending + nulls link, sent rows stay as ring-cap anchor. Dynamic leak test + conftest drop-list cover it.
- `modules/announcements/notifications.py`: queue/reconcile in the create/replace transaction, cancel in delete (office.py hooks). Recipients = exactly the inbox audiences in shared SQL fragments (parent.py targeting + `parent_portal`; staff `/mine` targeting via active linked staff record), deduped per login, author + editor excluded, due at `publish_at` (scheduled never rings early). Office `announcements.view` logins without a staff record are NOT rung (they manage the list). Edit reconciles unsent rows (cancel stale, requeue re-targeted, follow new time/kind); already-rung never re-rings; lifetime send_count kept across requeues.
- Worker `deliver_all` (cron :12/:42 + nightly 90-day purge): SKIP LOCKED + lease, per-school advisory lock, rechecks module+flag (+portal for parents), suspended, announcement exists + publish passed, recipient still eligible (same SQL), login active, phone on current token_version. Burst coalesce (published notices only; scheduled rows never coalesced away), ≤1 ring/recipient/10m anchored on queue sent_at/claim (delayed, not lost), MAX_SENDS=3, expiry 3 days after due. Payload: school name + "A new announcement has been posted. Open the app to see it.", url `/parent/announcements` or `/admin/my-announcements` (kind recomputed at send; parent-only staff-linked login gets parent link) — no title/body/child name (asserted).
- Subscribe surface: `("announcements","announcements")` added to `core/push.PUSH_FEATURES`. Audit: every recipient class can already subscribe once the pair is on — parents (parent role + portal + pair), staff (active linked record is both inbox and subscribe requirement); no staff_alerts/parent_alerts logic change needed. Announcements-only school verified in tests.
- Drive-by root fix: website notifications' two `# noqa: S608` broke `test_guards.py` on develop; both queries now assemble from named segments like announcements (no noqa anywhere in app/), inquiry tests green.
- Verified isolated throwaway Postgres (own cluster :55442, fresh migrate to 0064, Neon untouched): new `test_announcement_push.py` 5 passed (targeting matrix all/branch/class/section/role-parent/role-staff/role-student-none + dedupe + author/editor excluded + generic payload + cross-school empty; scheduled not early + edit retarget/time/widen-after-send + delete cancels; flood cap exact due + coalesce + lifetime cap; guardian/staff revoked + flag-off drop at send; portal-off staff-only + announcements-only subscribe gate). Related announcements/inquiry/guards 26, coverage/staff-alerts/isolation/modules-flags/openapi/roles/parent-views/chat/live-reminders 86; downgrade 0063 → upgrade head ok, RLS forced; ruff/format/mypy clean on touched. API shape unchanged — no OpenAPI/client regen (openapi test green).
- Frontend contract: widen BOTH web gates for the announcements pair — `apps/web/lib/parent/alerts.ts` `PUSH_PAIRS += ["announcements","announcements"]` (parent gate widens here, unlike website: parents are recipients; portal already required) and `apps/web/lib/staff/alerts.ts` `staffAlertsEnabled` += announcements pair; update both unit tests. Hint suggestion: quiet one-line hint on `/parent/announcements` and the staff inboxes (`/admin/my-announcements`, `/teacher/announcements`) while gate on + sending configured + no phone, linking to the existing card homes (parent More/Home; staff `staffAlertsHref` — announcements-only staff may have profile/teacher area closed, /home full card covers it); new i18n keys EN/Roman/Urdu. No new API fields; push deep links above.
- Residuals/unverified: real-device/iOS push untested (fake push only, pre-existing); portal switched on after posting does not retro-queue parents; flag off at send drops rows terminally (0063 precedent — edit requeues); parent-only staff-linked login targeted only as staff gets parent deep link where the notice may not show (web admin area redirects parent-only; pre-existing inbox gap); edit during in-flight claim can still ring once (at-least-once precedent, bounded by cap/MAX_SENDS).

## AI-fix review (owner rule)

Root cause, not one case: announcements had no notification leg and the pair was missing from the shared subscribe gate — both fixed at their shared points (queue in the write transaction; recipient SQL mirrors the two inboxes and is shared by queue + send recheck; pair added once to `PUSH_FEATURES`). Teammate-approve: queue/claim/coalesce/cap mirror 0063; no new flag/permission/endpoint; payload generic. Blast radius: announcement writes now also write one queue row per reader in the same transaction (a queue failure fails the post — deliberate, no silent loss; whole-school notice at a big school = one row per parent login, single INSERT…SELECT); subscribe surfaces open at announcements-only schools (own device, senders recheck); website SQL assembly touched (behaviour identical, tests green). What else could break: worker cron added (offset :12/:42, no clash); claim transactions for one school serialise (short, 30s cron).

## Frontend (2026-12-31)

- Verdict: done. Both web gates widened for the announcements pair, mirroring `PUSH_FEATURES`: `lib/parent/alerts.ts` `PUSH_PAIRS += ["announcements","announcements"]` (portal still required) and `lib/staff/alerts.ts` `staffAlertsEnabled` += announcements pair. Audit: no other hardcoded pair list in web app code (grep of all four prior flag keys — nav/flags files are per-feature, not push gates), so sync + cards follow from these two.
- Quiet hint (`al.announcementHint` EN/Roman/Urdu, i18n-diff 4181/4181) while gate on + status enabled + sending configured + no phone registered, gone once any phone is on, no duplicate card: parent `/parent/announcements` → `/parent/more#phone-alerts`; staff inboxes `/admin/my-announcements` + `/teacher/announcements` (shared `AnnouncementsInboxPage`, hint only on the linked-staff success branch — unlinked logins get none) → `staffAlertsHref(base, staffProfileEnabled)` (profile-off → `/home#phone-alerts`, never a 404). Reuses the chat/website hint pattern; parent hints now share one helper and use `getServerT()` (chat hint previously rendered English in first HTML under Urdu — fixed at the shared point).
- Card homes verified for an announcements-only school: parent Home turn-on card + More card (no attendance mute), staff profile-off full card on `/home` (exactly one); profile-on staff keep My profile via `staffAlertsHref` (unit-asserted for both inbox bases).
- Tests: unit extended (announcements-only parent+staff gate on; module-off/flag-off/portal-off closed; attendance-only gate stays closed; href matrix) — web unit full 90 files/691 passed, tsc clean, eslint touched clean. New `e2e-api/72-announcement-push-api.spec.ts` 2 passed on isolated throwaway PG :55443 (fresh migrate to 0064 + seed + generated VAPID fake push, API :8014/web prod build :3214, Neon/`.env` untouched, stack torn down; run via headless-shell copy minus `channel:"chromium"`, committed spec unchanged): announcements-only parent (hint 360 + Urdu RTL → Home/More card → turn on → hint gone desktop) and profile-off teacher (inbox hint href `/home#phone-alerts` → full /home card → turn on → hint gone desktop).
- Screenshots `docs/handoffs/screenshots/announcement-push/` 01–09 (360 + desktop 1280 + Urdu RTL), visually checked: quiet one-line hint, clear link, existing tenant-gradient tokens, no side scroll/clipping (asserted in-spec per screen); Urdu hint fully Urdu/RTL, surrounding announcement headings stay English server-side (pre-existing bare-getT, not this slice).
- Residuals/unverified: real-device/iOS push untested (fake push only, pre-existing); second phone sees no hint once one is registered (card still on More/My profile//home, chat precedent); `/admin/my-announcements` hint exercised via the shared inbox component + unit href, not a separate admin e2e login (seeded admin has no linked staff record, so correctly no hint there).

## AI-fix review (frontend)

Root cause, not one case: the pair was missing from the two shared web gates — added once at each shared point, so sync, Home/More, My profile and /home cards all follow; no per-screen gate copies. Teammate-approve: hint reuses the established chat/website pattern and status rules, one new i18n key at 100% parity, no new API/flag/permission. Blast radius: announcements-only schools now show the existing alerts card/hints to parents+staff (own-device subscribe, backend rechecks at send); parent chat hint locale fix rides the shared helper. What else could break: an extra status read on the three announcement screens (per-request cached, renders nothing when off/forbidden).

## QA (fss-qa, independent, @200c155 + test fixes below)
- **Verdict: SEND BACK to fss-backend (one lint defect only; behaviour all green).**
  `ruff check` on touched files fails: `apps/api/app/worker.py:5` E501 line
  103 > 100, introduced by b4ca488's docstring edit ("admission-inquiry office
  pushes and announcement pushes on their own offsets. Two nightly jobs: the
  fee"). Root cause: docstring rewrapped past line-length; backend "ruff clean"
  claim missed worker.py. Fix: rewrap that line only, re-run ruff; no re-QA of
  behaviour needed beyond ruff/format. QA did not patch product code.
- Isolated throwaway stack only: own PG cluster :55444 (fresh migrate 0064 +
  seed), generated VAPID (fake push), API :8015/platform :8016/web prod :3215;
  Neon/`.env`/secrets untouched, nothing pushed/merged. Stack torn down.
- Journey verified: office posts all/class/section/branch/role (API tests) ->
  exactly targeted parent+staff queued/rung (fake-push capture, generic
  payload, no title/body/child), non-targeted + author/editor not rung,
  dedupe; scheduled not early; edit-before-send retarget/time, widen-after-send
  no re-ring; delete cancels; flood cap/coalesce/lifetime cap; revoked/flag-off
  drop; portal-off staff-only. New e2e test: principal posts -> parent+teacher
  queued, principal not -> both inboxes show notice -> delete cleanup.
- Counts: new API file in batch 28 passed (announcement-push 5 +
  announcements/website-inquiry/website/guards); related coverage/staff-alerts/
  isolation/modules-flags/openapi/roles/parent-views/chat/live-reminders 86
  passed; web unit full 90 files/691; e2e-api 72 **3 passed**, 70+71 regression
  **6 passed** (headless-shell copies minus `channel:"chromium"`, committed
  specs keep it); tsc + eslint touched clean; ruff/format/mypy clean except
  E501 above (mypy 7 touched files); migration downgrade 0063 -> upgrade head
  ok, `announcement_notifications` RLS enable+force verified.
- Test-only fixes by QA (committed): specs 70+72 beforeAll user update was
  unscoped across both seed schools -> audit_log RLS violation on fresh seed;
  scoped to `app.tenant_id` (71 already scoped). Spec 72 gains the office-post
  journey test above.
- Screenshots 01-09 viewed (parent/teacher hint 360, Urdu RTL, More/home card,
  desktop hint-gone): quiet hint, clear link, no clipping/side scroll. Added
  10 parent posted notice 360 + 11 teacher posted notice desktop, viewed clean.
- Residuals/unverified: real-device/iOS push (fake push only, pre-existing);
  `/admin/my-announcements` hint via shared component + unit href, no admin e2e
  login (seeded admin unlinked, correctly no hint); residuals in backend/
  frontend sections stand. After E501 fix: READY FOR OWNER (coordinator step:
  push/merge + Neon 0064 on owner go-ahead).

## Security (fss-security, @1db2b99, reports only)
- **Verdict: PASS.** No product code changed. QA's E501 is fixed (1db2b99; no line >100 in worker.py/notifications.py). Reviewed diff vs develop + inbox SQL in parent.py/office.py + subscribe surfaces; relied on QA/backend isolated-PG runs for behaviour (no new probe needed — no suspect path left untested).
- Tenant isolation: 0064 composite PK/FKs (tenant,announcement)/(tenant,recipient), RLS enable+force via tenant_table, log=False audit stamp only, column-scoped UPDATE (no tenant/recipient rewrite), DELETE purge-only by grant+convention (0063 precedent). All queue/claim/anchor/phone/purge queries run under tenant context; claim asserts fss_app; advisory lock key includes tenant. Cross-school queueing impossible via composite FKs + RLS.
- Targeting = readability: parent fragment mirrors parent.py _WHERE (parent role; all/role=parent branch via active linked child; class/section via current-session enrolled active child) + parent_portal; staff fragment mirrors /mine (active linked record — staff_user_key makes it unique — own branch, role anywhere vs branch-narrowed role at own/all branches, taught class/section). Same fragments queue + send-recheck, so guardian/staff/role revocation, login inactive/temp-password expiry, token_version phone mismatch, module/flag/portal off, suspended all drop at send. Scheduled cannot ring early: due=publish_at, claim joins publish_at<=now, coalesce keyed on publish_at both sides (scheduled rows never coalesced away).
- Author/editor: created_by (audit-stamped, replace never rewrites) + acting editor excluded at queue; sent rows never re-ring on edit/retarget/widen; delete nulls link but keeps sent_at anchor. Residual (low): a previous editor can ring when a later editor edits — they may read the notice, cap-bounded; exclusion is courtesy, not authZ.
- Flood: ≤1 ring/recipient/10m anchored on sent_at/in-flight claim under per-school advisory xact lock (multi-instance safe), burst + in-batch coalesce, lifetime send_count≤3 (DB check, kept across requeue; attempts reset cannot reset it), expiry 3d after due. Edit/delete/repost, retarget toggling and coalesce-then-edit cannot beat the 10m cap; bound is rate, not total — a manage holder can still ring 6/hr by posting repeatedly (accepted, office-only). Retry/failed/no_phone clear the claim anchor: a possibly-delivered retry could allow one extra ring in-window (at-least-once precedent).
- Payload/deep link/audit: school name + logo_key + fixed generic body + fixed /parent/announcements or /admin/my-announcements + announcement UUID tag; no title/body/child/actor data in payload, queue or logs (tenant_id + error type only). Kind recomputed at send. Residual (low, disclosed): parent-only staff-linked login targeted only as staff gets the staff link the web redirects away from — rings for a notice it cannot open there; pre-existing inbox gap.
- Subscribe widening: announcements pair opens parent surface (parent role + portal; whole-school/role-parent notices are readable even without a guardian link, matching inbox) and staff surface (active staff-linked; also school-wide website.view office logins, who announcements never ring — own device only, no audience widening). Status/unsubscribe stay reachable with pair/portal off or staff link lost (has-phone clause); residual (low, pre-existing): losing the parent role strands a subscription, but send-time eligibility stops rings.
- Queue races: SKIP LOCKED + lease + claim-token record; queue coalesce skips claimed rows; cancel keeps claim as cap anchor. Residual (low, disclosed): edit/delete/reschedule during an in-flight claim can still ring once with the generic payload.
- Worker: cron :12/:42 collides with nothing (0/30, 15/45, 7/37, 22/52); overlap safe via lock/lease. Flag/portal/suspended off at send terminally skips due rows (disclosed precedent; edit requeues).
- Next: READY FOR OWNER (coordinator: push/merge + Neon 0064 on owner go-ahead). Unverified: real-device/iOS push (fake push only).

## UI/UX (fss-pwa-mobile, @44e96c0, docs only)
- **Verdict: PASS.** No layout/PWA fix needed; no product code changed.
  Screenshots 01-11 in `docs/handoffs/screenshots/announcement-push/`
  all viewed at native size (360x800 / 1280x800).
- 360px (01/03/06/07/10): no side scroll or clipping (spec 72 also
  asserts scrollWidth <= innerWidth per screen); hint wraps to two
  quiet muted lines above the list, does not crowd chips/empty state/
  posted card (10), bottom nav (06) clear of content.
- Link clear/tappable: primary, semibold, underlined "Turn on alerts";
  code `min-h-11` = 44px touch target with `-my-2.5` so line height
  stays quiet (parent api-alerts.tsx, staff api-alerts.tsx shared hint).
- Card homes: exactly one card each (03 parent More, 07 teacher /home),
  full-width gradient button ~48px; anchor `#phone-alerts` carries
  `scroll-mt-24` on parent More/Home and staff card, so the hint link
  lands clear of the sticky header. Hint gone once on (04/08 desktop,
  count-0 asserted in spec); no duplicate card on any screen.
- Desktop (04/05/08/09/11): managed columns (parent card column,
  teacher full-width inbox card, centred /home account column), footer
  anchored; empty area below is the empty-state page, not unmanaged
  space. Posted notice (11) reads clean, badge clear of title.
- Urdu RTL (02): header/nav/chips/hint mirror correctly, hint fully
  Urdu, link at line end. Nastaleeq glyphs overhang the text box to
  the screen edges (font metrics, glyphs fully visible, no scroll) —
  same accepted pattern as chat/website hints, not patched here.
  English announcement headings + partly-off-edge scrollable nav item
  are pre-existing, not this slice.
- Tokens: hint/card use shared primary/muted tokens and the tenant
  gradient (Al-Noor green->blue in shots) consistently — school-facing
  UI follows tenant branding, no hard-coded platform violet. Profile
  dropdown untouched: no header/profile/dropdown file in the branch
  diff; top-right P/T dropdown intact in every shot.
- Unverified: real-device/iOS push + installed-PWA rendering (fake
  push/headless only, pre-existing); `/admin/my-announcements` hint
  via shared component, no separate admin screenshot.
- Next: READY FOR OWNER (coordinator: push/merge + Neon 0064 on
  owner go-ahead).
