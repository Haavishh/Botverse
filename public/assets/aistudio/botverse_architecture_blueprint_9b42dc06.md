# Botverse — System Architecture, Core Engine & Product Blueprint

## 1. Executive Vision & Design Philosophy
**Botverse** is a lightweight, local-first multi-agent AI desktop workspace engineered for resource-constrained Linux environments (such as older laptops with 4 GB RAM running Debian XFCE) without sacrificing modern visual polish or multi-agent capability.

Rather than relying on heavy Electron wrappers (~400–600 MB RAM idle) or bloated third-party frontend frameworks, Botverse pairs a native system WebKit view (`pywebview`) with a single-process Python backend and an embedded SQLite database. The target idle memory footprint is **~85 MB RAM** with **<2% CPU utilization**.

### Core Design Pillars
* **Zero-Bloat Native Footprint:** Pure Python standard library + minimal dependencies (`pywebview`, `httpx`, `pypdf`, `desktop-notifier`) paired with zero-dependency vanilla HTML/CSS/JS.
* **Blank-Slate Customizability:** Zero hardcoded personas, zero built-in starter bots, and zero emojis anywhere in the interface or generated outputs. Users define their own specialist agents from scratch.
* **Strict Free-Tier Guardrails:** First-class support for free cloud LLM APIs (Google Gemini, Groq, OpenRouter) and local inference servers (`llama.cpp` / Ollama), protected by per-key daily request caps, rate-limit cooldowns, and automatic failover rotation.
* **Ergonomic Low-Glare Interface:** A 3-column desktop agent layout inspired by GrokBot, calibrated with a soft graphite dark palette (`#121316` canvas, `#17181d` rail, `#e4e5e9` off-white text) to eliminate eye strain and halation during long sessions, alongside a warm light-mode toggle.

---

## 2. Core Technical Architecture

### A. Storage & Memory Layer (`db.py` & `paths.py`)
All application state lives in a single WAL-mode SQLite database (`~/.config/Botverse/memory.db`) with XDG-compliant directory isolation:
* **Relational Schema:**
  * `projects`: Isolated workspace directories under `~/BotverseWorkspace/<ProjectName>` so file operations stay scoped to the active project.
  * `bots`: User-defined specialist agents with custom system prompts, preferred API keys, and granular tool permissions.
  * `keys`: Multi-provider API key registry tracking `provider_type` (`gemini` vs. `openai_compat`), `base_url`, `model_id`, `daily_cap`, `used_today`, `cooldown_until`, and `is_free` flags.
  * `chats` & `messages`: Persistent conversation threads with rolling context compaction (`rolling_summary`) to keep token usage minimal over long sessions.
  * `jobs`: Persistent background scheduler table for one-off or recurring desktop reminders and automated agent routines.
  * `plugins`: Registry for custom webhook integrations.
* **Long-Term Semantic Recall (`SQLite FTS5`):**
  * A virtual `memories_fts` full-text search index synchronized via SQLite triggers (`AFTER INSERT` / `AFTER DELETE`) automatically retrieves relevant user facts and project decisions into the prompt context without requiring heavy vector databases or local embedding models.
* **One-Click Portability:** Native SQLite backup API (`src.backup(dst)`) exports clean, consistent snapshots on demand.

### B. Multi-Agent Orchestration & Routing Engine (`brain.py`)
The orchestration layer manages prompt assembly, tool execution, and multi-bot delegation:
1. **Direct `@Mention` Routing & Delegation:**
   * Users can address the active agent directly or route tasks inline using `@BotName` syntax.
   * Agents equipped with the `delegate` tool can hand off sub-tasks to other user-created specialist agents and synthesize their responses.
2. **Smart Key Auto-Detection & Failover:**
   * Automatically detects provider formats from key prefixes (`AIza...` for Google Gemini REST, `gsk_...` for Groq, `sk-or-...` for OpenRouter, or local endpoints).
   * Enforces `strict_free_only` mode so paid keys cannot be invoked accidentally.
   * Automatically rotates to the next eligible key on `HTTP 429` rate limits (applying a 60-second cooldown) or when a key reaches its `daily_cap`.
