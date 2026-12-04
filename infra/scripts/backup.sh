#!/usr/bin/env bash
# Backs up PostgreSQL (custom format, verified) and the object storage bucket into infra/backups/<STAMP>/ with a
# SHA256SUMS file. Keeps BACKUP_KEEP_DAYS days (default 7). Cron runs it every day (setup.sh); copy the backups
# off the server too (see docs/deploy.md). Usage: infra/scripts/backup.sh [--dir <directory>]
source "$(dirname "$0")/lib.sh"
run_as_deploy_user "$0" "$@"
require_env
BACKUP_DIR="${BACKUP_DIR:-$INFRA_DIR/backups}"
if [[ "${1:-}" == "--dir" ]]; then BACKUP_DIR="$2"; fi
KEEP_DAYS="${BACKUP_KEEP_DAYS:-7}"
STAMP="$(date -u +%Y%m%dT%H%M%SZ)"
FINAL="$BACKUP_DIR/$STAMP"
TARGET="$BACKUP_DIR/.$STAMP.partial"
umask 077
mkdir -p "$TARGET/objects"
chmod 700 "$BACKUP_DIR"
# An interrupted backup never looks like a complete one.
trap 'rm -rf "$TARGET"' EXIT
log "backup: PostgreSQL"
"${COMPOSE[@]}" exec -T postgres pg_dump -U "$DB_OWNER_USER" -d "$DB_NAME" --format=custom --compress=9 >"$TARGET/postgres.dump"
"${COMPOSE[@]}" exec -T postgres pg_dumpall -U "$DB_OWNER_USER" --roles-only >"$TARGET/roles.sql"
log "backup: armazenamento de arquivos"
# The client runs as root in its container so it can write into the private backup directory.
"${COMPOSE[@]}" run --rm --no-deps --user 0 -v "$TARGET/objects:/backup" minio-init \
  "mc alias set local http://minio:9000 \"\$MINIO_ROOT_USER\" \"\$MINIO_ROOT_PASSWORD\" >/dev/null && mc mirror --quiet --preserve local/\$S3_BUCKET /backup && chown -R $(id -u):$(id -g) /backup"
printf '%s\n' "${APP_VERSION:-unknown}" >"$TARGET/APP_VERSION"
(cd "$TARGET" && find . -type f -print0 | sort -z | xargs -0 sha256sum >"$TARGET.sums") && mv "$TARGET.sums" "$TARGET/SHA256SUMS"
log "conferindo o dump"
"${COMPOSE[@]}" exec -T postgres pg_restore --list >/dev/null <"$TARGET/postgres.dump" || die "o dump não pode ser lido"
mv "$TARGET" "$FINAL"
trap - EXIT
TARGET="$FINAL"
# Keep KEEP_DAYS days: remove backups older than that (by their UTC stamp, not the file times).
cutoff="$(date -u -d "-$KEEP_DAYS days" +%Y%m%dT%H%M%SZ)"
for dir in "$BACKUP_DIR"/*/; do
  name="$(basename "$dir")"
  [[ "$name" =~ ^[0-9]{8}T[0-9]{6}Z$ ]] || continue
  if [[ "$name" < "$cutoff" ]]; then rm -rf "$dir"; log "backup antigo removido: $name"; fi
done
log "backup gravado em $TARGET ($(du -sh "$TARGET" | cut -f1))"
