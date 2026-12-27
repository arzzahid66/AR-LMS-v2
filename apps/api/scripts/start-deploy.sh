#!/bin/sh
# Start command for the free live-testing deploy (Railway/Render, docs/deploy-live-testing.md).
# Production on the own VPS does NOT use this: migrations and admin creation are separate,
# deliberate steps there, and the two APIs run as separate processes.
set -eu
cd "$(dirname "$0")/.."
PY=/opt/venv/bin/python
[ -x "$PY" ] || PY=python3

# Migrations on startup, only while MIGRATION_DATABASE_URL (owner role, direct endpoint) is
# set. Alembic upgrade head is idempotent, so restarts are safe. Remove the variable after
# the first successful deploy so the running service does not keep owner credentials;
# set it again only for the deploy that carries a new migration.
if [ -n "${MIGRATION_DATABASE_URL:-}" ]; then
  echo "start-deploy: running migrations (alembic upgrade head)"
  /opt/venv/bin/alembic upgrade head 2>/dev/null || "$PY" -m alembic upgrade head
  # One-time Super Admin bootstrap: prints the TOTP secret ONCE to the deploy logs.
  # Remove FSS_SUPERADMIN_EMAIL/PASSWORD right after, then redeploy.
  if [ -n "${FSS_SUPERADMIN_EMAIL:-}" ] && [ -n "${FSS_SUPERADMIN_PASSWORD:-}" ]; then
    echo "start-deploy: creating super admin (TOTP secret in logs below, shown once)"
    "$PY" -m scripts.platform_admin create "$FSS_SUPERADMIN_EMAIL" || \
      echo "start-deploy: super admin not created (already exists?)"
  fi
fi

# Worker is deferred by default on the free tier: it polls Redis every 30s, which keeps the
# service awake and burns the free credit. RUN_WORKER=1 (+ REDIS_URL, VAPID_*) enables it.
if [ "${RUN_WORKER:-0}" = "1" ]; then
  echo "start-deploy: starting arq worker in background"
  /opt/venv/bin/arq app.worker.WorkerSettings &
fi

exec /opt/venv/bin/uvicorn app.combined_main:app --host 0.0.0.0 --port "${PORT:-8000}"
