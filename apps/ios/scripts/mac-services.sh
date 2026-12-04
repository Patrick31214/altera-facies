#!/usr/bin/env bash
# The stack's services on a Mac, from Homebrew, for the live UI tests (CI job "UI tests on the real
# API") and for running them locally: PostgreSQL 17, Valkey and MinIO, each in its own data folder.
#   scripts/mac-services.sh start <dir>   installs what is missing, starts all three, creates the
#                                          database "altera" (postgres://postgres@127.0.0.1:5432/altera)
#   scripts/mac-services.sh stop <dir>
# Ports: PostgreSQL 5432, Valkey 6379, MinIO 9000 (user and password minioadmin, local only).
set -euo pipefail
action="${1:?start|stop}"
dir="${2:?data folder}"
fail() { echo "error: $*" >&2; exit 1; }

brew_prefix() { brew --prefix "$1" 2>/dev/null; }
ensure() { # formula [fallback formula]
  if ! brew list --versions "$1" >/dev/null 2>&1; then
    HOMEBREW_NO_AUTO_UPDATE=1 brew install "$1" || { [ -n "${2:-}" ] && HOMEBREW_NO_AUTO_UPDATE=1 brew install "$2"; } || fail "could not install $1"
  fi
}
wait_port() { # name port
  for _ in $(seq 1 60); do
    if (exec 3<>"/dev/tcp/127.0.0.1/$2") 2>/dev/null; then echo "[services] $1 ready on $2"; return 0; fi
    sleep 1
  done
  fail "$1 did not start on port $2 (see $dir/$1.log)"
}

case "$action" in
  start)
    ensure postgresql@17
    ensure valkey
    ensure minio minio/stable/minio
    mkdir -p "$dir"
    pg="$(brew_prefix postgresql@17)/bin"
    if [ ! -f "$dir/postgres/PG_VERSION" ]; then
      "$pg/initdb" -D "$dir/postgres" -U postgres --auth=trust --encoding=UTF8 --locale=C > "$dir/initdb.log"
    fi
    "$pg/pg_ctl" -D "$dir/postgres" -l "$dir/postgres.log" -o "-p 5432 -k $dir -c listen_addresses=127.0.0.1" -w start
    "$pg/psql" -h 127.0.0.1 -U postgres -d postgres -qtAc "select 1 from pg_database where datname = 'altera'" | grep -q 1 \
      || "$pg/createdb" -h 127.0.0.1 -U postgres altera
    # psql for the contract helpers and start.sh
    echo "$pg" >> "${GITHUB_PATH:-/dev/null}"
    valkey-server --port 6379 --bind 127.0.0.1 --daemonize yes --dir "$dir" --logfile "$dir/valkey.log" --pidfile "$dir/valkey.pid"
    wait_port valkey 6379
    mkdir -p "$dir/minio"
    MINIO_ROOT_USER=minioadmin MINIO_ROOT_PASSWORD=minioadmin nohup minio server "$dir/minio" --address 127.0.0.1:9000 \
      --console-address 127.0.0.1:9001 > "$dir/minio.log" 2>&1 &
    echo $! > "$dir/minio.pid"
    wait_port minio 9000
    ;;
  stop)
    pg="$(brew_prefix postgresql@17)/bin"
    [ -d "$dir/postgres" ] && "$pg/pg_ctl" -D "$dir/postgres" -m fast stop || true
    [ -f "$dir/valkey.pid" ] && kill "$(cat "$dir/valkey.pid")" 2>/dev/null || true
    [ -f "$dir/minio.pid" ] && kill "$(cat "$dir/minio.pid")" 2>/dev/null || true
    ;;
  *) fail "usage: $0 start|stop <dir>" ;;
esac
