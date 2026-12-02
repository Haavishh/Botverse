"""Dedicated Botverse Knowledge Folder manager:
- code_knowledge.db (SQLite WAL + FTS5 engineering/coding knowledge database)
- general_knowledge.db (SQLite WAL + FTS5 general technical/reasoning knowledge database)
- local_info.json & local_info.md (safe local OS, hardware, toolchains, and Botverse directories)
- code_knowledge.md & general_knowledge.md (human-readable exports inside the knowledge folder)
"""

from __future__ import annotations

import gc
import json
import os
import platform
import re
import shutil
import socket
import sqlite3
import sys
import threading
from contextlib import closing, contextmanager
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Iterator

from paths import (
    get_backups_dir,
    get_config_dir,
    get_knowledge_dir,
    get_models_dir,
    get_plugins_dir,
    get_skills_dir,
    get_workspaces_root,
)

_KNOWLEDGE_LOCK = threading.RLock()
_OPEN_CONNECTIONS: set[sqlite3.Connection] = set()

CODE_KNOWLEDGE_SEED: list[dict[str, str]] = [
    {
        "title": "Python SQLite WAL Mode and FTS5 Triggers",
        "topic": "database",
        "language": "python",
        "tags": "sqlite wal fts5 triggers busy_timeout python",
        "content": (
            "Enable WAL mode and bounded lock waits on every SQLite connection with "
            "`PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;`. "
            "Use FTS5 content-backed virtual tables (`content='entries', content_rowid='id', "
            "tokenize='porter unicode61'`) kept synchronized via AFTER INSERT/UPDATE/DELETE triggers, "
            "and always sanitize/quote user search terms before passing to `MATCH`."
        ),
    },
    {
        "title": "Node 22 Built-in node:sqlite DatabaseSync",
        "topic": "database",
        "language": "typescript",
        "tags": "node sqlite databasesync prepared statements wal",
        "content": (
            "Node 22 provides `DatabaseSync` in `node:sqlite` with zero native C++ build dependencies. "
            "Set `db.exec('PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;')`, use parameterized "
            "prepared statements (`db.prepare(...).get/all/run(...)`), and never interpolate user strings into SQL."
        ),
    },
    {
        "title": "Sandboxed Workspace Path Traversal Guard",
        "topic": "security",
        "language": "python,typescript",
        "tags": "sandbox path traversal resolve relative_to security",
        "content": (
            "Always reject null bytes (`\\x00`), strip leading slashes so relative inputs stay relative, "
            "resolve canonical absolute paths with `Path.resolve()` (Python) or `path.resolve()` (Node), "
            "and verify `resolved == base or resolved.is_relative_to(base)` before reading or writing any workspace file."
        ),
    },
    {
        "title": "SSRF Protection for Outbound HTTP Fetches",
        "topic": "security",
        "language": "python,typescript",
        "tags": "ssrf url validation loopback private ip metadata",
        "content": (
            "Before fetching arbitrary URLs, allow only `http:` and `https:` schemes, resolve hostnames cleanly, "
            "and block loopback (`127.0.0.0/8`, `::1`, `localhost`), link-local/cloud metadata (`169.254.0.0/16`), "
            "RFC1918 private subnets (`10.0.0.0/8`, `172.16.0.0/12`, `192.168.0.0/16`), and unique-local IPv6 (`fc00::/7`)."
        ),
    },
    {
        "title": "Cross-Platform Python Subprocesses (Windows & Linux)",
        "topic": "packaging",
        "language": "python",
        "tags": "windows exe subprocess create_no_window linux flatpak appimage",
        "content": (
            "Never use `shell=True` with untrusted arguments; pass explicit argument lists. On Windows GUI builds "
            "(`sys.platform == 'win32'`), pass `creationflags=subprocess.CREATE_NO_WINDOW` to suppress flashing console windows, "
            "and guard `sys.stdout`/`sys.stderr` when packaged as windowed `--noconsole` binaries."
        ),
    },
    {
        "title": "PyInstaller Data & WebView2 Packaging",
        "topic": "packaging",
        "language": "python",
        "tags": "pyinstaller windows exe certifi meipass edgechromium",
        "content": (
            "Resolve bundled static UI assets through `getattr(sys, '_MEIPASS', base_dir)` when frozen. "
            "Include `--collect-data certifi`, hidden imports for `webview.platforms.edgechromium` and `webview.platforms.winforms`, "
            "and ensure TLS SSL contexts use `certifi.where()` so HTTPS requests succeed in standalone executables."
        ),
    },
    {
        "title": "Linux AppImage & Flatpak Sandbox Rules",
        "topic": "packaging",
        "language": "linux",
        "tags": "appimage flatpak xdg desktop portals webkitgtk",
        "content": (
            "Store config and databases inside `XDG_CONFIG_HOME` or `~/.config/AppName` instead of read-only bundle paths. "
            "In Flatpak manifests, request `--share=network`, `--socket=wayland`/`x11`, and desktop portals "
            "(`org.freedesktop.portal.Desktop`, `org.freedesktop.portal.OpenURI`). On Linux WebKitGTK with iGPUs/drivers, "
            "keep a clean GPU fallback env toggle (`WEBKIT_DISABLE_DMABUF_RENDERER=1`) available."
        ),
    },
    {
        "title": "React + Express + Vite Full-Stack Dev Pattern",
        "topic": "architecture",
        "language": "typescript",
        "tags": "react vite express server tsx middleware port 3000",
        "content": (
            "Mount `vite.middlewares` inside a single Express HTTP server on port 3000 (`tsx server.ts` in dev) "
            "so `/api/*` REST endpoints and the React SPA share one origin without CORS headaches. "
            "In Vite builds, import Tailwind CSS v4 via `@import \"tailwindcss\";` in CSS rather than inline style bloat."
        ),
    },
    {
        "title": "Safe AST Math & Expression Evaluation",
        "topic": "security",
        "language": "python,typescript",
        "tags": "ast eval math security whitelist expression",
        "content": (
            "Never call `eval()` or `exec()` on user text. Parse arithmetic expressions into an AST, allow only "
            "numeric constants, unary/binary arithmetic operators, and an explicit whitelist of pure math functions "
            "(`sqrt`, `round`, `abs`, `sin`, `cos`, `log`, `mean`, `median`), rejecting attribute access, imports, and huge exponents."
        ),
    },
    {
        "title": "Bounded API Concurrency & Context Window Slicing",
        "topic": "performance",
        "language": "python,typescript",
        "tags": "semaphore concurrency token guard context window memory 4gb",
        "content": (
            "Bound parallel outbound LLM requests with `threading.BoundedSemaphore(2)` (or pool caps <= 2 on 4GB RAM systems) "
            "to keep memory and socket load flat during multi-bot Team Work. Slice chat history to the most recent 12 turns "
            "paired with a rolling summary to prevent quadratic token growth."
        ),
    },
    {
        "title": "Tiered Model Auto-Routing & Quota Cooldown Failover",
        "topic": "routing",
        "language": "python,typescript",
        "tags": "gemini neon hydrogen failover 429 cooldown rate limit",
        "content": (
            "Route trivial greetings/math to fast Tier 0 paths (`gemini-4-hydrogen` or local AST), standard coding turns to "
            "Tier 1 (`gemini-4-hydrogen` with intent-pruned tools), and Leader planning or complex multi-file architecture to "
            "Tier 2 (`gemini-4-neon` with `gemini-4-carbon` fallback). On HTTP 429/503, mark a short cooldown and rotate cleanly."
        ),
    },
    {
        "title": "Clean Git & Unit Test Verification Discipline",
        "topic": "testing",
        "language": "shell,python,typescript",
        "tags": "unittest node test tsc lint verify mocking http",
        "content": (
            "Run both Python `unittest` suites and TypeScript `tsc --noEmit` + `node --test` after edits. "
            "Mock outbound `_http_request` / `fetch` calls with deterministic fixtures so tests stay offline, fast, and flaky-free, "
            "and ensure SQLite test runs isolate temporary directories via env overrides or unique temp paths."
        ),
    },
]

