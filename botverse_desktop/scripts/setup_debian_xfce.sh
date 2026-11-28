#!/usr/bin/env bash
set -euo pipefail

# Botverse Setup for Debian Linux (XFCE / X11)
# Uses lightweight system GTK3 + WebKit2GTK bindings and built-in libnotify-bin (0 MB Python RAM)

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

echo "Installing Debian GTK3 + WebKit2GTK and libnotify system packages..."
sudo apt-get update
sudo apt-get install -y \
  python3 \
  python3-venv \
  python3-gi \
  python3-gi-cairo \
  gir1.2-gtk-3.0 \
  gir1.2-webkit2-4.1 \
  libnotify-bin

echo "Creating Python virtual environment with system GTK/WebKit site packages..."
python3 -m venv --system-site-packages "${APP_ROOT}/.venv"
"${APP_ROOT}/.venv/bin/pip" install --upgrade pip
"${APP_ROOT}/.venv/bin/pip" install -r "${APP_ROOT}/requirements.txt"

chmod +x "${SCRIPT_DIR}/launch_linux.sh" "${SCRIPT_DIR}/install_lightpanda.sh"
echo "Installing Lightpanda headless browser (virtual_browser)..."
bash "${SCRIPT_DIR}/install_lightpanda.sh" || echo "Warning: Lightpanda install skipped; HTTP fallback remains active."

# Install XFCE application menu launcher and custom SVG icon
DESKTOP_DIR="${HOME}/.local/share/applications"
ICON_DIR="${HOME}/.local/share/icons/hicolor/scalable/apps"
mkdir -p "${DESKTOP_DIR}" "${ICON_DIR}"
if [ -f "${APP_ROOT}/assets/botverse.svg" ]; then
  cp "${APP_ROOT}/assets/botverse.svg" "${ICON_DIR}/botverse.svg"
fi
sed "s|__BOTVERSE_DIR__|${APP_ROOT}|g" "${SCRIPT_DIR}/botverse.desktop" > "${DESKTOP_DIR}/botverse.desktop"
chmod +x "${DESKTOP_DIR}/botverse.desktop"
if command -v update-desktop-database >/dev/null 2>&1; then
  update-desktop-database "${DESKTOP_DIR}" >/dev/null 2>&1 || true
fi
if command -v gtk-update-icon-cache >/dev/null 2>&1; then
  gtk-update-icon-cache -f -t "${HOME}/.local/share/icons/hicolor" >/dev/null 2>&1 || true
fi

echo ""
echo "Botverse installation complete."
echo "Set GEMINI_API_KEY in ~/.profile or your shell, then run:"
echo "  ${SCRIPT_DIR}/launch_linux.sh"
