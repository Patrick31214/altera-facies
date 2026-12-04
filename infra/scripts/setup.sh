#!/usr/bin/env bash
# One command for a fresh Ubuntu 24.04 server (run as root). Safe to run again: every step checks before it changes.
#
#   setup.sh <base> <e-mail>
#       <base> is a DuckDNS name such as alterateste.duckdns.org; the host names are app.<base>, paciente.<base>,
#       site.<base> and mail.<base>.
#   setup.sh --app-host A --portal-host P --site-host S --mail-host M --email E
#       four explicit host names instead of a base.
#   Options: --role test|production (default: test; production servers are set up by Build 6B)
#            --rp-id D: the passkey domain shared by the app and the portal (default: <base>, else the app host)
#            --skip-dns-check (CI only), --no-deploy (configure the server, do not deploy)
#
# What it does: security updates and unattended upgrades; the firewall (22, 80, 443 TCP and 443 UDP) and fail2ban
# for SSH; SSH by key only (root keeps logging in with its key); a swap file; Docker Engine and the Compose plugin
# from Docker's repository with log rotation; the non-root "deploy" user that owns the system in /srv/altera;
# infra/.env with every secret generated here (never printed), sized from this server's RAM; the daily backup;
# then it checks that the host names point here and runs the first deploy.
set -Eeuo pipefail
SELF="$(readlink -f "$0")"
SCRIPTS_DIR="$(dirname "$SELF")"
SRC_REPO="$(cd "$SCRIPTS_DIR/../.." && pwd)"
TARGET_REPO="${ALTERA_HOME:-/srv/altera}"
DEPLOY_USER="${DEPLOY_USER:-deploy}"
MODELS_DIR="/srv/models"

say() { printf '\n\033[1;36m==> %s\033[0m\n' "$*"; }
ok() { printf '    \033[32m✓\033[0m %s\n' "$*"; }
die() { printf '\n\033[31mERRO:\033[0m %s\n' "$*" >&2; exit 1; }

usage() { sed -n '2,14p' "$SELF" | sed 's/^# \{0,1\}//'; exit 2; }

# ── Arguments ─────────────────────────────────────────────────────────────────────────────────────────────────
ARGS=("$@")
RP_ID_ARG="" BASE="" EMAIL="" APP_HOST="" PORTAL_HOST="" SITE_HOST="" MAIL_HOST="" ROLE="" SKIP_DNS=0 DEPLOY=1
positional=()
while [[ $# -gt 0 ]]; do
  case "$1" in
    --base) BASE="${2:-}"; shift 2 ;;
    --email) EMAIL="${2:-}"; shift 2 ;;
    --app-host) APP_HOST="${2:-}"; shift 2 ;;
    --portal-host) PORTAL_HOST="${2:-}"; shift 2 ;;
    --site-host) SITE_HOST="${2:-}"; shift 2 ;;
    --mail-host) MAIL_HOST="${2:-}"; shift 2 ;;
    --role) ROLE="${2:-}"; shift 2 ;;
    --rp-id) RP_ID_ARG="${2:-}"; shift 2 ;;
    --skip-dns-check) SKIP_DNS=1; shift ;;
    --no-deploy) DEPLOY=0; shift ;;
    -h | --help) usage ;;
    -*) die "opção desconhecida: $1" ;;
    *) positional+=("$1"); shift ;;
  esac