GENERAL_KNOWLEDGE_SEED: list[dict[str, str]] = [
    {
        "title": "HTTP Status Codes & Rate-Limit Recovery",
        "domain": "networking",
        "tags": "http 200 400 401 403 404 429 500 503 backoff retry",
        "content": (
            "2xx indicates success; 400 malformed request; 401/403 authentication/authorization failure (do not blindly retry without key/permission fix); "
            "404 resource missing; 429 Too Many Requests (respect Retry-After / cooldown backoff and rotate providers); "
            "500/502/503/504 transient upstream failures suitable for bounded retry or fallback."
        ),
    },
    {
        "title": "ISO-8601 UTC Timestamps & Cross-Timezone Ordering",
        "domain": "data",
        "tags": "iso8601 utc timestamp datetime sorting timezone",
        "content": (
            "Store timestamps internally in UTC ISO-8601 (`YYYY-MM-DDTHH:MM:SSZ` or SQLite `datetime('now')`) so lexical and "
            "chronological comparisons agree across machines, and convert to the user's local timezone only at UI display time."
        ),
    },
    {
        "title": "Data Serialization Standards (JSON, YAML, CSV, Markdown)",
        "domain": "data",
        "tags": "json yaml csv markdown utf8 newline crlf lf",
        "content": (
            "Encode text files as UTF-8 without BOM; prefer LF (`\\n`) line endings in cross-platform repos. "
            "Use JSON for strict machine APIs (no trailing commas or comments), CSV with proper RFC 4180 quoting for tabular exports, "
            "and Markdown with fenced language tags for technical documentation."
        ),
    },
    {
        "title": "File Permissions, Executable Bits & Line Endings",
        "domain": "systems",
        "tags": "chmod shebang crlf lf permissions posix windows",
        "content": (
            "Shell scripts and AppImage binaries on Linux require `chmod +x` and LF endings (`#!/usr/bin/env bash`); "
            "Windows CRLF (`\\r\\n`) inside a Linux shebang causes `bad interpreter: No such file or directory`. "
            "Use `pathlib` / `path.join` instead of hardcoded `/` or `\\` separators."
        ),
    },
    {
        "title": "DNS, Localhost Bindings & TLS CA Trust",
        "domain": "networking",
        "tags": "dns localhost 127.0.0.1 0.0.0.0 tls ssl certifi",
        "content": (
            "`127.0.0.1` (`localhost`) accepts only loopback connections on the same machine, ideal for local Ollama servers and desktop bridges. "
            "HTTPS verification relies on system CA bundles or `certifi`; never disable TLS verification in production paths."
        ),
    },
    {
        "title": "Hardware Resource Budgeting (4GB-8GB RAM Machines)",
        "domain": "systems",
        "tags": "ram memory cpu threads concurrency quantization gguf",
        "content": (
            "Keep background worker concurrency small (1-2 workers on 4GB hosts), stream or truncate large file reads safely, "
            "avoid loading unnecessary tool schemas or full chat logs into prompts, and choose Q4_K_M / smaller context windows (`num_ctx`) for local GGUF models."
        ),
    },
    {
        "title": "Systematic Root-Cause Debugging Method",
        "domain": "reasoning",
        "tags": "debugging reproduce trace isolate fix verify",
        "content": (
            "1) Reproduce the exact failure and read the full stack trace/error line. "
            "2) Inspect the actual source files involved before forming hypotheses. "
            "3) Isolate whether the cause is schema, state, concurrency, or environment/path. "
            "4) Apply the smallest clean fix and re-run automated tests to confirm zero regressions."
        ),
    },
    {
        "title": "Team Delegation & Verification Standards",
        "domain": "workflow",
        "tags": "leader specialist delegation clarity concise evidence",
        "content": (
            "Break multi-part engineering tasks into focused goals with explicit file targets and acceptance criteria. "
            "Never report a file change, command output, or test pass from memory—inspect and run verification tools first, "
            "and summarize outcomes plainly without emojis or fabricated metrics."
        ),
    },
]


