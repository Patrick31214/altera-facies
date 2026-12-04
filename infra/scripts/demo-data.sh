#!/usr/bin/env bash
# Loads the demo data on a TEST server: synthetic clinics, professionals, patients, agenda, plans, stock, finance
# and the business network (the development seed). Refused on any server whose SERVER_ROLE is not "test".
# The demo accounts get fresh random passwords and two-step (TOTP) secrets generated here: they are shown once and
# saved in /root/altera-demo-accounts.txt (root only). The public development credentials of the repository never
# work on a server. Run as root, after the Founder exists. Usage: infra/scripts/demo-data.sh
source "$(dirname "$0")/lib.sh"
require_env
[[ "$SERVER_ROLE" == "test" ]] || die "dados de demonstração só existem em servidores de teste (SERVER_ROLE=test); este é '$SERVER_ROLE'"
[[ $EUID -eq 0 ]] || die "rode como root: as senhas das contas de demonstração ficam num arquivo só do root"
OUT="${DEMO_ACCOUNTS_FILE:-/root/altera-demo-accounts.txt}"
umask 077
log "carregando os dados de demonstração (alguns minutos)"
raw="$(mktemp)"
trap 'rm -f "$raw"' EXIT
rc=0
"${COMPOSE[@]}" run --rm -T tools >"$raw" 2>&1 || rc=$?
grep -v '^AF_DEMO_ACCOUNT ' "$raw" || true
[[ $rc -eq 0 ]] || die "o carregamento falhou (veja acima)"
if grep -q '^AF_DEMO_ACCOUNT ' "$raw"; then
  {
    echo "Contas de demonstração do servidor de teste https://$DOMAIN (dados sintéticos)."
    echo "Criadas em $(date -u '+%Y-%m-%d %H:%M UTC'). Cada conta tem a sua senha e a sua chave de verificação em duas"
    echo "etapas (adicione a chave num aplicativo autenticador, ou use o link otpauth://)."
    echo
    grep '^AF_DEMO_ACCOUNT ' "$raw" | cut -d' ' -f2- | while IFS=$'\t' read -r email role password secret uri; do
      printf '%s (%s)\n  senha: %s\n  chave 2FA: %s\n  %s\n\n' "$email" "$role" "$password" "$secret" "$uri"
    done
  } >"$OUT"
  chmod 600 "$OUT"
  chown root:root "$OUT"
  echo
  cat "$OUT"
  log "as contas acima foram salvas em $OUT (só o root lê). Elas não serão mostradas de novo."
else
  log "nenhuma conta nova (os dados de demonstração já estavam carregados). Contas: $OUT"
fi
