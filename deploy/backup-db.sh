#!/usr/bin/env bash
# Daily PostgreSQL backup. The database holds the rides, the users and the drivers' documents, so this one
# file backs up everything. Run from cron (see DEPLOY.md step 9). Copy the result off the server as well.
set -euo pipefail

BACKUP_DIR="${BACKUP_DIR:-/var/backups/shanmuga-taxi}"
KEEP_DAYS="${KEEP_DAYS:-14}"
ENV_FILE="$(cd "$(dirname "$0")/.." && pwd)/backend/.env"

DB_URL="$(grep -E '^DATABASE_URL=' "$ENV_FILE" | head -n 1 | cut -d= -f2- | tr -d '"' | tr -d "'")"
if [ -z "$DB_URL" ]; then
  echo "DATABASE_URL not found in $ENV_FILE" >&2
  exit 1
fi

mkdir -p "$BACKUP_DIR"
umask 077
OUT="$BACKUP_DIR/taxi-$(date +%F-%H%M).sql.gz"

pg_dump "$DB_URL" | gzip > "$OUT"

# an empty or tiny file means the dump failed quietly
if [ "$(wc -c < "$OUT")" -lt 1000 ]; then
  echo "Backup looks too small: $OUT" >&2
  exit 1
fi

find "$BACKUP_DIR" -name 'taxi-*.sql.gz' -mtime +"$KEEP_DAYS" -delete
echo "$(date -Is) backup written: $OUT ($(du -h "$OUT" | cut -f1))"
