#!/usr/bin/env bash
# Backs up PostgreSQL (custom format, checksummed) and the object storage bucket.
# Keeps BACKUP_KEEP_DAYS days (default 14) in infra/backups/ — copy them off the server
# (e.g. rclone to another region) from a cron job; see docs/deploy.md.
source "$(dirname "$0")/lib.sh"
require_env
BACKUP_DIR="${BACKUP_DIR:-$INFRA_DIR/backups}"
KEEP_DAYS="${BACKUP_KEEP_DAYS:-14}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
TARGET="$BACKUP_DIR/$STAMP"
mkdir -p "$TARGET"
chmod 700 "$BACKUP_DIR"
log "dumping PostgreSQL"
"${COMPOSE[@]}" exec -T postgres pg_dump -U "$DB_OWNER_USER" -d "$DB_NAME" --format=custom --compress=9 >"$TARGET/postgres.dump"
"${COMPOSE[@]}" exec -T postgres pg_dumpall -U "$DB_OWNER_USER" --roles-only >"$TARGET/roles.sql"
log "copying object storage"
"${COMPOSE[@]}" run --rm --no-deps -v "$TARGET:/backup" minio-init \
  "mc alias set local http://minio:9000 \$MINIO_ROOT_USER \$MINIO_ROOT_PASSWORD >/dev/null && mc mirror --quiet local/\$S3_BUCKET /backup/objects" \
  || log "object storage copy skipped (MinIO not running)"
(cd "$TARGET" && find . -type f -print0 | sort -z | xargs -0 sha256sum >SHA256SUMS)
log "verifying the dump"
"${COMPOSE[@]}" exec -T postgres pg_restore --list >/dev/null <"$TARGET/postgres.dump" || die "the dump is not readable"
find "$BACKUP_DIR" -mindepth 1 -maxdepth 1 -type d -mtime +"$KEEP_DAYS" -exec rm -rf {} +
log "backup written to $TARGET"
