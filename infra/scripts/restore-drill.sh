#!/bin/sh
# Restore drill into a THROWAWAY database. Usage:
#   RESTORE_DATABASE_URL=postgresql://.../ar_lms_drill ./restore-drill.sh backups/ar-lms-....dump
# Refuses database names that do not contain 'drill' or 'restore_test'.
set -eu
: "${RESTORE_DATABASE_URL:?set RESTORE_DATABASE_URL to a throwaway drill database}"
case "$RESTORE_DATABASE_URL" in *drill*|*restore_test*) ;; *) echo "refusing: target must contain drill/restore_test" >&2; exit 1;; esac
[ -f "${1:?usage: restore-drill.sh <dump file>}" ]
pg_restore --clean --if-exists --no-owner --no-privileges --dbname="$RESTORE_DATABASE_URL" "$1"
psql "$RESTORE_DATABASE_URL" -v ON_ERROR_STOP=1 -tAc \
 "select 'alembic='||version_num from alembic_version; select 'tenants='||count(*) from tenants;"
echo "restore drill ok - record date/result in runbook log, then drop the drill database"
