#!/usr/bin/env bash
set -euo pipefail

DB_DUMP="${1:?Usage: restore.sh <db-dump-file> <files-tar-gz>}"
FILES_TAR="${2:?Usage: restore.sh <db-dump-file> <files-tar-gz>}"

echo "[aster-restore] Restoring PostgreSQL database from $DB_DUMP..."
cat "$DB_DUMP" | docker compose -f deploy/compose.onprem.yml exec -T postgres \
  pg_restore -U aster_owner -d aster --clean --if-exists

echo "[aster-restore] Restoring files from $FILES_TAR..."
cat "$FILES_TAR" | docker compose -f deploy/compose.onprem.yml exec -T app \
  tar -xzf - -C /var/lib/aster/files

echo "[aster-restore] Done."
