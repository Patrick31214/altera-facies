#!/usr/bin/env bash
# Stops what start.sh started (the API, the worker, the face engine and the doubles).
set -uo pipefail
here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../../.." && pwd)"
STACK_DIR="${STACK_DIR:-$root/apps/ios/build/stack}"
[ -f "$STACK_DIR/pids" ] || exit 0
while read -r pid name; do
  [ -n "${pid:-}" ] || continue
  # The process and its children (pnpm, uv and tsx start subprocesses).
  pkill -TERM -P "$pid" 2>/dev/null
  kill -TERM "$pid" 2>/dev/null && echo "[stack] stopped $name ($pid)"
done < "$STACK_DIR/pids"
sleep 1
while read -r pid _; do
  [ -n "${pid:-}" ] || continue
  pkill -KILL -P "$pid" 2>/dev/null
  kill -KILL "$pid" 2>/dev/null
done < "$STACK_DIR/pids"
: > "$STACK_DIR/pids"
