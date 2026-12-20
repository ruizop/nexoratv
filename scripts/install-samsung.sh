#!/bin/bash
set -euo pipefail
cd "$(dirname "$0")/.."

for d in "$HOME/tizen-studio/tools" "$HOME/tizen-studio/tools/ide/bin" /opt/homebrew/bin /usr/local/bin; do
  export PATH="$d:$PATH"
done
if [ -s "$HOME/.nvm/nvm.sh" ]; then . "$HOME/.nvm/nvm.sh"; fi

for tool in node tizen sdb; do
  command -v "$tool" >/dev/null || { echo "Falta $tool en el PATH. Instala Tizen Studio CLI."; exit 1; }
done

if [ "$#" -lt 2 ]; then
  echo "Uso: bash scripts/install-samsung.sh <DESTINO_SDB> <PERFIL_CERTIFICADO>"
  echo ""
  echo "Dispositivos conectados:"
  sdb devices || true
  echo ""
  echo "Perfiles de certificado disponibles:"
  tizen security-profiles list || true
  exit 2
fi

DEST="$1"
PROFILE="$2"

node scripts/build-tizen.mjs
tizen package -t wgt -s "$PROFILE" -- dist-tizen
WGT="$(find dist-tizen -maxdepth 1 -name '*.wgt' -type f -print -quit)"
[ -n "$WGT" ] || { echo "No se generó el paquete .wgt firmado."; exit 1; }

tizen install -t "$DEST" --name "$(basename "$WGT")" -- dist-tizen
tizen run -t "$DEST" -p NexoraTv02.nexoratv
echo "✓ nexoratv instalada y ejecutándose en tu Samsung TV."
