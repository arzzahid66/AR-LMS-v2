# Handoff: Messages redesign — office-started individual / class / teachers / custom groups

- **Owner request:** 2026-12-29 (explicit YES) — office/admin can start a conversation
  anytime (not only reply), search by parent / child / class, message an individual
  parent, broadcast to whole-class parents, pick a teachers section/group, add/remove
  participants fully customisable, group + individual, live realtime both sides,
  unread/seen.
- **Branch:** `feature/messages-groups` from `develop` `c6f0e36` (isolated clone
  `~/workspace/AR-LMS-v2-messages`). Source `arzzahid66/AR-LMS` and `main` untouched.
- **Migration:** **0056** (revises 0054). Drafted as 0055 on 0053 while live classes held 0054;
  live classes merged/pushed first (Neon 0054), so this renumbered to 0056 on merge
  (additive, disjoint tables).
- **Flag/module:** unchanged — module `chat` + flag `teacher_parent_chat` (parents also
  `parent_portal`). No new flag; pilot decision stays the owner's.

## Design

- A group is a `chat_conversations` row (`conversation_kind='group'`,
  `counterparty_type='group'`, title, optional class/section anchor) plus the new
  `chat_participants` table (soft-remove keeps sender names + audit). Messages, read
  markers, reports, block and the push queue are the existing tables, so moderation /
  reports / block / seen keep working. Direct child-anchored threads keep their shape
  (DB shape check). `chat_participants`: tenant_id, composite PK/FKs, RLS enable+force,
  audit trigger (display name redacted), no DELETE grant; added to the leak test.
- **Permissions:** office (`chat.manage`, branch-scoped) creates groups and adds/removes
  members, and can read/write every group in branch scope (safety line in UI: "The
  school office can read these conversations for safety"). Teachers/parents reply only
  in groups they belong to; removal cuts access at once. Moderation (`chat.moderate`)
  reads/blocks/reports groups like direct threads. Search/create are office-only.
- **Office hours never block or quiet the office** (`sender_kind='office'` is never
  `quiet`); parent/teacher quiet-hours push delay is unchanged.
- **Realtime = polling** (Vercel-friendly, no socket): web refreshes thread + list
  every 4s while visible and marks read in an open thread (Seen goes live); API also
  has `GET /chat/conversations/{id}/poll?since_seq=`, parent
  `GET /parent/chat/groups/{id}/poll`, and `GET /chat/unread-summary`.
- Class-parents / teachers groups are persistent per class/section (re-opening syncs
  in new members, never resurrects someone the office removed); individual reuses the
  pair thread; custom is always new. Participant cap 300.

## API (new)

- `GET /api/v1/chat/search?q=&type=parents|teachers|classes` (office) — parent search
  matches parent name, child name, class and section.
- `POST /api/v1/chat/groups` {kind, title, participants[{user_id,kind}], class_id,
  section_id, first_message} (office).
- `GET|POST /api/v1/chat/groups/{id}/participants`,
  `DELETE /api/v1/chat/groups/{id}/participants/{user_id}` (office).
- Parent: `GET /api/v1/parent/chat/groups[/{id}[/messages|/poll]]`,
  `POST .../messages|/read|/report`.
- Staff list/thread/send/read/report already cover groups via participant scope.

## Web

- Admin Messages: **New conversation** button → `/admin/chat/new` (Parents / Teachers /
  Class tabs, live search, removable chips, class audience parents/teachers, title,
  first message). Desktop 2-pane and mobile list→thread unchanged in shape; group rows
  show kind pill + member count; office thread has a Members manager (add/remove).
- Parent inbox shows "Group conversations"; parent/teacher threads reply live.
- i18n: 41 new keys × EN / Roman Urdu / Urdu, `scripts/i18n-diff.mjs` 100%/0/0/0.
  44px targets, 0px overflow at 360 (audited in the screenshot run; radio inputs sit
  inside 44px labels).

## Verified (isolated `fss_messages` DB, Neon untouched until release step)

- Migration from scratch + downgrade 0055→0053 + upgrade head.
- API: `test_chat_groups.py` 6 new (search+permissions, individual anytime/poll/seen/
  reuse, class broadcast + teachers group, custom add/remove, report/block/moderation,
  flag-off + cross-tenant) + existing chat + tenant isolation = **39 passed**.
- Web unit **84 files / 641 passed**; tsc clean; eslint clean on touched files;
  ruff + mypy clean on chat module; `next build --webpack` clean.
- Screenshots `~/workspace/AR-LMS-v2-screenshots/messages-groups/` 01–09 (desktop
  1440 inbox/new-search/class-group/thread, mobile 360 new/thread/inbox, parent
  inbox/thread), visually inspected.

## Release

- Merge into local `develop`, snapshot-push GitHub `AR-LMS-v2` develop, apply Neon
  migration 0056 (SQL-over-HTTPS, owner cred from local .env, never printed), live
  verify health/db + chat routes 401 unauthenticated + login page. Flag/module stay
  OFF — pilot is the owner's decision. WhatsApp-ready text is in the coordinator
  report; not claimed sent unless verified.
