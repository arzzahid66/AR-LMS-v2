# M6 production readiness — handoff

Phase 1 · M6 · Production + Pilot readiness (no VPS purchase, no pilot decision, live data untouched).

## Done
- Production runbook `docs/m6-production-runbook.md`: backup/restore drill, monitoring/health,
  Sentry, VPS Caddy/PgBouncer + Vercel/Neon deploy, secrets rotation, pilot onboarding
  (school create, modules/flags order, import, training, parallel run), worker/VAPID, PDF path.
- Backup scripts `infra/scripts/backup-db.sh` + `restore-drill.sh` (drill target guard).
- Sentry env-gated (`SENTRY_DSN` unset = off, no request bodies, no tracing) in school +
  platform APIs; worker/web not wired yet.
- Challan PDF on Vercel: graceful exact message + Print/Save-as-PDF guidance; proxy forwards
  only the allow-listed unavailable detail. Full browser-print sheets = next slice design in runbook.
- Render blueprint declares worker/VAPID/Redis/Sentry env names (RUN_WORKER=0 default).

## Worker honesty
Vercel cannot run worker/Redis: push alerts + nightly fee check do not run there.
Production = VPS (or paid always-on Render + worker + Redis). VAPID generate:
`cd apps/api && uv run python -m scripts.vapid_keys` (private key worker only).

## Owner decisions remaining
VPS/provider + domain/product name, pilot school, secrets rotation (incl. Neon owner),
Sentry/uptime accounts, object storage for backups, TOTP encryption at rest before real data.
