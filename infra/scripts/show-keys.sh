#!/usr/bin/env bash
# Shows the keys and passwords to copy into a password manager (only when you run it; nothing else prints them).
# Usage: infra/scripts/show-keys.sh      — then copy each line into a secure note and run `clear`.
source "$(dirname "$0")/lib.sh"
[[ -r "$ENV_FILE" ]] || die "infra/.env não pode ser lido por $(id -un) (rode como root ou como $DEPLOY_USER)"
cat <<TXT
Guarde estas linhas no seu gerenciador de senhas (nota "Altera — servidor $(env_get SERVER_ROLE): $(env_get DOMAIN)").
Sem as três primeiras, os dados criptografados e os backups não podem ser lidos.

TXT
for key in ENCRYPTION_KEKS ENCRYPTION_ACTIVE_KEK BLIND_INDEX_KEY SECRET_KEY DB_OWNER_PASSWORD DB_APP_PASSWORD \
  MINIO_ROOT_PASSWORD MINIO_KMS_SECRET_KEY VALKEY_PASSWORD WEB_PUSH_PUBLIC_KEY WEB_PUSH_PRIVATE_KEY \
  SPEECH_HMAC_KEY FACE_ENGINE_HMAC_KEY FACE_ENGINE_RESULT_KEY FACE_ENGINE_FLAME_MODEL_SHA256 METRICS_TOKEN MAILPIT_UI_AUTH; do
  value="$(env_get "$key")"
  [[ -n "$value" ]] && printf '%s=%s\n' "$key" "$value"
done
if [[ -r /root/altera-demo-accounts.txt ]]; then printf '\nContas de demonstração: /root/altera-demo-accounts.txt\n'; fi
printf '\nDepois de copiar, limpe a tela com: clear\n'
