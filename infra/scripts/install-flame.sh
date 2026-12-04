#!/usr/bin/env bash
# Installs the licensed head model of the 3D engine and starts the engine.
# Usage: infra/scripts/install-flame.sh <FLAME2023Open.zip>
#   The zip is "FLAME 2023 Open" (CC-BY-4.0), downloaded by Patrick from https://flame.is.tue.mpg.de after the free
#   registration. Only flame2023_Open.pkl is taken from it: earlier FLAME releases are not licensed for commercial
#   use and are refused. The file is checked by the engine itself (face-engine flame-verify), its SHA-256 is pinned
#   in infra/.env and the engine (with the API and worker, which then report it as installed) is started.
source "$(dirname "$0")/lib.sh"
ZIP="${1:-}"
[[ -n "$ZIP" && -f "$ZIP" ]] || die "uso: install-flame.sh <arquivo .zip do FLAME 2023 Open>"
ZIP="$(readlink -f "$ZIP")"
# The deploy user must be able to read the zip (it may have been copied to root's home).
if [[ $EUID -eq 0 ]] && id -u "$DEPLOY_USER" >/dev/null 2>&1 && [[ "$(stat -c %U "$REPO_DIR")" == "$DEPLOY_USER" ]]; then
  staged="$(runuser -u "$DEPLOY_USER" -- mktemp -d)"
  install -m 600 -o "$DEPLOY_USER" "$ZIP" "$staged/flame.zip"
  rc=0
  runuser -u "$DEPLOY_USER" -- "$0" "$staged/flame.zip" || rc=$?
  rm -rf "$staged"
  exit $rc
fi
require_env
DEST_DIR="${FACE_ENGINE_MODELS_DIR:-/srv/models}/flame"
mkdir -p "$DEST_DIR"
TMP="$DEST_DIR/.$FLAME_FILE_NAME.partial"
trap 'rm -f "$TMP"' EXIT

log "procurando $FLAME_FILE_NAME no zip"
python3 -I - "$ZIP" "$FLAME_FILE_NAME" "$TMP" <<'PY' || exit 1
import shutil, sys, zipfile
zip_path, wanted, target = sys.argv[1], sys.argv[2], sys.argv[3]
try:
    archive = zipfile.ZipFile(zip_path)
except zipfile.BadZipFile:
    sys.exit("ERRO: o arquivo não é um .zip válido")
names = [n for n in archive.namelist() if not n.endswith("/")]
matches = [n for n in names if n.rsplit("/", 1)[-1] == wanted]
if not matches:
    pkls = ", ".join(n for n in names if n.endswith(".pkl")) or "nenhum"
    sys.exit(f"ERRO: {wanted} não está neste zip (arquivos .pkl encontrados: {pkls}). Baixe o pacote "
             "'FLAME 2023 Open' (CC-BY-4.0) em https://flame.is.tue.mpg.de: as outras versões do FLAME não "
             "podem ser usadas comercialmente.")
info = archive.getinfo(matches[0])
if info.file_size > 2 * 1024**3:
    sys.exit("ERRO: o arquivo dentro do zip é grande demais para ser o FLAME 2023 Open")
with archive.open(info) as src, open(target, "wb") as dst:
    shutil.copyfileobj(src, dst, 1024 * 1024)
PY
chmod 644 "$TMP"

log "verificando o modelo com o motor 3D (face-engine flame-verify)"
if ! docker image inspect "altera/face-engine:${APP_VERSION:-latest}" >/dev/null 2>&1; then
  "${COMPOSE[@]}" --profile face-engine build face-engine
fi
report="$("${COMPOSE[@]}" --profile face-engine run --rm --no-deps -T -v "$DEST_DIR:/check:ro" \
  -e FACE_ENGINE_ENV=development face-engine flame-verify "/check/$(basename "$TMP")")" \
  || die "o motor 3D recusou o arquivo (veja a mensagem acima): nada foi instalado"
digest="$(printf '%s' "$report" | python3 -I -c 'import json,sys; print(json.load(sys.stdin)["sha256"])')"
[[ "$digest" =~ ^[0-9a-f]{64}$ ]] || die "não foi possível ler o SHA-256 do relatório: $report"

mv -f "$TMP" "$DEST_DIR/$FLAME_FILE_NAME"
trap - EXIT
env_set FACE_ENGINE_FLAME_MODEL_SHA256 "$digest"
log "instalado: $DEST_DIR/$FLAME_FILE_NAME (SHA-256 $digest, gravado em infra/.env)"

require_env
read -r -a SERVICES <<<"$(running_services)"
log "iniciando o motor 3D (a API e o worker passam a usá-lo)"
"${COMPOSE[@]}" up -d face-engine api worker
wait_healthy "${DEPLOY_HEALTH_TIMEOUT:-900}" "${SERVICES[@]}" || die "o motor 3D não ficou saudável (veja os registros acima)"
log "motor 3D funcionando. Status: https://$DOMAIN/founder/motor-3d"
