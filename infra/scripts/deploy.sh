#!/usr/bin/env bash
# Builds the images, applies migrations and (re)starts the stack with zero manual steps.
# Usage: infra/scripts/deploy.sh [git-ref]   (default: the current checkout)
source "$(dirname "$0")/lib.sh"
require_env
cd "$REPO_DIR"
if [[ $# -ge 1 ]]; then
  log "checking out $1"
  git fetch --tags origin && git checkout --quiet "$1"
fi
export APP_VERSION="${APP_VERSION:-$(git rev-parse --short HEAD)}"
log "building images ($APP_VERSION)"
"${COMPOSE[@]}" build --pull migrate worker web
log "starting data services"
"${COMPOSE[@]}" up -d postgres valkey minio
"${COMPOSE[@]}" up minio-init
log "backing up before migrating"
"$INFRA_DIR/scripts/backup.sh" || die "backup failed: deploy aborted"
log "applying migrations"
"${COMPOSE[@]}" run --rm migrate
log "starting the application"
"${COMPOSE[@]}" up -d --remove-orphans api worker web caddy
log "waiting for health"
for i in $(seq 1 60); do
  if "${COMPOSE[@]}" exec -T api node -e "fetch('http://127.0.0.1:4000/ready').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))" 2>/dev/null; then
    log "healthy: https://$DOMAIN"
    exit 0
  fi
  sleep 2
done
"${COMPOSE[@]}" logs --tail 100 api
die "the API did not become ready"
