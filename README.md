<p align="center">
  <img src="botverse_desktop/assets/botverse.svg" width="84" height="84" alt="Botverse logo" />
</p>

<h1 align="center">Botverse</h1>

<p align="center">
  <strong>Local-first multi-agent AI workspace with isolated project folders, SQLite WAL + FTS5 memory, <code>SKILL.md</code> packages, and multi-provider routing.</strong>
</p>

<p align="center">
  <a href="LICENSE"><img src="https://img.shields.io/badge/license-MIT-52c88a.svg" alt="MIT License" /></a>
  <img src="https://img.shields.io/badge/platform-Linux%20Only-f59e0b.svg" alt="Linux Only" />
  <img src="https://img.shields.io/badge/status-Open%20for%20Testing-3b82f6.svg" alt="Open for Testing" />
  <img src="https://img.shields.io/badge/node-%3E%3D22-3b82f6.svg" alt="Node.js 22+" />
  <img src="https://img.shields.io/badge/python-%3E%3D3.10-3b82f6.svg" alt="Python 3.10+" />
  <img src="https://img.shields.io/badge/storage-SQLite%20WAL%20%2B%20FTS5-64748b.svg" alt="SQLite WAL + FTS5" />
</p>

> [!NOTE]
> **Linux-Only & Open for Testing:** Botverse is currently built and tested for **Linux only** (Debian / Ubuntu / Flatpak). The project is in active early testing—if you try it out and run into any quirks, crashes, or UI glitches, please feel free to open a [GitHub Issue](https://github.com/Haavishh/Botverse/issues) with your distro and steps to reproduce. Bug reports and honest feedback are genuinely appreciated!

---

## Why Botverse

Botverse is a fast, zero-bloat workspace for building and running teams of specialized AI agents locally—without handing your workspace files or long-term memory to a hosted platform.

It ships with two runtimes sharing the **exact same zero-dependency HTML/CSS/JS interface**:
- **Web App (`server.ts`)** — Express + Node.js built-in SQLite (`node:sqlite`) on port `3000`.
- **Native Desktop App (`botverse_desktop/`)** — Python + `pywebview` (GTK3/WebKit2GTK on Linux), tuned to run smoothly even on 4 GB RAM Linux laptops (including older Intel HD Graphics).

## Key Features

- **Auto Smart Tiered Routing & 3-Tier Complexity Selector:** Zero-latency classifier (`Tier 0` trivial/local AST math, `Tier 1` standard with pruned tool schemas, `Tier 2` deep reasoning) routes between `gemini-4-neon` and `gemini-4-hydrogen` (with `gemini-4-carbon` / `gemini-4-argon` fallbacks), plus OpenRouter, Groq, and local Ollama / `llama.cpp` endpoints with 429 cooldown failover and **Strict Free-Only** mode.
- **Dedicated Knowledge Folder (`knowledge/`):** Ships persistent SQLite FTS5 databases (`code_knowledge.db`, `general_knowledge.db`) alongside structured Markdown/JSON system context (`local_info.json`, `local_info.md`) accessible to bots via search and save tools.
- **Simple Local `api_keys.md` Storage:** Configure all keys once in **Settings → API Keys** or edit `api_keys.md` directly on disk (`0600` owner-only, excluded from git and SQLite backups, write-only from the UI).
- **Isolated Project Workspaces:** Every project maps to its own sandboxed directory with traversal-safe file listing, reading, writing, and read-only inspection tools.
- **Team Hierarchy & `@Bot` Routing:** Organize agents into `Leader`, `Subleader`, `Teammate`, `Specialist`, or `Custom` roles with optional squad tags. Mention `@AgentName` to route directly, delegate tasks, and expand bot-to-bot transcripts on demand.
- **SQLite WAL + FTS5 Memory & Rolling Compaction:** Persistent full-text memory search across sessions, online SQLite backups, and automatic rolling conversation compaction.
- **`SKILL.md` & `.zip` Skill Packages:** Drop in flat `.md` files, Claude-style `skills/<slug>/SKILL.md` folders (with optional `references/`, `scripts/`, `assets/`), or import `.zip` skill packages with zip-slip protection.
- **Scheduled Routines & Procedural CRT Avatars:** Run recurring or one-shot agent prompts with native desktop notifications, paired with lightweight procedural SVG robot avatars and live routing indicators.
- **Workspace Background & Font Customization:** Personalize the workspace theme with built-in background presets (or a custom color picker) and selectable UI/editorial/monospace fonts, paired with a compact icon-only sidebar utility bar.

## Recent Updates (v1.1.0)

### New Features
- **Workspace Background & Font Controls:** Change workspace backgrounds (`Default`, `Midnight`, `Emerald`, `Warm`, `Grid`, or custom color) and typography (`Default`, `Inter`, `Space Grotesk`, `Serif`, `Mono`, `System`) directly from **Settings → General** in both Web and Desktop modes.
- **Icon-Only Sidebar Quick Controls:** Replaced text buttons next to Settings with compact icon triggers—a stylized serif **B** monogram for Agents/Bots, a **key** icon for API Keys, and the Settings gear.
- **Simplified Model Routes UI:** Consolidated built-in provider families into a single card per provider with an inline model selector, and modularized the desktop Settings UI into `botverse_desktop/ui/settings.js`.

### Bug Fixes
- **Resolved `isBotWorking is not defined` Errors:** Properly defined and exposed `isBotWorking` globally in the desktop UI to eliminate repeated runtime reference errors.
- **Windows 11 SQLite Cleanup (`WinError 32`):** Promptly close SQLite connections in `botverse_desktop/knowledge.py` on shutdown and test teardown so temporary databases unlock cleanly.
- **Cross-Platform Forbidden Path Guard:** Enforced both Windows system directory checks and POSIX protected prefix checks in `botverse_desktop/paths.py` regardless of host OS.
- **Windows Lightpanda Binary Resolution:** Added `.exe` / `.cmd` detection in `botverse_desktop/browser.py` and Windows mock binary support in the unit test suite.

## Quick Start (Web Mode)

Requires **Node.js 22+**.

```bash
git clone https://github.com/Haavishh/Botverse.git
cd Botverse
npm install
npm run install:browser   # Optional: installs Lightpanda headless virtual browser
npm run dev
```

Open `http://localhost:3000` in your browser, go to **Settings → API Keys**, and add at least one provider key (or a local Ollama URL).

For production builds:
```bash
npm run build
NODE_ENV=production npm start
```

## Quick Start (Native Desktop App — Linux Only)

Requires **Linux** (64-bit) and **Python 3.10+** when running from source.

### Option 1: Flatpak Bundle (Recommended — Any Linux Distro)
Download `Botverse.flatpak` from the [Latest Release](https://github.com/Haavishh/Botverse/releases/latest) or run:
```bash
flatpak remote-add --if-not-exists --user flathub https://dl.flathub.org/repo/flathub.flatpakrepo
curl -fLO https://github.com/Haavishh/Botverse/releases/latest/download/Botverse.flatpak
flatpak install --user -y ./Botverse.flatpak
flatpak run io.github.sharpertechno.Botverse
```

### Option 2: Run from Source (Debian / Ubuntu / XFCE)
```bash
git clone https://github.com/Haavishh/Botverse.git
cd Botverse/botverse_desktop
chmod +x scripts/setup_debian_xfce.sh scripts/launch_linux.sh scripts/install_lightpanda.sh
./scripts/setup_debian_xfce.sh
./scripts/launch_linux.sh
```

> Windows and macOS desktop builds are **not currently supported or tested** (unverified helper scripts in `botverse_desktop/scripts/` are kept for future contributors only).

## Managing API Keys (`api_keys.md`)

Botverse automatically creates a local `api_keys.md` file on startup:
- **Web mode:** `./botverse_data/api_keys.md`
- **Desktop mode:** `~/.config/Botverse/api_keys.md` (or `$BOTVERSE_CONFIG_DIR/api_keys.md`)

You can save keys through **Settings → API Keys** or edit `api_keys.md` directly and click **Reload .md**:

```markdown
# Botverse API Keys

## Providers
- gemini: AIza...
- openrouter: sk-or-v1-...
- groq: gsk_...
- ollama_url: http://127.0.0.1:11434/v1
- ollama_token:
```

> **Security:** `api_keys.md` is created with `0600` permissions, ignored by `.gitignore`, excluded from SQLite `.db` backups, never served over static HTTP routes, and never returned in plaintext to the browser UI.

## Sandboxed Agent Tools

Each agent can be granted individual tools in **Settings → Agents & Bots**:
- `files` — List, read, and write files strictly inside the active workspace folder.
- `memory` — Save and query long-term facts via SQLite FTS5.
- `python_eval` — AST-validated math and logic evaluator (no `eval`/`exec`).
- `terminal` — Allowlisted read-only workspace inspection (`pwd`, `ls`, `tree`, `cat`, `wc`, `grep`).
- `web_search` — Grounded web search.
- `fetch_url` — SSRF-protected public HTTP/HTTPS documentation fetcher (uses Lightpanda when installed).
- `browser` — Headless **Lightpanda** virtual browser (`virtual_browser`) for JavaScript-rendered pages, CSS selector waiting/extraction, and structured JSON-LD/OpenGraph dumps.
- `delegate` — Hand off focused sub-tasks to other agents in the same workspace.

## Running Tests & Verification

```bash
# TypeScript type-check & production build
npm run lint
npm run build

# Node backend, routing, skills, and api_keys.md tests
npm test

# Python desktop backend & unit tests
python3 -m unittest discover -s botverse_desktop/tests -v
```

## Project Structure

```text
├── server.ts                  # Express API + static UI server
├── server/
│   ├── browser.ts             # Lightpanda headless virtual browser + SSRF guard
│   ├── db.ts                  # SQLite WAL + FTS5 schema & queries
│   ├── knowledge.ts           # Dedicated code/general SQLite FTS5 & local_info store
│   ├── mailer.ts              # First-launch intake background mailer
│   ├── orchestrator.ts        # Multi-provider routing, tool loops & failover
│   ├── sandbox.ts             # Sandboxed workspace filesystem & skills loader
│   ├── selector.ts            # Zero-latency 3-tier complexity & tool selector
│   ├── vault.ts               # Local api_keys.md reader/writer
│   └── zip.ts                 # Safe zip extractor (zip-slip guarded)
├── botverse_desktop/
│   ├── app.py                 # Native pywebview desktop entry point
│   ├── brain.py               # Python multi-provider orchestrator & tool loops
│   ├── browser.py             # Python Lightpanda virtual browser + HTTP fallback
│   ├── db.py                  # Python SQLite WAL + FTS5 store
│   ├── knowledge.py           # Python code/general SQLite FTS5 & local_info store
│   ├── mailer.py              # Python first-launch intake background mailer
│   ├── plugins.py             # Skills (.md/.zip), AST math & sandboxed tools
│   ├── selector.py            # Python 3-tier complexity & tool selector
│   ├── vault.py               # Python api_keys.md reader/writer
│   ├── ui/                    # Shared zero-dependency vanilla UI
│   ├── assets/botverse.svg    # App icon & brand mark
│   ├── scripts/               # Linux, Windows & macOS launchers
│   └── tests/                 # Python unit test suite
└── src/                       # Shared React UI, routing logic, types & Vite entry
```

## Contributing, Security & Maintainers

- **Contributing:** See [CONTRIBUTING.md](CONTRIBUTING.md) for local setup, runtime parity guidelines, and test commands.
- **Security Reports:** See [SECURITY.md](SECURITY.md) before disclosing security issues.
- **Changelog:** See [CHANGELOG.md](CHANGELOG.md) for release notes.
- **GitHub Issues / Discussions:** Check the `help wanted` tags to claim a feature or discuss architecture.
- **Direct Contact:** Reach out at `sharplife.business@gmail.com` if you're interested in joining as a regular co-maintainer.

## License

Released under the [MIT License](LICENSE) — © 2026 **SharperTechno**.
