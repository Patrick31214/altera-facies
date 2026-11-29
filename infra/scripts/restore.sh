#!/usr/bin/env bash
# Restores a backup made by backup.sh into the running stack.
# Usage: infra/scripts/restore.sh infra/backups/<STAMP> [--yes]
# Stops the API and worker, recreates the database from the dump, restores the bucket,
# then starts everything again. A safety backup of the current state is taken first.
source "$(dirname "$0")/lib.sh"
require_env
SRC="${1:-}"
[[ -n "$SRC" && -f "$SRC/postgres.dump" ]] || die "usage: restore.sh <backup directory>"
(cd "$SRC" && sha256sum --check --quiet SHA256SUMS) || die "checksum verification failed"
if [[ "${2:-}" != "--yes" ]]; then
  read -r -p "This replaces the current database of $DOMAIN with $SRC. Type the domain to continue: " answer
  [[ "$answer" == "$DOMAIN" ]] || die "aborted"
fi
log "safety backup of the current state"
"$INFRA_DIR/scripts/backup.sh"
log "stopping the application"
"${COMPOSE[@]}" stop api worker web
log "recreating the database"
"${COMPOSE[@]}" exec -T postgres psql -U "$DB_OWNER_USER" -d postgres -v ON_ERROR_STOP=1 \
  -c "drop database if exists ${DB_NAME} with (force)" -c "create database ${DB_NAME}"
"${COMPOSE[@]}" exec -T postgres pg_restore -U "$DB_OWNER_USER" -d "$DB_NAME" --no-owner --role="$DB_OWNER_USER" --exit-on-error <"$SRC/postgres.dump"
if [[ -d "$SRC/objects" ]]; then
  log "restoring object storage"
  "${COMPOSE[@]}" run --rm --no-deps -v "$SRC:/backup:ro" minio-init \
    "mc alias set local http://minio:9000 \$MINIO_ROOT_USER \$MINIO_ROOT_PASSWORD >/dev/null && mc mirror --overwrite --quiet /backup/objects local/\$S3_BUCKET"
fi
log "re-applying migrations (no-op when the dump is current) and grants"
"${COMPOSE[@]}" run --rm migrate
"${COMPOSE[@]}" up -d api worker web
log "restore finished"
