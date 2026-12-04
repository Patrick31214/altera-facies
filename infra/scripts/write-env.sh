#!/usr/bin/env bash
# Writes infra/.env for a server (setup.sh calls it) or for the CI stack, which boots exactly like a server.
# Every secret is generated here with openssl and never printed; a rerun keeps the existing secrets and only fills
# what is missing. Memory settings are sized from this machine's RAM and CPUs on every run.
#
# Usage: write-env.sh --role test|production --app-host A --portal-host P --site-host S [--mail-host M]
#                     --email E [--rp-id D] [--mail-from F] [--owner USER] [--mailbox-once FILE] [--tls internal]
#   --mailbox-once FILE: when the test mailbox's login is generated now, it is written to FILE (to be shown once).
#   --tls internal: certificates from Caddy's own CA (CI); default: ACME with the e-mail.
source "$(dirname "$0")/lib.sh"
ROLE="" APP_HOST="" PORTAL_HOST="" SITE_HOST="" MAIL_HOST="" EMAIL="" RP_ID="" MAIL_FROM="" OWNER="" ONCE="" TLS=""
while [[ $# -gt 0 ]]; do
  case "$1" in
    --role) ROLE="$2" ;; --app-host) APP_HOST="$2" ;; --portal-host) PORTAL_HOST="$2" ;; --site-host) SITE_HOST="$2" ;;
    --mail-host) MAIL_HOST="$2" ;; --email) EMAIL="$2" ;; --rp-id) RP_ID="$2" ;; --mail-from) MAIL_FROM="$2" ;;
    --owner) OWNER="$2" ;; --mailbox-once) ONCE="$2" ;; --tls) TLS="$2" ;;
    *) die "write-env.sh: opção desconhecida $1" ;;
  esac
  shift 2
done
[[ "$ROLE" == "test" || "$ROLE" == "production" ]] || die "write-env.sh: --role test|production"
[[ -n "$APP_HOST" && -n "$PORTAL_HOST" && -n "$SITE_HOST" && -n "$EMAIL" ]] || die "write-env.sh: faltam host names ou e-mail"
[[ "$ROLE" != "test" || -n "$MAIL_HOST" ]] || die "write-env.sh: um servidor de teste precisa de --mail-host"

umask 077
[[ -f "$ENV_FILE" ]] || cp "$INFRA_DIR/.env.example" "$ENV_FILE"
chmod 600 "$ENV_FILE"
[[ -n "$OWNER" ]] && chown "$OWNER:$OWNER" "$ENV_FILE"

hex() { openssl rand -hex "$1"; }
b64() { openssl rand -base64 "$1" | tr -d '\n'; }
# Sets a secret only when it is missing or still a placeholder: rerunning never rotates keys.
secret() {
  local key="$1" current
  current="$(env_get "$key")"
  if [[ -z "$current" || "$current" == *REPLACE_ME* ]]; then env_set "$key" "$2"; return 0; fi
  return 1
}
# A VAPID (Web Push) key pair: P-256, both halves base64url without padding.
vapid() {
  local pem pub priv
  pem="$(mktemp)"
  openssl ecparam -name prime256v1 -genkey -noout -out "$pem" 2>/dev/null
  priv="$(openssl ec -in "$pem" -outform DER 2>/dev/null | tail -c +8 | head -c 32 | base64 -w0 | tr '+/' '-_' | tr -d '=')"
  pub="$(openssl ec -in "$pem" -pubout -outform DER 2>/dev/null | tail -c 65 | base64 -w0 | tr '+/' '-_' | tr -d '=')"
  rm -f "$pem"
  echo "$pub $priv"
}

env_set SERVER_ROLE "$ROLE"
env_set DOMAIN "$APP_HOST"
env_set PORTAL_DOMAIN "$PORTAL_HOST"
env_set SITE_DOMAIN "$SITE_HOST"
env_set MAIL_DOMAIN "$MAIL_HOST"
env_set WEBAUTHN_RP_ID "${RP_ID:-$APP_HOST}"
env_set ACME_EMAIL "$EMAIL"
env_set WEB_PUSH_SUBJECT "mailto:$EMAIL"
env_set MAIL_FROM "${MAIL_FROM:-no-reply@$APP_HOST}"
env_set BACKUP_KEEP_DAYS 7
if [[ -n "$TLS" ]]; then env_set CADDY_TLS "$TLS"; fi
# A test server's e-mail never leaves it: everything goes to the Mailpit mailbox.
[[ "$ROLE" == "test" ]] && env_set SMTP_URL "smtp://mailpit:1025"

