# Changelog

All notable changes to **Botverse** are documented in this file.

## [1.0.0] - 2026-12-01

### Added
- **Dual Local-First Runtimes:** Full parity between the Web runtime (`server.ts`, React + Express + `node:sqlite`) and Native Linux Desktop runtime (`botverse_desktop/`, Python + `pywebview` + `sqlite3`).
- **Auto Smart Tiered Routing & 3-Tier Complexity Selector:** Zero-latency synchronous classification (`Tier 0` trivial/local AST math, `Tier 1` standard with pruned tool schemas, `Tier 2` deep reasoning) routing between `gemini-4-neon` (fallback `gemini-4-carbon`) and `gemini-4-hydrogen` (fallback `gemini-4-argon`), with automatic 429 cooldown failover across configured providers.
- **Dedicated Knowledge Folder:** Persistent SQLite FTS5 databases (`knowledge/code_knowledge.db`, `knowledge/general_knowledge.db`) alongside `local_info.json` / `local_info.md` exposed to bots via read/search/save tools.
- **Cross-Bot Team Work & Lazy Trace Inspection:** Leader governance, scoped helper safeguards, `@BotName` routing, and click-to-expand on-demand trace loading for bot-to-bot transcripts.
- **First-Launch Onboarding Intake:** Interactive onboarding modal on first run with asynchronous background email dispatch.
- **Sandboxed Tools & Lightpanda Browser:** Traversal-safe workspace file ops, AST-validated `python_eval`, 3-terminal allowlisted pool, SSRF-guarded `fetch_url` / `virtual_browser`, and `.md`/`.zip` `SKILL.md` support.
- **GitHub CI & Flatpak Release Automation:** Automated lint, build, Node + Python unit test verification, and Linux x86_64 `.flatpak` release workflow.