def _connect_kb(db_path: Path) -> sqlite3.Connection:
    db_path.parent.mkdir(parents=True, exist_ok=True)
    conn = sqlite3.connect(str(db_path), timeout=5.0, check_same_thread=False)
    conn.row_factory = sqlite3.Row
    with _KNOWLEDGE_LOCK:
        _OPEN_CONNECTIONS.add(conn)
    conn.execute("PRAGMA journal_mode=WAL")
    conn.execute("PRAGMA synchronous=NORMAL")
    conn.execute("PRAGMA busy_timeout=5000")
    return conn


@contextmanager
def _open_kb(db_path: Path) -> Iterator[sqlite3.Connection]:
    with closing(_connect_kb(db_path)) as conn:
        try:
            with conn:
                yield conn
        finally:
            with _KNOWLEDGE_LOCK:
                _OPEN_CONNECTIONS.discard(conn)


def close() -> None:
    """Close any open knowledge SQLite connections promptly (prevents Windows WinError 32)."""
    with _KNOWLEDGE_LOCK:
        conns = list(_OPEN_CONNECTIONS)
        _OPEN_CONNECTIONS.clear()
    for conn in conns:
        try:
            conn.close()
        except sqlite3.Error:
            pass
    gc.collect()


class KnowledgeManager:
    """Lifecycle helper exposing a .close() method for app shutdown and test teardown."""

    def ensure(self, refresh_local_info: bool = True) -> dict[str, Any]:
        return ensure_knowledge_bases(refresh_local_info=refresh_local_info)

    def close(self) -> None:
        close()


knowledge_manager = KnowledgeManager()


def _fts_query(raw: str) -> str:
    tokens = re.findall(r"[A-Za-z0-9_.-]{2,}", str(raw or ""))
    if not tokens:
        return ""
    seen: list[str] = []
    for tok in tokens[:8]:
        clean = tok.replace('"', "")
        if clean and clean.lower() not in {s.lower() for s in seen}:
            seen.append(clean)
    if not seen:
        return ""
    return " OR ".join(f'"{t}"' for t in seen)


