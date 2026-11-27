#!/usr/bin/env bash
# Update the running server to the latest code: backup, pull, install, migrate, restart, check.
# Run as the deploy user from anywhere:  /opt/shanmuga-taxi/deploy/update.sh
set -euo pipefail

ROOT="$(cd "$(dirname "$0")/.." && pwd)"
cd "$ROOT"

echo "1/5 backing up the database first"
"$ROOT/deploy/backup-db.sh"

echo "2/5 pulling the latest code"
git pull --ff-only

echo "3/5 installing dependencies"
cd "$ROOT/backend"
npm ci --omit=dev

echo "4/5 updating the database tables (safe to repeat)"
npm run migrate

echo "5/5 restarting the server"
if pm2 describe shanmuga-taxi-api > /dev/null 2>&1; then
  pm2 reload shanmuga-taxi-api --update-env
else
  pm2 start "$ROOT/deploy/ecosystem.config.js"
fi
pm2 save

sleep 3
if curl -fsS http://127.0.0.1:4000/health > /dev/null; then
  echo "healthy"
else
  echo "The server did not answer /health. Check:  pm2 logs shanmuga-taxi-api" >&2
  exit 1
fi
