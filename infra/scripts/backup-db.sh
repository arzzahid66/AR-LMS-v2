#!/bin/sh
# Nightly logical backup. Usage: DATABASE_URL=postgresql://owner:... ./backup-db.sh [outdir]
# Uses pg_dump custom format; never prints the URL. Rotate/ship off-server separately.
set -eu
: "${DATABASE_URL:?set DATABASE_URL (owner/direct, not pooler)}"
OUT="${1:-backups}"; mkdir -p "$OUT"
STAMP=$(date +%Y%m%d-%H%M%S)
FILE="$OUT/ar-lms-$STAMP.dump"
pg_dump --format=custom --no-owner --no-privileges --file="$FILE" "$DATABASE_URL"
pg_restore --list "$FILE" >/dev/null
echo "backup ok: $FILE ($(wc -c < "$FILE") bytes)"
# Keep 14 days locally; off-server copy is the real backup.
find "$OUT" -name 'ar-lms-*.dump' -mtime +14 -delete
