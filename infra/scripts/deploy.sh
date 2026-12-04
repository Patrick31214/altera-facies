#!/usr/bin/env bash
# Deploys the whole system: builds every image one at a time, backs up, applies the migrations, starts every
# service and waits until all of them are healthy, then prints the addresses.
# Usage: infra/scripts/deploy.sh [git-ref]   (default: the current checkout)
source "$(dirname "$0")/lib.sh"
run_as_deploy_user "$0" "$@"
require_env
cd "$REPO_DIR" || exit 1
if [[ $# -ge 1 ]]; then
  log "usando a versão $1"
  git fetch --tags origin && git checkout --quiet "$1"
fi
APP_VERSION="$(git rev-parse --short=12 HEAD)"
export APP_VERSION

read -r -a BUILD <<<"$(built_services)"
read -r -a SERVICES <<<"$(running_services)"

log "construindo as imagens da versão $APP_VERSION, uma de cada vez"
for s in "${BUILD[@]}"; do
  log "  imagem: $s"
  "${COMPOSE[@]}" build --pull "$s"
done

log "iniciando os serviços de dados"
"${COMPOSE[@]}" up -d --wait --wait-timeout 300 postgres valkey minio
"${COMPOSE[@]}" up --no-log-prefix minio-init

if "${COMPOSE[@]}" exec -T postgres psql -U "$DB_OWNER_USER" -d "$DB_NAME" -tAc "select to_regclass('public.schema_migrations') is not null" 2>/dev/null | grep -q t; then
  log "backup antes de migrar"
  "$INFRA_DIR/scripts/backup.sh" || die "o backup falhou: deploy interrompido, nada foi alterado"
else
  log "banco novo: nada para fazer backup ainda"
fi

log "aplicando as migrações"
"${COMPOSE[@]}" run --rm migrate

# The version that is now deployed: every other script (backup, demo data, Founder) uses its images.
env_set APP_VERSION "$APP_VERSION"

if ! flame_installed; then
  # The engine starts only with the licensed file; a previous container (file removed) is stopped.
  "${COMPOSE[@]}" --profile face-engine rm -sf face-engine >/dev/null 2>&1 || true
fi

log "iniciando tudo: ${SERVICES[*]}"
"${COMPOSE[@]}" up -d --remove-orphans "${SERVICES[@]}"
log "aguardando todos os serviços ficarem saudáveis (a primeira vez o ClamAV baixa as assinaturas: alguns minutos)"
if ! wait_healthy "${DEPLOY_HEALTH_TIMEOUT:-1200}" "${SERVICES[@]}"; then
  "${COMPOSE[@]}" ps
  die "nem todos os serviços ficaram saudáveis (veja os registros acima)"
fi
"${COMPOSE[@]}" ps --format 'table {{.Service}}\t{{.Status}}'
docker image prune -f >/dev/null 2>&1 || true
docker builder prune -f --filter until=168h >/dev/null 2>&1 || true
log "deploy concluído: versão $APP_VERSION"
print_addresses