def _read_memory_stats_mb() -> tuple[int | None, int | None]:
    total_mb: int | None = None
    free_mb: int | None = None
    try:
        if sys.platform.startswith("linux") and Path("/proc/meminfo").exists():
            raw = Path("/proc/meminfo").read_text(encoding="utf-8", errors="replace")
            m_total = re.search(r"^MemTotal:\s+(\d+)\s+kB", raw, re.MULTILINE)
            m_avail = re.search(r"^MemAvailable:\s+(\d+)\s+kB", raw, re.MULTILINE)
            m_free = re.search(r"^MemFree:\s+(\d+)\s+kB", raw, re.MULTILINE)
            if m_total:
                total_mb = int(int(m_total.group(1)) / 1024)
            avail_kb = m_avail or m_free
            if avail_kb:
                free_mb = int(int(avail_kb.group(1)) / 1024)
        elif sys.platform == "win32":
            import ctypes

            class MEMORYSTATUSEX(ctypes.Structure):
                _fields_ = [
                    ("dwLength", ctypes.c_ulong),
                    ("dwMemoryLoad", ctypes.c_ulong),
                    ("ullTotalPhys", ctypes.c_ulonglong),
                    ("ullAvailPhys", ctypes.c_ulonglong),
                    ("ullTotalPageFile", ctypes.c_ulonglong),
                    ("ullAvailPageFile", ctypes.c_ulonglong),
                    ("ullTotalVirtual", ctypes.c_ulonglong),
                    ("ullAvailVirtual", ctypes.c_ulonglong),
                    ("sullAvailExtendedVirtual", ctypes.c_ulonglong),
                ]

            mem = MEMORYSTATUSEX()
            mem.dwLength = ctypes.sizeof(MEMORYSTATUSEX)
            if ctypes.windll.kernel32.GlobalMemoryStatusEx(ctypes.byref(mem)):  # type: ignore[attr-defined]
                total_mb = int(mem.ullTotalPhys / (1024 * 1024))
                free_mb = int(mem.ullAvailPhys / (1024 * 1024))
    except Exception:
        pass
    return total_mb, free_mb


def collect_local_info() -> dict[str, Any]:
    """Collect safe, non-sensitive local environment info for bots."""
    now = datetime.now(timezone.utc)
    local_dt = datetime.now().astimezone()
    total_ram_mb, available_ram_mb = _read_memory_stats_mb()

    ws_root = get_workspaces_root()
    disk_free_gb: float | None = None
    disk_total_gb: float | None = None
    try:
        usage = shutil.disk_usage(ws_root)
        disk_total_gb = round(usage.total / (1024**3), 2)
        disk_free_gb = round(usage.free / (1024**3), 2)
    except OSError:
        pass

    cli_names = ("git", "python3", "python", "node", "npm", "ollama", "flatpak", "docker", "lightpanda")
    detected_tools: dict[str, str | None] = {}
    for cmd in cli_names:
        try:
            detected_tools[cmd] = shutil.which(cmd)
        except Exception:
            detected_tools[cmd] = None

    return {
        "updated_at_utc": now.isoformat(),
        "local_timezone": local_dt.tzname() or "Local",
        "utc_offset": str(local_dt.utcoffset() or ""),
        "os": {
            "platform": sys.platform,
            "system": platform.system(),
            "release": platform.release(),
            "machine": platform.machine(),
            "python_version": platform.python_version(),
        },
        "hardware": {
            "hostname": socket.gethostname(),
            "cpu_count": os.cpu_count() or 1,
            "total_ram_mb": total_ram_mb,
            "available_ram_mb": available_ram_mb,
            "workspace_disk_total_gb": disk_total_gb,
            "workspace_disk_free_gb": disk_free_gb,
        },
        "available_tools": {k: bool(v) for k, v in detected_tools.items()},
        "tool_paths": {k: v for k, v in detected_tools.items() if v},
        "botverse_folders": {
            "config_dir": str(get_config_dir()),
            "workspaces_root": str(ws_root),
            "knowledge_dir": str(get_knowledge_dir()),
            "shared_dir": str(get_config_dir() / "shared"),
            "skills_dir": str(get_skills_dir()),
            "plugins_dir": str(get_plugins_dir()),
            "models_dir": str(get_models_dir()),
            "backups_dir": str(get_backups_dir()),
        },
    }


