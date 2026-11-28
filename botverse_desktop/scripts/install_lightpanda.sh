#!/usr/bin/env bash
set -euo pipefail

# Installs the official Lightpanda headless browser binary for Botverse's virtual_browser tool.
# Supports Linux (x86_64 / aarch64) and macOS (arm64 / x86_64).

INSTALL_DIR="${LIGHTPANDA_INSTALL_DIR:-$HOME/.local/bin}"
TARGET="${INSTALL_DIR}/lightpanda"

OS="$(uname -s)"
ARCH="$(uname -m)"

case "${OS}:${ARCH}" in
  Linux:x86_64|Linux:amd64)
    URL="https://github.com/lightpanda-io/browser/releases/download/nightly/lightpanda-x86_64-linux"
    ;;
  Linux:aarch64|Linux:arm64)
    URL="https://github.com/lightpanda-io/browser/releases/download/nightly/lightpanda-aarch64-linux"
    ;;
  Darwin:arm64)
    URL="https://github.com/lightpanda-io/browser/releases/download/nightly/lightpanda-aarch64-macos"
    ;;
  Darwin:x86_64)
    URL="https://github.com/lightpanda-io/browser/releases/download/nightly/lightpanda-x86_64-macos"
    ;;
  *)
    echo "Unsupported platform for automatic Lightpanda install: ${OS}/${ARCH}" >&2
    echo "Download manually from https://github.com/lightpanda-io/browser/releases and set LIGHTPANDA_PATH." >&2
    exit 1
    ;;
esac

mkdir -p "${INSTALL_DIR}"
TMP_FILE="${TARGET}.tmp.$$"

echo "Downloading Lightpanda virtual browser (${OS}/${ARCH}) -> ${TARGET}"
if command -v curl >/dev/null 2>&1; then
  curl -fsSL -o "${TMP_FILE}" "${URL}"
elif command -v wget >/dev/null 2>&1; then
  wget -qO "${TMP_FILE}" "${URL}"
else
  echo "Neither curl nor wget is installed." >&2
  exit 1
fi

chmod +x "${TMP_FILE}"
mv -f "${TMP_FILE}" "${TARGET}"

VERSION="$("${TARGET}" version 2>/dev/null || echo 'installed')"
echo "Lightpanda ready: ${TARGET} (${VERSION})"
