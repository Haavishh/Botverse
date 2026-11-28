#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
APP_ROOT="$(cd "${SCRIPT_DIR}/.." && pwd)"

# Load optional local environment variables (e.g., GEMINI_API_KEY)
if [[ -f "${HOME}/.config/Botverse/env" ]]; then
  set -a
  # shellcheck disable=SC1091
  source "${HOME}/.config/Botverse/env"
  set +a
fi

if [[ -x "${APP_ROOT}/.venv/bin/python" ]]; then
  exec "${APP_ROOT}/.venv/bin/python" "${APP_ROOT}/app.py"
else
  exec python3 "${APP_ROOT}/app.py"
fi
