#!/usr/bin/env bash
# Starts the real stack for the iOS contract tests (Linux) and the live UI tests (macOS), from the
# same commit as the app: the API and worker built from the repository, migrations, the
# development seed, the face engine in development mode (synthetic head model), and two local
# doubles for the paid outside services (the Anthropic Messages API and Apple's push service).
# Nothing here is used in production; every key is generated for this run and never leaves it.
#
# Needs (the CI jobs provide them; on a Mac see apps/ios/README.md):
#   DATABASE_ADMIN_URL  PostgreSQL 17 superuser URL to an empty database, e.g. postgres://postgres:postgres@127.0.0.1:5432/altera
#   REDIS_URL           Valkey, e.g. redis://127.0.0.1:6379
#   S3_ENDPOINT S3_BUCKET S3_ACCESS_KEY S3_SECRET_KEY   S3-compatible storage (MinIO); the bucket is created when missing
# Optional:
#   STACK_DIR (default apps/ios/build/stack)  logs, keys, pids and stack.env
#   API_PORT (4000) · FACE_ENGINE (dev | off, default dev) · SKIP_BUILD=1 (reuse dist/)
#   APNS_TOPICS (default from Config/Signing.xcconfig: <BUNDLE_ID_PREFIX>.app)
# Writes $STACK_DIR/stack.env for the tests (LIVE_API_BASE_URL, APNS_DOUBLE_URL, …).
# Stop everything with apps/ios/ContractTests/stack/stop.sh.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
root="$(cd "$here/../../../.." && pwd)"
STACK_DIR="${STACK_DIR:-$root/apps/ios/build/stack}"
API_PORT="${API_PORT:-4000}"
WORKER_HEALTH_PORT="${WORKER_HEALTH_PORT:-4100}"
FACE_ENGINE_PORT="${FACE_ENGINE_PORT:-8080}"
ANTHROPIC_DOUBLE_PORT="${ANTHROPIC_DOUBLE_PORT:-4319}"
APNS_DOUBLE_PORT="${APNS_DOUBLE_PORT:-4320}"
FACE_ENGINE="${FACE_ENGINE:-dev}"

fail() { echo "error: $*" >&2; exit 1; }
for v in DATABASE_ADMIN_URL REDIS_URL S3_ENDPOINT S3_BUCKET S3_ACCESS_KEY S3_SECRET_KEY; do
  [ -n "${!v:-}" ] || fail "$v is required (see the header of $0)"
done
command -v node >/dev/null || fail "node 22 is required"
command -v pnpm >/dev/null || fail "pnpm is required"
command -v openssl >/dev/null || fail "openssl is required"
if [ "$FACE_ENGINE" = dev ]; then command -v uv >/dev/null || fail "uv is required for the face engine (or FACE_ENGINE=off)"; fi

mkdir -p "$STACK_DIR"
[ ! -s "$STACK_DIR/pids" ] || fail "a stack from $STACK_DIR is still running: stop it first (STACK_DIR=$STACK_DIR $here/stop.sh)"
# Every port must be free: a server left from an earlier run would answer instead of this one.
for port in "$API_PORT" "$WORKER_HEALTH_PORT" "$ANTHROPIC_DOUBLE_PORT" "$APNS_DOUBLE_PORT" $([ "$FACE_ENGINE" = dev ] && echo "$FACE_ENGINE_PORT"); do
  if (exec 3<>"/dev/tcp/127.0.0.1/$port") 2>/dev/null; then fail "port $port is already in use (an earlier stack still running?)"; fi
done
: > "$STACK_DIR/pids"
log() { echo "[stack] $*"; }

