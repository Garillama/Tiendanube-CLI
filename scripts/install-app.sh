#!/usr/bin/env bash
set -euo pipefail

ROOT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
cd "$ROOT_DIR"

echo "Compilando Tiendanube CLI Studio en modo release..."
pnpm --filter @tiendanube-cli/desktop build
pnpm --filter @tiendanube-cli/desktop exec tauri build --no-bundle

BIN_SRC="$ROOT_DIR/apps/desktop/src-tauri/target/release/tiendanube-cli-studio"
if [[ ! -f "$BIN_SRC" ]]; then
  echo "No se encontro el binario compilado en $BIN_SRC" >&2
  exit 1
fi

BIN_DIR="$HOME/.local/bin"
APP_DIR="$HOME/.local/share/applications"
ICON_DIR="$HOME/.local/share/icons/hicolor/scalable/apps"

mkdir -p "$BIN_DIR" "$APP_DIR" "$ICON_DIR"

install -m 755 "$BIN_SRC" "$BIN_DIR/tiendanube-cli-studio"
ln -sf "$BIN_DIR/tiendanube-cli-studio" "$BIN_DIR/tiendanube-studio"
install -m 644 "$ROOT_DIR/apps/desktop/src-tauri/icon.svg" "$ICON_DIR/tiendanube-cli-studio.svg"

cat > "$APP_DIR/tiendanube-cli-studio.desktop" <<DESKTOP
[Desktop Entry]
Type=Application
Name=Tiendanube CLI Studio
Comment=Terminal y estudio local para Tiendanube CLI
Exec=$BIN_DIR/tiendanube-cli-studio %f
Icon=tiendanube-cli-studio
Terminal=false
Categories=Development;IDE;
StartupNotify=true
DESKTOP

echo ""
echo "Instalado correctamente:"
echo "  - Binario: $BIN_DIR/tiendanube-cli-studio"
echo "  - Alias terminal: $BIN_DIR/tiendanube-studio"
echo "  - Lanzador escritorio: $APP_DIR/tiendanube-cli-studio.desktop"
echo ""
echo "Ya puedes abrirlo desde tu menu de aplicaciones o ejecutando: tiendanube-studio"
