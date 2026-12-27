# Handoff: Live QA fixes + white-label colours

- **Milestone:** M6 live testing
- **Branch:** `feature/live-qa-fixes`
- **Feature flag:** none (fixes + branding settings; existing module/permission gates)
- **Goal (one line):** Fix live QA issues and let Super Admin / each school set 5 brand colours.
- **Scope / out of scope:** challan preview timeout, demo switcher, parent temp password display, class-teacher dropdown, setup checklist, small UX wins, 5 colours. Out: challan PDF on Vercel, worker.
- **Status:** backend ☑ · frontend ☑ · pwa-mobile ☑ · security ☑ (1 medium fixed) · qa ☑ · owner ☐

## Backend
- Challan preview: merged queries (6 → 3-4), regression test; web preview now 20s `writeSignal()`.
- Parent temp password API already returned `temporary_password` once; display was the gap.
- Migration 0032: gradient/background/success/warning colours + defaults Primary `#1E40AF`, Gradient `#3B82F6`, Background `#EFF6FF`, Success `#10B981`, Warning `#F59E0B`; hex checks; `fss_app` column UPDATE grant on 5 colours only.
- `GET/PATCH /api/v1/tenant/branding` (`settings.view`/`settings.manage`, school-wide); platform branding + public tenant return all 5. No platform-default table: Super Admin edits per school, new schools get defaults.

## Frontend
- Demo switcher fail-closed: only `FSS_ENV=local`.
- Bulk parent logins show temp passwords once with Copy; class-teacher dropdown keeps saved teacher; dashboard Getting started checklist; small UX wins (wizard sibling collapse, fees warning scope, nav dedupe, smaller deletes, grammar/spacing, attendance selected state).
- Colours: CSS variables across portal/PWA, manifest theme/background; Super Admin `/platform/schools/[id]` Branding card; school `/admin/settings/branding`; picker+hex, contrast warning, reset defaults.

## Security
- PASS after fixing demo switcher fail-open → fail-closed. Tenant isolation/RLS, permissions, hex/CSS injection, temp-password handling reviewed.

## QA
- Web: tsc clean, unit suite 49 files/345 tests. API relevant suites + ruff/format clean (see PROGRESS log).
- Live: Neon migration 0032 applied + verified; Vercel redeploy + live checks in PROGRESS log.
