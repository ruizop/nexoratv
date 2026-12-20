#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

for d in "$HOME/tizen-studio/tools" "$HOME/tizen-studio/tools/ide/bin" /c/tizen-studio/tools /c/tizen-studio/tools/ide/bin /opt/homebrew/bin /usr/local/bin; do
  [ -d "$d" ] && export PATH="$d:$PATH"
done
if [ -s "$HOME/.nvm/nvm.sh" ]; then . "$HOME/.nvm/nvm.sh"; fi

for tool in node tizen sdb; do
  if ! command -v "$tool" >/dev/null 2>&1; then
    echo "Falta '$tool' en el PATH."
    echo "Instala Node.js y Tizen Studio CLI, luego vuelve a ejecutar este comando."
    exit 1
  fi
done

DEST="${1:-}"
PROFILE="${2:-}"

# 1. Si el primer argumento es solo una IP (ej. 192.168.1.50), conectar automáticamente por SDB
if [ -n "$DEST" ] && [[ "$DEST" =~ ^[0-9]+\.[0-9]+\.[0-9]+\.[0-9]+$ ]]; then
  echo "Conectando con tu Samsung TV en $DEST..."
  sdb connect "$DEST" || true
  DEST=""
fi

# 2. Auto-detectar dispositivo conectado si no se pasó DEST
detect_device() {
  sdb devices 2>/dev/null | awk 'NR>1 && $2=="device" {print $3 ? $3 : $1; exit}'
}

if [ -z "$DEST" ]; then
  DEST="$(detect_device || true)"
  if [ -z "$DEST" ]; then
    echo ""
    echo "No hay ninguna Samsung TV conectada por SDB todavía."
    read -r -p "Escribe la IP de tu TV Samsung (ej. 192.168.1.50): " TV_IP
    [ -n "$TV_IP" ] || { echo "No ingresaste una IP."; exit 1; }
    sdb connect "$TV_IP"
    sleep 1
    DEST="$(detect_device || true)"
    [ -n "$DEST" ] || DEST="${TV_IP}:26101"
  fi
fi

# 3. Auto-detectar perfil de certificado Samsung si no se pasó PROFILE
if [ -z "$PROFILE" ]; then
  PROFILE="$(tizen security-profiles list 2>/dev/null | awk '
    /Active/ { gsub(/^[[:space:]]+|[[:space:]]+$/, "", $1); print $1; exit }
  ' || true)"
  if [ -z "$PROFILE" ]; then
    PROFILE="$(tizen security-profiles list 2>/dev/null | awk '
      NF>=1 && $1 !~ /^(=|-|Name|Loaded)/ { print $1; exit }
    ' || true)"
  fi
  if [ -z "$PROFILE" ]; then
    echo "No se encontró ningún perfil de certificado Tizen."
    echo "Crea uno en Tizen Studio -> Certificate Manager (Samsung Certificate) y vuelve a correr este script."
    exit 1
  fi
fi

echo "============================================"
echo "  Instalando nexoratv en Samsung Smart TV"
echo "  TV destino  : $DEST"
echo "  Certificado : $PROFILE"
echo "============================================"

node scripts/build-tizen.mjs
tizen package -t wgt -s "$PROFILE" -- dist-tizen
WGT="$(find dist-tizen -maxdepth 1 -name '*.wgt' -type f -print -quit)"
[ -n "$WGT" ] || { echo "No se generó el paquete .wgt firmado."; exit 1; }

tizen install -t "$DEST" --name "$(basename "$WGT")" -- dist-tizen
tizen run -t "$DEST" -p NexoraTv02.nexoratv
echo "✓ ¡Listo! nexoratv quedó instalada y abierta en tu Samsung Smart TV."
