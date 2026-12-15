#!/usr/bin/env bash
set -euo pipefail

BACKUP_DIR="${1:-/var/backups/aster}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
mkdir -p "$BACKUP_DIR"

echo "[aster-backup] Dumping PostgreSQL database..."
docker compose -f deploy/compose.onprem.yml exec -T postgres \
  pg_dump -U aster_owner -Fc aster > "$BACKUP_DIR/aster-db-${STAMP}.dump"

echo "[aster-backup] Archiving uploaded files..."
docker compose -f deploy/compose.onprem.yml exec -T app \
  tar -czf - -C /var/lib/aster/files . > "$BACKUP_DIR/aster-files-${STAMP}.tar.gz"

echo "[aster-backup] Completed: $BACKUP_DIR/aster-db-${STAMP}.dump"
