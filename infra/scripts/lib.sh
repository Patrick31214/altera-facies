#!/usr/bin/env bash
# Shared helpers for the ops scripts (sourced, never run).
set -Eeuo pipefail
INFRA_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_DIR="$(cd "$INFRA_DIR/.." && pwd)"
ENV_FILE="$INFRA_DIR/.env"
COMPOSE=(docker compose --project-directory "$INFRA_DIR" -f "$INFRA_DIR/docker-compose.yml" --env-file "$ENV_FILE")
# The owner of the checkout on a server (setup.sh creates it); the scripts run as this user.
DEPLOY_USER="${DEPLOY_USER:-deploy}"
# The licensed head model the face engine needs (FLAME 2023 Open, CC-BY-4.0).
FLAME_FILE_NAME="flame2023_Open.pkl"

log() { printf '\033[1m[%s]\033[0m %s\n' "$(date -u +%H:%M:%S)" "$*"; }
warn() { printf '\033[33mATENÇÃO:\033[0m %s\n' "$*" >&2; }
die() { printf '\033[31mERRO:\033[0m %s\n' "$*" >&2; exit 1; }

# Re-runs the calling script as the deploy user when started by root on a server, so every file the stack
# writes (backups, infra/.env) keeps one owner. A no-op on machines without that user (CI, development).
run_as_deploy_user() {
  if [[ $EUID -eq 0 ]] && id -u "$DEPLOY_USER" >/dev/null 2>&1 && [[ "$(stat -c %U "$REPO_DIR")" == "$DEPLOY_USER" ]]; then
    exec runuser -u "$DEPLOY_USER" -- "$@"
  fi
}

# Reads one value from infra/.env without sourcing it.
env_get() {
  [[ -f "$ENV_FILE" ]] || return 0
  grep -E "^$1=" "$ENV_FILE" | tail -n1 | cut -d= -f2- || true
}

# Sets KEY=VALUE in infra/.env (replaces the line or appends it), keeping the file private.
env_set() {
  local key="$1" value="$2" tmp
  tmp="$(mktemp "$INFRA_DIR/.env.XXXXXX")"
  if [[ -f "$ENV_FILE" ]] && grep -qE "^$key=" "$ENV_FILE"; then
    awk -v k="$key" -v v="$value" 'BEGIN { FS = OFS = "=" } $1 == k { print k "=" v; next } { print }' "$ENV_FILE" >"$tmp"
  else
    { [[ -f "$ENV_FILE" ]] && cat "$ENV_FILE"; printf '%s=%s\n' "$key" "$value"; } >"$tmp"
  fi
  chmod 600 "$tmp"
  if [[ -f "$ENV_FILE" ]]; then chown --reference="$ENV_FILE" "$tmp" 2>/dev/null || true; fi
  mv "$tmp" "$ENV_FILE"
}

# True when the licensed FLAME file is installed and its digest pinned: the face engine can start.
flame_installed() {
  [[ -n "${FACE_ENGINE_FLAME_MODEL_SHA256:-}" ]] && [[ -f "${FACE_ENGINE_MODELS_DIR:-/srv/models}/flame/$FLAME_FILE_NAME" ]]
}

require_env() {
  [[ -f "$ENV_FILE" ]] || die "infra/.env não existe. Num servidor novo rode infra/scripts/setup.sh (veja docs/deploy.md)."
  if grep -qE '^[A-Za-z_][A-Za-z0-9_]*=.*REPLACE_ME' "$ENV_FILE"; then die "infra/.env ainda tem valores REPLACE_ME"; fi
  set -a
  # shellcheck disable=SC1090
  source "$ENV_FILE"
  set +a
  case "${SERVER_ROLE:-}" in
    test | production) ;;
    *) die "SERVER_ROLE deve ser 'test' ou 'production' em infra/.env (agora: '${SERVER_ROLE:-}')" ;;
  esac
  if [[ "$SERVER_ROLE" == "test" && "${SMTP_URL:-}" != "smtp://mailpit:1025" ]]; then
    die "num servidor de teste todo e-mail vai para o Mailpit: SMTP_URL deve ser smtp://mailpit:1025 (agora: ${SMTP_URL:-vazio})"
  fi
  local profiles=()
  [[ "$SERVER_ROLE" == "test" ]] && profiles+=(test)
  flame_installed && profiles+=(face-engine)
  COMPOSE_PROFILES="$(IFS=,; echo "${profiles[*]:-}")"
  export COMPOSE_PROFILES
}

# The long-running services of this server (what deploy.sh starts and waits for).
running_services() {
  local s=(postgres valkey minio clamav api worker web portal site speech caddy)
  [[ "$SERVER_ROLE" == "test" ]] && s+=(mailpit)
  flame_installed && s+=(face-engine)
  echo "${s[@]}"
}

# The images this server builds, one at a time (so a small server never runs out of memory).
built_services() {
  local s=(migrate worker web portal site speech face-engine)
  [[ "$SERVER_ROLE" == "test" ]] && s+=(tools)
  echo "${s[@]}"
}

# Waits until every listed service is healthy; prints the unhealthy ones' logs and fails after the timeout.
wait_healthy() {
  local timeout="$1"; shift
  local deadline=$((SECONDS + timeout)) pending=()
  while :; do
    pending=()
    for s in "$@"; do
      local id state
      id="$("${COMPOSE[@]}" ps -q "$s" 2>/dev/null | head -n1)"
      state="$( [[ -n "$id" ]] && docker inspect -f '{{if .State.Health}}{{.State.Health.Status}}{{else}}{{.State.Status}}{{end}}' "$id" 2>/dev/null || echo missing)"
      [[ "$state" == "healthy" ]] || pending+=("$s:$state")
    done
    [[ ${#pending[@]} -eq 0 ]] && return 0
    if ((SECONDS >= deadline)); then
      for p in "${pending[@]}"; do
        warn "serviço sem saúde: $p"
        "${COMPOSE[@]}" logs --tail 60 "${p%%:*}" || true
      done
      return 1
    fi
    sleep 5
  done
}

print_addresses() {
  log "endereços:"
  printf '  App da clínica e API:  https://%s\n' "$DOMAIN"
  printf '  Portal do paciente:    https://%s\n' "$PORTAL_DOMAIN"
  printf '  Site (pré-lançamento): https://%s\n' "$SITE_DOMAIN"
  if [[ "$SERVER_ROLE" == "test" && -n "${MAIL_DOMAIN:-}" ]]; then printf '  Caixa de e-mail teste: https://%s\n' "$MAIL_DOMAIN"; fi
  if ! flame_installed; then
    printf '  Motor 3D: não iniciado — falta o arquivo %s (instale com infra/scripts/install-flame.sh <zip>)\n' "$FLAME_FILE_NAME"
  fi
}
