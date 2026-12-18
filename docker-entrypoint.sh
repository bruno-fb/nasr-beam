#!/bin/sh
set -e
# First start: no database yet -> load the bundled cycle so the dashboard isn't empty.
if [ ! -f /app/data/nasr.db ] && [ -d /app/seed ]; then
  echo "First start: loading bundled data from /app/seed ..."
  node scripts/load.js /app/seed
fi
exec node server/server.js
