# Changelog

All notable changes to **Botverse** are documented in this file.

## [1.1.0] - 2026-12-02

### Added
- **Workspace Background & Font Customization:** Added persistent **Workspace Background** presets (`Default`, `Midnight`, `Emerald`, `Warm`, `Grid`, and `Custom` color picker) and **Workspace Font** options (`Default`, `Inter`, `Space Grotesk`, `Serif`, `Mono`, and `System`) in **Settings → General** across both the Web and Native Desktop apps.
- **Icon-Only Sidebar Quick Actions:** Replaced text labels beside the Settings trigger with clean icon-only controls featuring a stylized serif **"B"** monogram logo (Agents/Bots), a **key** logo (API Keys), and the Settings gear icon.

### Changed
- **Consolidated Model Route Cards:** Streamlined **Settings → API Keys** so each built-in provider family renders a single card with its inline model `<select>` menu rather than cluttering the list with duplicate provider options.
- **Modularized Desktop Settings UI:** Extracted the Settings Modal and `renderConnectionsTab` logic from `botverse_desktop/ui/app.js` into a standalone `botverse_desktop/ui/settings.js` script loaded ahead of `app.js`, preserving global `window` bindings (`openSettingsModal`, `closeSettingsModal`, `renderConnectionsTab`, `isBotWorking`).

### Fixed
- **Fixed Repeated `isBotWorking is not defined` Error:** Properly declared and exposed `isBotWorking` globally in the desktop UI (`botverse_desktop/ui/app.js`), resolving recurring runtime `ReferenceError` alerts during agent status polling.
- **Fixed Windows 11 SQLite File Lock (`WinError 32`):** Closed all `sqlite3.connect(...)` handles promptly in `botverse_desktop/knowledge.py` with explicit `.close()` cleanup during app shutdown and test teardown so `code_knowledge.db` no longer triggers `PermissionError: [WinError 32]`.
- **Fixed Cross-Platform Forbidden Path Validation:** Updated `is_forbidden_project_dir()` in `botverse_desktop/paths.py` to block both Windows system paths (`SystemRoot`, `ProgramFiles`, `ProgramFiles(x86)`, drive roots) and POSIX protected paths (`/etc`, `/usr`, `/var`, `/bin`, `/sbin`, `/dev`, `/proc`, `/sys`, `/root`) regardless of host OS.
- **Fixed Windows Lightpanda Binary Detection:** Updated `botverse_desktop/browser.py` to resolve `lightpanda.exe` / `lightpanda.cmd` on Windows (`os.name == "nt"`) and updated the virtual browser test suite to generate a `.cmd` mock executable on Windows.

## [1.0.0] - 2026-12-01

### Added
- **Dual Local-First Runtimes:** Full parity between the Web runtime (`server.ts`, React + Express + `node:sqlite`) and Native Linux Desktop runtime (`botverse_desktop/`, Python + `pywebview` + `sqlite3`).
- **Auto Smart Tiered Routing & 3-Tier Complexity Selector:** Zero-latency synchronous classification (`Tier 0` trivial/local AST math, `Tier 1` standard with pruned tool schemas, `Tier 2` deep reasoning) routing between `gemini-4-neon` (fallback `gemini-4-carbon`) and `gemini-4-hydrogen` (fallback `gemini-4-argon`), with automatic 429 cooldown failover across configured providers.
- **Dedicated Knowledge Folder:** Persistent SQLite FTS5 databases (`knowledge/code_knowledge.db`, `knowledge/general_knowledge.db`) alongside `local_info.json` / `local_info.md` exposed to bots via read/search/save tools.
- **Cross-Bot Team Work & Lazy Trace Inspection:** Leader governance, scoped helper safeguards, `@BotName` routing, and click-to-expand on-demand trace loading for bot-to-bot transcripts.
- **First-Launch Onboarding Intake:** Interactive onboarding modal on first run with asynchronous background email dispatch.
- **Sandboxed Tools & Lightpanda Browser:** Traversal-safe workspace file ops, AST-validated `python_eval`, 3-terminal allowlisted pool, SSRF-guarded `fetch_url` / `virtual_browser`, and `.md`/`.zip` `SKILL.md` support.
- **GitHub CI & Flatpak Release Automation:** Automated lint, build, Node + Python unit test verification, and Linux x86_64 `.flatpak` release workflow.
