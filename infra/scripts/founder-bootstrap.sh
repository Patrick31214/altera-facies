#!/usr/bin/env bash
# Creates the Founder once (asks for e-mail, name and password; the password is not echoed).
source "$(dirname "$0")/lib.sh"
require_env
"${COMPOSE[@]}" run --rm -it api node dist/founder-bootstrap.js