3. **Rolling Conversation Compaction:**
   * Once a thread exceeds 14 messages, older turns are compressed into a concise 4–6 bullet `rolling_summary`, keeping prompt payloads small, fast, and within free-tier context limits.

### C. Sandboxed Tooling & Extensibility (`plugins.py`)
Every bot can be granted or restricted from specific capabilities:
* **Workspace-Scoped File Operations (`files`):** List, read, and write files strictly sandboxed inside the active project directory (preventing directory traversal outside the workspace).
* **Lightweight Web Research (`web_search` & `fetch_url`):** Zero-API-key HTML search and clean text extraction for real-time documentation lookups.
* **Sandboxed Terminal & AST-Checked Python (`terminal` & `python_eval`):** Controlled shell execution inside the active project folder and an AST-validated math/logic evaluator that blocks dangerous system imports.
* **Document & Code Attachments:** Native ingestion of `.pdf` files (via `pypdf`) and plain-text/source files directly into the conversation context.
* **Drop-In Markdown Skills & Python Plugins:**
  * `.md` files in `~/.config/Botverse/skills/` act as persistent global rules injected into agent system prompts.
  * `.py` modules in `~/.config/Botverse/plugins/` exposing `PLUGIN_NAME` and `run(args, workspace)` automatically register as callable agent tools.

---

## 3. User Interface & Procedural Avatar System (`ui/index.html`)

### A. 3-Column GrokBot-Inspired Layout
1. **Left Navigation Rail:**
   * Instant agent search filter and `Ctrl+K` quick-new-chat shortcut.
   * Dynamic agent roster showing live status, active thread preview, and `+ Bot` creation trigger.
   * Inline `+ Folder` project creator that provisions isolated workspace directories directly from the sidebar.
   * Quick-access footer links for *Automations*, *Skills & Memory*, theme switching, and the *Settings* modal.
2. **Center Conversation Canvas:**
   * Clean header displaying the active agent, procedural avatar, project path badge, live API key/model pill, *Forever Email* (`mailto:`) quick-compose trigger, and right-drawer toggle.
   * Distinct user message bubbles paired with structured assistant response cards featuring `✓ Tool` execution badges, one-click message/code-block copy buttons, and model trace metadata.
   * Floating pill composer bar with file attachment chips and auto-expanding input.
3. **Right Inspector Drawer ("Computer" & "Routines"):**
   * Displays the active project's filesystem path, one-click database backup, memory manager shortcut, verbosity controls (*Concise* / *Detailed* / *Free-Only*), and live scheduled routines.
4. **Centered Settings Modal:**
   * Unified modal with dedicated panes for *Connections* (1-step API key paste + auto-test), *Agents & Bots*, *Routines*, *Skills*, *Memory*, and *General* preferences.

### B. Procedural 2D SVG Avatar Engine
To achieve expressive, fluid motion on low-power integrated graphics without WebGL or 3D libraries:
* **Signed Distance Function (SDF) Morphing:** Each agent avatar is rendered as a lightweight 20-point closed Catmull-Rom spline SVG path driven by procedural SDF target radii that morph smoothly across three behavioral states (`idle`, `working`, and `waiting`).
* **Damped Spring Physics:** Each radial control point is governed by a spring-damper simulation (`F = -kx - cv`), producing an organic, jelly-like wobble during state transitions.
* **Pseudo-3D Rodrigues Gaze Tracking:** The avatar's eyes sit on a virtual 3D sphere projected onto the 2D SVG plane using **Rodrigues' rotation formula**, smoothly tracking cursor movement and executing procedural blink cycles while keeping rendering locked to the compositor thread.

---

## 4. Development & Expansion Roadmap
1. **Core Stability & Key Verification:** Validate single-step API key onboarding across Gemini, Groq, and OpenRouter free tiers alongside local `llama.cpp` endpoints.
2. **Custom Specialist Workflows:** Define dedicated user agents (e.g., code architecture, research synthesis, media scripting) and attach targeted `.md` rule files.
3. **Custom Python Plugin Ecosystem:** Extend `~/.config/Botverse/plugins/` with domain-specific local utilities (such as media processing, transcript extraction, or Git automation) as concrete project needs emerge.