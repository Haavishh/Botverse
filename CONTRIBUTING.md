# Contributing to Botverse

Thank you for your interest in contributing to **Botverse**!

## Development Setup

### Prerequisites
- **Node.js 22+** (required for built-in `node:sqlite` and Web Mode)
- **Python 3.10+** (required for Native Desktop Mode under `botverse_desktop/`)
- **Linux** (Debian / Ubuntu / XFCE recommended when testing `pywebview` / GTK3 / WebKit2GTK)

### 1. Clone & Install Dependencies
```bash
git clone https://github.com/Haavishh/Botverse.git
cd Botverse
npm install
```

Optional headless browser setup (Lightpanda):
```bash
npm run install:browser
```

### 2. Run Locally
- **Web Mode (`http://localhost:3000`):**
  ```bash
  npm run dev
  ```
- **Desktop Mode (`botverse_desktop/`):**
  ```bash
  cd botverse_desktop
  ./scripts/setup_debian_xfce.sh
  ./scripts/launch_linux.sh
  ```

## Architecture & Parity Rules

Botverse keeps parity between two lightweight runtimes:
1. **Web Runtime (`server.ts`, `server/`, `src/`)** — Express + TypeScript + `node:sqlite` + React UI.
2. **Desktop Runtime (`botverse_desktop/`)** — Python + `pywebview` + `sqlite3` + zero-dependency vanilla JS UI (`botverse_desktop/ui/`).

When modifying core behavior (model routing, 3-tier selector, knowledge databases, sandboxed tools, or vault storage), update both the TypeScript and Python implementations along with their tests.

## Verification Checklist Before Opening a PR

Run all checks locally from the repository root:

```bash
# TypeScript type-check & production Vite bundle
npm run lint
npm run build

# Node.js test suite
npm test

# Desktop UI, shell script, and Python syntax checks
node --check botverse_desktop/ui/app.js
node --check botverse_desktop/ui/bridge.js
node --check botverse_desktop/ui/avatar.js
node --check botverse_desktop/ui/sound.js
bash -n botverse_desktop/scripts/*.sh
python3 -m py_compile botverse_desktop/*.py

# Python unit tests
python3 -m unittest discover -s botverse_desktop/tests -v
```

## Security Guidelines
- Never commit `.env`, `api_keys.md`, `.vault.key`, `vault.enc.json`, or `botverse_data/`.
- Keep workspace file operations strictly inside sandboxed workspace paths.
- Keep outbound URL fetches behind SSRF validation (`validatePublicUrl` / `ssrf_guard`).
