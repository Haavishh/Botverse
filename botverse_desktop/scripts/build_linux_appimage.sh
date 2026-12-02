#!/usr/bin/env bash
# Build a universal Linux .AppImage (and optional Flatpak bundle) for Botverse Desktop.
# Targets Debian 12/13, Ubuntu 22.04+, Fedora, Arch, and Linux Mint (XFCE/X11 & Wayland).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT_DIR="$(cd "${SCRIPT_DIR}/.." && pwd)"
BUILD_DIR="${ROOT_DIR}/dist/AppDir"

echo "[Botverse] Preparing AppDir at ${BUILD_DIR}..."
rm -rf "${BUILD_DIR}"
mkdir -p "${BUILD_DIR}/usr/bin"
mkdir -p "${BUILD_DIR}/usr/lib/python/site-packages"
mkdir -p "${BUILD_DIR}/usr/share/botverse"
mkdir -p "${BUILD_DIR}/usr/share/applications"
mkdir -p "${BUILD_DIR}/usr/share/icons/hicolor/scalable/apps"

cp -r "${ROOT_DIR}/"*.py "${BUILD_DIR}/usr/share/botverse/"
cp -r "${ROOT_DIR}/ui" "${BUILD_DIR}/usr/share/botverse/ui"
cp -r "${ROOT_DIR}/assets" "${BUILD_DIR}/usr/share/botverse/assets"
if [ -x "${ROOT_DIR}/lightpanda" ]; then
  cp "${ROOT_DIR}/lightpanda" "${BUILD_DIR}/usr/share/botverse/lightpanda"
  chmod +x "${BUILD_DIR}/usr/share/botverse/lightpanda"
fi
cp "${ROOT_DIR}/assets/botverse.svg" "${BUILD_DIR}/usr/share/icons/hicolor/scalable/apps/botverse.svg"
cp "${ROOT_DIR}/assets/botverse.svg" "${BUILD_DIR}/botverse.svg"
cp "${ROOT_DIR}/assets/botverse.svg" "${BUILD_DIR}/.DirIcon"

if [ "${BOTVERSE_APPIMAGE_SKIP_PIP:-0}" != "1" ] && command -v python3 >/dev/null 2>&1; then
  if python3 -m pip --version >/dev/null 2>&1; then
    python3 -m pip install --no-warn-script-location --upgrade --target "${BUILD_DIR}/usr/lib/python/site-packages" -r "${ROOT_DIR}/requirements.txt" >/dev/null 2>&1 || \
      echo "[Botverse] Offline or pip unavailable; AppRun will use host Python packages + stdlib fallback."
  fi
fi

cat << 'EOF' > "${BUILD_DIR}/botverse.desktop"
[Desktop Entry]
Type=Application
Name=Botverse
Comment=Lightweight local-first multi-agent AI workspace
Exec=AppRun
Icon=botverse
Terminal=false
Categories=Development;Utility;
StartupNotify=true
EOF
cp "${BUILD_DIR}/botverse.desktop" "${BUILD_DIR}/usr/share/applications/botverse.desktop"

cat << 'EOF' > "${BUILD_DIR}/AppRun"
#!/usr/bin/env bash
HERE="$(dirname "$(readlink -f "${0}")")"
export PYTHONPATH="${HERE}/usr/share/botverse:${HERE}/usr/lib/python/site-packages:${PYTHONPATH:-}"
if [ -x "${HERE}/usr/share/botverse/lightpanda" ]; then
  export LIGHTPANDA_PATH="${HERE}/usr/share/botverse/lightpanda"
fi
exec python3 "${HERE}/usr/share/botverse/app.py" "$@"
EOF
chmod +x "${BUILD_DIR}/AppRun"

ARCH_NAME="$(uname -m)"
if command -v appimagetool >/dev/null 2>&1; then
  ARCH="${ARCH_NAME}" appimagetool "${BUILD_DIR}" "${ROOT_DIR}/dist/Botverse-${ARCH_NAME}.AppImage"
  echo "[Botverse] Built ${ROOT_DIR}/dist/Botverse-${ARCH_NAME}.AppImage"
else
  echo "[Botverse] AppDir staged at ${BUILD_DIR}. Install appimagetool to emit Botverse-${ARCH_NAME}.AppImage."
fi
