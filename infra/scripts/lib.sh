#!/usr/bin/env bash
# Shared helpers for the ops scripts.
set -Eeuo pipefail
INFRA_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
REPO_DIR="$(cd "$INFRA_DIR/.." && pwd)"
COMPOSE=(docker compose --project-directory "$INFRA_DIR" -f "$INFRA_DIR/docker-compose.yml" --env-file "$INFRA_DIR/.env")
log() { printf '\033[1m[%s]\033[0m %s\n' "$(date -u +%H:%M:%S)" "$*"; }
die() { printf '\033[31mERROR:\033[0m %s\n' "$*" >&2; exit 1; }
require_env() {
  [[ -f "$INFRA_DIR/.env" ]] || die "infra/.env is missing (copy infra/.env.example and fill it in)"
  if grep -q 'REPLACE_ME' "$INFRA_DIR/.env"; then die "infra/.env still contains REPLACE_ME values"; fi
  # shellcheck disable=SC1091
  set -a; source "$INFRA_DIR/.env"; set +a
}