# ── Keys for this run only ──
rand() { openssl rand -base64 32 | tr -d '\n'; }
KEK="$(rand)"; BLIND="$(rand)"; SECRET="$(rand)"; FE_HMAC="$(openssl rand -hex 32)"; FE_RESULT="$(rand)"
APP_DB_PASSWORD="$(openssl rand -hex 16)"
openssl ecparam -name prime256v1 -genkey -noout 2>/dev/null | openssl pkcs8 -topk8 -nocrypt -out "$STACK_DIR/apns.p8"
openssl ec -in "$STACK_DIR/apns.p8" -pubout -out "$STACK_DIR/apns.pub.pem" 2>/dev/null
APNS_KEY_ID="CTEST12345"
APNS_TEAM_ID="CTESTTEAM1"
if [ -z "${APNS_TOPICS:-}" ]; then
  prefix="$(sed -n 's/^[[:space:]]*BUNDLE_ID_PREFIX[[:space:]]*=[[:space:]]*//p' "$root/apps/ios/Config/Signing.xcconfig" | head -1 | tr -d '[:space:]')"
  APNS_TOPICS="${prefix:-com.example.altera}.app"
fi

# The application role's URL: the admin URL with the af_api user created by the migrations.
APP_DB_URL="$(node -e '
  const u = new URL(process.argv[1]); u.username = "af_api"; u.password = process.argv[2]; console.log(u.toString());
' "$DATABASE_ADMIN_URL" "$APP_DB_PASSWORD")"

# ── Build the API and the worker from this commit ──
cd "$root"
if [ "${SKIP_BUILD:-0}" != 1 ]; then
  log "building the API and the worker"
  pnpm --filter @af/api build > "$STACK_DIR/build-api.log" 2>&1 || { cat "$STACK_DIR/build-api.log"; fail "API build failed"; }
  pnpm --filter @af/worker build > "$STACK_DIR/build-worker.log" 2>&1 || { cat "$STACK_DIR/build-worker.log"; fail "worker build failed"; }
fi

# ── Database: migrations, then the development seed ──
log "migrations"
MIGRATIONS_DIR="$root/packages/db/migrations" DATABASE_ADMIN_URL="$DATABASE_ADMIN_URL" DATABASE_APP_USER=af_api DATABASE_APP_PASSWORD="$APP_DB_PASSWORD" \
  node apps/api/dist/migrate.js > "$STACK_DIR/migrate.log" 2>&1 || { cat "$STACK_DIR/migrate.log"; fail "migrations failed"; }
tail -1 "$STACK_DIR/migrate.log"

# In production the web origin also serves /v1 (one origin), so signed file links are built on
# PUBLIC_APP_URL. The stack runs no web server: the API is the app's origin here.
common_env() {
  cat <<EOF
NODE_ENV=development
DATABASE_URL=$APP_DB_URL
DATABASE_ADMIN_URL=$DATABASE_ADMIN_URL
REDIS_URL=$REDIS_URL
PUBLIC_APP_URL=http://localhost:$API_PORT
PORTAL_URL=http://localhost:3002
ENCRYPTION_KEKS=ctest-kek:$KEK
ENCRYPTION_ACTIVE_KEK=ctest-kek
BLIND_INDEX_KEY=$BLIND
SECRET_KEY=$SECRET
LOG_LEVEL=${STACK_LOG_LEVEL:-info}
S3_ENDPOINT=$S3_ENDPOINT
S3_REGION=${S3_REGION:-us-east-1}
S3_BUCKET=$S3_BUCKET
S3_ACCESS_KEY=$S3_ACCESS_KEY
S3_SECRET_KEY=$S3_SECRET_KEY
S3_SSE=none
CLAMAV_URL=development
ANTHROPIC_API_KEY=ctest-dummy-key
ANTHROPIC_BASE_URL=http://127.0.0.1:$ANTHROPIC_DOUBLE_PORT
APNS_KEY_P8_BASE64=$(base64 < "$STACK_DIR/apns.p8" | tr -d '\n')
APNS_KEY_ID=$APNS_KEY_ID
APNS_TEAM_ID=$APNS_TEAM_ID
APNS_TOPICS=$APNS_TOPICS
APNS_ENDPOINT=http://127.0.0.1:$APNS_DOUBLE_PORT
EOF
  if [ "$FACE_ENGINE" = dev ]; then
    echo "FACE_ENGINE_URL=http://127.0.0.1:$FACE_ENGINE_PORT"
    echo "FACE_ENGINE_HMAC_KEY=$FE_HMAC"
  fi
}
common_env > "$STACK_DIR/common.env"
chmod 600 "$STACK_DIR/common.env" "$STACK_DIR/apns.p8"

