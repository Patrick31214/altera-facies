#!/usr/bin/env bash
# Updates the server in one command: pulls the newest code of the checked-out branch, then deploys it
# (builds, backs up, migrates, restarts and waits for health). Usage: infra/scripts/update.sh
source "$(dirname "$0")/lib.sh"
run_as_deploy_user "$0" "$@"
cd "$REPO_DIR" || exit 1
[[ -z "$(git status --porcelain --untracked-files=no)" ]] || die "há alterações locais em $REPO_DIR; nada foi atualizado (git status)"
log "baixando a versão mais nova"
git pull --ff-only
exec "$INFRA_DIR/scripts/deploy.sh"
