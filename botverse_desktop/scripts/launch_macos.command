#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

if [[ ! -x "${APP_ROOT}/.venv/bin/python3" ]]; then
  python3 -m venv "${APP_ROOT}/.venv"
  "${APP_ROOT}/.venv/bin/pip" install -r "${APP_ROOT}/requirements.txt"
fi

exec "${APP_ROOT}/.venv/bin/python3" "${APP_ROOT}/app.py"