# Runs a command with the stack's environment (and extra NAME=value pairs), detached, logged.
start() {
  local name="$1"; shift
  local dir="$1"; shift
  (
    set -a
    # shellcheck disable=SC1091
    . "$STACK_DIR/common.env"
    set +a
    cd "$dir"
    exec env "$@" > "$STACK_DIR/$name.log" 2>&1
  ) &
  echo "$! $name" >> "$STACK_DIR/pids"
  log "$name started (pid $!, log $STACK_DIR/$name.log)"
}

wait_http() {
  local name="$1" url="$2" seconds="${3:-90}"
  for _ in $(seq 1 "$seconds"); do
    if curl -fsS -o /dev/null "$url" 2>/dev/null; then log "$name ready"; return 0; fi
    sleep 1
  done
  echo "── $name log ──"; tail -80 "$STACK_DIR/$name.log" 2>/dev/null || true
  fail "$name did not become ready at $url"
}

log "development seed"
(
  set -a; . "$STACK_DIR/common.env"; set +a
  pnpm --filter @af/api seed > "$STACK_DIR/seed.log" 2>&1
) || { tail -60 "$STACK_DIR/seed.log"; fail "seed failed"; }

log "object storage bucket $S3_BUCKET"
(
  cd apps/api
  node --input-type=module -e '
    import { S3Client, HeadBucketCommand, CreateBucketCommand } from "@aws-sdk/client-s3";
    const c = new S3Client({ endpoint: process.env.S3_ENDPOINT, region: process.env.S3_REGION ?? "us-east-1", forcePathStyle: true,
      credentials: { accessKeyId: process.env.S3_ACCESS_KEY, secretAccessKey: process.env.S3_SECRET_KEY } });
    try { await c.send(new HeadBucketCommand({ Bucket: process.env.S3_BUCKET })); }
    catch { await c.send(new CreateBucketCommand({ Bucket: process.env.S3_BUCKET })); }
  '
)

# ── Doubles for the paid outside services ──
start anthropic-double "$root" node apps/ios/ContractTests/doubles/anthropic-double.mjs "$ANTHROPIC_DOUBLE_PORT"
start apns-double "$root/packages/testing" APNS_DOUBLE_PORT="$APNS_DOUBLE_PORT" APNS_DOUBLE_PUBLIC_KEY_FILE="$STACK_DIR/apns.pub.pem" \
  APNS_KEY_ID="$APNS_KEY_ID" APNS_TEAM_ID="$APNS_TEAM_ID" APNS_TOPICS="$APNS_TOPICS" \
  APNS_DOUBLE_UNREGISTERED="${APNS_DOUBLE_UNREGISTERED:-dead000000000000000000000000000000000000000000000000000000000000}" \
  pnpm exec tsx src/apns-double-cli.ts
wait_http anthropic-double "http://127.0.0.1:$ANTHROPIC_DOUBLE_PORT/__health" 30