done
if [[ ${#positional[@]} -ge 1 && -z "$BASE" ]]; then BASE="${positional[0]}"; fi
if [[ ${#positional[@]} -ge 2 && -z "$EMAIL" ]]; then EMAIL="${positional[1]}"; fi
BASE="${BASE,,}"; BASE="${BASE#https://}"; BASE="${BASE%/}"
if [[ -n "$BASE" ]]; then
  APP_HOST="${APP_HOST:-app.$BASE}"; PORTAL_HOST="${PORTAL_HOST:-paciente.$BASE}"
  SITE_HOST="${SITE_HOST:-site.$BASE}"; MAIL_HOST="${MAIL_HOST:-mail.$BASE}"
fi

[[ $EUID -eq 0 ]] || die "rode como root (ssh root@servidor)"

# ── The system lives in /srv/altera, owned by the deploy user ─────────────────────────────────────────────────
if [[ "$SRC_REPO" != "$TARGET_REPO" ]]; then
  say "Copiando o repositório para $TARGET_REPO"
  if [[ ! -d "$TARGET_REPO/.git" ]]; then
    command -v git >/dev/null || { apt-get update -q && DEBIAN_FRONTEND=noninteractive apt-get install -y -q git; }
    git clone --quiet --no-hardlinks "$SRC_REPO" "$TARGET_REPO"
    origin="$(git -C "$SRC_REPO" remote get-url origin 2>/dev/null || true)"
    [[ -n "$origin" ]] && git -C "$TARGET_REPO" remote set-url origin "$origin"
    ok "clonado; daqui em diante use $TARGET_REPO"
  else
    ok "$TARGET_REPO já existe"
  fi
  exec "$TARGET_REPO/infra/scripts/setup.sh" "${ARGS[@]}"
fi
INFRA_DIR="$TARGET_REPO/infra"
ENV_FILE="$INFRA_DIR/.env"
# shellcheck source=lib.sh
source "$SCRIPTS_DIR/lib.sh"

# Host names and e-mail: the arguments, or what a previous run wrote.
APP_HOST="${APP_HOST:-$(env_get DOMAIN)}"; PORTAL_HOST="${PORTAL_HOST:-$(env_get PORTAL_DOMAIN)}"
SITE_HOST="${SITE_HOST:-$(env_get SITE_DOMAIN)}"; MAIL_HOST="${MAIL_HOST:-$(env_get MAIL_DOMAIN)}"
EMAIL="${EMAIL:-$(env_get ACME_EMAIL)}"
ROLE="${ROLE:-$(env_get SERVER_ROLE)}"; ROLE="${ROLE:-test}"
[[ "$ROLE" == "test" || "$ROLE" == "production" ]] || die "--role deve ser test ou production"
for h in "$APP_HOST" "$PORTAL_HOST" "$SITE_HOST"; do
  [[ "$h" =~ ^[a-z0-9]([a-z0-9-]*[a-z0-9])?(\.[a-z0-9]([a-z0-9-]*[a-z0-9])?)+$ ]] || usage
done
if [[ "$ROLE" == "test" ]]; then [[ "$MAIL_HOST" =~ ^[a-z0-9.-]+\.[a-z]{2,}$ ]] || usage; fi
[[ "$EMAIL" =~ ^[^@[:space:]]+@[^@[:space:]]+\.[^@[:space:]]+$ ]] || usage
# Passkeys work on both the app and the portal when they share a registrable domain (the base name; DuckDNS
# names are on the Public Suffix List, so the base itself is registrable).
RP_ID="${RP_ID_ARG:-${BASE:-$(env_get WEBAUTHN_RP_ID)}}"; RP_ID="${RP_ID:-$APP_HOST}"

. /etc/os-release
[[ "${ID:-}" == "ubuntu" && "${VERSION_ID:-}" == "24.04" ]] || warn "feito para Ubuntu 24.04 LTS (este é ${PRETTY_NAME:-desconhecido})"
[[ "$(uname -m)" == "x86_64" ]] || warn "feito para x86-64 (este é $(uname -m))"

export DEBIAN_FRONTEND=noninteractive
APT=(apt-get -y -q -o Dpkg::Options::=--force-confdef -o Dpkg::Options::=--force-confold)

# ── 1. Security updates and unattended upgrades ───────────────────────────────────────────────────────────────
say "Atualizações de segurança"
apt-get update -q
"${APT[@]}" upgrade
"${APT[@]}" install ca-certificates curl git gnupg ufw fail2ban python3-systemd unattended-upgrades \
  openssl bind9-dnsutils cron logrotate
cat >/etc/apt/apt.conf.d/20auto-upgrades <<'EOF'
APT::Periodic::Update-Package-Lists "1";
APT::Periodic::Unattended-Upgrade "1";
APT::Periodic::AutocleanInterval "7";
EOF
cat >/etc/apt/apt.conf.d/52altera-unattended-upgrades <<'EOF'
// Altera: security updates every day; reboot at 04:30 when a kernel update needs it (the stack restarts itself).
Unattended-Upgrade::Remove-Unused-Kernel-Packages "true";
Unattended-Upgrade::Remove-Unused-Dependencies "true";
Unattended-Upgrade::Automatic-Reboot "true";
Unattended-Upgrade::Automatic-Reboot-Time "04:30";
EOF
systemctl enable --now unattended-upgrades >/dev/null 2>&1
ok "atualizado; atualizações automáticas de segurança ligadas"

# ── 2. Firewall and fail2ban ──────────────────────────────────────────────────────────────────────────────────
say "Firewall e fail2ban"
ufw default deny incoming >/dev/null
ufw default allow outgoing >/dev/null
ufw allow 22/tcp >/dev/null
ufw allow 80/tcp >/dev/null
ufw allow 443/tcp >/dev/null
ufw allow 443/udp >/dev/null
ufw --force enable >/dev/null
ok "firewall: 22, 80 e 443 TCP, 443 UDP"
cat >/etc/fail2ban/jail.d/altera-sshd.local <<'EOF'
[sshd]
enabled = true
backend = systemd
maxretry = 5
findtime = 10m
bantime = 1h
EOF
systemctl enable fail2ban >/dev/null 2>&1
systemctl restart fail2ban
ok "fail2ban protege o SSH"

# ── 3. SSH by key only (root keeps its key login) ─────────────────────────────────────────────────────────────
say "SSH só com chave"
if grep -qsE '^(ssh-(ed25519|rsa|dss)|ecdsa-sha2-|sk-)' /root/.ssh/authorized_keys; then
  cat >/etc/ssh/sshd_config.d/00-altera.conf <<'EOF'
# Altera: key-based logins only; root logs in with its key (never with a password).
PubkeyAuthentication yes
PasswordAuthentication no
KbdInteractiveAuthentication no
PermitRootLogin prohibit-password
EOF
  sshd -t || die "a configuração do SSH ficou inválida; nada foi recarregado"
  systemctl reload ssh 2>/dev/null || systemctl reload sshd
  ok "senhas desligadas; root entra com a chave dele"
else
  warn "root não tem chave em /root/.ssh/authorized_keys: o login por senha NÃO foi desligado (para você não ficar trancado fora)"
fi

# ── 4. Swap ──────────────────────────────────────────────────────────────────────────────────────────────────
say "Swap"
if [[ -z "$(swapon --noheadings --show=NAME)" ]]; then
  fallocate -l 4G /swapfile && chmod 600 /swapfile && mkswap /swapfile >/dev/null && swapon /swapfile
  grep -q '^/swapfile ' /etc/fstab || echo '/swapfile none swap sw 0 0' >>/etc/fstab
  ok "4 GB de swap em /swapfile"
else
  ok "já existe: $(swapon --noheadings --show=NAME,SIZE | tr '\n' ' ')"
fi
cat >/etc/sysctl.d/99-altera.conf <<'EOF'
vm.swappiness = 10
# Valkey (background saves) needs overcommit.
vm.overcommit_memory = 1
EOF
sysctl -q --system

# ── 5. Docker Engine and Compose from Docker's repository, with log rotation ──────────────────────────────────
say "Docker"
if ! docker compose version >/dev/null 2>&1; then
  install -m 0755 -d /etc/apt/keyrings
  curl -fsSL https://download.docker.com/linux/ubuntu/gpg -o /etc/apt/keyrings/docker.asc
  chmod a+r /etc/apt/keyrings/docker.asc
  echo "deb [arch=$(dpkg --print-architecture) signed-by=/etc/apt/keyrings/docker.asc] https://download.docker.com/linux/ubuntu ${VERSION_CODENAME} stable" >/etc/apt/sources.list.d/docker.list
  apt-get update -q
  "${APT[@]}" install docker-ce docker-ce-cli containerd.io docker-buildx-plugin docker-compose-plugin
fi
mkdir -p /etc/docker
python3 - <<'EOF'
import json, pathlib
p = pathlib.Path('/etc/docker/daemon.json')
cfg = json.loads(p.read_text()) if p.exists() and p.read_text().strip() else {}
want = {'log-driver': 'local', 'log-opts': {'max-size': '20m', 'max-file': '5'}, 'live-restore': True}
if any(cfg.get(k) != v for k, v in want.items()):
    cfg.update(want)
    p.write_text(json.dumps(cfg, indent=2) + '\n')
    pathlib.Path('/run/altera-docker-changed').touch()
EOF
systemctl enable --now docker >/dev/null 2>&1
if [[ -f /run/altera-docker-changed ]]; then systemctl restart docker; rm -f /run/altera-docker-changed; fi
ok "$(docker --version); $(docker compose version)"

# ── 6. The deploy user ───────────────────────────────────────────────────────────────────────────────────────
say "Usuário $DEPLOY_USER"
id -u "$DEPLOY_USER" >/dev/null 2>&1 || adduser --disabled-password --gecos "" "$DEPLOY_USER" >/dev/null
usermod -aG docker "$DEPLOY_USER"
install -d -m 700 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "/home/$DEPLOY_USER/.ssh"
if [[ -s /root/.ssh/authorized_keys ]]; then
  touch "/home/$DEPLOY_USER/.ssh/authorized_keys"
  while IFS= read -r key; do
    [[ -n "$key" ]] && ! grep -qxF "$key" "/home/$DEPLOY_USER/.ssh/authorized_keys" && echo "$key" >>"/home/$DEPLOY_USER/.ssh/authorized_keys"
  done </root/.ssh/authorized_keys
  chown "$DEPLOY_USER:$DEPLOY_USER" "/home/$DEPLOY_USER/.ssh/authorized_keys"; chmod 600 "/home/$DEPLOY_USER/.ssh/authorized_keys"
fi
chown -R "$DEPLOY_USER:$DEPLOY_USER" "$TARGET_REPO"
git config --system --get-all safe.directory 2>/dev/null | grep -qxF "$TARGET_REPO" || git config --system --add safe.directory "$TARGET_REPO"
install -d -m 755 -o "$DEPLOY_USER" -g "$DEPLOY_USER" "$MODELS_DIR" "$MODELS_DIR/flame" "$MODELS_DIR/builtin" "$MODELS_DIR/anatomy"
install -d -m 750 -o "$DEPLOY_USER" -g "$DEPLOY_USER" /var/log/altera
ok "$DEPLOY_USER (grupo docker) é dono de $TARGET_REPO"

# ── 7. infra/.env: secrets generated here, sized from this server ─────────────────────────────────────────────
say "Configuração (infra/.env)"
MAILBOX_ONCE="$(mktemp)"
trap 'rm -f "$MAILBOX_ONCE"' EXIT
write_args=(--role "$ROLE" --app-host "$APP_HOST" --portal-host "$PORTAL_HOST" --site-host "$SITE_HOST" --email "$EMAIL"
  --rp-id "$RP_ID" --mail-from "no-reply@${BASE:-$APP_HOST}" --owner "$DEPLOY_USER" --mailbox-once "$MAILBOX_ONCE")
[[ -n "$MAIL_HOST" ]] && write_args+=(--mail-host "$MAIL_HOST")
"$SCRIPTS_DIR/write-env.sh" "${write_args[@]}"
env_set FACE_ENGINE_MODELS_DIR "$MODELS_DIR"

# ── 8. Daily backup (7 days kept) ────────────────────────────────────────────────────────────────────────────
say "Backup diário"
cat >/etc/cron.d/altera <<EOF
# Altera: daily backup at 03:17 UTC (database and files), 7 days kept in $INFRA_DIR/backups.
SHELL=/bin/bash
PATH=/usr/local/sbin:/usr/local/bin:/usr/sbin:/usr/bin:/sbin:/bin
17 3 * * * $DEPLOY_USER $INFRA_DIR/scripts/backup.sh >>/var/log/altera/backup.log 2>&1
EOF
chmod 644 /etc/cron.d/altera
cat >/etc/logrotate.d/altera <<'EOF'
/var/log/altera/*.log {
  weekly
  rotate 8
  compress
  missingok
  notifempty
  su deploy deploy
}
EOF
ok "todo dia às 03:17 UTC; log em /var/log/altera/backup.log"

# ── 9. The host names must point here before asking for certificates ──────────────────────────────────────────
say "Endereços (DNS)"
mapfile -t MY_IPS < <(ip -o addr show scope global | awk '{print $4}' | cut -d/ -f1)
MY_V4="$(ip -4 -o addr show scope global | awk '{print $4}' | cut -d/ -f1 | head -n1)"
dns_ok=1
hosts=("$APP_HOST" "$PORTAL_HOST" "$SITE_HOST")
[[ "$ROLE" == "test" ]] && hosts+=("$MAIL_HOST")
for h in "${hosts[@]}"; do
  a="$(dig +short A "$h" @1.1.1.1 2>/dev/null | grep -E '^[0-9.]+$' || true)"
  aaaa="$(dig +short AAAA "$h" @1.1.1.1 2>/dev/null | grep -F ':' || true)"
  bad=""
  [[ -z "$a" ]] && bad="não tem endereço IPv4 (registro A)"
  for ip in $a $aaaa; do printf '%s\n' "${MY_IPS[@]}" | grep -qxF "$ip" || bad="aponta para $ip, que não é este servidor"; done
  if [[ -n "$bad" ]]; then warn "$h $bad"; dns_ok=0; else ok "$h → $a${aaaa:+ $aaaa}"; fi
done
if [[ $dns_ok == 0 && $SKIP_DNS == 0 ]]; then
  cat >&2 <<EOF

  Os nomes acima ainda não apontam para este servidor (${MY_V4:-sem IPv4}). Sem isso os certificados HTTPS não
  podem ser emitidos, então o sistema NÃO foi iniciado. O que fazer:
    1. Entre em https://www.duckdns.org, no seu domínio ${BASE:-(o nome base)} coloque o IP ${MY_V4:-deste servidor}
       em "current ip" e clique em "update ip" (se houver IPv6, coloque o deste servidor ou deixe vazio).
    2. Espere 1 a 2 minutos e rode de novo exatamente o mesmo comando:
       $TARGET_REPO/infra/scripts/setup.sh ${ARGS[*]}
  Todo o resto já está configurado; rodar de novo é seguro.
EOF
  exit 3
fi

# ── 10. First deploy ─────────────────────────────────────────────────────────────────────────────────────────
if [[ $DEPLOY == 1 ]]; then
  say "Primeiro deploy (construir as imagens leva de 20 a 40 minutos na primeira vez)"
  runuser -u "$DEPLOY_USER" -- "$INFRA_DIR/scripts/deploy.sh"
fi

# ── What to keep ─────────────────────────────────────────────────────────────────────────────────────────────
say "Pronto"
cat <<EOF

  GUARDE ISTO (nenhum segredo foi mostrado na tela):
  • Todas as chaves e senhas do servidor estão em $ENV_FILE (só o usuário $DEPLOY_USER e o root leem).
    As mais importantes são ENCRYPTION_KEKS, BLIND_INDEX_KEY e SECRET_KEY: sem elas os dados criptografados e os
    backups não podem ser lidos. Para copiá-las para o seu gerenciador de senhas, mostre-as com:
        $INFRA_DIR/scripts/show-keys.sh
    copie cada linha para uma nota segura ("Altera — servidor de teste") e limpe a tela (comando clear).
  • Backups: $INFRA_DIR/backups (um por dia, 7 dias guardados).
EOF
MAILPIT_SHOWN="$(cat "$MAILBOX_ONCE")"
if [[ -n "$MAILPIT_SHOWN" ]]; then
  cat <<EOF
  • Caixa de e-mail de teste: https://$MAIL_HOST
        usuário: ${MAILPIT_SHOWN%%:*}
        senha:   ${MAILPIT_SHOWN#*:}
    (mostrada só agora; guarde no gerenciador de senhas. Depois: $INFRA_DIR/scripts/show-keys.sh)
EOF
fi
cat <<EOF

  PRÓXIMO PASSO: crie o Founder (uma vez só):
        $INFRA_DIR/scripts/founder-bootstrap.sh
EOF
