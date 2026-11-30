#!/usr/bin/env bash
# Applies pending SQL migrations (idempotent; verified by checksum; safe under concurrency).
source "$(dirname "$0")/lib.sh"
require_env
"${COMPOSE[@]}" up -d postgres
"${COMPOSE[@]}" run --rm migrate