# ── Face engine (development mode, synthetic head model: never allowed in production) ──
if [ "$FACE_ENGINE" = dev ]; then
  mkdir -p "$STACK_DIR/face-engine/data" "$STACK_DIR/face-engine/tmp" "$STACK_DIR/face-engine/cache"
  (cd services/face-engine && uv sync --frozen > "$STACK_DIR/face-engine-sync.log" 2>&1) || { tail -40 "$STACK_DIR/face-engine-sync.log"; fail "face engine dependencies"; }
  # The scan fixture: a TrueDepth package of the synthetic head, rendered by the engine itself (never patient data).
  (cd services/face-engine && FACE_ENGINE_ENV=development FACE_ENGINE_MODEL_BACKEND=synthetic uv run --frozen face-engine synth "$STACK_DIR/fixtures" > "$STACK_DIR/fixtures.log" 2>&1) \
    || { tail -40 "$STACK_DIR/fixtures.log"; fail "could not render the scan fixture"; }
  rm -rf "$STACK_DIR/fixtures/scan" && python3 -m zipfile -e "$STACK_DIR/fixtures/scan.afscan" "$STACK_DIR/fixtures/scan"
  start face-engine "$root/services/face-engine" \
    FACE_ENGINE_ENV=development FACE_ENGINE_MODEL_BACKEND=synthetic \
    FACE_ENGINE_HMAC_KEY="$FE_HMAC" FACE_ENGINE_RESULT_KEY="$FE_RESULT" \
    FACE_ENGINE_DATA_DIR="$STACK_DIR/face-engine/data" FACE_ENGINE_TEMP_DIR="$STACK_DIR/face-engine/tmp" \
    FACE_ENGINE_CACHE_DIR="$STACK_DIR/face-engine/cache" \
    FACE_ENGINE_WORKERS="${FACE_ENGINE_WORKERS:-1}" FACE_ENGINE_THREADS_PER_WORKER="${FACE_ENGINE_THREADS_PER_WORKER:-2}" \
    uv run --frozen face-engine serve --port "$FACE_ENGINE_PORT"
fi

# ── The API and the worker (the bundles just built) ──
# The test devices sign in many times a minute from one address: the global and per-route limits
# are raised as in the end-to-end CI (production refuses a multiplier other than 1).
start api "$root/apps/api" API_PORT="$API_PORT" API_HOST=127.0.0.1 WEBAUTHN_RP_ID=localhost \
  WEBAUTHN_ORIGINS=http://localhost:3000 COOKIE_SECURE=false RATE_LIMIT_PER_MINUTE=6000 RATE_LIMIT_ROUTE_MULTIPLIER=50 node dist/main.js
start worker "$root/apps/worker" WORKER_HEALTH_PORT="$WORKER_HEALTH_PORT" MAIL_TRANSPORT=log MAIL_FROM=no-reply@localhost node dist/main.js

wait_http api "http://127.0.0.1:$API_PORT/health" 90
wait_http worker "http://127.0.0.1:$WORKER_HEALTH_PORT/health" 90
if [ "$FACE_ENGINE" = dev ]; then wait_http face-engine "http://127.0.0.1:$FACE_ENGINE_PORT/readyz" 300; fi
curl -fsS "http://127.0.0.1:$APNS_DOUBLE_PORT/deliveries" -o /dev/null --http2-prior-knowledge 2>/dev/null \
  || node -e 'const h=require("node:http2");const c=h.connect(process.argv[1]);const r=c.request({":path":"/deliveries"});r.on("response",()=>{c.close();process.exit(0)});r.on("error",()=>process.exit(1));r.end();' "http://127.0.0.1:$APNS_DOUBLE_PORT" \
  || fail "the APNs double is not answering"
log "apns-double ready"

cat > "$STACK_DIR/stack.env" <<EOF
LIVE_API_BASE_URL=http://localhost:$API_PORT
APNS_DOUBLE_URL=http://127.0.0.1:$APNS_DOUBLE_PORT
APNS_TOPICS=$APNS_TOPICS
ANTHROPIC_DOUBLE_URL=http://127.0.0.1:$ANTHROPIC_DOUBLE_PORT
FACE_ENGINE=$FACE_ENGINE
DATABASE_ADMIN_URL=$DATABASE_ADMIN_URL
EOF
if [ "$FACE_ENGINE" = dev ]; then
  echo "SCAN_FIXTURE=$STACK_DIR/fixtures/scan.afscan" >> "$STACK_DIR/stack.env"
  echo "SCAN_FIXTURE_DIR=$STACK_DIR/fixtures/scan" >> "$STACK_DIR/stack.env"
fi
log "ready: $(tr '\n' ' ' < "$STACK_DIR/stack.env")"