def _render_local_info_markdown(info: dict[str, Any]) -> str:
    os_info = info.get("os") or {}
    hw = info.get("hardware") or {}
    avail = info.get("available_tools") or {}
    folders = info.get("botverse_folders") or {}
    installed = [k for k, v in avail.items() if v]
    missing = [k for k, v in avail.items() if not v]

    lines = [
        "# Local Environment & System Info",
        "",
        f"- **Updated (UTC):** {info.get('updated_at_utc', '')}",
        f"- **Timezone:** {info.get('local_timezone', '')} ({info.get('utc_offset', '')})",
        f"- **OS:** {os_info.get('system', '')} {os_info.get('release', '')} ({os_info.get('platform', '')} / {os_info.get('machine', '')})",
        f"- **Python:** {os_info.get('python_version', '')}",
        f"- **Hostname:** {hw.get('hostname', '')}",
        f"- **CPU Cores:** {hw.get('cpu_count', '')}",
        f"- **RAM (MB):** {hw.get('available_ram_mb', 'unknown')} available / {hw.get('total_ram_mb', 'unknown')} total",
        f"- **Workspace Disk Free (GB):** {hw.get('workspace_disk_free_gb', 'unknown')} / {hw.get('workspace_disk_total_gb', 'unknown')}",
        "",
        "## Detected Local Tools",
        f"- **Available:** {', '.join(installed) if installed else 'none detected'}",
        f"- **Not on PATH:** {', '.join(missing) if missing else 'none'}",
        "",
        "## Botverse Local Directories",
    ]
    for key, val in folders.items():
        lines.append(f"- **{key}:** `{val}`")
    lines.append("")
    lines.append("_Note: Sensitive credentials and API keys are never stored in this file._")
    return "\n".join(lines) + "\n"


def _render_code_markdown(rows: list[dict[str, Any]]) -> str:
    lines = [
        "# Botverse Code Knowledge Database (`code_knowledge.db`)",
        "",
        "Offline-first SQLite FTS5 reference indexed for coding, security, packaging, and architecture tasks.",
        "",
    ]
    for r in rows:
        lines.append(f"## {r['title']}")
        lines.append(f"- **Topic:** {r['topic']} | **Language:** {r['language']} | **Tags:** {r['tags']}")
        lines.append("")
        lines.append(str(r["content"]))
        lines.append("")
    return "\n".join(lines)


def _render_general_markdown(rows: list[dict[str, Any]]) -> str:
    lines = [
        "# Botverse General Knowledge Database (`general_knowledge.db`)",
        "",
        "Offline-first SQLite FTS5 reference indexed for networking, data formats, systems hygiene, and reasoning.",
        "",
    ]
    for r in rows:
        lines.append(f"## {r['title']}")
        lines.append(f"- **Domain:** {r['domain']} | **Tags:** {r['tags']}")
        lines.append("")
        lines.append(str(r["content"]))
        lines.append("")
    return "\n".join(lines)


def _init_code_db(db_path: Path) -> list[dict[str, Any]]:
    with _open_kb(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS code_entries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                topic TEXT NOT NULL DEFAULT 'general',
                language TEXT NOT NULL DEFAULT 'any',
                tags TEXT NOT NULL DEFAULT '',
                title TEXT NOT NULL UNIQUE,
                content TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'builtin',
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS code_entries_fts USING fts5(
                title,
                topic,
                language,
                tags,
                content,
                content='code_entries',
                content_rowid='id',
                tokenize='porter unicode61'
            );

            CREATE TRIGGER IF NOT EXISTS code_entries_ai AFTER INSERT ON code_entries BEGIN
                INSERT INTO code_entries_fts(rowid, title, topic, language, tags, content)
                VALUES (new.id, new.title, new.topic, new.language, new.tags, new.content);
            END;

            CREATE TRIGGER IF NOT EXISTS code_entries_ad AFTER DELETE ON code_entries BEGIN
                INSERT INTO code_entries_fts(code_entries_fts, rowid, title, topic, language, tags, content)
                VALUES ('delete', old.id, old.title, old.topic, old.language, old.tags, old.content);
            END;

            CREATE TRIGGER IF NOT EXISTS code_entries_au AFTER UPDATE ON code_entries BEGIN
                INSERT INTO code_entries_fts(code_entries_fts, rowid, title, topic, language, tags, content)
                VALUES ('delete', old.id, old.title, old.topic, old.language, old.tags, old.content);
                INSERT INTO code_entries_fts(rowid, title, topic, language, tags, content)
                VALUES (new.id, new.title, new.topic, new.language, new.tags, new.content);
            END;
            """
        )
        existing_count = conn.execute("SELECT COUNT(*) AS cnt FROM code_entries").fetchone()["cnt"]
        if existing_count == 0:
            for item in CODE_KNOWLEDGE_SEED:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO code_entries (topic, language, tags, title, content, source)
                    VALUES (?, ?, ?, ?, ?, 'builtin')
                    """,
                    (item["topic"], item["language"], item["tags"], item["title"], item["content"]),
                )
        rows = [
            dict(r)
            for r in conn.execute("SELECT id, topic, language, tags, title, content, source, updated_at FROM code_entries ORDER BY id ASC").fetchall()
        ]
        conn.commit()
    return rows


