#!/usr/bin/env bash
# Creates the Founder once (asks for e-mail, name and password; the password is not echoed). Running it again is
# refused: the Founder is unique and permanent. Two-step verification is set up at the first sign-in.
source "$(dirname "$0")/lib.sh"
run_as_deploy_user "$0" "$@"
require_env
tty=(-T)
[[ -t 0 && -t 1 ]] && tty=()
"${COMPOSE[@]}" run --rm --no-deps "${tty[@]}" -e FOUNDER_EMAIL -e FOUNDER_NAME -e FOUNDER_PASSWORD api node dist/founder-bootstrap.js
log "entre em https://$DOMAIN/entrar com o e-mail e a senha e configure a verificação em duas etapas"