# Passwords that go into connection URLs are hexadecimal; keys are base64 of 32 random bytes.
secret DB_OWNER_PASSWORD "$(hex 32)" || true
secret DB_APP_PASSWORD "$(hex 32)" || true
secret VALKEY_PASSWORD "$(hex 32)" || true
secret MINIO_ROOT_PASSWORD "$(hex 32)" || true
secret MINIO_KMS_SECRET_KEY "altera-sse:$(b64 32)" || true
kek_id="kek-$(date -u +%Y-%m)"
if secret ENCRYPTION_KEKS "$kek_id:$(b64 32)"; then env_set ENCRYPTION_ACTIVE_KEK "$kek_id"; fi
secret BLIND_INDEX_KEY "$(b64 32)" || true
secret SECRET_KEY "$(b64 32)" || true
secret METRICS_TOKEN "$(hex 32)" || true
secret SPEECH_HMAC_KEY "$(hex 32)" || true
secret FACE_ENGINE_HMAC_KEY "$(hex 32)" || true
secret FACE_ENGINE_RESULT_KEY "$(b64 32)" || true
if [[ -z "$(env_get WEB_PUSH_PUBLIC_KEY)" || "$(env_get WEB_PUSH_PUBLIC_KEY)" == *REPLACE_ME* ]]; then
  read -r pub priv <<<"$(vapid)"
  env_set WEB_PUSH_PUBLIC_KEY "$pub"
  env_set WEB_PUSH_PRIVATE_KEY "$priv"
fi
if [[ "$ROLE" == "test" ]]; then
  # The mailbox's web login: generated once, shown once by setup.sh (show-keys.sh shows it again on request).
  if secret MAILPIT_UI_AUTH "teste:$(openssl rand -base64 30 | tr -dc 'A-Za-z0-9' | head -c 20)"; then
    [[ -n "$ONCE" ]] && env_get MAILPIT_UI_AUTH >"$ONCE"
  fi
  # A self-signed test seal for signed documents (synthetic data only), made here and never shipped.
  if [[ -z "$(env_get DOCUMENT_SEAL_P12_BASE64)" ]]; then
    seal_pw="$(hex 24)"
    env_set DOCUMENT_SEAL_P12_BASE64 "$("$INFRA_DIR/scripts/make-test-seal.sh" "$seal_pw")"
    env_set DOCUMENT_SEAL_P12_PASSWORD "$seal_pw"
  fi
else
  env_set MAILPIT_UI_AUTH ""
fi

# Memory and CPUs: sized from this machine on every run (a resized server is used fully). 16 GB / 8 vCPU is the
# expected test server; everything also fits in 8 GB.
ram_mb=$(($(awk '/MemTotal/ {print $2}' /proc/meminfo) / 1024))
cpus=$(nproc)
big=$((ram_mb >= 12000 ? 1 : 0))
maint=$((ram_mb / 32 > 1024 ? 1024 : ram_mb / 32))
env_set PG_SHARED_BUFFERS "$((ram_mb / 8))MB"
env_set PG_EFFECTIVE_CACHE "$((ram_mb * 3 / 8))MB"
env_set PG_MAINTENANCE_WORK_MEM "${maint}MB"
env_set PG_WORK_MEM "$((big ? 32 : 16))MB"
env_set PG_MAX_CONNECTIONS 200
env_set PG_SHM_SIZE "$((big ? 1024 : 512))mb"
env_set VALKEY_MAXMEMORY "$((big ? 1024 : 512))mb"
env_set API_HEAP_MB "$((big ? 1536 : 768))"
env_set WORKER_HEAP_MB "$((big ? 1536 : 768))"
env_set CLAMAV_CONCURRENT_RELOAD "$( ((big)) && echo yes || echo no)"
env_set FACE_ENGINE_WORKERS "$((big ? 2 : 1))"
env_set FACE_ENGINE_THREADS_PER_WORKER "$((cpus >= 8 ? 2 : 1))"
env_set SPEECH_MAX_CONCURRENCY 1
env_set SPEECH_CPU_THREADS "$((cpus >= 8 ? 4 : 2))"

[[ -n "$OWNER" ]] && chown "$OWNER:$OWNER" "$ENV_FILE"
chmod 600 "$ENV_FILE"
if grep -qE '^[A-Za-z_][A-Za-z0-9_]*=.*REPLACE_ME' "$ENV_FILE"; then die "infra/.env ainda tem REPLACE_ME: $(grep -E '^[A-Za-z_][A-Za-z0-9_]*=.*REPLACE_ME' "$ENV_FILE" | cut -d= -f1 | tr '\n' ' ')"; fi
log "infra/.env pronto ($ROLE; ${ram_mb} MB, ${cpus} vCPU → PostgreSQL shared_buffers $(env_get PG_SHARED_BUFFERS), motor 3D $(env_get FACE_ENGINE_WORKERS) processo(s))"
