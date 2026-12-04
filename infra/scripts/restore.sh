#!/usr/bin/env bash
# Restores a backup made by backup.sh into the running stack.
# Usage: infra/scripts/restore.sh infra/backups/<STAMP> [--yes]
# Takes a safety backup of the current state, stops the application, recreates the database from the dump,
# restores the bucket exactly (files not in the backup are removed), applies any newer migrations and starts
# everything again, waiting until it is healthy.
source "$(dirname "$0")/lib.sh"
run_as_deploy_user "$0" "$@"
require_env
SRC="${1:-}"
[[ -n "$SRC" && -f "$SRC/postgres.dump" ]] || die "uso: restore.sh <pasta do backup> [--yes]"
SRC="$(cd "$SRC" && pwd)"
(cd "$SRC" && sha256sum --check --quiet SHA256SUMS) || die "a verificação SHA-256 do backup falhou"
if [[ "${2:-}" != "--yes" ]]; then
  read -r -p "Isto substitui o banco de $DOMAIN pelo backup $SRC. Digite o endereço para continuar: " answer
  [[ "$answer" == "$DOMAIN" ]] || die "cancelado"
fi
"${COMPOSE[@]}" up -d --wait --wait-timeout 300 postgres valkey minio
if "${COMPOSE[@]}" exec -T postgres psql -U "$DB_OWNER_USER" -d "$DB_NAME" -tAc "select to_regclass('public.schema_migrations') is not null" 2>/dev/null | grep -q t; then
  log "backup de segurança do estado atual"
  "$INFRA_DIR/scripts/backup.sh"
fi
log "parando a aplicação"
"${COMPOSE[@]}" stop api worker web portal site caddy >/dev/null 2>&1 || true
log "recriando o banco"
"${COMPOSE[@]}" exec -T postgres psql -U "$DB_OWNER_USER" -d postgres -v ON_ERROR_STOP=1 \
  -c "drop database if exists ${DB_NAME} with (force)" -c "create database ${DB_NAME}"
"${COMPOSE[@]}" exec -T postgres pg_restore -U "$DB_OWNER_USER" -d "$DB_NAME" --no-owner --role="$DB_OWNER_USER" --exit-on-error <"$SRC/postgres.dump"
if [[ -d "$SRC/objects" ]]; then
  log "restaurando o armazenamento de arquivos"
  # As root, like backup.sh: the backup folder is private to its owner and the client image runs unprivileged
  # (it would see an empty folder, and --remove would then empty the bucket).
  expected="$(find "$SRC/objects" -type f | wc -l)"
  restored="$("${COMPOSE[@]}" run --rm --no-deps -T --user 0 -v "$SRC/objects:/backup:ro" minio-init \
    "mc alias set local http://minio:9000 \"\$MINIO_ROOT_USER\" \"\$MINIO_ROOT_PASSWORD\" >/dev/null && mc mb --ignore-existing local/\$S3_BUCKET >/dev/null && mc mirror --overwrite --remove --quiet --preserve /backup local/\$S3_BUCKET >/dev/null && mc ls --recursive local/\$S3_BUCKET | wc -l")" ||
    die "a restauração dos arquivos falhou"
  restored="$(printf '%s' "$restored" | tail -n1 | tr -d '[:space:]')"
  [[ "$restored" == "$expected" ]] || die "o armazenamento tem $restored arquivo(s) depois da restauração; o backup tem $expected"
  log "  $restored arquivo(s) restaurados"
fi
log "reaplicando migrações (nada a fazer quando o dump é atual) e permissões"
"${COMPOSE[@]}" run --rm migrate
read -r -a SERVICES <<<"$(running_services)"
"${COMPOSE[@]}" up -d "${SERVICES[@]}"
wait_healthy "${DEPLOY_HEALTH_TIMEOUT:-1200}" "${SERVICES[@]}" || die "a aplicação não ficou saudável depois da restauração"
log "restauração concluída a partir de $SRC"