def _init_general_db(db_path: Path) -> list[dict[str, Any]]:
    with _open_kb(db_path) as conn:
        conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS general_entries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                domain TEXT NOT NULL DEFAULT 'general',
                tags TEXT NOT NULL DEFAULT '',
                title TEXT NOT NULL UNIQUE,
                content TEXT NOT NULL,
                source TEXT NOT NULL DEFAULT 'builtin',
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS general_entries_fts USING fts5(
                title,
                domain,
                tags,
                content,
                content='general_entries',
                content_rowid='id',
                tokenize='porter unicode61'
            );

            CREATE TRIGGER IF NOT EXISTS general_entries_ai AFTER INSERT ON general_entries BEGIN
                INSERT INTO general_entries_fts(rowid, title, domain, tags, content)
                VALUES (new.id, new.title, new.domain, new.tags, new.content);
            END;

            CREATE TRIGGER IF NOT EXISTS general_entries_ad AFTER DELETE ON general_entries BEGIN
                INSERT INTO general_entries_fts(general_entries_fts, rowid, title, domain, tags, content)
                VALUES ('delete', old.id, old.title, old.domain, old.tags, old.content);
            END;

            CREATE TRIGGER IF NOT EXISTS general_entries_au AFTER UPDATE ON general_entries BEGIN
                INSERT INTO general_entries_fts(general_entries_fts, rowid, title, domain, tags, content)
                VALUES ('delete', old.id, old.title, old.domain, old.tags, old.content);
                INSERT INTO general_entries_fts(rowid, title, domain, tags, content)
                VALUES (new.id, new.title, new.domain, new.tags, new.content);
            END;
            """
        )
        existing_count = conn.execute("SELECT COUNT(*) AS cnt FROM general_entries").fetchone()["cnt"]
        if existing_count == 0:
            for item in GENERAL_KNOWLEDGE_SEED:
                conn.execute(
                    """
                    INSERT OR IGNORE INTO general_entries (domain, tags, title, content, source)
                    VALUES (?, ?, ?, ?, 'builtin')
                    """,
                    (item["domain"], item["tags"], item["title"], item["content"]),
                )
        rows = [
            dict(r)
            for r in conn.execute("SELECT id, domain, tags, title, content, source, updated_at FROM general_entries ORDER BY id ASC").fetchall()
        ]
        conn.commit()
    return rows


def ensure_knowledge_bases(refresh_local_info: bool = True) -> dict[str, Any]:
    """Ensure knowledge folder contains code_knowledge.db, general_knowledge.db, and local_info.{json,md}."""
    with _KNOWLEDGE_LOCK:
        kdir = get_knowledge_dir()
        code_db = kdir / "code_knowledge.db"
        general_db = kdir / "general_knowledge.db"
        local_json_path = kdir / "local_info.json"
        local_md_path = kdir / "local_info.md"
        code_md_path = kdir / "code_knowledge.md"
        general_md_path = kdir / "general_knowledge.md"
        readme_path = kdir / "README.md"

        code_rows = _init_code_db(code_db)
        general_rows = _init_general_db(general_db)

        if not code_md_path.exists():
            code_md_path.write_text(_render_code_markdown(code_rows), encoding="utf-8")
        if not general_md_path.exists():
            general_md_path.write_text(_render_general_markdown(general_rows), encoding="utf-8")

        if refresh_local_info or not local_json_path.exists():
            info = collect_local_info()
            local_json_path.write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
            local_md_path.write_text(_render_local_info_markdown(info), encoding="utf-8")
        else:
            info = read_local_info()

        if not readme_path.exists():
            readme_path.write_text(
                "\n".join(
                    [
                        "# Botverse Knowledge Folder",
                        "",
                        "This folder stores shared offline knowledge databases and local environment info accessible to all bots:",
                        "",
                        "- `code_knowledge.db` (+ `code_knowledge.md`): SQLite FTS5 coding, security, architecture, and packaging database.",
                        "- `general_knowledge.db` (+ `general_knowledge.md`): SQLite FTS5 general technical, networking, and systems database.",
                        "- `local_info.json` (+ `local_info.md`): Safe local OS, CPU/RAM, disk, toolchains, and Botverse paths.",
                        "",
                    ]
                ),
                encoding="utf-8",
            )

        return {
            "knowledge_dir": str(kdir),
            "code_db_path": str(code_db),
            "general_db_path": str(general_db),
            "local_info_path": str(local_json_path),
            "code_entries_count": len(code_rows),
            "general_entries_count": len(general_rows),
            "local_info": info,
        }


def read_local_info() -> dict[str, Any]:
    kdir = get_knowledge_dir()
    local_json_path = kdir / "local_info.json"
    if not local_json_path.exists():
        return ensure_knowledge_bases(refresh_local_info=True)["local_info"]
    try:
        parsed = json.loads(local_json_path.read_text(encoding="utf-8"))
        if isinstance(parsed, dict):
            return parsed
    except Exception:
        pass
    info = collect_local_info()
    local_json_path.write_text(json.dumps(info, indent=2) + "\n", encoding="utf-8")
    return info


def add_knowledge_entry(
    scope: str,
    title: str,
    content: str,
    category: str = "general",
    language: str = "any",
    tags: str = "",
    source: str = "bot",
) -> dict[str, Any]:
    """Insert or update an entry in code_knowledge.db or general_knowledge.db."""
    ensure_knowledge_bases(refresh_local_info=False)
    clean_scope = str(scope or "general").strip().lower()
    clean_title = str(title or "").strip()[:200]
    clean_content = str(content or "").strip()[:8000]
    if not clean_title or not clean_content:
        raise ValueError("Both title and content are required.")

    kdir = get_knowledge_dir()
    with _KNOWLEDGE_LOCK:
        if clean_scope in ("code", "coding", "dev"):
            db_path = kdir / "code_knowledge.db"
            with _open_kb(db_path) as conn:
                conn.execute(
                    """
                    INSERT INTO code_entries (topic, language, tags, title, content, source, updated_at)
                    VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
                    ON CONFLICT(title) DO UPDATE SET
                        topic=excluded.topic,
                        language=excluded.language,
                        tags=excluded.tags,
                        content=excluded.content,
                        source=excluded.source,
                        updated_at=datetime('now')
                    """,
                    (category.strip() or "general", language.strip() or "any", tags.strip(), clean_title, clean_content, source),
                )
                rows = [
                    dict(r)
                    for r in conn.execute("SELECT id, topic, language, tags, title, content, source, updated_at FROM code_entries ORDER BY id ASC").fetchall()
                ]
                conn.commit()
            (kdir / "code_knowledge.md").write_text(_render_code_markdown(rows), encoding="utf-8")
            return {"scope": "code", "title": clean_title, "total_entries": len(rows)}

        db_path = kdir / "general_knowledge.db"
        with _open_kb(db_path) as conn:
            conn.execute(
                """
                INSERT INTO general_entries (domain, tags, title, content, source, updated_at)
                VALUES (?, ?, ?, ?, ?, datetime('now'))
                ON CONFLICT(title) DO UPDATE SET
                    domain=excluded.domain,
                    tags=excluded.tags,
                    content=excluded.content,
                    source=excluded.source,
                    updated_at=datetime('now')
                """,
                (category.strip() or "general", tags.strip(), clean_title, clean_content, source),
            )
            rows = [
                dict(r)
                for r in conn.execute("SELECT id, domain, tags, title, content, source, updated_at FROM general_entries ORDER BY id ASC").fetchall()
            ]
            conn.commit()
        (kdir / "general_knowledge.md").write_text(_render_general_markdown(rows), encoding="utf-8")
        return {"scope": "general", "title": clean_title, "total_entries": len(rows)}


def search_knowledge(query: str, scope: str = "all", limit: int = 8) -> list[dict[str, Any]]:
    """Search code_knowledge.db, general_knowledge.db, and local_info via FTS5 + fallback."""
    ensure_knowledge_bases(refresh_local_info=False)
    clean_scope = str(scope or "all").strip().lower()
    if clean_scope not in ("all", "code", "general", "local"):
        clean_scope = "all"
    max_items = max(1, min(30, int(limit or 8)))
    kdir = get_knowledge_dir()
    fts = _fts_query(query)
    results: list[dict[str, Any]] = []

    if clean_scope in ("all", "code"):
        with _open_kb(kdir / "code_knowledge.db") as conn:
            rows: list[sqlite3.Row] = []
            if fts:
                try:
                    rows = conn.execute(
                        """
                        SELECT c.id, c.topic, c.language, c.tags, c.title, c.content, c.source
                        FROM code_entries_fts f
                        JOIN code_entries c ON c.id = f.rowid
                        WHERE code_entries_fts MATCH ?
                        ORDER BY bm25(code_entries_fts) ASC
                        LIMIT ?
                        """,
                        (fts, max_items),
                    ).fetchall()
                except sqlite3.Error:
                    rows = []
            elif not str(query or "").strip():
                rows = conn.execute(
                    "SELECT id, topic, language, tags, title, content, source FROM code_entries ORDER BY id ASC LIMIT ?",
                    (max_items,),
                ).fetchall()
            if not rows and str(query or "").strip():
                like_q = f"%{str(query).strip()}%"
                rows = conn.execute(
                    """
                    SELECT id, topic, language, tags, title, content, source
                    FROM code_entries
                    WHERE title LIKE ? OR content LIKE ? OR tags LIKE ? OR topic LIKE ? OR language LIKE ?
                    LIMIT ?
                    """,
                    (like_q, like_q, like_q, like_q, like_q, max_items),
                ).fetchall()
            for r in rows:
                results.append(
                    {
                        "scope": "code",
                        "id": r["id"],
                        "category": f"{r['topic']} ({r['language']})",
                        "title": r["title"],
                        "content": r["content"],
                        "tags": r["tags"],
                    }
                )

    if clean_scope in ("all", "general"):
        with _open_kb(kdir / "general_knowledge.db") as conn:
            rows = []
            if fts:
                try:
                    rows = conn.execute(
                        """
                        SELECT g.id, g.domain, g.tags, g.title, g.content, g.source
                        FROM general_entries_fts f
                        JOIN general_entries g ON g.id = f.rowid
                        WHERE general_entries_fts MATCH ?
                        ORDER BY bm25(general_entries_fts) ASC
                        LIMIT ?
                        """,
                        (fts, max_items),
                    ).fetchall()
                except sqlite3.Error:
                    rows = []
            elif not str(query or "").strip():
                rows = conn.execute(
                    "SELECT id, domain, tags, title, content, source FROM general_entries ORDER BY id ASC LIMIT ?",
                    (max_items,),
                ).fetchall()
            if not rows and str(query or "").strip():
                like_q = f"%{str(query).strip()}%"
                rows = conn.execute(
                    """
                    SELECT id, domain, tags, title, content, source
                    FROM general_entries
                    WHERE title LIKE ? OR content LIKE ? OR tags LIKE ? OR domain LIKE ?
                    LIMIT ?
                    """,
                    (like_q, like_q, like_q, like_q, max_items),
                ).fetchall()
            for r in rows:
                results.append(
                    {
                        "scope": "general",
                        "id": r["id"],
                        "category": r["domain"],
                        "title": r["title"],
                        "content": r["content"],
                        "tags": r["tags"],
                    }
                )

    if clean_scope in ("all", "local"):
        q_low = str(query or "").lower()
        local_match = (
            clean_scope == "local"
            or not q_low.strip()
            or bool(
                re.search(
                    r"\b(?:local|system|os|linux|windows|ram|memory|cpu|disk|folder|path|timezone|python|node|git|ollama|environment|hardware)\b",
                    q_low,
                )
            )
        )
        if local_match:
            info = read_local_info()
            os_info = info.get("os") or {}
            hw = info.get("hardware") or {}
            avail = [k for k, v in (info.get("available_tools") or {}).items() if v]
            summary = (
                f"OS: {os_info.get('system')} {os_info.get('release')} ({os_info.get('machine')}), "
                f"Python {os_info.get('python_version')}; "
                f"CPU: {hw.get('cpu_count')} cores, RAM: {hw.get('available_ram_mb')}/{hw.get('total_ram_mb')} MB, "
                f"Workspace Disk Free: {hw.get('workspace_disk_free_gb')} GB; "
                f"Tools on PATH: {', '.join(avail) or 'none'}; "
                f"Knowledge dir: {(info.get('botverse_folders') or {}).get('knowledge_dir', '')}"
            )
            results.append(
                {
                    "scope": "local",
                    "id": 0,
                    "category": "local_info",
                    "title": "Local System, Toolchains & Botverse Folders",
                    "content": summary,
                    "tags": "os hardware ram cpu tools folders",
                }
            )

    return results[:max_items]


def format_local_info_brief() -> str:
    info = read_local_info()
    os_info = info.get("os") or {}
    hw = info.get("hardware") or {}
    avail = [k for k, v in (info.get("available_tools") or {}).items() if v]
    folders = info.get("botverse_folders") or {}
    return (
        f"OS: {os_info.get('system', '')} {os_info.get('release', '')} ({os_info.get('machine', '')}) | "
        f"Python {os_info.get('python_version', '')} | "
        f"CPU: {hw.get('cpu_count', '')} cores | RAM: {hw.get('available_ram_mb', '?')}/{hw.get('total_ram_mb', '?')} MB | "
        f"Disk Free: {hw.get('workspace_disk_free_gb', '?')} GB | "
        f"Installed CLIs: {', '.join(avail) or 'none'} | "
        f"Knowledge Folder: {folders.get('knowledge_dir', '')}"
    )
