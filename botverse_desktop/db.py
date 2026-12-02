"""WAL-mode SQLite persistence with FTS5 semantic memory and native online backup."""

from __future__ import annotations

import json
import os
import random
import re
import secrets
import sqlite3
import threading
import time
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

from paths import (
    count_workspace_disk_entries,
    ensure_project_workspace,
    get_backups_dir,
    get_db_path,
    get_workspaces_root,
    move_project_workspace_dir,
    normalize_dropped_folder_path,
    permanently_delete_project_dir,
    read_project_manifest,
    resolve_dedicated_project_folder,
    sanitize_folder_name,
    write_project_manifest,
)
from vault import LocalKeyVault, infer_vault_family, mask_secret_hint

_DB_LOCK = threading.RLock()


def _utc_today() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


PROVIDER_MODEL_PRESETS: dict[str, list[dict[str, str]]] = {
    "gemini": [
        {"model_id": "gemini-4-hydrogen", "label": "Gemini 4 Hydrogen (Fast & Balanced)"},
        {"model_id": "gemini-3.1-flash-lite", "label": "Gemini 3.1 Flash-Lite (Low Latency)"},
        {"model_id": "gemini-4-neon", "label": "Gemini 4 Neon (Deep Reasoning)"},
        {"model_id": "gemini-2.5-pro", "label": "Gemini 2.5 Pro"},
        {"model_id": "gemini-2.5-flash", "label": "Gemini 2.5 Flash"},
    ],
    "openrouter": [
        {"model_id": "openrouter/free", "label": "OpenRouter Auto (Free Router)"},
        {"model_id": "nvidia/nemotron-3-ultra-550b-a55b:free", "label": "Nemotron 3 Ultra 550B (Free)"},
        {"model_id": "nvidia/nemotron-3.5-lightning:free", "label": "Nemotron 3.5 Lightning (Free)"},
        {"model_id": "recursive/flint-v1.0:free", "label": "Recursive Flint v1.0 (Free)"},
        {"model_id": "meta-llama/llama-3.3-70b-instruct:free", "label": "Llama 3.3 70B Instruct (Free)"},
        {"model_id": "qwen/qwen-2.5-coder-32b-instruct:free", "label": "Qwen 2.5 Coder 32B (Free)"},
        {"model_id": "deepseek/deepseek-r1:free", "label": "DeepSeek R1 (Free)"},
    ],
    "groq": [
        {"model_id": "llama-3.3-70b-versatile", "label": "Llama 3.3 70B Versatile"},
        {"model_id": "llama-3.1-8b-instant", "label": "Llama 3.1 8B Instant"},
        {"model_id": "qwen-2.5-coder-32b", "label": "Qwen 2.5 Coder 32B"},
        {"model_id": "deepseek-r1-distill-llama-70b", "label": "DeepSeek R1 Distill Llama 70B"},
        {"model_id": "mixtral-8x7b-32768", "label": "Mixtral 8x7B 32k"},
    ],
    "local": [
        {"model_id": "llama3.2:3b", "label": "Llama 3.2 3B (Local)"},
        {"model_id": "qwen2.5-coder:7b", "label": "Qwen 2.5 Coder 7B (Local)"},
        {"model_id": "deepseek-r1:7b", "label": "DeepSeek R1 7B (Local)"},
        {"model_id": "mistral:7b", "label": "Mistral 7B (Local)"},
        {"model_id": "phi4:14b", "label": "Phi-4 14B (Local)"},
    ],
    "openai_compat": [
        {"model_id": "gpt-4o-mini", "label": "GPT-4o Mini"},
        {"model_id": "gpt-4o", "label": "GPT-4o"},
    ],
}


def get_provider_family_for_row(provider: dict[str, Any] | None) -> str:
    if not provider:
        return "gemini"
    family = infer_vault_family(provider)
    if family == "ollama" or str(provider.get("provider_type") or "") == "local":
        return "local"
    if family in PROVIDER_MODEL_PRESETS:
        return family
    ptype = str(provider.get("provider_type") or "")
    return ptype if ptype in PROVIDER_MODEL_PRESETS else "openai_compat"


class BotverseDB:
    """Thread-safe single-process SQLite WAL + FTS5 storage layer."""

    def __init__(self, db_path: Path | None = None) -> None:
        self.db_path = db_path or get_db_path()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.vault = LocalKeyVault(self.db_path.parent)
        self.conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        self.current_boot: dict[str, Any] = {}
        self._active_bot_turns: dict[int, int] = {}
        with _DB_LOCK:
            self._configure_pragmas()
            self._init_schema()
            self._seed_defaults()
            self._migrate_bots_table()
            self._migrate_plaintext_keys_to_vault()
            self.current_boot = self._record_fresh_boot_locked()
            self.run_daily_terminal_summary_sweep()

    def _migrate_plaintext_keys_to_vault(self) -> None:
        rows = self.conn.execute(
            "SELECT id, label, provider_type, env_var_name, base_url, api_key_secret FROM keys WHERE TRIM(api_key_secret) != ''"
        ).fetchall()
        if not rows:
            return
        for r in rows:
            secret = str(r["api_key_secret"] or "").strip()
            if not secret:
                continue
            self.vault.set_provider_override(int(r["id"]), secret)
            family = infer_vault_family(dict(r))
            if family and family != "ollama":
                status = next((x for x in self.vault.get_status() if x["provider"] == family), None)
                if status and not status.get("configured"):
                    try:
                        self.vault.set_credential(family, api_key=secret)
                    except ValueError:
                        pass
        self.conn.execute("UPDATE keys SET api_key_secret = '' WHERE TRIM(api_key_secret) != ''")
        self.conn.commit()

    def _configure_pragmas(self) -> None:
        self.conn.execute("PRAGMA busy_timeout = 5000;")
        self.conn.execute("PRAGMA journal_mode = WAL;")
        self.conn.execute("PRAGMA foreign_keys = ON;")
        self.conn.execute("PRAGMA synchronous = NORMAL;")
        # Cap SQLite page cache to ~4 MB to stay comfortably under 85-120 MB total RAM
        self.conn.execute("PRAGMA cache_size = -4000;")

    def _init_schema(self) -> None:
        self.conn.executescript(
            """
            CREATE TABLE IF NOT EXISTS projects (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                folder_name TEXT NOT NULL UNIQUE,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS keys (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                label TEXT NOT NULL,
                provider_type TEXT NOT NULL CHECK(provider_type IN ('gemini', 'openai_compat', 'local')),
                env_var_name TEXT NOT NULL DEFAULT '',
                api_key_secret TEXT NOT NULL DEFAULT '',
                base_url TEXT NOT NULL DEFAULT '',
                model_id TEXT NOT NULL,
                daily_cap INTEGER NOT NULL DEFAULT 250,
                max_tokens INTEGER NOT NULL DEFAULT 0,
                used_today INTEGER NOT NULL DEFAULT 0,
                last_reset_date TEXT NOT NULL DEFAULT '',
                cooldown_until INTEGER NOT NULL DEFAULT 0,
                is_free INTEGER NOT NULL DEFAULT 1,
                priority INTEGER NOT NULL DEFAULT 10,
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS bots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER NOT NULL DEFAULT 1 REFERENCES projects(id) ON DELETE CASCADE,
                name TEXT NOT NULL,
                description TEXT NOT NULL DEFAULT '',
                system_prompt TEXT NOT NULL DEFAULT '',
                personality TEXT NOT NULL DEFAULT 'neutral',
                provider_id INTEGER REFERENCES keys(id) ON DELETE SET NULL,
                model_override TEXT NOT NULL DEFAULT '',
                pending_provider_id INTEGER REFERENCES keys(id) ON DELETE SET NULL,
                pending_model_override TEXT,
                has_pending_switch INTEGER NOT NULL DEFAULT 0,
                tools_json TEXT NOT NULL DEFAULT '["files","memory","python_eval"]',
                accent_hue INTEGER NOT NULL DEFAULT 218,
                avatar_seed INTEGER NOT NULL DEFAULT 17,
                role_tier TEXT NOT NULL DEFAULT 'Specialist',
                team_label TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS chats (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                bot_id INTEGER NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
                project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                title TEXT NOT NULL DEFAULT 'New Conversation',
                rolling_summary TEXT NOT NULL DEFAULT '',
                handover_summary TEXT NOT NULL DEFAULT '',
                last_handover_at TEXT,
                compacted_count INTEGER NOT NULL DEFAULT 0,
                updated_at TEXT NOT NULL DEFAULT (datetime('now')),
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS messages (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
                role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
                sender_bot_id INTEGER REFERENCES bots(id) ON DELETE SET NULL,
                sender_bot_name TEXT,
                content TEXT NOT NULL,
                tools_used_json TEXT NOT NULL DEFAULT '[]',
                attachments_json TEXT NOT NULL DEFAULT '[]',
                model_trace TEXT NOT NULL DEFAULT '',
                selected_tier TEXT NOT NULL DEFAULT '',
                active_tools_json TEXT NOT NULL DEFAULT '[]',
                routed_model TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS memories (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
                bot_id INTEGER REFERENCES bots(id) ON DELETE SET NULL,
                fact TEXT NOT NULL,
                category TEXT NOT NULL DEFAULT 'general',
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
                fact,
                category,
                content='memories',
                content_rowid='id'
            );

            CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
                INSERT INTO memories_fts(rowid, fact, category)
                VALUES (new.id, new.fact, new.category);
            END;

            CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
                INSERT INTO memories_fts(memories_fts, rowid, fact, category)
                VALUES ('delete', old.id, old.fact, old.category);
            END;

            CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
                INSERT INTO memories_fts(memories_fts, rowid, fact, category)
                VALUES ('delete', old.id, old.fact, old.category);
                INSERT INTO memories_fts(rowid, fact, category)
                VALUES (new.id, new.fact, new.category);
            END;

            CREATE TABLE IF NOT EXISTS jobs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                bot_id INTEGER NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
                project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                title TEXT NOT NULL,
                prompt TEXT NOT NULL,
                schedule_type TEXT NOT NULL CHECK(schedule_type IN ('once', 'interval')) DEFAULT 'interval',
                interval_minutes INTEGER NOT NULL DEFAULT 60,
                next_run_at TEXT NOT NULL,
                last_run_at TEXT,
                last_output TEXT NOT NULL DEFAULT '',
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS plugins (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                name TEXT NOT NULL UNIQUE,
                description TEXT NOT NULL DEFAULT '',
                webhook_url TEXT NOT NULL,
                method TEXT NOT NULL CHECK(method IN ('GET', 'POST')) DEFAULT 'POST',
                enabled INTEGER NOT NULL DEFAULT 1,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS settings (
                key TEXT PRIMARY KEY,
                value TEXT NOT NULL
            );

            CREATE TABLE IF NOT EXISTS active_tasks (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                bot_id INTEGER NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
                chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
                project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                goal TEXT NOT NULL,
                status TEXT NOT NULL CHECK(status IN ('running', 'done', 'stopped', 'error')) DEFAULT 'running',
                progress_note TEXT NOT NULL DEFAULT 'Starting...',
                control_signal TEXT NOT NULL DEFAULT 'run' CHECK(control_signal IN ('run', 'stop')),
                inbox_notes_json TEXT NOT NULL DEFAULT '[]',
                result TEXT NOT NULL DEFAULT '',
                model_trace TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS app_boots (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                boot_uid TEXT NOT NULL UNIQUE,
                boot_date TEXT NOT NULL,
                started_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS terminal_history (
                id TEXT PRIMARY KEY,
                project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                boot_id INTEGER NOT NULL REFERENCES app_boots(id) ON DELETE CASCADE,
                terminal_id INTEGER NOT NULL CHECK(terminal_id IN (1, 2, 3)),
                bot_name TEXT NOT NULL DEFAULT 'User',
                command TEXT NOT NULL,
                cwd TEXT NOT NULL DEFAULT '',
                output_excerpt TEXT NOT NULL DEFAULT '',
                error TEXT,
                queued_ms INTEGER NOT NULL DEFAULT 0,
                duration_ms INTEGER NOT NULL DEFAULT 0,
                finished_at TEXT NOT NULL DEFAULT (datetime('now')),
                day_key TEXT NOT NULL
            );

            CREATE INDEX IF NOT EXISTS idx_terminal_history_proj_boot ON terminal_history(project_id, boot_id, finished_at DESC);
            CREATE INDEX IF NOT EXISTS idx_terminal_history_day ON terminal_history(project_id, day_key);

            CREATE TABLE IF NOT EXISTS terminal_boot_summaries (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                boot_id INTEGER NOT NULL REFERENCES app_boots(id) ON DELETE CASCADE,
                summary_date TEXT NOT NULL,
                boot_started_at TEXT NOT NULL,
                command_count INTEGER NOT NULL DEFAULT 0,
                error_count INTEGER NOT NULL DEFAULT 0,
                bullets_json TEXT NOT NULL DEFAULT '[]',
                summary_markdown TEXT NOT NULL DEFAULT '',
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                UNIQUE(project_id, boot_id, summary_date)
            );

            CREATE INDEX IF NOT EXISTS idx_term_boot_summaries_proj ON terminal_boot_summaries(project_id, summary_date DESC, id DESC);

            CREATE TABLE IF NOT EXISTS search_history (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
                scope TEXT NOT NULL DEFAULT 'memory',
                query TEXT NOT NULL,
                result_count INTEGER NOT NULL DEFAULT 0,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE INDEX IF NOT EXISTS idx_search_history_created ON search_history(created_at DESC, id DESC);
            CREATE INDEX IF NOT EXISTS idx_search_history_scope ON search_history(scope, project_id, created_at DESC);

            CREATE TABLE IF NOT EXISTS agent_metrics (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                bot_id INTEGER REFERENCES bots(id) ON DELETE SET NULL,
                bot_name TEXT NOT NULL,
                provider_id INTEGER,
                provider_label TEXT NOT NULL DEFAULT '',
                model_id TEXT NOT NULL DEFAULT '',
                source TEXT NOT NULL DEFAULT 'chat',
                latency_ms INTEGER NOT NULL DEFAULT 0,
                prompt_tokens INTEGER NOT NULL DEFAULT 0,
                completion_tokens INTEGER NOT NULL DEFAULT 0,
                total_tokens INTEGER NOT NULL DEFAULT 0,
                tokens_estimated INTEGER NOT NULL DEFAULT 0,
                tools_count INTEGER NOT NULL DEFAULT 0,
                status TEXT NOT NULL DEFAULT 'ok',
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE INDEX IF NOT EXISTS idx_agent_metrics_proj_time ON agent_metrics(project_id, created_at DESC, id DESC);
            CREATE INDEX IF NOT EXISTS idx_agent_metrics_bot ON agent_metrics(bot_id, project_id);

            CREATE TABLE IF NOT EXISTS project_governance (
                project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
                leader_bot_id INTEGER REFERENCES bots(id) ON DELETE SET NULL,
                leader_rules TEXT NOT NULL DEFAULT '1. Stay strictly aligned with the user objective.\n2. Do not take unrequested destructive actions.\n3. Verify assumptions and report concise findings back to the Leader.',
                governance_mode TEXT NOT NULL DEFAULT 'leader_controlled' CHECK(governance_mode IN ('leader_controlled', 'designated_bot')),
                designated_bot_id INTEGER REFERENCES bots(id) ON DELETE SET NULL,
                helper_bot_id INTEGER REFERENCES bots(id) ON DELETE SET NULL,
                helper_scope_mode TEXT NOT NULL DEFAULT 'entire_project' CHECK(helper_scope_mode IN ('entire_project', 'specific_range')),
                helper_range_json TEXT NOT NULL DEFAULT '[]',
                team_work_enabled INTEGER NOT NULL DEFAULT 1,
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS team_work_runs (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
                chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
                leader_bot_id INTEGER REFERENCES bots(id) ON DELETE SET NULL,
                helper_bot_id INTEGER REFERENCES bots(id) ON DELETE SET NULL,
                goal TEXT NOT NULL,
                status TEXT NOT NULL DEFAULT 'running' CHECK(status IN ('running', 'paused', 'done', 'stopped', 'error')),
                max_turns INTEGER NOT NULL DEFAULT 6,
                current_turn INTEGER NOT NULL DEFAULT 0,
                active_bot_id INTEGER REFERENCES bots(id) ON DELETE SET NULL,
                active_bot_name TEXT,
                transcript_json TEXT NOT NULL DEFAULT '[]',
                created_at TEXT NOT NULL DEFAULT (datetime('now')),
                updated_at TEXT NOT NULL DEFAULT (datetime('now'))
            );

            CREATE TABLE IF NOT EXISTS onboarding_submissions (
                id INTEGER PRIMARY KEY AUTOINCREMENT,
                recipient TEXT NOT NULL,
                answers_json TEXT NOT NULL,
                compiled_subject TEXT NOT NULL,
                compiled_text TEXT NOT NULL,
                compiled_markdown TEXT NOT NULL,
                delivery_status TEXT NOT NULL DEFAULT 'queued' CHECK(delivery_status IN ('queued', 'sent', 'failed')),
                delivery_transport TEXT NOT NULL DEFAULT '',
                delivery_error TEXT NOT NULL DEFAULT '',
                sent_at TEXT,
                created_at TEXT NOT NULL DEFAULT (datetime('now'))
            );
            CREATE INDEX IF NOT EXISTS idx_onboarding_status ON onboarding_submissions(delivery_status, id DESC);
            """
        )
        proj_cols = {str(r["name"]) for r in self.conn.execute("PRAGMA table_info(projects)").fetchall()}
        if "custom_path" not in proj_cols:
            self.conn.execute("ALTER TABLE projects ADD COLUMN custom_path TEXT NOT NULL DEFAULT ''")
        cols = {str(r["name"]) for r in self.conn.execute("PRAGMA table_info(keys)").fetchall()}
        if "max_tokens" not in cols:
            self.conn.execute("ALTER TABLE keys ADD COLUMN max_tokens INTEGER NOT NULL DEFAULT 0")
        chat_cols = {str(r["name"]) for r in self.conn.execute("PRAGMA table_info(chats)").fetchall()}
        if "handover_summary" not in chat_cols:
            self.conn.execute("ALTER TABLE chats ADD COLUMN handover_summary TEXT NOT NULL DEFAULT ''")
        if "last_handover_at" not in chat_cols:
            self.conn.execute("ALTER TABLE chats ADD COLUMN last_handover_at TEXT")
        msg_cols = {str(r["name"]) for r in self.conn.execute("PRAGMA table_info(messages)").fetchall()}
        if "selected_tier" not in msg_cols:
            self.conn.execute("ALTER TABLE messages ADD COLUMN selected_tier TEXT NOT NULL DEFAULT ''")
        if "active_tools_json" not in msg_cols:
            self.conn.execute("ALTER TABLE messages ADD COLUMN active_tools_json TEXT NOT NULL DEFAULT '[]'")
        if "routed_model" not in msg_cols:
            self.conn.execute("ALTER TABLE messages ADD COLUMN routed_model TEXT NOT NULL DEFAULT ''")
        self.conn.execute(
            """
            UPDATE active_tasks
            SET status = 'stopped',
                progress_note = 'Interrupted by restart',
                updated_at = datetime('now')
            WHERE status = 'running'
            """
        )
        self.conn.commit()

    def _seed_defaults(self) -> None:
        # Ensure Default workspace folder exists (ZERO starter bots — strictly blank-slate!)
        row = self.conn.execute("SELECT id, folder_name FROM projects ORDER BY id ASC LIMIT 1").fetchone()
        if row is None:
            ensure_project_workspace("Default")
            cur = self.conn.execute("INSERT INTO projects (name, folder_name) VALUES (?, ?)", ("Default", "Default"))
            default_project_id = int(cur.lastrowid)
        else:
            default_project_id = int(row["id"])
            ensure_project_workspace(str(row["folder_name"]))

        key_count = int(self.conn.execute("SELECT COUNT(*) AS c FROM keys").fetchone()["c"])
        if key_count == 0:
            today = _utc_today()
            self.conn.executemany(
                """
                INSERT INTO keys (
                    label, provider_type, env_var_name, base_url, model_id,
                    daily_cap, used_today, last_reset_date, cooldown_until, is_free, priority, enabled
                ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, 1)
                """,
                [
                    (
                        "Gemini Hydrogen",
                        "gemini",
                        "GEMINI_API_KEY",
                        "https://generativelanguage.googleapis.com",
                        "gemini-4-hydrogen",
                        250,
                        today,
                        1,
                        1,
                    ),
                    (
                        "Gemini Flash-Lite",
                        "gemini",
                        "GEMINI_API_KEY",
                        "https://generativelanguage.googleapis.com",
                        "gemini-3.1-flash-lite",
                        500,
                        today,
                        1,
                        2,
                    ),
                    (
                        "Gemini Neon",
                        "gemini",
                        "GEMINI_API_KEY",
                        "https://generativelanguage.googleapis.com",
                        "gemini-4-neon",
                        100,
                        today,
                        0,
                        3,
                    ),
                ],
            )

        today = _utc_today()
        openrouter_profiles = [
            ("OpenRouter Auto", "OPENROUTER_API_KEY", "openrouter/free", 4),
            ("Nemotron 3 Ultra 550B", "OPENROUTER_API_KEY", "nvidia/nemotron-3-ultra-550b-a55b:free", 5),
            ("Nemotron 3.5 Lightning", "OPENROUTER_API_KEY_2", "nvidia/nemotron-3.5-lightning:free", 6),
            ("Recursive Flint v1.0", "OPENROUTER_API_KEY_3", "recursive/flint-v1.0:free", 7),
        ]
        for label, env_var, model_id, prio in openrouter_profiles:
            exists = self.conn.execute("SELECT id FROM keys WHERE model_id = ? LIMIT 1", (model_id,)).fetchone()
            if not exists:
                self.conn.execute(
                    """
                    INSERT INTO keys (
                        label, provider_type, env_var_name, base_url, model_id,
                        daily_cap, used_today, last_reset_date, cooldown_until, is_free, priority, enabled
                    ) VALUES (?, 'openai_compat', ?, 'https://openrouter.ai/api/v1', ?, 200, 0, ?, 0, 1, ?, 1)
                    """,
                    (label, env_var, model_id, today, prio),
                )

        label_cleanups = [
            ("Gemini Hydrogen", "Gemini Hydrogen (Free)"),
            ("Gemini Flash-Lite", "Gemini Flash Lite (Failover)"),
            ("Gemini Flash-Lite", "Gemini Flash Lite (Subagent / Failover)"),
            ("Gemini Neon", "Gemini Neon (Pro Tier)"),
            ("OpenRouter Auto", "OpenRouter Free Router"),
            ("Nemotron 3 Ultra 550B", "Nemotron 3 Ultra 550B (Free)"),
            ("Nemotron 3.5 Lightning", "Nemotron 3.5 Lightning (Free)"),
            ("Recursive Flint v1.0", "Recursive Flint v1.0 (Free)"),
        ]
        self.conn.executemany("UPDATE keys SET label = ? WHERE label = ?", label_cleanups)

        defaults = {
            "theme": "dark",
            "workspace_bg": "default",
            "workspace_bg_color": "#121316",
            "font_family": "default",
            "verbosity": "concise",
            "strict_free_only": "false",
            "active_project_id": str(default_project_id),
            "user_email": "",
            "max_output_tokens": "0",
            "local_max_ram_mb": "4096",
            "local_max_concurrent": "1",
            "gpu_mode": "auto",
            "sound_effects": "true",
            "sound_volume": "55",
            "local_fast_answer": "true",
            "first_launch_completed": "false",
            "first_launch_completed_at": "",
        }
        self.conn.executemany(
            "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)",
            list(defaults.items()),
        )
        self.conn.commit()

    @staticmethod
    def _sanitize_workspace_bg(raw: Any) -> str:
        val = str(raw or "default").strip().lower()
        return val if val in ("default", "midnight", "emerald", "warm", "grid", "custom") else "default"

    @staticmethod
    def _sanitize_font_family(raw: Any) -> str:
        val = str(raw or "default").strip().lower()
        return val if val in ("default", "inter", "space", "serif", "mono", "system") else "default"

    @staticmethod
    def _sanitize_hex_color(raw: Any, fallback: str = "#121316") -> str:
        s = str(raw or "").strip()
        if len(s) == 7 and s.startswith("#") and all(ch in "0123456789abcdefABCDEF" for ch in s[1:]):
            return s.lower()
        return fallback

    # --- Settings ---
    def get_settings(self) -> dict[str, Any]:
        with _DB_LOCK:
            rows = self.conn.execute("SELECT key, value FROM settings").fetchall()
            data = {str(r["key"]): str(r["value"]) for r in rows}
            active_raw = data.get("active_project_id", "")
            try:
                max_tokens_val = max(0, min(32768, int(data.get("max_output_tokens", "0") or 0)))
            except ValueError:
                max_tokens_val = 0
            try:
                local_ram_val = max(512, min(65536, int(data.get("local_max_ram_mb", "4096") or 4096)))
            except ValueError:
                local_ram_val = 4096
            try:
                local_conc_val = max(1, min(8, int(data.get("local_max_concurrent", "1") or 1)))
            except ValueError:
                local_conc_val = 1
            try:
                sound_vol_val = max(0, min(100, int(float(data.get("sound_volume", "55") or 55))))
            except ValueError:
                sound_vol_val = 55
            raw_gpu_mode = data.get("gpu_mode", "auto")
            gpu_mode = raw_gpu_mode if raw_gpu_mode in ("auto", "hardware", "software") else "auto"
            return {
                "theme": "light" if data.get("theme") == "light" else "dark",
                "workspace_bg": self._sanitize_workspace_bg(data.get("workspace_bg", "default")),
                "workspace_bg_color": self._sanitize_hex_color(data.get("workspace_bg_color", "#121316")),
                "font_family": self._sanitize_font_family(data.get("font_family", "default")),
                "verbosity": "detailed" if data.get("verbosity") == "detailed" else "concise",
                "strict_free_only": data.get("strict_free_only", "false") == "true",
                "active_project_id": int(active_raw) if active_raw.isdigit() else None,
                "user_email": data.get("user_email", ""),
                "max_output_tokens": max_tokens_val,
                "local_max_ram_mb": local_ram_val,
                "local_max_concurrent": local_conc_val,
                "gpu_mode": gpu_mode,
                "sound_effects": data.get("sound_effects", "true") != "false",
                "sound_volume": sound_vol_val,
                "local_fast_answer": data.get("local_fast_answer", "true") != "false",
                "first_launch_completed": data.get("first_launch_completed", "false") == "true",
                "first_launch_completed_at": data.get("first_launch_completed_at", ""),
            }

    def update_settings(self, partial: dict[str, Any]) -> dict[str, Any]:
        with _DB_LOCK:
            upsert = "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
            if "theme" in partial:
                self.conn.execute(upsert, ("theme", "light" if partial["theme"] == "light" else "dark"))
            if "workspace_bg" in partial:
                self.conn.execute(upsert, ("workspace_bg", self._sanitize_workspace_bg(partial["workspace_bg"])))
            if "workspace_bg_color" in partial:
                self.conn.execute(upsert, ("workspace_bg_color", self._sanitize_hex_color(partial["workspace_bg_color"])))
            if "font_family" in partial:
                self.conn.execute(upsert, ("font_family", self._sanitize_font_family(partial["font_family"])))
            if "verbosity" in partial:
                self.conn.execute(upsert, ("verbosity", "detailed" if partial["verbosity"] == "detailed" else "concise"))
            if "strict_free_only" in partial:
                self.conn.execute(upsert, ("strict_free_only", "true" if partial["strict_free_only"] else "false"))
            if "active_project_id" in partial:
                val = "" if partial["active_project_id"] is None else str(int(partial["active_project_id"]))
                self.conn.execute(upsert, ("active_project_id", val))
            if "user_email" in partial:
                self.conn.execute(upsert, ("user_email", str(partial["user_email"]).strip()[:160]))
            if "max_output_tokens" in partial:
                clamped = max(0, min(32768, int(partial["max_output_tokens"] or 0)))
                self.conn.execute(upsert, ("max_output_tokens", str(clamped)))
            if "local_max_ram_mb" in partial:
                clamped_ram = max(512, min(65536, int(partial["local_max_ram_mb"] or 4096)))
                self.conn.execute(upsert, ("local_max_ram_mb", str(clamped_ram)))
            if "local_max_concurrent" in partial:
                clamped_conc = max(1, min(8, int(partial["local_max_concurrent"] or 1)))
                self.conn.execute(upsert, ("local_max_concurrent", str(clamped_conc)))
            if "gpu_mode" in partial:
                raw_mode = str(partial["gpu_mode"] or "auto").strip().lower()
                safe_mode = raw_mode if raw_mode in ("auto", "hardware", "software") else "auto"
                self.conn.execute(upsert, ("gpu_mode", safe_mode))
            if "sound_effects" in partial:
                self.conn.execute(upsert, ("sound_effects", "true" if partial["sound_effects"] else "false"))
            if "sound_volume" in partial:
                raw_vol = partial.get("sound_volume")
                clamped_vol = max(0, min(100, int(round(float(55 if raw_vol is None else raw_vol)))))
                self.conn.execute(upsert, ("sound_volume", str(clamped_vol)))
            if "local_fast_answer" in partial:
                self.conn.execute(upsert, ("local_fast_answer", "true" if partial["local_fast_answer"] else "false"))
            if "first_launch_completed" in partial:
                self.conn.execute(upsert, ("first_launch_completed", "true" if partial["first_launch_completed"] else "false"))
            if "first_launch_completed_at" in partial:
                self.conn.execute(upsert, ("first_launch_completed_at", str(partial["first_launch_completed_at"]).strip()[:64]))
            self.conn.commit()
            return self.get_settings()

    # --- Projects ---
    def _hydrate_project_row(self, r: sqlite3.Row) -> dict[str, Any]:
        pid = int(r["id"])
        name = str(r["name"])
        folder_name = str(r["folder_name"])
        custom_raw = str(r["custom_path"] or "").strip() if "custom_path" in r.keys() else ""
        if custom_raw:
            try:
                resolved = normalize_dropped_folder_path(custom_raw)
            except Exception:
                resolved = Path(custom_raw).expanduser().resolve()
            exists = resolved.exists()
            if exists and not read_project_manifest(resolved):
                try:
                    write_project_manifest(resolved, project_id=pid, name=name, folder_name=folder_name)
                except OSError:
                    pass
            return {
                "id": pid,
                "name": name,
                "folder_name": folder_name,
                "workspace_path": str(resolved),
                "custom_path": str(resolved),
                "is_custom_location": True,
                "folder_exists": exists,
                "created_at": str(r["created_at"]),
            }
        ws_path = ensure_project_workspace(folder_name)
        if not read_project_manifest(ws_path):
            try:
                write_project_manifest(ws_path, project_id=pid, name=name, folder_name=folder_name)
            except OSError:
                pass
        return {
            "id": pid,
            "name": name,
            "folder_name": folder_name,
            "workspace_path": str(ws_path),
            "custom_path": "",
            "is_custom_location": False,
            "folder_exists": ws_path.exists(),
            "created_at": str(r["created_at"]),
        }

    def _assert_unique_project_path_locked(self, target_path: Path, exclude_project_id: int | None = None) -> None:
        resolved_target = target_path.resolve()
        norm_target = str(resolved_target).lower()
        sep = os.sep
        rows = self.conn.execute(
            "SELECT id, name, folder_name, custom_path FROM projects ORDER BY id ASC"
        ).fetchall()
        for r in rows:
            if exclude_project_id is not None and int(r["id"]) == int(exclude_project_id):
                continue
            custom_raw = str(r["custom_path"] or "").strip()
            existing_path = (
                Path(custom_raw).expanduser().resolve()
                if custom_raw
                else (get_workspaces_root() / sanitize_folder_name(str(r["folder_name"]))).resolve()
            )
            norm_existing = str(existing_path).lower()
            if (
                norm_existing == norm_target
                or norm_target.startswith(norm_existing.rstrip("/\\") + sep)
                or norm_existing.startswith(norm_target.rstrip("/\\") + sep)
            ):
                raise ValueError(
                    f'Folder "{target_path}" overlaps with project "{r["name"]}". Each project must have its own separate folder.'
                )

    def _allocate_unique_folder_name_locked(self, base_name: str) -> str:
        base = sanitize_folder_name(base_name)
        candidate = base
        suffix = 2
        while self.conn.execute(
            "SELECT id FROM projects WHERE LOWER(folder_name) = LOWER(?) LIMIT 1", (candidate,)
        ).fetchone():
            candidate = f"{base[:56]}_{suffix}"
            suffix += 1
        return candidate

    def list_projects(self) -> list[dict[str, Any]]:
        with _DB_LOCK:
            rows = self.conn.execute(
                "SELECT id, name, folder_name, custom_path, created_at FROM projects ORDER BY id ASC"
            ).fetchall()
            return [self._hydrate_project_row(r) for r in rows]

    def get_project(self, project_id: int) -> dict[str, Any] | None:
        with _DB_LOCK:
            r = self.conn.execute(
                "SELECT id, name, folder_name, custom_path, created_at FROM projects WHERE id = ?",
                (project_id,),
            ).fetchone()
            if not r:
                return None
            return self._hydrate_project_row(r)

    def create_project(self, name: str, custom_location: str | None = None) -> dict[str, Any]:
        clean_name = str(name or "").strip()[:64]
        if not clean_name:
            raise ValueError("Project name is required.")
        custom_raw = str(custom_location or "").strip()
        with _DB_LOCK:
            dup = self.conn.execute(
                "SELECT id FROM projects WHERE LOWER(name) = LOWER(?) LIMIT 1", (clean_name,)
            ).fetchone()
            if dup:
                raise ValueError(f'A project named "{clean_name}" already exists.')
            folder_name = self._allocate_unique_folder_name_locked(clean_name)
            if custom_raw:
                workspace = resolve_dedicated_project_folder(folder_name, custom_raw, mode="create")
                self._assert_unique_project_path_locked(workspace)
                workspace.mkdir(parents=True, exist_ok=True)
                stored_custom = str(workspace)
            else:
                workspace = ensure_project_workspace(folder_name)
                self._assert_unique_project_path_locked(workspace)
                stored_custom = ""
            cur = self.conn.execute(
                "INSERT INTO projects (name, folder_name, custom_path) VALUES (?, ?, ?)",
                (clean_name, folder_name, stored_custom),
            )
            project_id = int(cur.lastrowid)
            self.conn.commit()
            write_project_manifest(workspace, project_id=project_id, name=clean_name, folder_name=folder_name)
        self.update_settings({"active_project_id": project_id})
        return self.get_project(project_id)  # type: ignore[return-value]

    def rename_project(self, project_id: int, name: str) -> dict[str, Any] | None:
        clean_name = str(name or "").strip()[:64]
        if not clean_name:
            raise ValueError("Project name is required.")
        existing = self.get_project(project_id)
        if not existing:
            return None
        with _DB_LOCK:
            dup = self.conn.execute(
                "SELECT id FROM projects WHERE LOWER(name) = LOWER(?) AND id != ? LIMIT 1",
                (clean_name, project_id),
            ).fetchone()
            if dup:
                raise ValueError(f'A project named "{clean_name}" already exists.')
            self.conn.execute("UPDATE projects SET name = ? WHERE id = ?", (clean_name, project_id))
            self.conn.commit()
        ws = Path(existing["workspace_path"])
        if ws.exists():
            try:
                write_project_manifest(
                    ws,
                    project_id=project_id,
                    name=clean_name,
                    folder_name=str(existing["folder_name"]),
                )
            except OSError:
                pass
        return self.get_project(project_id)

    def update_project_location(
        self,
        project_id: int,
        target_location: str = "",
        mode: str = "move",
    ) -> dict[str, Any]:
        existing = self.get_project(project_id)
        if not existing:
            raise ValueError("Project not found.")
        safe_mode = str(mode or "move").strip().lower()
        old_path = Path(existing["workspace_path"])
        with _DB_LOCK:
            if safe_mode == "reset":
                new_path = ensure_project_workspace(str(existing["folder_name"]))
                self._assert_unique_project_path_locked(new_path, exclude_project_id=project_id)
                if old_path.resolve() != new_path.resolve() and old_path.exists():
                    move_project_workspace_dir(old_path, new_path)
                stored_custom = ""
            elif safe_mode == "relink":
                new_path = resolve_dedicated_project_folder(
                    str(existing["folder_name"]),
                    target_location,
                    mode="relink",
                    project_id=project_id,
                )
                self._assert_unique_project_path_locked(new_path, exclude_project_id=project_id)
                stored_custom = str(new_path)
            else:
                new_path = resolve_dedicated_project_folder(
                    str(existing["folder_name"]),
                    target_location,
                    mode="move",
                    project_id=project_id,
                )
                self._assert_unique_project_path_locked(new_path, exclude_project_id=project_id)
                move_project_workspace_dir(old_path, new_path)
                stored_custom = str(new_path)

            self.conn.execute("UPDATE projects SET custom_path = ? WHERE id = ?", (stored_custom, project_id))
            self.conn.commit()
            write_project_manifest(
                new_path,
                project_id=project_id,
                name=str(existing["name"]),
                folder_name=str(existing["folder_name"]),
            )
        return self.get_project(project_id)  # type: ignore[return-value]

    def get_project_deletion_preview(self, project_id: int) -> dict[str, Any] | None:
        project = self.get_project(project_id)
        if not project:
            return None
        with _DB_LOCK:
            bot_count = int(self.conn.execute("SELECT COUNT(*) AS c FROM bots WHERE project_id = ?", (project_id,)).fetchone()["c"])
            msg_count = int(
                self.conn.execute(
                    "SELECT COUNT(*) AS c FROM messages WHERE chat_id IN (SELECT id FROM chats WHERE project_id = ?)",
                    (project_id,),
                ).fetchone()["c"]
            )
            mem_count = int(self.conn.execute("SELECT COUNT(*) AS c FROM memories WHERE project_id = ?", (project_id,)).fetchone()["c"])
            term_count = int(self.conn.execute("SELECT COUNT(*) AS c FROM terminal_history WHERE project_id = ?", (project_id,)).fetchone()["c"])
            sum_count = int(self.conn.execute("SELECT COUNT(*) AS c FROM terminal_boot_summaries WHERE project_id = ?", (project_id,)).fetchone()["c"])
            search_count = int(self.conn.execute("SELECT COUNT(*) AS c FROM search_history WHERE project_id = ?", (project_id,)).fetchone()["c"])
            job_count = int(self.conn.execute("SELECT COUNT(*) AS c FROM jobs WHERE project_id = ?", (project_id,)).fetchone()["c"])
            task_count = int(self.conn.execute("SELECT COUNT(*) AS c FROM active_tasks WHERE project_id = ?", (project_id,)).fetchone()["c"])
        disk = count_workspace_disk_entries(Path(project["workspace_path"]))
        return {
            "projectId": int(project["id"]),
            "name": str(project["name"]),
            "folderName": str(project["folder_name"]),
            "workspacePath": str(project["workspace_path"]),
            "isCustomLocation": bool(project.get("is_custom_location")),
            "folderExists": bool(disk["exists"]),
            "botCount": bot_count,
            "messageCount": msg_count,
            "memoryCount": mem_count,
            "terminalHistoryCount": term_count,
            "terminalSummaryCount": sum_count,
            "searchHistoryCount": search_count,
            "cronJobCount": job_count,
            "activeTaskCount": task_count,
            "diskFileCount": int(disk["fileCount"]),
            "diskFolderCount": int(disk["folderCount"]),
        }

    def delete_project_permanently(
        self,
        project_id: int,
        *,
        confirm_permanent: bool = False,
        confirm_name: str = "",
    ) -> dict[str, Any]:
        if not confirm_permanent:
            raise ValueError("Permanent deletion requires explicit confirmation.")
        project = self.get_project(project_id)
        if not project:
            raise ValueError("Project not found.")
        clean_confirm = str(confirm_name or "").strip()
        if clean_confirm and clean_confirm.lower() != str(project["name"]).lower():
            raise ValueError(f'Confirmation name did not match "{project["name"]}".')

        preview = self.get_project_deletion_preview(project_id)
        assert preview is not None

        with _DB_LOCK:
            try:
                self.conn.execute(
                    "DELETE FROM memories WHERE project_id = ? OR bot_id IN (SELECT id FROM bots WHERE project_id = ?)",
                    (project_id, project_id),
                )
                self.conn.execute(
                    "DELETE FROM messages WHERE chat_id IN (SELECT id FROM chats WHERE project_id = ?) OR sender_bot_id IN (SELECT id FROM bots WHERE project_id = ?)",
                    (project_id, project_id),
                )
                self.conn.execute("DELETE FROM active_tasks WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM jobs WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM terminal_history WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM terminal_boot_summaries WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM search_history WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM agent_metrics WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM team_work_runs WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM project_governance WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM chats WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM bots WHERE project_id = ?", (project_id,))
                self.conn.execute("DELETE FROM projects WHERE id = ?", (project_id,))
                self.conn.commit()
            except Exception:
                self.conn.rollback()
                raise

        disk_res = permanently_delete_project_dir(Path(project["workspace_path"]), expected_project_id=project_id)

        remaining = self.list_projects()
        if not remaining:
            with _DB_LOCK:
                fresh_folder = self._allocate_unique_folder_name_locked("Default")
                fresh_ws = ensure_project_workspace(fresh_folder)
                cur = self.conn.execute(
                    "INSERT INTO projects (name, folder_name, custom_path) VALUES (?, ?, '')",
                    ("Default", fresh_folder),
                )
                new_id = int(cur.lastrowid)
                self.conn.commit()
                write_project_manifest(fresh_ws, project_id=new_id, name="Default", folder_name=fresh_folder)
            remaining = self.list_projects()

        next_active = int(remaining[0]["id"])
        settings = self.get_settings()
        if int(settings.get("active_project_id") or 0) == int(project_id) or not any(
            int(p["id"]) == int(settings.get("active_project_id") or 0) for p in remaining
        ):
            self.update_settings({"active_project_id": next_active})

        return {
            "deletedProjectId": int(project_id),
            "deletedName": str(project["name"]),
            "deletedFolderPath": str(disk_res["path"]),
            "folderDeleted": bool(disk_res["deleted"]),
            "erasedCounts": {
                "bots": preview["botCount"],
                "messages": preview["messageCount"],
                "memories": preview["memoryCount"],
                "terminalHistory": preview["terminalHistoryCount"],
                "terminalSummaries": preview["terminalSummaryCount"],
                "searchHistory": preview["searchHistoryCount"],
                "jobs": preview["cronJobCount"],
                "tasks": preview["activeTaskCount"],
            },
            "nextActiveProjectId": int(self.get_settings()["active_project_id"]),
            "projects": remaining,
        }

    # --- Providers (keys table) ---
    def _reset_stale_daily_counts(self) -> None:
        today = _utc_today()
        self.conn.execute("UPDATE keys SET used_today = 0, last_reset_date = ? WHERE last_reset_date != ?", (today, today))

    def get_vault_path(self) -> str:
        return str(self.vault.file_path)

    def get_vault_status(self) -> list[dict[str, Any]]:
        return self.vault.get_status()

    def _sync_vault_routes(self) -> None:
        groq_key = self.vault.resolve_family_secret("groq")
        if groq_key:
            existing = self.conn.execute(
                "SELECT id FROM keys WHERE LOWER(base_url) LIKE '%api.groq.com%' OR env_var_name = 'GROQ_API_KEY' LIMIT 1"
            ).fetchone()
            if not existing:
                self.conn.execute(
                    """
                    INSERT INTO keys (
                        label, provider_type, env_var_name, api_key_secret, base_url, model_id,
                        daily_cap, max_tokens, used_today, last_reset_date, cooldown_until, is_free, priority, enabled
                    ) VALUES ('Groq Llama 3.3', 'openai_compat', 'GROQ_API_KEY', '', 'https://api.groq.com/openai/v1',
                              'llama-3.3-70b-versatile', 300, 0, 0, ?, 0, 1, 8, 1)
                    """,
                    (_utc_today(),),
                )

        ollama_url = self.vault.get_ollama_base_url()
        if ollama_url:
            existing = self.conn.execute(
                "SELECT id, base_url FROM keys WHERE provider_type = 'local' ORDER BY id ASC LIMIT 1"
            ).fetchone()
            if existing:
                if str(existing["base_url"] or "") != ollama_url:
                    self.conn.execute(
                        "UPDATE keys SET base_url = ?, enabled = 1 WHERE id = ?",
                        (ollama_url, int(existing["id"])),
                    )
            else:
                self.conn.execute(
                    """
                    INSERT INTO keys (
                        label, provider_type, env_var_name, api_key_secret, base_url, model_id,
                        daily_cap, max_tokens, used_today, last_reset_date, cooldown_until, is_free, priority, enabled
                    ) VALUES ('Ollama Local', 'local', '', '', ?, 'llama3.2:3b', 10000, 0, 0, ?, 0, 1, 9, 1)
                    """,
                    (ollama_url, _utc_today()),
                )

    def save_vault_credential(
        self, provider: str, api_key: str | None = None, base_url: str | None = None
    ) -> dict[str, Any]:
        slug = str(provider or "").strip().lower()
        vault_status = self.vault.set_credential(slug, api_key=api_key, base_url=base_url)
        with _DB_LOCK:
            self._sync_vault_routes()
            self.conn.commit()
        return {"vault": vault_status, "vaultPath": self.get_vault_path(), "providers": self.list_providers()}

    def clear_vault_credential(self, provider: str) -> dict[str, Any]:
        slug = str(provider or "").strip().lower()
        prev_ollama = self.vault.get_ollama_base_url() if slug == "ollama" else ""
        vault_status = self.vault.clear_credential(slug)
        if slug == "ollama" and prev_ollama:
            with _DB_LOCK:
                self.conn.execute(
                    "UPDATE keys SET base_url = '' WHERE provider_type = 'local' AND base_url = ?",
                    (prev_ollama,),
                )
                self.conn.commit()
        return {"vault": vault_status, "vaultPath": self.get_vault_path(), "providers": self.list_providers()}

    def list_providers(self) -> list[dict[str, Any]]:
        with _DB_LOCK:
            self._reset_stale_daily_counts()
            self._sync_vault_routes()
            self.conn.commit()
            rows = self.conn.execute("SELECT * FROM keys ORDER BY priority ASC, id ASC").fetchall()
            ollama_url = self.vault.get_ollama_base_url()
            result: list[dict[str, Any]] = []
            for r in rows:
                pid = int(r["id"])
                env_var = str(r["env_var_name"] or "")
                ptype = str(r["provider_type"])
                raw_base = str(r["base_url"] or "")
                effective_base = ollama_url if ptype == "local" and not raw_base and ollama_url else raw_base
                secret = self.vault.resolve_secret(
                    {
                        "id": pid,
                        "label": str(r["label"]),
                        "provider_type": ptype,
                        "env_var_name": env_var,
                        "base_url": effective_base,
                    }
                )
                configured = bool(effective_base) if ptype == "local" else bool(secret)
                result.append(
                    {
                        "id": pid,
                        "label": str(r["label"]),
                        "provider_type": ptype,
                        "env_var_name": env_var,
                        "base_url": effective_base,
                        "model_id": str(r["model_id"]),
                        "daily_cap": int(r["daily_cap"]),
                        "max_tokens": int(r["max_tokens"] or 0),
                        "used_today": int(r["used_today"]),
                        "last_reset_date": str(r["last_reset_date"]),
                        "cooldown_until": int(r["cooldown_until"]),
                        "is_free": bool(r["is_free"]),
                        "priority": int(r["priority"]),
                        "enabled": bool(r["enabled"]),
                        "configured_on_server": configured,
                        "key_hint": mask_secret_hint(secret),
                        "created_at": str(r["created_at"]),
                    }
                )
            return result

    def get_provider_secret(self, provider_id: int) -> str:
        with _DB_LOCK:
            r = self.conn.execute(
                "SELECT id, label, provider_type, env_var_name, base_url FROM keys WHERE id = ?",
                (provider_id,),
            ).fetchone()
            if not r:
                return ""
            return self.vault.resolve_secret(dict(r))

    def create_provider(self, payload: dict[str, Any]) -> dict[str, Any]:
        label = str(payload.get("label", "")).strip()[:80]
        model_id = str(payload.get("model_id", "")).strip()[:120]
        if not label or not model_id:
            raise ValueError("Connection label and model ID are required.")
        ptype = str(payload.get("provider_type", "local"))
        if ptype not in ("gemini", "openai_compat", "local"):
            raise ValueError("Invalid provider type.")
        env_var = re.sub(r"[^A-Z0-9_]", "", str(payload.get("env_var_name", "")).strip())
        api_key = str(payload.get("api_key", "")).strip()
        base_url = str(payload.get("base_url", "")).strip()
        daily_cap = max(1, int(payload.get("daily_cap", 250)))
        max_tokens = max(0, int(payload.get("max_tokens", 0) or 0))
        is_free = 0 if payload.get("is_free") is False else 1
        priority = int(payload.get("priority", 10))
        with _DB_LOCK:
            cur = self.conn.execute(
                """
                INSERT INTO keys (
                    label, provider_type, env_var_name, api_key_secret, base_url, model_id,
                    daily_cap, max_tokens, used_today, last_reset_date, cooldown_until, is_free, priority, enabled
                ) VALUES (?, ?, ?, '', ?, ?, ?, ?, 0, ?, 0, ?, ?, 1)
                """,
                (label, ptype, env_var, base_url, model_id, daily_cap, max_tokens, _utc_today(), is_free, priority),
            )
            new_id = int(cur.lastrowid)
            self.conn.commit()
        if api_key:
            self.vault.set_provider_override(new_id, api_key)
        return next(p for p in self.list_providers() if p["id"] == new_id)

    def update_provider(self, provider_id: int, updates: dict[str, Any]) -> dict[str, Any] | None:
        existing = next((p for p in self.list_providers() if p["id"] == provider_id), None)
        if not existing:
            return None
        if "api_key" in updates:
            self.vault.set_provider_override(provider_id, str(updates["api_key"]).strip())
        next_max_tokens = (
            max(0, int(updates["max_tokens"] or 0)) if "max_tokens" in updates else int(existing.get("max_tokens") or 0)
        )
        with _DB_LOCK:
            self.conn.execute(
                """
                UPDATE keys
                SET label = ?, base_url = ?, model_id = ?, daily_cap = ?, max_tokens = ?, is_free = ?, priority = ?, enabled = ?, cooldown_until = ?, api_key_secret = ''
                WHERE id = ?
                """,
                (
                    str(updates.get("label", existing["label"])).strip()[:80],
                    str(updates.get("base_url", existing["base_url"])).strip(),
                    str(updates.get("model_id", existing["model_id"])).strip()[:120],
                    max(1, int(updates.get("daily_cap", existing["daily_cap"]))),
                    next_max_tokens,
                    1 if updates.get("is_free", existing["is_free"]) else 0,
                    int(updates.get("priority", existing["priority"])),
                    1 if updates.get("enabled", existing["enabled"]) else 0,
                    int(updates.get("cooldown_until", existing["cooldown_until"])),
                    provider_id,
                ),
            )
            self.conn.commit()
        return next((p for p in self.list_providers() if p["id"] == provider_id), None)

    def delete_provider(self, provider_id: int) -> None:
        self.vault.clear_provider_override(provider_id)
        with _DB_LOCK:
            self.conn.execute("DELETE FROM keys WHERE id = ?", (provider_id,))
            self.conn.commit()

    def increment_provider_usage(self, provider_id: int) -> None:
        with _DB_LOCK:
            self._reset_stale_daily_counts()
            self.conn.execute("UPDATE keys SET used_today = used_today + 1 WHERE id = ?", (provider_id,))
            self.conn.commit()

    def set_provider_cooldown(self, provider_id: int, duration_ms: int = 60_000) -> None:
        until = int(time.time() * 1000) + duration_ms
        with _DB_LOCK:
            self.conn.execute("UPDATE keys SET cooldown_until = ? WHERE id = ?", (until, provider_id))
            self.conn.commit()

    def _resolve_default_project_id(self) -> int:
        row = self.conn.execute("SELECT value FROM settings WHERE key = 'active_project_id'").fetchone()
        if row and str(row["value"]).isdigit():
            pid = int(row["value"])
            exists = self.conn.execute("SELECT id FROM projects WHERE id = ?", (pid,)).fetchone()
            if exists:
                return pid
        first = self.conn.execute("SELECT id FROM projects ORDER BY id ASC LIMIT 1").fetchone()
        return int(first["id"]) if first else 1

    def _migrate_bots_table(self) -> None:
        cols = {str(r["name"]) for r in self.conn.execute("PRAGMA table_info(bots)").fetchall()}
        sql_row = self.conn.execute(
            "SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'bots'"
        ).fetchone()
        table_sql = str(sql_row["sql"] or "") if sql_row else ""
        has_legacy_global_unique = bool(
            re.search(r"\bname\s+TEXT\s+NOT\s+NULL\s+UNIQUE\b", table_sql, flags=re.IGNORECASE)
        )

        if (
            "project_id" not in cols
            or "role_tier" not in cols
            or "team_label" not in cols
            or has_legacy_global_unique
        ):
            default_pid = self._resolve_default_project_id()
            proj_expr = "COALESCE(project_id, ?)" if "project_id" in cols else "?"
            role_expr = "COALESCE(NULLIF(role_tier, ''), 'Specialist')" if "role_tier" in cols else "'Specialist'"
            team_expr = "COALESCE(team_label, '')" if "team_label" in cols else "''"

            self.conn.execute("PRAGMA foreign_keys = OFF;")
            try:
                self.conn.execute(
                    """
                    CREATE TABLE bots_migrated (
                        id INTEGER PRIMARY KEY AUTOINCREMENT,
                        project_id INTEGER NOT NULL DEFAULT 1 REFERENCES projects(id) ON DELETE CASCADE,
                        name TEXT NOT NULL,
                        description TEXT NOT NULL DEFAULT '',
                        system_prompt TEXT NOT NULL DEFAULT '',
                        provider_id INTEGER REFERENCES keys(id) ON DELETE SET NULL,
                        model_override TEXT NOT NULL DEFAULT '',
                        pending_provider_id INTEGER REFERENCES keys(id) ON DELETE SET NULL,
                        pending_model_override TEXT,
                        has_pending_switch INTEGER NOT NULL DEFAULT 0,
                        tools_json TEXT NOT NULL DEFAULT '["files","memory","python_eval"]',
                        accent_hue INTEGER NOT NULL DEFAULT 218,
                        avatar_seed INTEGER NOT NULL DEFAULT 17,
                        role_tier TEXT NOT NULL DEFAULT 'Specialist',
                        team_label TEXT NOT NULL DEFAULT '',
                        created_at TEXT NOT NULL DEFAULT (datetime('now'))
                    )
                    """
                )
                self.conn.execute(
                    f"""
                    INSERT INTO bots_migrated (
                        id, project_id, name, description, system_prompt,
                        provider_id, tools_json, accent_hue, avatar_seed,
                        role_tier, team_label, created_at
                    )
                    SELECT
                        id, {proj_expr}, name, description, system_prompt,
                        provider_id, tools_json, accent_hue, avatar_seed,
                        {role_expr}, {team_expr}, created_at
                    FROM bots
                    """,
                    (default_pid,),
                )
                self.conn.execute("DROP TABLE bots;")
                self.conn.execute("ALTER TABLE bots_migrated RENAME TO bots;")
                self.conn.commit()
            finally:
                self.conn.execute("PRAGMA foreign_keys = ON;")

        latest_cols = {str(r["name"]) for r in self.conn.execute("PRAGMA table_info(bots)").fetchall()}
        if "model_override" not in latest_cols:
            self.conn.execute("ALTER TABLE bots ADD COLUMN model_override TEXT NOT NULL DEFAULT ''")
        if "pending_provider_id" not in latest_cols:
            self.conn.execute("ALTER TABLE bots ADD COLUMN pending_provider_id INTEGER REFERENCES keys(id) ON DELETE SET NULL")
        if "pending_model_override" not in latest_cols:
            self.conn.execute("ALTER TABLE bots ADD COLUMN pending_model_override TEXT")
        if "has_pending_switch" not in latest_cols:
            self.conn.execute("ALTER TABLE bots ADD COLUMN has_pending_switch INTEGER NOT NULL DEFAULT 0")
        if "personality" not in latest_cols:
            self.conn.execute("ALTER TABLE bots ADD COLUMN personality TEXT NOT NULL DEFAULT 'neutral'")

        self.conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_bots_project_name_ci ON bots(project_id, LOWER(name));"
        )
        self.conn.commit()

    @staticmethod
    def _normalize_personality(raw: Any) -> str:
        val = str(raw or "").strip().lower()
        allowed = {"neutral", "sarcastic", "stoic", "enthusiastic", "analytical", "empathetic", "direct"}
        return val if val in allowed else "neutral"

    @staticmethod
    def _normalize_role_tier(raw: Any) -> str:
        val = str(raw or "").strip()[:24]
        if not val:
            return "Specialist"
        canonical = {
            "leader": "Leader",
            "subleader": "Subleader",
            "teammate": "Teammate",
            "specialist": "Specialist",
            "custom": "Custom",
        }
        return canonical.get(val.lower(), val)

    def mark_bot_turn_active(self, bot_id: int, active: bool) -> None:
        bid = int(bot_id)
        with _DB_LOCK:
            cur = int(self._active_bot_turns.get(bid, 0))
            if active:
                self._active_bot_turns[bid] = cur + 1
            else:
                if cur <= 1:
                    self._active_bot_turns.pop(bid, None)
                else:
                    self._active_bot_turns[bid] = cur - 1

    def is_bot_busy(self, bot_id: int) -> bool:
        bid = int(bot_id)
        with _DB_LOCK:
            if int(self._active_bot_turns.get(bid, 0)) > 0:
                return True
            row = self.conn.execute(
                "SELECT id FROM active_tasks WHERE bot_id = ? AND status = 'running' LIMIT 1",
                (bid,),
            ).fetchone()
            return row is not None

    def get_model_presets(self) -> dict[str, list[dict[str, str]]]:
        presets = {k: [dict(item) for item in v] for k, v in PROVIDER_MODEL_PRESETS.items()}
        for p in self.list_providers():
            fam = get_provider_family_for_row(p)
            bucket = presets.setdefault(fam, [])
            mid = str(p.get("model_id") or "").strip()
            if mid and not any(x["model_id"] == mid for x in bucket):
                bucket.append({"model_id": mid, "label": f"{p['label']} ({mid})"})
        return presets

    def _format_bot_api_label(self, provider_id: int | None, model_override: str = "") -> str:
        clean_override = str(model_override or "").strip()
        if provider_id is None:
            return f"Auto-Route ({clean_override})" if clean_override else "Auto-Route"
        prov = next((p for p in self.list_providers() if int(p["id"]) == int(provider_id)), None)
        if not prov:
            return f"Route #{provider_id}" + (f" ({clean_override})" if clean_override else "")
        eff_model = clean_override or str(prov.get("model_id") or "")
        return f"{prov['label']} ({eff_model})" if eff_model else str(prov["label"])

    # --- Bots ---
    def list_bots(self, project_id: int | None = None) -> list[dict[str, Any]]:
        with _DB_LOCK:
            if project_id is not None:
                rows = self.conn.execute(
                    """
                    SELECT b.*,
                      (SELECT m.content FROM messages m JOIN chats c ON c.id = m.chat_id
                       WHERE c.bot_id = b.id ORDER BY m.id DESC LIMIT 1) AS last_message_preview,
                      (SELECT c.updated_at FROM chats c WHERE c.bot_id = b.id
                       ORDER BY c.updated_at DESC LIMIT 1) AS last_active_at
                    FROM bots b
                    WHERE b.project_id = ?
                    ORDER BY b.id ASC
                    """,
                    (int(project_id),),
                ).fetchall()
            else:
                rows = self.conn.execute(
                    """
                    SELECT b.*,
                      (SELECT m.content FROM messages m JOIN chats c ON c.id = m.chat_id
                       WHERE c.bot_id = b.id ORDER BY m.id DESC LIMIT 1) AS last_message_preview,
                      (SELECT c.updated_at FROM chats c WHERE c.bot_id = b.id
                       ORDER BY c.updated_at DESC LIMIT 1) AS last_active_at
                    FROM bots b ORDER BY b.id ASC
                    """
                ).fetchall()
            result: list[dict[str, Any]] = []
            for r in rows:
                r_keys = r.keys()
                has_pend = bool(r["has_pending_switch"]) if "has_pending_switch" in r_keys else False
                pend_pid = (
                    int(r["pending_provider_id"])
                    if "pending_provider_id" in r_keys and r["pending_provider_id"] is not None
                    else None
                )
                pend_mod = (
                    str(r["pending_model_override"])
                    if "pending_model_override" in r_keys and r["pending_model_override"] is not None
                    else None
                )
                result.append(
                    {
                        "id": int(r["id"]),
                        "project_id": int(r["project_id"]),
                        "name": str(r["name"]),
                        "description": str(r["description"] or ""),
                        "system_prompt": str(r["system_prompt"] or ""),
                        "personality": self._normalize_personality(r["personality"] if "personality" in r_keys else "neutral"),
                        "provider_id": int(r["provider_id"]) if r["provider_id"] is not None else None,
                        "model_override": str(r["model_override"] or "") if "model_override" in r_keys else "",
                        "pending_provider_id": pend_pid if has_pend else None,
                        "pending_model_override": pend_mod if has_pend else None,
                        "has_pending_switch": has_pend,
                        "tools": json.loads(str(r["tools_json"] or "[]")),
                        "accent_hue": int(r["accent_hue"]),
                        "avatar_seed": int(r["avatar_seed"]),
                        "role_tier": str(r["role_tier"] or "Specialist"),
                        "team_label": str(r["team_label"] or ""),
                        "last_message_preview": str(r["last_message_preview"] or "")[:90],
                        "last_active_at": str(r["last_active_at"]) if r["last_active_at"] else None,
                        "created_at": str(r["created_at"]),
                    }
                )
            return result

    def create_bot(self, payload: dict[str, Any]) -> dict[str, Any]:
        name = " ".join(str(payload.get("name", "")).split())[:48]
        if not name:
            raise ValueError("Agent name is required.")
        tools = payload.get("tools")
        if not isinstance(tools, list):
            tools = ["files", "memory", "python_eval", "terminal", "web_search", "fetch_url", "browser", "delegate"]
        provider_id = payload.get("provider_id")
        provider_val = int(provider_id) if provider_id not in (None, "") else None
        raw_override = str(payload.get("model_override", "") or "").strip()[:120]
        model_override = "" if raw_override.lower() in ("auto", "auto (smart tiered)", "smart", "auto-route") else raw_override
        hue = int(payload.get("accent_hue", 150))
        raw_seed = payload.get("avatar_seed")
        seed = max(0, int(raw_seed)) if raw_seed not in (None, "") else random.randint(0, 7)
        role_tier = self._normalize_role_tier(payload.get("role_tier"))
        team_label = str(payload.get("team_label", "")).strip()[:32]
        personality = self._normalize_personality(payload.get("personality"))
        with _DB_LOCK:
            raw_pid = payload.get("project_id")
            project_id = int(raw_pid) if raw_pid not in (None, "") else self._resolve_default_project_id()
            proj_exists = self.conn.execute("SELECT id FROM projects WHERE id = ?", (project_id,)).fetchone()
            if not proj_exists:
                project_id = self._resolve_default_project_id()

            dup = self.conn.execute(
                "SELECT id FROM bots WHERE project_id = ? AND LOWER(name) = LOWER(?)",
                (project_id, name),
            ).fetchone()
            if dup:
                raise ValueError(f'A bot named "{name}" already exists in this workspace.')

            cur = self.conn.execute(
                """
                INSERT INTO bots (
                    project_id, name, description, system_prompt, personality,
                    provider_id, model_override, tools_json, accent_hue, avatar_seed,
                    role_tier, team_label
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    project_id,
                    name,
                    str(payload.get("description", "")).strip()[:180],
                    str(payload.get("system_prompt", "")).strip(),
                    personality,
                    provider_val,
                    model_override,
                    json.dumps(tools),
                    hue,
                    seed,
                    role_tier,
                    team_label,
                ),
            )
            new_id = int(cur.lastrowid)
            self.conn.commit()
        return next(b for b in self.list_bots() if b["id"] == new_id)

    def update_bot(self, bot_id: int, payload: dict[str, Any]) -> dict[str, Any] | None:
        existing = next((b for b in self.list_bots() if b["id"] == bot_id), None)
        if not existing:
            return None
        next_name = " ".join(str(payload.get("name", existing["name"])).split())[:48]
        if not next_name:
            raise ValueError("Agent name is required.")
        raw_pid = payload.get("project_id", existing["project_id"])
        target_project_id = int(raw_pid) if raw_pid not in (None, "") else int(existing["project_id"])

        has_provider_arg = "provider_id" in payload
        has_model_arg = "model_override" in payload
        raw_provider = payload.get("provider_id", existing["provider_id"])
        requested_provider_val = int(raw_provider) if raw_provider not in (None, "") else None

        if has_model_arg:
            raw_override = str(payload.get("model_override") or "").strip()[:120]
            requested_model_override = (
                "" if raw_override.lower() in ("auto", "auto (smart tiered)", "smart", "auto-route") else raw_override
            )
        elif has_provider_arg and requested_provider_val != existing["provider_id"]:
            requested_model_override = ""
        else:
            requested_model_override = str(existing.get("model_override") or "")

        api_change_requested = (
            (has_provider_arg or has_model_arg)
            and (
                requested_provider_val != existing["provider_id"]
                or requested_model_override != str(existing.get("model_override") or "")
            )
        )
        bot_busy = self.is_bot_busy(bot_id)

        if api_change_requested and bot_busy:
            # Do NOT change active provider/model mid-task; queue for post-task promotion
            active_provider_val = existing["provider_id"]
            active_model_override = str(existing.get("model_override") or "")
            pending_provider_val = requested_provider_val
            pending_model_val: str | None = requested_model_override
            has_pending_switch = 1
            switch_status = "queued"
        elif has_provider_arg or has_model_arg:
            active_provider_val = requested_provider_val
            active_model_override = requested_model_override
            pending_provider_val = None
            pending_model_val = None
            has_pending_switch = 0
            switch_status = "applied" if api_change_requested else "unchanged"
        else:
            active_provider_val = existing["provider_id"]
            active_model_override = str(existing.get("model_override") or "")
            pending_provider_val = existing.get("pending_provider_id")
            pending_model_val = existing.get("pending_model_override")
            has_pending_switch = 1 if existing.get("has_pending_switch") else 0
            switch_status = "unchanged"

        tools = payload.get("tools", existing["tools"])
        raw_seed = payload.get("avatar_seed")
        next_seed = max(0, int(raw_seed)) if raw_seed not in (None, "") else int(existing["avatar_seed"])
        role_tier = (
            self._normalize_role_tier(payload.get("role_tier"))
            if "role_tier" in payload
            else existing["role_tier"]
        )
        team_label = (
            str(payload.get("team_label", "")).strip()[:32]
            if "team_label" in payload
            else existing["team_label"]
        )
        personality = (
            self._normalize_personality(payload.get("personality"))
            if "personality" in payload
            else self._normalize_personality(existing.get("personality"))
        )
        with _DB_LOCK:
            dup = self.conn.execute(
                "SELECT id FROM bots WHERE project_id = ? AND LOWER(name) = LOWER(?) AND id != ?",
                (target_project_id, next_name, bot_id),
            ).fetchone()
            if dup:
                raise ValueError(f'A bot named "{next_name}" already exists in this workspace.')

            self.conn.execute(
                """
                UPDATE bots
                SET project_id = ?, name = ?, description = ?, system_prompt = ?, personality = ?,
                    provider_id = ?, model_override = ?,
                    pending_provider_id = ?, pending_model_override = ?, has_pending_switch = ?,
                    tools_json = ?, accent_hue = ?, avatar_seed = ?,
                    role_tier = ?, team_label = ?
                WHERE id = ?
                """,
                (
                    target_project_id,
                    next_name,
                    str(payload.get("description", existing["description"])).strip()[:180],
                    str(payload.get("system_prompt", existing["system_prompt"])).strip(),
                    personality,
                    active_provider_val,
                    active_model_override,
                    pending_provider_val,
                    pending_model_val,
                    has_pending_switch,
                    json.dumps(tools),
                    int(payload.get("accent_hue", existing["accent_hue"])),
                    next_seed,
                    role_tier,
                    team_label,
                    bot_id,
                ),
            )
            self.conn.commit()

        updated = next((b for b in self.list_bots() if b["id"] == bot_id), None)
        if not updated:
            return None

        handover_summary = ""
        handover_message = None
        if switch_status == "applied":
            from_lbl = self._format_bot_api_label(existing["provider_id"], str(existing.get("model_override") or ""))
            to_lbl = self._format_bot_api_label(active_provider_val, active_model_override)
            raw_cid = payload.get("chat_id")
            target_cid = int(raw_cid) if raw_cid not in (None, "") else self._resolve_latest_chat_id_for_bot(bot_id, target_project_id)
            if target_cid is not None:
                msgs = self.list_messages(target_cid)
                if msgs:
                    handover_summary = self.build_communication_handover_summary(
                        target_cid,
                        from_label=from_lbl,
                        to_label=to_lbl,
                    )
                    handover_message = self.insert_message(
                        chat_id=target_cid,
                        role="assistant",
                        content=(
                            f"Switched API from {from_lbl} to {to_lbl}. "
                            f"Compiled and fed the full communication summary ({len(msgs)} messages) into {to_lbl}."
                        ),
                        sender_bot_id=int(bot_id),
                        sender_bot_name=str(updated["name"]),
                        model_trace="API Handover",
                    )

        return {
            **updated,
            "bot": updated,
            "switch_status": switch_status,
            "handover_summary": handover_summary,
            "handover_message": handover_message,
        }

    def _resolve_latest_chat_id_for_bot(self, bot_id: int, project_id: int | None = None) -> int | None:
        with _DB_LOCK:
            if project_id is not None:
                row = self.conn.execute(
                    "SELECT id FROM chats WHERE bot_id = ? AND project_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1",
                    (int(bot_id), int(project_id)),
                ).fetchone()
            else:
                row = self.conn.execute(
                    "SELECT id FROM chats WHERE bot_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1",
                    (int(bot_id),),
                ).fetchone()
            return int(row["id"]) if row else None

    def assign_bot_api(
        self,
        bot_id: int,
        provider_id: int | None,
        model_override: str | None = None,
        chat_id: int | None = None,
    ) -> dict[str, Any]:
        payload: dict[str, Any] = {"provider_id": provider_id}
        if model_override is not None:
            payload["model_override"] = model_override
        if chat_id is not None:
            payload["chat_id"] = chat_id
        updated = self.update_bot(int(bot_id), payload)
        if not updated:
            raise ValueError("Agent not found.")
        return updated

    def cancel_pending_bot_switch(self, bot_id: int) -> dict[str, Any]:
        with _DB_LOCK:
            self.conn.execute(
                """
                UPDATE bots
                SET pending_provider_id = NULL,
                    pending_model_override = NULL,
                    has_pending_switch = 0
                WHERE id = ?
                """,
                (int(bot_id),),
            )
            self.conn.commit()
        updated = next((b for b in self.list_bots() if b["id"] == int(bot_id)), None)
        if not updated:
            raise ValueError("Agent not found.")
        return {**updated, "switch_status": "cancelled"}

    def build_communication_handover_summary(
        self,
        chat_id: int,
        from_label: str = "",
        to_label: str = "",
    ) -> str:
        cid = int(chat_id)
        chat = self.get_chat(cid)
        if not chat:
            return ""
        all_messages = self.list_messages(cid)
        substantive_msgs = [m for m in all_messages if str(m.get("model_trace") or "") != "API Handover"]

        stamp = _utc_now_iso()
        header_from = from_label or "Previous API"
        header_to = to_label or "New API"
        lines: list[str] = [
            f"[Communication Handover Summary: {header_from} -> {header_to} at {stamp}]",
            f"Thread Title: {chat.get('title') or 'Conversation'} (Total messages: {len(substantive_msgs)})",
        ]

        rolling = str(chat.get("rolling_summary") or "").strip()
        if rolling:
            lines.append(f"Earlier Compacted Summary:\n{rolling}")

        user_turns: list[str] = []
        assistant_turns: list[str] = []
        tools_summary: list[str] = []

        for idx, m in enumerate(substantive_msgs, start=1):
            role = str(m.get("role") or "")
            raw_text = re.sub(r"\s+", " ", str(m.get("content") or "").strip())
            if role == "user":
                user_turns.append(f"- Turn #{idx} (User): {raw_text[:320]}")
            else:
                sender = str(m.get("sender_bot_name") or "Assistant")
                trace = str(m.get("model_trace") or "")
                trace_tag = f" [{trace}]" if trace else ""
                assistant_turns.append(f"- Turn #{idx} ({sender}{trace_tag}): {raw_text[:360]}")
                for t in m.get("tools_used") or []:
                    if isinstance(t, dict):
                        t_name = str(t.get("tool") or t.get("name") or "tool")
                        t_status = str(t.get("status") or "ok")
                        t_res = re.sub(r"\s+", " ", str(t.get("result") or ""))[:160]
                        tools_summary.append(f"- {t_name} ({t_status}): {t_res}")

        if user_turns:
            lines.append("User Objectives & Prompts:\n" + "\n".join(user_turns[-12:]))
        if assistant_turns:
            lines.append("Agent Responses & Decisions:\n" + "\n".join(assistant_turns[-12:]))
        if tools_summary:
            lines.append("Tools & Workspace Actions Executed:\n" + "\n".join(tools_summary[-10:]))

        if substantive_msgs:
            last_msg = substantive_msgs[-1]
            last_speaker = "User" if last_msg.get("role") == "user" else (last_msg.get("sender_bot_name") or "Assistant")
            last_content = str(last_msg.get("content") or "").strip()[:800]
            lines.append(f"Most Recent Turn ({last_speaker}):\n{last_content}")

        compiled = "\n\n".join(lines)[:6000]
        with _DB_LOCK:
            self.conn.execute(
                """
                UPDATE chats
                SET handover_summary = ?,
                    last_handover_at = ?
                WHERE id = ?
                """,
                (compiled, stamp, cid),
            )
            self.conn.commit()
        return compiled

    def apply_pending_bot_switch_if_needed(
        self,
        bot_id: int,
        chat_id: int | None = None,
    ) -> dict[str, Any] | None:
        bid = int(bot_id)
        bot = next((b for b in self.list_bots() if b["id"] == bid), None)
        if not bot or not bot.get("has_pending_switch"):
            return None

        from_lbl = self._format_bot_api_label(bot.get("provider_id"), str(bot.get("model_override") or ""))
        target_provider_id = bot.get("pending_provider_id")
        target_model_override = str(bot.get("pending_model_override") or "")
        to_lbl = self._format_bot_api_label(target_provider_id, target_model_override)

        with _DB_LOCK:
            self.conn.execute(
                """
                UPDATE bots
                SET provider_id = ?,
                    model_override = ?,
                    pending_provider_id = NULL,
                    pending_model_override = NULL,
                    has_pending_switch = 0
                WHERE id = ?
                """,
                (target_provider_id, target_model_override, bid),
            )
            self.conn.commit()

        target_cid = int(chat_id) if chat_id is not None else self._resolve_latest_chat_id_for_bot(bid, int(bot["project_id"]))
        summary = ""
        handover_msg = None
        if target_cid is not None:
            summary = self.build_communication_handover_summary(
                target_cid,
                from_label=from_lbl,
                to_label=to_lbl,
            )
            msg_count = len([m for m in self.list_messages(target_cid) if str(m.get("model_trace") or "") != "API Handover"])
            handover_msg = self.insert_message(
                chat_id=target_cid,
                role="assistant",
                content=(
                    f"Task completed. Applied queued API switch from {from_lbl} to {to_lbl} "
                    f"and fed the full communication summary ({msg_count} messages) into {to_lbl}."
                ),
                sender_bot_id=bid,
                sender_bot_name=str(bot["name"]),
                model_trace="API Handover",
            )

        updated_bot = next((b for b in self.list_bots() if b["id"] == bid), bot)
        return {
            "switch_status": "applied",
            "bot": updated_bot,
            "from_label": from_lbl,
            "to_label": to_lbl,
            "handover_summary": summary,
            "handover_message": handover_msg,
        }

    def delete_bot(self, bot_id: int) -> dict[str, int]:
        with _DB_LOCK:
            erased_msgs = int(
                self.conn.execute(
                    "SELECT COUNT(*) AS c FROM messages WHERE chat_id IN (SELECT id FROM chats WHERE bot_id = ?) OR sender_bot_id = ?",
                    (bot_id, bot_id),
                ).fetchone()["c"]
            )
            erased_mems = int(
                self.conn.execute("SELECT COUNT(*) AS c FROM memories WHERE bot_id = ?", (bot_id,)).fetchone()["c"]
            )
            try:
                self.conn.execute("DELETE FROM memories WHERE bot_id = ?", (bot_id,))
                self.conn.execute("DELETE FROM agent_metrics WHERE bot_id = ?", (bot_id,))
                self.conn.execute(
                    "DELETE FROM messages WHERE chat_id IN (SELECT id FROM chats WHERE bot_id = ?) OR sender_bot_id = ?",
                    (bot_id, bot_id),
                )
                self.conn.execute("DELETE FROM active_tasks WHERE bot_id = ?", (bot_id,))
                self.conn.execute("DELETE FROM jobs WHERE bot_id = ?", (bot_id,))
                self.conn.execute("DELETE FROM chats WHERE bot_id = ?", (bot_id,))
                self.conn.execute("DELETE FROM bots WHERE id = ?", (bot_id,))
                self.conn.commit()
            except Exception:
                self.conn.rollback()
                raise
        return {
            "deletedBotId": int(bot_id),
            "erasedMessages": erased_msgs,
            "erasedMemories": erased_mems,
        }

    # --- Chats & Messages ---
    def _map_chat(self, r: sqlite3.Row) -> dict[str, Any]:
        r_keys = r.keys()
        return {
            "id": int(r["id"]),
            "bot_id": int(r["bot_id"]),
            "project_id": int(r["project_id"]),
            "title": str(r["title"]),
            "rolling_summary": str(r["rolling_summary"] or ""),
            "handover_summary": str(r["handover_summary"] or "") if "handover_summary" in r_keys else "",
            "last_handover_at": str(r["last_handover_at"]) if "last_handover_at" in r_keys and r["last_handover_at"] else None,
            "compacted_count": int(r["compacted_count"] or 0),
            "updated_at": str(r["updated_at"]),
            "created_at": str(r["created_at"]),
        }

    def get_or_create_chat(self, bot_id: int, project_id: int, force_new: bool = False) -> dict[str, Any]:
        with _DB_LOCK:
            if not force_new:
                row = self.conn.execute(
                    "SELECT * FROM chats WHERE bot_id = ? AND project_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1",
                    (bot_id, project_id),
                ).fetchone()
                if row:
                    return self._map_chat(row)
            cur = self.conn.execute(
                "INSERT INTO chats (bot_id, project_id, title) VALUES (?, ?, ?)",
                (bot_id, project_id, "New Conversation"),
            )
            chat_id = int(cur.lastrowid)
            self.conn.commit()
            created = self.conn.execute("SELECT * FROM chats WHERE id = ?", (chat_id,)).fetchone()
            return self._map_chat(created)

    def list_chats(self, bot_id: int, project_id: int) -> list[dict[str, Any]]:
        with _DB_LOCK:
            rows = self.conn.execute(
                "SELECT * FROM chats WHERE bot_id = ? AND project_id = ? ORDER BY updated_at DESC, id DESC LIMIT 30",
                (bot_id, project_id),
            ).fetchall()
            return [self._map_chat(r) for r in rows]

    def get_chat(self, chat_id: int) -> dict[str, Any] | None:
        with _DB_LOCK:
            r = self.conn.execute("SELECT * FROM chats WHERE id = ?", (chat_id,)).fetchone()
            return self._map_chat(r) if r else None

    @staticmethod
    def _map_message_row(r: sqlite3.Row) -> dict[str, Any]:
        keys = set(r.keys())
        raw_tools = r["active_tools_json"] if "active_tools_json" in keys else "[]"
        try:
            parsed_active_tools = json.loads(str(raw_tools or "[]"))
            if not isinstance(parsed_active_tools, list):
                parsed_active_tools = []
        except Exception:
            parsed_active_tools = []
        return {
            "id": int(r["id"]),
            "chat_id": int(r["chat_id"]),
            "role": str(r["role"]),
            "sender_bot_id": int(r["sender_bot_id"]) if r["sender_bot_id"] is not None else None,
            "sender_bot_name": str(r["sender_bot_name"]) if r["sender_bot_name"] else None,
            "content": str(r["content"]),
            "tools_used": json.loads(str(r["tools_used_json"] or "[]")),
            "attachments": json.loads(str(r["attachments_json"] or "[]")),
            "model_trace": str(r["model_trace"] or ""),
            "selected_tier": str(r["selected_tier"] or "") if "selected_tier" in keys else "",
            "active_tools": [str(t) for t in parsed_active_tools],
            "routed_model": str(r["routed_model"] or "") if "routed_model" in keys else "",
            "created_at": str(r["created_at"]),
        }

    def list_messages(self, chat_id: int) -> list[dict[str, Any]]:
        with _DB_LOCK:
            rows = self.conn.execute("SELECT * FROM messages WHERE chat_id = ? ORDER BY id ASC", (chat_id,)).fetchall()
            return [self._map_message_row(r) for r in rows]

    def insert_message(
        self,
        chat_id: int,
        role: str,
        content: str,
        sender_bot_id: int | None = None,
        sender_bot_name: str | None = None,
        tools_used: list[dict[str, Any]] | None = None,
        attachments: list[dict[str, Any]] | None = None,
        model_trace: str = "",
        selected_tier: str = "",
        active_tools: list[str] | None = None,
        routed_model: str = "",
    ) -> dict[str, Any]:
        with _DB_LOCK:
            clean_tier = str(selected_tier or "").strip()
            clean_active_tools = [str(t) for t in (active_tools or []) if str(t).strip()]
            clean_routed_model = str(routed_model or "").strip()
            cur = self.conn.execute(
                """
                INSERT INTO messages (
                    chat_id, role, sender_bot_id, sender_bot_name, content,
                    tools_used_json, attachments_json, model_trace,
                    selected_tier, active_tools_json, routed_model
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    chat_id,
                    role,
                    sender_bot_id,
                    sender_bot_name,
                    content,
                    json.dumps(tools_used or []),
                    json.dumps(attachments or []),
                    model_trace,
                    clean_tier,
                    json.dumps(clean_active_tools),
                    clean_routed_model,
                ),
            )
            msg_id = int(cur.lastrowid)
            self.conn.execute("UPDATE chats SET updated_at = datetime('now') WHERE id = ?", (chat_id,))
            if role == "user":
                cnt = int(self.conn.execute("SELECT COUNT(*) AS c FROM messages WHERE chat_id = ?", (chat_id,)).fetchone()["c"])
                if cnt == 1:
                    title = re.sub(r"\s+", " ", content.strip())[:48] or "Conversation"
                    self.conn.execute("UPDATE chats SET title = ? WHERE id = ?", (title, chat_id))
            self.conn.commit()
            r = self.conn.execute("SELECT * FROM messages WHERE id = ?", (msg_id,)).fetchone()
            return self._map_message_row(r)

    def update_chat_summary(self, chat_id: int, summary: str, compacted_count: int) -> None:
        with _DB_LOCK:
            self.conn.execute(
                "UPDATE chats SET rolling_summary = ?, compacted_count = ? WHERE id = ?",
                (summary, compacted_count, chat_id),
            )
            self.conn.commit()

    # --- Semantic Memory (SQLite FTS5) ---
    def _map_memory(self, r: sqlite3.Row) -> dict[str, Any]:
        keys = r.keys()
        out = {
            "id": int(r["id"]),
            "project_id": int(r["project_id"]) if r["project_id"] is not None else None,
            "bot_id": int(r["bot_id"]) if r["bot_id"] is not None else None,
            "fact": str(r["fact"]),
            "category": str(r["category"] or "general"),
            "created_at": str(r["created_at"]),
        }
        if "project_name" in keys and r["project_name"] is not None:
            out["project_name"] = str(r["project_name"])
        if "folder_name" in keys and r["folder_name"] is not None:
            out["folder_name"] = str(r["folder_name"])
        return out

    def add_memory(
        self, fact: str, category: str = "general", project_id: int | None = None, bot_id: int | None = None
    ) -> dict[str, Any]:
        clean = fact.strip()[:1200]
        if not clean:
            raise ValueError("Memory fact cannot be empty.")
        cat = category.strip()[:40] or "general"
        with _DB_LOCK:
            cur = self.conn.execute(
                "INSERT INTO memories (project_id, bot_id, fact, category) VALUES (?, ?, ?, ?)",
                (project_id, bot_id, clean, cat),
            )
            mid = int(cur.lastrowid)
            self.conn.commit()
            r = self.conn.execute(
                """
                SELECT m.*, COALESCE(p.name, 'Global (Unassigned)') AS project_name,
                       COALESCE(p.folder_name, '(global)') AS folder_name
                FROM memories m
                LEFT JOIN projects p ON p.id = m.project_id
                WHERE m.id = ?
                """,
                (mid,),
            ).fetchone()
            return self._map_memory(r)

    def list_memories(self, limit: int = 50, project_id: int | None = None) -> list[dict[str, Any]]:
        base_sql = """
            SELECT m.*, COALESCE(p.name, 'Global (Unassigned)') AS project_name,
                   COALESCE(p.folder_name, '(global)') AS folder_name
            FROM memories m
            LEFT JOIN projects p ON p.id = m.project_id
        """
        with _DB_LOCK:
            if project_id == 0:
                rows = self.conn.execute(
                    f"{base_sql} WHERE m.project_id IS NULL ORDER BY m.id DESC LIMIT ?",
                    (limit,),
                ).fetchall()
            elif project_id is not None and project_id > 0:
                rows = self.conn.execute(
                    f"{base_sql} WHERE m.project_id = ? ORDER BY m.id DESC LIMIT ?",
                    (int(project_id), limit),
                ).fetchall()
            else:
                rows = self.conn.execute(
                    f"{base_sql} ORDER BY m.id DESC LIMIT ?",
                    (limit,),
                ).fetchall()
            return [self._map_memory(r) for r in rows]

    def count_memories(self) -> int:
        with _DB_LOCK:
            return int(self.conn.execute("SELECT COUNT(*) AS c FROM memories").fetchone()["c"])

    def get_memory_fts_distribution(self) -> dict[str, Any]:
        with _DB_LOCK:
            projects = self.list_projects()
            indexed_rows = self.conn.execute(
                """
                SELECT
                    m.project_id AS project_id,
                    COUNT(m.id) AS entry_count,
                    COALESCE(SUM(LENGTH(m.fact)), 0) AS indexed_chars,
                    COUNT(DISTINCT m.category) AS category_count
                FROM memories_fts f
                JOIN memories m ON m.id = f.rowid
                GROUP BY m.project_id
                """
            ).fetchall()

        stats_by_project: dict[int | None, dict[str, int]] = {}
        total_indexed = 0
        for row in indexed_rows:
            pid = int(row["project_id"]) if row["project_id"] is not None else None
            cnt = int(row["entry_count"] or 0)
            total_indexed += cnt
            existing = stats_by_project.get(pid)
            if existing:
                existing["entry_count"] += cnt
                existing["indexed_chars"] += int(row["indexed_chars"] or 0)
                existing["category_count"] += int(row["category_count"] or 0)
            else:
                stats_by_project[pid] = {
                    "entry_count": cnt,
                    "indexed_chars": int(row["indexed_chars"] or 0),
                    "category_count": int(row["category_count"] or 0),
                }

        buckets: list[dict[str, Any]] = []
        seen_pids: set[int] = set()
        for proj in projects:
            pid = int(proj["id"])
            seen_pids.add(pid)
            stat = stats_by_project.get(pid, {"entry_count": 0, "indexed_chars": 0, "category_count": 0})
            cnt = stat["entry_count"]
            buckets.append(
                {
                    "project_id": pid,
                    "project_name": proj["name"],
                    "folder_name": proj["folder_name"],
                    "entry_count": cnt,
                    "indexed_chars": stat["indexed_chars"],
                    "category_count": stat["category_count"],
                    "share_pct": round((cnt / total_indexed) * 100.0, 1) if total_indexed > 0 else 0.0,
                }
            )

        global_count = 0
        global_chars = 0
        global_cats = 0
        for pid, stat in stats_by_project.items():
            if pid is None or pid not in seen_pids:
                global_count += stat["entry_count"]
                global_chars += stat["indexed_chars"]
                global_cats += stat["category_count"]
        if global_count > 0:
            buckets.append(
                {
                    "project_id": None,
                    "project_name": "Global (Unassigned)",
                    "folder_name": "(global)",
                    "entry_count": global_count,
                    "indexed_chars": global_chars,
                    "category_count": global_cats,
                    "share_pct": round((global_count / total_indexed) * 100.0, 1) if total_indexed > 0 else 0.0,
                }
            )

        buckets.sort(key=lambda b: (-b["entry_count"], str(b["folder_name"]).lower()))
        return {
            "total_indexed": total_indexed,
            "folder_count": len(buckets),
            "buckets": buckets,
        }

    def search_memories_fts(self, query: str, limit: int = 12, project_id: int | None = None) -> list[dict[str, Any]]:
        tokens = [re.sub(r"[^a-zA-Z0-9_-]", "", tok) for tok in query.strip().split()]
        tokens = [t for t in tokens if len(t) >= 2][:8]
        if not tokens:
            return self.list_memories(limit, project_id=project_id)
        fts_expr = " OR ".join(f'"{t}"*' for t in tokens)
        base_fts_sql = """
            SELECT m.*, COALESCE(p.name, 'Global (Unassigned)') AS project_name,
                   COALESCE(p.folder_name, '(global)') AS folder_name
            FROM memories_fts f
            JOIN memories m ON m.id = f.rowid
            LEFT JOIN projects p ON p.id = m.project_id
        """
        with _DB_LOCK:
            try:
                if project_id == 0:
                    rows = self.conn.execute(
                        f"{base_fts_sql} WHERE memories_fts MATCH ? AND m.project_id IS NULL ORDER BY bm25(memories_fts) ASC LIMIT ?",
                        (fts_expr, limit),
                    ).fetchall()
                elif project_id is not None and project_id > 0:
                    rows = self.conn.execute(
                        f"{base_fts_sql} WHERE memories_fts MATCH ? AND m.project_id = ? ORDER BY bm25(memories_fts) ASC LIMIT ?",
                        (fts_expr, int(project_id), limit),
                    ).fetchall()
                else:
                    rows = self.conn.execute(
                        f"{base_fts_sql} WHERE memories_fts MATCH ? ORDER BY bm25(memories_fts) ASC LIMIT ?",
                        (fts_expr, limit),
                    ).fetchall()
                return [self._map_memory(r) for r in rows]
            except sqlite3.OperationalError:
                return self.list_memories(limit, project_id=project_id)

    def delete_memory(self, memory_id: int) -> None:
        with _DB_LOCK:
            self.conn.execute("DELETE FROM memories WHERE id = ?", (memory_id,))
            self.conn.commit()

    # --- Routines (jobs) ---
    def list_jobs(self) -> list[dict[str, Any]]:
        with _DB_LOCK:
            rows = self.conn.execute(
                """
                SELECT j.*, b.name AS bot_name FROM jobs j
                LEFT JOIN bots b ON b.id = j.bot_id
                ORDER BY j.id DESC
                """
            ).fetchall()
            return [
                {
                    "id": int(r["id"]),
                    "bot_id": int(r["bot_id"]),
                    "bot_name": str(r["bot_name"] or "Agent"),
                    "project_id": int(r["project_id"]),
                    "title": str(r["title"]),
                    "prompt": str(r["prompt"]),
                    "schedule_type": str(r["schedule_type"]),
                    "interval_minutes": int(r["interval_minutes"]),
                    "next_run_at": str(r["next_run_at"]),
                    "last_run_at": str(r["last_run_at"]) if r["last_run_at"] else None,
                    "last_output": str(r["last_output"] or ""),
                    "enabled": bool(r["enabled"]),
                    "created_at": str(r["created_at"]),
                }
                for r in rows
            ]

    def create_job(self, payload: dict[str, Any]) -> dict[str, Any]:
        title = str(payload.get("title", "")).strip()[:80]
        prompt = str(payload.get("prompt", "")).strip()
        if not title or not prompt:
            raise ValueError("Routine title and prompt are required.")
        schedule_type = "once" if payload.get("schedule_type") == "once" else "interval"
        interval_min = max(5, int(payload.get("interval_minutes", 60)))
        next_run = datetime.fromtimestamp(time.time() + interval_min * 60, tz=timezone.utc).isoformat()
        with _DB_LOCK:
            cur = self.conn.execute(
                """
                INSERT INTO jobs (bot_id, project_id, title, prompt, schedule_type, interval_minutes, next_run_at, enabled)
                VALUES (?, ?, ?, ?, ?, ?, ?, 1)
                """,
                (int(payload["bot_id"]), int(payload["project_id"]), title, prompt, schedule_type, interval_min, next_run),
            )
            jid = int(cur.lastrowid)
            self.conn.commit()
        return next(j for j in self.list_jobs() if j["id"] == jid)

    def update_job_run(self, job_id: int, output: str, next_run_at: str, disable_after: bool = False) -> None:
        with _DB_LOCK:
            self.conn.execute(
                """
                UPDATE jobs
                SET last_run_at = datetime('now'),
                    last_output = ?,
                    next_run_at = ?,
                    enabled = CASE WHEN ? = 1 THEN 0 ELSE enabled END
                WHERE id = ?
                """,
                (output[:2000], next_run_at, 1 if disable_after else 0, job_id),
            )
            self.conn.commit()

    def toggle_job(self, job_id: int, enabled: bool) -> None:
        with _DB_LOCK:
            self.conn.execute("UPDATE jobs SET enabled = ? WHERE id = ?", (1 if enabled else 0, job_id))
            self.conn.commit()

    def delete_job(self, job_id: int) -> None:
        with _DB_LOCK:
            self.conn.execute("DELETE FROM jobs WHERE id = ?", (job_id,))
            self.conn.commit()

    # --- Webhook Plugins ---
    def list_plugins(self) -> list[dict[str, Any]]:
        with _DB_LOCK:
            rows = self.conn.execute("SELECT * FROM plugins ORDER BY id ASC").fetchall()
            return [
                {
                    "id": int(r["id"]),
                    "name": str(r["name"]),
                    "description": str(r["description"] or ""),
                    "webhook_url": str(r["webhook_url"]),
                    "method": "GET" if r["method"] == "GET" else "POST",
                    "enabled": bool(r["enabled"]),
                    "created_at": str(r["created_at"]),
                }
                for r in rows
            ]

    def create_plugin(self, payload: dict[str, Any]) -> dict[str, Any]:
        name = re.sub(r"[^a-zA-Z0-9_-]", "_", str(payload.get("name", "")).strip())[:48]
        if not name:
            raise ValueError("Plugin name is required.")
        method = "GET" if payload.get("method") == "GET" else "POST"
        with _DB_LOCK:
            cur = self.conn.execute(
                "INSERT INTO plugins (name, description, webhook_url, method, enabled) VALUES (?, ?, ?, ?, 1)",
                (name, str(payload.get("description", "")).strip()[:180], str(payload["webhook_url"]).strip(), method),
            )
            pid = int(cur.lastrowid)
            self.conn.commit()
        return next(p for p in self.list_plugins() if p["id"] == pid)

    def delete_plugin(self, plugin_id: int) -> None:
        with _DB_LOCK:
            self.conn.execute("DELETE FROM plugins WHERE id = ?", (plugin_id,))
            self.conn.commit()

    # --- Native SQLite Online Backup ---
    def create_backup(self) -> dict[str, Any]:
        stamp = datetime.now(timezone.utc).strftime("%Y-%m-%dT%H-%M-%SZ")
        filename = f"botverse-backup-{stamp}.db"
        dest_path = get_backups_dir() / filename
        with _DB_LOCK:
            dst = sqlite3.connect(str(dest_path))
            try:
                self.conn.backup(dst)
            finally:
                dst.close()
        size_bytes = dest_path.stat().st_size
        return {
            "filename": filename,
            "path": str(dest_path),
            "bytes": size_bytes,
            "createdAt": _utc_now_iso(),
        }

    # --- Background Worker Tasks & Steering Inbox ---
    def _row_to_active_task(self, r: sqlite3.Row) -> dict[str, Any]:
        try:
            inbox = json.loads(r["inbox_notes_json"] or "[]")
            if not isinstance(inbox, list):
                inbox = []
        except Exception:
            inbox = []
        return {
            "id": int(r["id"]),
            "bot_id": int(r["bot_id"]),
            "bot_name": str(r["bot_name"]) if "bot_name" in r.keys() and r["bot_name"] else "Agent",
            "chat_id": int(r["chat_id"]),
            "project_id": int(r["project_id"]),
            "goal": str(r["goal"]),
            "status": str(r["status"]),
            "progress_note": str(r["progress_note"] or ""),
            "control_signal": str(r["control_signal"] or "run"),
            "inbox_notes": inbox,
            "result": str(r["result"] or ""),
            "model_trace": str(r["model_trace"] or ""),
            "created_at": str(r["created_at"]),
            "updated_at": str(r["updated_at"]),
        }

    def create_active_task(self, bot_id: int, chat_id: int, project_id: int, goal: str) -> dict[str, Any]:
        with _DB_LOCK:
            cur = self.conn.execute(
                """
                INSERT INTO active_tasks (bot_id, chat_id, project_id, goal, status, progress_note, control_signal, inbox_notes_json)
                VALUES (?, ?, ?, ?, 'running', 'Queued in background worker...', 'run', '[]')
                """,
                (int(bot_id), int(chat_id), int(project_id), str(goal)[:1200]),
            )
            tid = int(cur.lastrowid)
            self.conn.commit()
        task = self.get_active_task(tid)
        if not task:
            raise RuntimeError("Failed to create background task.")
        return task

    def get_active_task(self, task_id: int) -> dict[str, Any] | None:
        with _DB_LOCK:
            row = self.conn.execute(
                """
                SELECT t.*, b.name AS bot_name
                FROM active_tasks t
                LEFT JOIN bots b ON b.id = t.bot_id
                WHERE t.id = ?
                """,
                (int(task_id),),
            ).fetchone()
            return self._row_to_active_task(row) if row else None

    def get_running_task_for_chat(self, chat_id: int) -> dict[str, Any] | None:
        with _DB_LOCK:
            row = self.conn.execute(
                """
                SELECT t.*, b.name AS bot_name
                FROM active_tasks t
                LEFT JOIN bots b ON b.id = t.bot_id
                WHERE t.chat_id = ? AND t.status = 'running'
                ORDER BY t.id DESC LIMIT 1
                """,
                (int(chat_id),),
            ).fetchone()
            return self._row_to_active_task(row) if row else None

    def list_active_tasks(self, chat_id: int | None = None, limit: int = 20) -> list[dict[str, Any]]:
        with _DB_LOCK:
            if chat_id is not None:
                rows = self.conn.execute(
                    """
                    SELECT t.*, b.name AS bot_name
                    FROM active_tasks t
                    LEFT JOIN bots b ON b.id = t.bot_id
                    WHERE t.chat_id = ?
                    ORDER BY t.id DESC LIMIT ?
                    """,
                    (int(chat_id), int(limit)),
                ).fetchall()
            else:
                rows = self.conn.execute(
                    """
                    SELECT t.*, b.name AS bot_name
                    FROM active_tasks t
                    LEFT JOIN bots b ON b.id = t.bot_id
                    WHERE t.status = 'running'
                    ORDER BY t.id DESC LIMIT ?
                    """,
                    (int(limit),),
                ).fetchall()
            return [self._row_to_active_task(r) for r in rows]

    def update_task_progress(self, task_id: int, progress_note: str) -> None:
        with _DB_LOCK:
            self.conn.execute(
                """
                UPDATE active_tasks
                SET progress_note = ?, updated_at = datetime('now')
                WHERE id = ? AND status = 'running'
                """,
                (str(progress_note)[:240], int(task_id)),
            )
            self.conn.commit()

    def append_task_inbox_note(self, task_id: int, note_text: str) -> dict[str, Any] | None:
        with _DB_LOCK:
            row = self.conn.execute("SELECT inbox_notes_json FROM active_tasks WHERE id = ?", (int(task_id),)).fetchone()
            if not row:
                return None
            try:
                notes = json.loads(row["inbox_notes_json"] or "[]")
                if not isinstance(notes, list):
                    notes = []
            except Exception:
                notes = []
            notes.append({"text": str(note_text)[:2000], "at": _utc_now_iso()})
            self.conn.execute(
                """
                UPDATE active_tasks
                SET inbox_notes_json = ?, updated_at = datetime('now')
                WHERE id = ?
                """,
                (json.dumps(notes), int(task_id)),
            )
            self.conn.commit()
        return self.get_active_task(task_id)

    def drain_task_inbox(self, task_id: int) -> tuple[str, list[str]]:
        with _DB_LOCK:
            row = self.conn.execute(
                "SELECT control_signal, inbox_notes_json FROM active_tasks WHERE id = ?",
                (int(task_id),),
            ).fetchone()
            if not row:
                return "stop", []
            signal = str(row["control_signal"] or "run")
            try:
                raw_notes = json.loads(row["inbox_notes_json"] or "[]")
                notes = [str(n.get("text", "")).strip() for n in raw_notes if isinstance(n, dict) and str(n.get("text", "")).strip()]
            except Exception:
                notes = []
            if notes:
                self.conn.execute(
                    "UPDATE active_tasks SET inbox_notes_json = '[]', updated_at = datetime('now') WHERE id = ?",
                    (int(task_id),),
                )
                self.conn.commit()
            return signal, notes

    def request_task_stop(self, task_id: int) -> dict[str, Any] | None:
        with _DB_LOCK:
            self.conn.execute(
                """
                UPDATE active_tasks
                SET control_signal = 'stop',
                    progress_note = 'Stopping after current step...',
                    updated_at = datetime('now')
                WHERE id = ? AND status = 'running'
                """,
                (int(task_id),),
            )
            self.conn.commit()
        return self.get_active_task(task_id)

    def finish_active_task(self, task_id: int, status: str, result: str, model_trace: str = "") -> dict[str, Any] | None:
        clean_status = status if status in ("done", "stopped", "error") else "done"
        progress = "Completed" if clean_status == "done" else ("Stopped by user" if clean_status == "stopped" else "Failed")
        with _DB_LOCK:
            self.conn.execute(
                """
                UPDATE active_tasks
                SET status = ?,
                    progress_note = ?,
                    result = ?,
                    model_trace = ?,
                    updated_at = datetime('now')
                WHERE id = ?
                """,
                (clean_status, progress, str(result)[:8000], str(model_trace)[:240], int(task_id)),
            )
            self.conn.commit()
        return self.get_active_task(task_id)

    # --- App Launch Tracking, Saved Terminal History & Daily Previous-Launch Bullet Summaries ---
    def _record_fresh_boot_locked(self, started_at_iso: str | None = None) -> dict[str, Any]:
        started_at = started_at_iso or _utc_now_iso()
        boot_date = started_at[:10]
        boot_uid = f"launch_{int(time.time() * 1000)}_{secrets.token_hex(4)}"
        cur = self.conn.execute(
            "INSERT INTO app_boots (boot_uid, boot_date, started_at) VALUES (?, ?, ?)",
            (boot_uid, boot_date, started_at),
        )
        self.conn.commit()
        return {
            "id": int(cur.lastrowid),
            "bootUid": boot_uid,
            "bootDate": boot_date,
            "startedAt": started_at,
        }

    def get_current_boot(self) -> dict[str, Any]:
        with _DB_LOCK:
            if not self.current_boot:
                self.current_boot = self._record_fresh_boot_locked()
            return dict(self.current_boot)

    def start_fresh_boot(self, started_at_iso: str | None = None) -> dict[str, Any]:
        with _DB_LOCK:
            self.current_boot = self._record_fresh_boot_locked(started_at_iso=started_at_iso)
            return dict(self.current_boot)

    def insert_terminal_history(
        self,
        *,
        entry_id: str,
        project_id: int,
        terminal_id: int,
        bot_name: str,
        command: str,
        cwd: str,
        output: str,
        error: str | None,
        queued_ms: int,
        duration_ms: int,
        finished_at: str,
        boot_id: int | None = None,
    ) -> None:
        with _DB_LOCK:
            boot = self.current_boot or self._record_fresh_boot_locked()
            eff_boot_id = int(boot_id) if boot_id is not None else int(boot["id"])
            fin = finished_at or _utc_now_iso()
            day_key = fin[:10]
            clean_out = str(output or "").replace("\x00", "")[:2000]
            clean_err = str(error).replace("\x00", "")[:600] if error else None
            tid = 2 if int(terminal_id) == 2 else (3 if int(terminal_id) == 3 else 1)
            self.conn.execute(
                """
                INSERT OR REPLACE INTO terminal_history (
                    id, project_id, boot_id, terminal_id, bot_name, command, cwd,
                    output_excerpt, error, queued_ms, duration_ms, finished_at, day_key
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    str(entry_id)[:96],
                    int(project_id),
                    eff_boot_id,
                    tid,
                    (str(bot_name or "User").strip() or "User")[:64],
                    str(command or "").strip()[:600],
                    str(cwd or "")[:260],
                    clean_out,
                    clean_err,
                    max(0, int(queued_ms or 0)),
                    max(0, int(duration_ms or 0)),
                    fin,
                    day_key,
                ),
            )
            self.conn.commit()

    def list_terminal_history(
        self,
        project_id: int,
        *,
        limit: int = 40,
        current_boot_only: bool = False,
        boot_id: int | None = None,
    ) -> list[dict[str, Any]]:
        safe_limit = max(1, min(200, int(limit or 40)))
        with _DB_LOCK:
            cur_boot_id = int((self.current_boot or {}).get("id") or 0)
            if boot_id is not None:
                rows = self.conn.execute(
                    """
                    SELECT * FROM terminal_history
                    WHERE project_id = ? AND boot_id = ?
                    ORDER BY finished_at DESC, rowid DESC
                    LIMIT ?
                    """,
                    (int(project_id), int(boot_id), safe_limit),
                ).fetchall()
            elif current_boot_only:
                rows = self.conn.execute(
                    """
                    SELECT * FROM terminal_history
                    WHERE project_id = ? AND boot_id = ?
                    ORDER BY finished_at DESC, rowid DESC
                    LIMIT ?
                    """,
                    (int(project_id), cur_boot_id, safe_limit),
                ).fetchall()
            else:
                rows = self.conn.execute(
                    """
                    SELECT * FROM terminal_history
                    WHERE project_id = ?
                    ORDER BY finished_at DESC, rowid DESC
                    LIMIT ?
                    """,
                    (int(project_id), safe_limit),
                ).fetchall()
            result: list[dict[str, Any]] = []
            for r in rows:
                row_boot_id = int(r["boot_id"])
                result.append(
                    {
                        "id": str(r["id"]),
                        "terminalId": int(r["terminal_id"]),
                        "bootId": row_boot_id,
                        "isCurrentBoot": row_boot_id == cur_boot_id,
                        "dayKey": str(r["day_key"] or ""),
                        "cwd": str(r["cwd"] or ""),
                        "botName": str(r["bot_name"] or "User"),
                        "command": str(r["command"] or ""),
                        "output": str(r["output_excerpt"] or ""),
                        "error": str(r["error"]) if r["error"] is not None else None,
                        "queuedMs": int(r["queued_ms"] or 0),
                        "durationMs": int(r["duration_ms"] or 0),
                        "finishedAt": str(r["finished_at"] or ""),
                    }
                )
            return result

    def count_terminal_history(self, project_id: int, *, current_boot_only: bool = False) -> int:
        with _DB_LOCK:
            if current_boot_only:
                cur_boot_id = int((self.current_boot or {}).get("id") or 0)
                row = self.conn.execute(
                    "SELECT COUNT(*) AS c FROM terminal_history WHERE project_id = ? AND boot_id = ?",
                    (int(project_id), cur_boot_id),
                ).fetchone()
            else:
                row = self.conn.execute(
                    "SELECT COUNT(*) AS c FROM terminal_history WHERE project_id = ?",
                    (int(project_id),),
                ).fetchone()
            return int(row["c"]) if row else 0

    @staticmethod
    def _row_to_boot_summary(r: sqlite3.Row) -> dict[str, Any]:
        bullets: list[str] = []
        try:
            parsed = json.loads(str(r["bullets_json"] or "[]"))
            if isinstance(parsed, list):
                bullets = [str(b) for b in parsed if str(b).strip()]
        except Exception:
            bullets = []
        return {
            "id": int(r["id"]),
            "projectId": int(r["project_id"]),
            "bootId": int(r["boot_id"]),
            "summaryDate": str(r["summary_date"] or ""),
            "bootStartedAt": str(r["boot_started_at"] or ""),
            "commandCount": int(r["command_count"] or 0),
            "errorCount": int(r["error_count"] or 0),
            "bullets": bullets,
            "summaryMarkdown": str(r["summary_markdown"] or ""),
            "createdAt": str(r["created_at"] or ""),
        }

    def list_terminal_boot_summaries(self, project_id: int, limit: int = 14) -> list[dict[str, Any]]:
        safe_limit = max(1, min(60, int(limit or 14)))
        with _DB_LOCK:
            rows = self.conn.execute(
                """
                SELECT * FROM terminal_boot_summaries
                WHERE project_id = ?
                ORDER BY summary_date DESC, boot_id DESC, id DESC
                LIMIT ?
                """,
                (int(project_id), safe_limit),
            ).fetchall()
            return [self._row_to_boot_summary(r) for r in rows]

    @staticmethod
    def _build_boot_summary_bullets(
        boot_id: int,
        boot_started_at: str,
        entries: list[sqlite3.Row],
    ) -> tuple[list[str], str, int]:
        total = len(entries)
        errors = [e for e in entries if e["error"]]
        ok_count = total - len(errors)
        terminals_used = sorted({f"T{int(e['terminal_id'])}" for e in entries})
        bots_used = list(dict.fromkeys((str(e["bot_name"] or "User").strip() or "User") for e in entries))[:6]
        stamp = str(boot_started_at)[:16].replace("T", " ")

        err_clause = f", {len(errors)} failed" if errors else ""
        bullets: list[str] = [
            f"Launch #{boot_id} ({stamp} UTC): {total} command{'s' if total != 1 else ''} across "
            f"{', '.join(terminals_used)} ({ok_count} ok{err_clause}) by {', '.join(bots_used)}."
        ]

        cmd_counts: dict[str, int] = {}
        touched_paths: list[str] = []
        highlights: list[str] = []

        for e in entries:
            clean_cmd = re.sub(r"\s+", " ", str(e["command"] or "")).strip()
            if clean_cmd:
                cmd_counts[clean_cmd] = cmd_counts.get(clean_cmd, 0) + 1
                parts = clean_cmd.split(" ")
                verb = parts[0].lower()
                if verb in ("cd", "mkdir", "cat", "head", "tail", "wc", "ls") and len(parts) > 1:
                    p = parts[1][:64]
                    if p not in touched_paths:
                        touched_paths.append(p)
                elif verb == "grep" and len(parts) > 2:
                    p = parts[2][:64]
                    if p not in touched_paths:
                        touched_paths.append(p)
            cwd = str(e["cwd"] or "").strip("/")
            if cwd:
                cpath = f"/{cwd}"
                if cpath not in touched_paths:
                    touched_paths.append(cpath)
            if not e["error"] and e["output_excerpt"] and len(highlights) < 3:
                for line in str(e["output_excerpt"]).splitlines():
                    trimmed = line.strip()
                    if trimmed and not trimmed.startswith("Slept "):
                        snippet = trimmed if len(trimmed) <= 105 else f"{trimmed[:102]}..."
                        hl = f"`{clean_cmd[:40]}` -> {snippet}"
                        if hl not in highlights:
                            highlights.append(hl)
                        break

        top_cmds = sorted(cmd_counts.items(), key=lambda kv: (-kv[1], kv[0]))[:5]
        if top_cmds:
            formatted = [f"{cmd} ({cnt}x)" if cnt > 1 else cmd for cmd, cnt in top_cmds]
            bullets.append(f"Commands executed: {'; '.join(formatted)}.")

        if touched_paths:
            bullets.append(f"Workspace paths touched: {', '.join(touched_paths[:6])}.")

        if highlights:
            bullets.append(f"Key outputs: {' | '.join(highlights[:2])}.")

        if errors:
            uniq_errs: list[str] = []
            for e in errors:
                msg = re.sub(r"\s+", " ", str(e["error"] or "")).strip()
                item = f"{str(e['command'])[:36]} ({msg[:90]})"
                if item not in uniq_errs:
                    uniq_errs.append(item)
            bullets.append(f"Errors encountered: {'; '.join(uniq_errs[:2])}.")

        summary_md = "\n".join(
            [f"Previous Launch #{boot_id} Terminal Summary ({stamp} UTC):", *[f"- {b}" for b in bullets]]
        )
        return bullets, summary_md, len(errors)

    def summarize_previous_boot_history(
        self,
        *,
        project_id: int | None = None,
        summary_date: str | None = None,
    ) -> dict[str, Any]:
        target_date = str(summary_date or _utc_today())[:10]
        created: list[dict[str, Any]] = []
        skipped = 0

        with _DB_LOCK:
            cur_boot = self.current_boot or self._record_fresh_boot_locked()
            cur_boot_id = int(cur_boot["id"])
            if project_id is not None:
                project_ids = [int(project_id)]
            else:
                project_ids = [
                    int(r["id"]) for r in self.conn.execute("SELECT id FROM projects ORDER BY id ASC").fetchall()
                ]

            for pid in project_ids:
                prev_boots = self.conn.execute(
                    """
                    SELECT DISTINCT h.boot_id, COALESCE(b.started_at, MIN(h.finished_at)) AS boot_started_at
                    FROM terminal_history h
                    LEFT JOIN app_boots b ON b.id = h.boot_id
                    WHERE h.project_id = ? AND h.boot_id < ?
                    GROUP BY h.boot_id
                    ORDER BY h.boot_id DESC
                    LIMIT 7
                    """,
                    (pid, cur_boot_id),
                ).fetchall()

                for pb in prev_boots:
                    prev_boot_id = int(pb["boot_id"])
                    exists = self.conn.execute(
                        "SELECT id FROM terminal_boot_summaries WHERE project_id = ? AND boot_id = ? LIMIT 1",
                        (pid, prev_boot_id),
                    ).fetchone()
                    if exists:
                        skipped += 1
                        continue

                    entries = self.conn.execute(
                        """
                        SELECT terminal_id, bot_name, command, cwd, output_excerpt, error
                        FROM terminal_history
                        WHERE project_id = ? AND boot_id = ?
                        ORDER BY finished_at ASC, rowid ASC
                        """,
                        (pid, prev_boot_id),
                    ).fetchall()
                    if not entries:
                        continue

                    boot_started_at = str(pb["boot_started_at"] or _utc_now_iso())
                    bullets, summary_md, err_cnt = self._build_boot_summary_bullets(
                        prev_boot_id, boot_started_at, entries
                    )

                    cur = self.conn.execute(
                        """
                        INSERT OR IGNORE INTO terminal_boot_summaries (
                            project_id, boot_id, summary_date, boot_started_at,
                            command_count, error_count, bullets_json, summary_markdown
                        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
                        """,
                        (
                            pid,
                            prev_boot_id,
                            target_date,
                            boot_started_at,
                            len(entries),
                            err_cnt,
                            json.dumps(bullets),
                            summary_md,
                        ),
                    )
                    if cur.rowcount and cur.rowcount > 0:
                        row = self.conn.execute(
                            "SELECT * FROM terminal_boot_summaries WHERE id = ?",
                            (int(cur.lastrowid),),
                        ).fetchone()
                        if row:
                            created.append(self._row_to_boot_summary(row))

                        mem_prefix = f"[Previous Launch #{prev_boot_id} Terminal Summary · {target_date}]"
                        mem_exists = self.conn.execute(
                            "SELECT id FROM memories WHERE project_id = ? AND category = 'terminal_launch_summary' AND fact LIKE ? LIMIT 1",
                            (pid, f"{mem_prefix}%"),
                        ).fetchone()
                        if not mem_exists:
                            mem_fact = (mem_prefix + "\n" + "\n".join(f"- {b}" for b in bullets))[:1180]
                            self.conn.execute(
                                "INSERT INTO memories (project_id, bot_id, fact, category) VALUES (?, NULL, ?, ?)",
                                (pid, mem_fact, "terminal_launch_summary"),
                            )
            self.conn.commit()
        return {"created": created, "skipped": skipped}

    def run_daily_terminal_summary_sweep(self, summary_date: str | None = None) -> dict[str, Any]:
        target_date = str(summary_date or _utc_today())[:10]
        res = self.summarize_previous_boot_history(summary_date=target_date)
        with _DB_LOCK:
            self.conn.execute(
                """
                INSERT INTO settings (key, value) VALUES ('last_terminal_summary_date', ?)
                ON CONFLICT(key) DO UPDATE SET value = excluded.value
                """,
                (target_date,),
            )
            self.conn.commit()
        return {
            "ran": True,
            "summaryDate": target_date,
            "createdCount": len(res["created"]),
        }

    def prune_old_terminal_history(
        self,
        project_id: int,
        *,
        older_than_days: float | None = 7,
        previous_boots_only: bool = False,
        include_summaries: bool = False,
        clear_all: bool = False,
    ) -> dict[str, int]:
        deleted_history = 0
        deleted_summaries = 0
        with _DB_LOCK:
            current_boot_id = int(self.current_boot.get("id") or 1)
            if clear_all:
                cur = self.conn.execute("DELETE FROM terminal_history WHERE project_id = ?", (int(project_id),))
                deleted_history = int(cur.rowcount or 0)
                if include_summaries:
                    sc = self.conn.execute("DELETE FROM terminal_boot_summaries WHERE project_id = ?", (int(project_id),))
                    deleted_summaries = int(sc.rowcount or 0)
                    self.conn.execute(
                        "DELETE FROM memories WHERE project_id = ? AND category = 'terminal_launch_summary'",
                        (int(project_id),),
                    )
            elif previous_boots_only:
                cur = self.conn.execute(
                    "DELETE FROM terminal_history WHERE project_id = ? AND boot_id < ?",
                    (int(project_id), current_boot_id),
                )
                deleted_history = int(cur.rowcount or 0)
                if include_summaries:
                    sc = self.conn.execute(
                        "DELETE FROM terminal_boot_summaries WHERE project_id = ? AND boot_id < ?",
                        (int(project_id), current_boot_id),
                    )
                    deleted_summaries = int(sc.rowcount or 0)
            else:
                days = max(0.0, float(older_than_days if older_than_days is not None else 7))
                cutoff_dt = datetime.now(timezone.utc) - timedelta(days=days)
                cutoff_iso = cutoff_dt.isoformat()
                cur = self.conn.execute(
                    "DELETE FROM terminal_history WHERE project_id = ? AND finished_at < ?",
                    (int(project_id), cutoff_iso),
                )
                deleted_history = int(cur.rowcount or 0)
                if include_summaries:
                    cutoff_day = cutoff_dt.strftime("%Y-%m-%d")
                    sc = self.conn.execute(
                        "DELETE FROM terminal_boot_summaries WHERE project_id = ? AND summary_date < ?",
                        (int(project_id), cutoff_day),
                    )
                    deleted_summaries = int(sc.rowcount or 0)
            self.conn.commit()
        return {"deletedHistory": deleted_history, "deletedSummaries": deleted_summaries}

    # --- Search History (Record, List, Delete Old) ---
    def _map_search_history_row(self, r: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": int(r["id"]),
            "project_id": int(r["project_id"]) if r["project_id"] is not None else None,
            "scope": str(r["scope"] or "memory"),
            "query": str(r["query"] or ""),
            "result_count": int(r["result_count"] or 0),
            "created_at": str(r["created_at"] or ""),
        }

    def record_search_history(
        self,
        scope: str,
        query: str,
        *,
        project_id: int | None = None,
        result_count: int = 0,
        created_at: str | None = None,
    ) -> dict[str, Any] | None:
        clean_q = str(query or "").strip()[:240]
        if not clean_q:
            return None
        clean_scope = str(scope or "memory").strip().lower()[:32] or "memory"
        pid = int(project_id) if project_id is not None and int(project_id) > 0 else None
        stamp = str(created_at) if created_at else _utc_now_iso()
        with _DB_LOCK:
            latest = self.conn.execute(
                """
                SELECT id, query FROM search_history
                WHERE scope = ? AND COALESCE(project_id, 0) = COALESCE(?, 0)
                ORDER BY id DESC LIMIT 1
                """,
                (clean_scope, pid),
            ).fetchone()
            if latest and str(latest["query"]).lower() == clean_q.lower() and not created_at:
                self.conn.execute(
                    "UPDATE search_history SET result_count = ?, created_at = ? WHERE id = ?",
                    (max(0, int(result_count)), stamp, int(latest["id"])),
                )
                self.conn.commit()
                row = self.conn.execute("SELECT * FROM search_history WHERE id = ?", (int(latest["id"]),)).fetchone()
                return self._map_search_history_row(row)
            cur = self.conn.execute(
                "INSERT INTO search_history (project_id, scope, query, result_count, created_at) VALUES (?, ?, ?, ?, ?)",
                (pid, clean_scope, clean_q, max(0, int(result_count)), stamp),
            )
            self.conn.commit()
            row = self.conn.execute("SELECT * FROM search_history WHERE id = ?", (int(cur.lastrowid),)).fetchone()
            return self._map_search_history_row(row)

    def list_search_history(
        self,
        *,
        scope: str | None = None,
        project_id: int | None = None,
        limit: int = 60,
    ) -> list[dict[str, Any]]:
        safe_limit = max(1, min(200, int(limit)))
        clauses: list[str] = []
        params: list[Any] = []
        if scope and scope != "all":
            clauses.append("scope = ?")
            params.append(str(scope).strip().lower())
        if project_id is not None and int(project_id) > 0:
            clauses.append("project_id = ?")
            params.append(int(project_id))
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with _DB_LOCK:
            rows = self.conn.execute(
                f"SELECT * FROM search_history {where} ORDER BY created_at DESC, id DESC LIMIT ?",
                (*params, safe_limit),
            ).fetchall()
            return [self._map_search_history_row(r) for r in rows]

    def delete_search_history_entry(self, entry_id: int) -> bool:
        with _DB_LOCK:
            cur = self.conn.execute("DELETE FROM search_history WHERE id = ?", (int(entry_id),))
            self.conn.commit()
            return bool(cur.rowcount and cur.rowcount > 0)

    def prune_old_search_history(
        self,
        *,
        older_than_days: float | None = 7,
        scope: str | None = None,
        project_id: int | None = None,
        clear_all: bool = False,
    ) -> dict[str, int]:
        clauses: list[str] = []
        params: list[Any] = []
        if scope and scope != "all":
            clauses.append("scope = ?")
            params.append(str(scope).strip().lower())
        if project_id is not None and int(project_id) > 0:
            clauses.append("project_id = ?")
            params.append(int(project_id))
        if not clear_all:
            days = max(0.0, float(older_than_days if older_than_days is not None else 7))
            cutoff_iso = (datetime.now(timezone.utc) - timedelta(days=days)).isoformat()
            clauses.append("created_at < ?")
            params.append(cutoff_iso)
        where = f"WHERE {' AND '.join(clauses)}" if clauses else ""
        with _DB_LOCK:
            cur = self.conn.execute(f"DELETE FROM search_history {where}", tuple(params))
            deleted = int(cur.rowcount or 0)
            self.conn.commit()
            remaining = int(self.conn.execute("SELECT COUNT(*) AS c FROM search_history").fetchone()["c"])
        return {"deletedCount": deleted, "remainingCount": remaining}

    # --- Agent Telemetry & Efficiency Metrics ---
    def record_agent_metric(
        self,
        *,
        project_id: int,
        bot_id: int | None = None,
        bot_name: str = "Agent",
        provider_id: int | None = None,
        provider_label: str = "",
        model_id: str = "",
        source: str = "chat",
        latency_ms: int = 0,
        prompt_tokens: int = 0,
        completion_tokens: int = 0,
        total_tokens: int | None = None,
        tokens_estimated: bool = False,
        tools_count: int = 0,
        status: str = "ok",
        created_at: str | None = None,
    ) -> dict[str, Any]:
        p_tok = max(0, int(prompt_tokens or 0))
        c_tok = max(0, int(completion_tokens or 0))
        tot_tok = max(p_tok + c_tok, int(total_tokens if total_tokens is not None else p_tok + c_tok))
        lat_ms = max(0, int(latency_ms or 0))
        t_cnt = max(0, int(tools_count or 0))
        safe_status = "error" if status == "error" else "ok"
        safe_source = source if source in ("chat", "bulk", "routine", "delegate") else "chat"
        stamp = created_at.strip() if isinstance(created_at, str) and created_at.strip() else datetime.now(timezone.utc).isoformat()
        with _DB_LOCK:
            cur = self.conn.execute(
                """
                INSERT INTO agent_metrics (
                    project_id, bot_id, bot_name, provider_id, provider_label, model_id,
                    source, latency_ms, prompt_tokens, completion_tokens, total_tokens,
                    tokens_estimated, tools_count, status, created_at
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    int(project_id),
                    int(bot_id) if bot_id is not None else None,
                    str(bot_name or "Agent").strip()[:80],
                    int(provider_id) if provider_id is not None else None,
                    str(provider_label or "").strip()[:120],
                    str(model_id or "").strip()[:120],
                    safe_source,
                    lat_ms,
                    p_tok,
                    c_tok,
                    tot_tok,
                    1 if tokens_estimated else 0,
                    t_cnt,
                    safe_status,
                    stamp,
                ),
            )
            self.conn.commit()
            row = self.conn.execute("SELECT * FROM agent_metrics WHERE id = ?", (int(cur.lastrowid),)).fetchone()
            return {
                "id": int(row["id"]),
                "project_id": int(row["project_id"]),
                "bot_id": int(row["bot_id"]) if row["bot_id"] is not None else None,
                "bot_name": str(row["bot_name"]),
                "provider_id": int(row["provider_id"]) if row["provider_id"] is not None else None,
                "provider_label": str(row["provider_label"] or ""),
                "model_id": str(row["model_id"] or ""),
                "source": str(row["source"] or "chat"),
                "latency_ms": int(row["latency_ms"] or 0),
                "prompt_tokens": int(row["prompt_tokens"] or 0),
                "completion_tokens": int(row["completion_tokens"] or 0),
                "total_tokens": int(row["total_tokens"] or 0),
                "tokens_estimated": bool(row["tokens_estimated"]),
                "tools_count": int(row["tools_count"] or 0),
                "status": "error" if row["status"] == "error" else "ok",
                "created_at": str(row["created_at"]),
            }

    def get_project_agent_metrics(
        self,
        project_id: int,
        days: int | None = 30,
        bot_id: int | None = None,
    ) -> dict[str, Any]:
        project = self.get_project(int(project_id))
        project_name = str(project["name"]) if project else f"Project #{project_id}"
        clean_days: int | None = None
        if days is not None:
            try:
                d_val = int(days)
                if d_val > 0:
                    clean_days = max(1, min(365, d_val))
            except (TypeError, ValueError):
                clean_days = None

        clauses = ["project_id = ?"]
        params: list[Any] = [int(project_id)]
        if clean_days is not None:
            cutoff_iso = (datetime.now(timezone.utc) - timedelta(days=clean_days)).isoformat()
            clauses.append("created_at >= ?")
            params.append(cutoff_iso)
        if bot_id is not None and int(bot_id) > 0:
            clauses.append("bot_id = ?")
            params.append(int(bot_id))

        with _DB_LOCK:
            rows = self.conn.execute(
                f"SELECT * FROM agent_metrics WHERE {' AND '.join(clauses)} ORDER BY created_at ASC, id ASC LIMIT 500",
                tuple(params),
            ).fetchall()

        trends: list[dict[str, Any]] = []
        for idx, r in enumerate(rows):
            created = str(r["created_at"] or "")
            label = created[5:16].replace("T", " ") if len(created) >= 16 else f"#{idx + 1}"
            trends.append(
                {
                    "id": int(r["id"]),
                    "createdAt": created,
                    "label": label,
                    "botId": int(r["bot_id"]) if r["bot_id"] is not None else None,
                    "botName": str(r["bot_name"] or "Agent"),
                    "providerLabel": str(r["provider_label"] or ""),
                    "modelId": str(r["model_id"] or ""),
                    "source": str(r["source"] or "chat"),
                    "latencyMs": int(r["latency_ms"] or 0),
                    "promptTokens": int(r["prompt_tokens"] or 0),
                    "completionTokens": int(r["completion_tokens"] or 0),
                    "totalTokens": int(r["total_tokens"] or 0),
                    "tokensEstimated": bool(r["tokens_estimated"]),
                    "toolsCount": int(r["tools_count"] or 0),
                    "status": "error" if r["status"] == "error" else "ok",
                }
            )

        total_runs = len(trends)
        ok_items = [t for t in trends if t["status"] == "ok"]
        error_count = total_runs - len(ok_items)
        sorted_lat = sorted(t["latencyMs"] for t in trends)
        total_lat = sum(t["latencyMs"] for t in trends)
        total_prompt = sum(t["promptTokens"] for t in trends)
        total_comp = sum(t["completionTokens"] for t in trends)
        total_tok = sum(t["totalTokens"] for t in trends)
        avg_lat = round(total_lat / total_runs) if total_runs > 0 else 0
        p95_lat = sorted_lat[min(total_runs - 1, int(total_runs * 0.95))] if total_runs > 0 else 0
        ok_sec = sum(max(1, t["latencyMs"]) for t in ok_items) / 1000.0
        ok_out_tok = sum(t["completionTokens"] for t in ok_items)
        tps = round(((ok_out_tok or total_tok) / ok_sec), 1) if ok_items and ok_sec > 0 else 0.0

        grouped: dict[str, list[dict[str, Any]]] = {}
        for pt in trends:
            key = f"{pt['botId'] if pt['botId'] is not None else 'unlinked'}::{pt['botName']}::{pt['modelId'] or pt['providerLabel'] or 'default'}"
            grouped.setdefault(key, []).append(pt)

        by_bot: list[dict[str, Any]] = []
        for cfg_key, items in grouped.items():
            runs = len(items)
            ok_list = [i for i in items if i["status"] == "ok"]
            errs = runs - len(ok_list)
            s_lat = sum(i["latencyMs"] for i in items)
            min_lat = min(i["latencyMs"] for i in items)
            max_lat = max(i["latencyMs"] for i in items)
            s_prompt = sum(i["promptTokens"] for i in items)
            s_comp = sum(i["completionTokens"] for i in items)
            s_tot = sum(i["totalTokens"] for i in items)
            s_tools = sum(i["toolsCount"] for i in items)
            avg_l = round(s_lat / runs)
            avg_p = round(s_prompt / runs)
            avg_c = round(s_comp / runs)
            avg_t = round(s_tot / runs)
            sec_g = sum(max(1, i["latencyMs"]) for i in ok_list) / 1000.0
            out_g = sum(i["completionTokens"] for i in ok_list)
            tps_g = round(((out_g or s_tot) / sec_g), 1) if ok_list and sec_g > 0 else 0.0
            ms_per_100 = round((s_lat / (s_tot / 100.0)), 1) if s_tot > 0 else float(avg_l)
            err_rate = errs / runs
            eff_score = (
                0.0
                if not ok_list
                else round((1000.0 / max(1.0, avg_l * 0.45 + avg_t * 0.55)) * (1.0 - err_rate * 0.65) * 1000.0, 1)
            )
            by_bot.append(
                {
                    "configKey": cfg_key,
                    "botId": items[0]["botId"],
                    "botName": items[0]["botName"],
                    "providerLabel": items[0]["providerLabel"],
                    "modelId": items[0]["modelId"],
                    "runs": runs,
                    "okRuns": len(ok_list),
                    "errorCount": errs,
                    "avgLatencyMs": avg_l,
                    "minLatencyMs": min_lat,
                    "maxLatencyMs": max_lat,
                    "avgPromptTokens": avg_p,
                    "avgCompletionTokens": avg_c,
                    "avgTotalTokens": avg_t,
                    "totalTokens": s_tot,
                    "tokensPerSec": tps_g,
                    "msPer100Tokens": ms_per_100,
                    "toolsCount": s_tools,
                    "efficiencyScore": eff_score,
                    "isMostEfficient": False,
                }
            )

        by_bot.sort(key=lambda x: (-x["efficiencyScore"], x["avgLatencyMs"], x["avgTotalTokens"]))
        if by_bot and by_bot[0]["okRuns"] > 0:
            by_bot[0]["isMostEfficient"] = True
        top = next((b for b in by_bot if b["isMostEfficient"]), None)

        return {
            "projectId": int(project_id),
            "projectName": project_name,
            "days": clean_days,
            "summary": {
                "totalRuns": total_runs,
                "okRuns": len(ok_items),
                "errorCount": error_count,
                "errorRatePct": round((error_count / total_runs) * 100.0, 1) if total_runs > 0 else 0.0,
                "avgLatencyMs": avg_lat,
                "p95LatencyMs": p95_lat,
                "totalPromptTokens": total_prompt,
                "totalCompletionTokens": total_comp,
                "totalTokens": total_tok,
                "avgTokensPerRun": round(total_tok / total_runs) if total_runs > 0 else 0,
                "tokensPerSec": tps,
                "mostEfficientBot": (
                    {
                        "botName": top["botName"],
                        "modelId": top["modelId"],
                        "providerLabel": top["providerLabel"],
                        "avgLatencyMs": top["avgLatencyMs"],
                        "avgTotalTokens": top["avgTotalTokens"],
                        "tokensPerSec": top["tokensPerSec"],
                    }
                    if top
                    else None
                ),
            },
            "byBot": by_bot,
            "trends": trends,
        }

    # --- Phase 2: Project Leader Governance, Scoped Helper & Team Work ---

    def get_project_governance(self, project_id: int) -> dict[str, Any]:
        pid = int(project_id or 1)
        with _DB_LOCK:
            row = self.conn.execute(
                "SELECT * FROM project_governance WHERE project_id = ?",
                (pid,),
            ).fetchone()
            bots = [b for b in self.list_bots() if int(b["project_id"]) == pid]
            all_bots = bots if bots else self.list_bots()
            default_leader = next(
                (b for b in all_bots if b.get("role_tier") == "Commander" or "leader" in b["name"].lower() or "architect" in b["name"].lower()),
                all_bots[0] if all_bots else None,
            )
            if not row:
                default_rules = (
                    "1. Follow the Leader's plan and never take autonomous side actions without delegation.\n"
                    "2. Keep outputs focused, verifiable, and grounded in the project files.\n"
                    "3. Hand control back cleanly when your assigned step is complete."
                )
                leader_id = int(default_leader["id"]) if default_leader else None
                self.conn.execute(
                    """
                    INSERT OR IGNORE INTO project_governance
                    (project_id, leader_bot_id, leader_rules, governance_mode, designated_bot_id, helper_bot_id, helper_scope_mode, helper_range_json, team_work_enabled, updated_at)
                    VALUES (?, ?, ?, 'leader_controlled', NULL, NULL, 'entire_project', '[]', 1, datetime('now'))
                    """,
                    (pid, leader_id, default_rules),
                )
                self.conn.commit()
                row = self.conn.execute(
                    "SELECT * FROM project_governance WHERE project_id = ?",
                    (pid,),
                ).fetchone()

            if not row:
                return {
                    "project_id": pid,
                    "leader_bot_id": int(default_leader["id"]) if default_leader else None,
                    "leader_rules": "1. Follow the Leader's rules.",
                    "governance_mode": "leader_controlled",
                    "designated_bot_id": None,
                    "helper_bot_id": None,
                    "helper_scope_mode": "entire_project",
                    "helper_range_bot_ids": [],
                    "team_work_enabled": True,
                    "updated_at": datetime.now(timezone.utc).isoformat(),
                }

            try:
                parsed_range = json.loads(str(row["helper_range_json"] or "[]"))
                range_ids = [int(x) for x in parsed_range if int(x) > 0] if isinstance(parsed_range, list) else []
            except Exception:
                range_ids = []

            helper_id = int(row["helper_bot_id"]) if row["helper_bot_id"] is not None else None
            if helper_id is not None:
                range_ids = [bid for bid in range_ids if bid != helper_id]

            return {
                "project_id": int(row["project_id"]),
                "leader_bot_id": int(row["leader_bot_id"]) if row["leader_bot_id"] is not None else (int(default_leader["id"]) if default_leader else None),
                "leader_rules": str(row["leader_rules"] or ""),
                "governance_mode": "designated_bot" if str(row["governance_mode"]) == "designated_bot" else "leader_controlled",
                "designated_bot_id": int(row["designated_bot_id"]) if row["designated_bot_id"] is not None else None,
                "helper_bot_id": helper_id,
                "helper_scope_mode": "specific_range" if str(row["helper_scope_mode"]) == "specific_range" else "entire_project",
                "helper_range_bot_ids": range_ids,
                "team_work_enabled": bool(row["team_work_enabled"]),
                "updated_at": str(row["updated_at"] or ""),
            }

    def update_project_governance(self, project_id: int, payload: dict[str, Any]) -> dict[str, Any]:
        pid = int(project_id or 1)
        current = self.get_project_governance(pid)
        leader_bot_id = (
            (int(payload["leader_bot_id"]) if payload["leader_bot_id"] else None)
            if "leader_bot_id" in payload
            else current["leader_bot_id"]
        )
        leader_rules = (
            str(payload["leader_rules"]).strip()
            if "leader_rules" in payload and payload["leader_rules"] is not None
            else current["leader_rules"]
        )
        governance_mode = (
            ("designated_bot" if str(payload["governance_mode"]) == "designated_bot" else "leader_controlled")
            if "governance_mode" in payload
            else current["governance_mode"]
        )
        designated_bot_id = (
            (int(payload["designated_bot_id"]) if payload["designated_bot_id"] else None)
            if "designated_bot_id" in payload
            else current["designated_bot_id"]
        )
        helper_bot_id = (
            (int(payload["helper_bot_id"]) if payload["helper_bot_id"] else None)
            if "helper_bot_id" in payload
            else current["helper_bot_id"]
        )
        helper_scope_mode = (
            ("specific_range" if str(payload["helper_scope_mode"]) == "specific_range" else "entire_project")
            if "helper_scope_mode" in payload
            else current["helper_scope_mode"]
        )
        raw_range = payload.get("helper_range_bot_ids", current["helper_range_bot_ids"])
        range_ids = [
            int(x)
            for x in (raw_range if isinstance(raw_range, list) else [])
            if int(x) > 0 and int(x) != (helper_bot_id or -1)
        ]
        team_work_enabled = (
            bool(payload["team_work_enabled"])
            if "team_work_enabled" in payload
            else current["team_work_enabled"]
        )
        with _DB_LOCK:
            self.conn.execute(
                """
                INSERT INTO project_governance
                (project_id, leader_bot_id, leader_rules, governance_mode, designated_bot_id, helper_bot_id, helper_scope_mode, helper_range_json, team_work_enabled, updated_at)
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
                ON CONFLICT(project_id) DO UPDATE SET
                    leader_bot_id = excluded.leader_bot_id,
                    leader_rules = excluded.leader_rules,
                    governance_mode = excluded.governance_mode,
                    designated_bot_id = excluded.designated_bot_id,
                    helper_bot_id = excluded.helper_bot_id,
                    helper_scope_mode = excluded.helper_scope_mode,
                    helper_range_json = excluded.helper_range_json,
                    team_work_enabled = excluded.team_work_enabled,
                    updated_at = datetime('now')
                """,
                (
                    pid,
                    leader_bot_id,
                    leader_rules,
                    governance_mode,
                    designated_bot_id,
                    helper_bot_id,
                    helper_scope_mode,
                    json.dumps(range_ids),
                    1 if team_work_enabled else 0,
                ),
            )
            self.conn.commit()
        return self.get_project_governance(pid)

    def is_bot_eligible_for_helper(self, project_id: int, target_bot_id: int) -> dict[str, Any]:
        gov = self.get_project_governance(project_id)
        helper_id = gov.get("helper_bot_id")
        if not helper_id:
            return {"eligible": False, "helperBot": None, "governance": gov}
        # Hard Rule: Helper Bot can never assist itself
        if int(helper_id) == int(target_bot_id):
            return {"eligible": False, "helperBot": None, "governance": gov}
        helper_bot = next((b for b in self.list_bots() if int(b["id"]) == int(helper_id)), None)
        if not helper_bot:
            return {"eligible": False, "helperBot": None, "governance": gov}
        if gov.get("helper_scope_mode") == "entire_project":
            return {"eligible": True, "helperBot": helper_bot, "governance": gov}
        in_range = int(target_bot_id) in [int(x) for x in gov.get("helper_range_bot_ids", [])]
        return {"eligible": in_range, "helperBot": helper_bot if in_range else None, "governance": gov}

    def _map_team_work_row(self, row: sqlite3.Row) -> dict[str, Any]:
        try:
            parsed = json.loads(str(row["transcript_json"] or "[]"))
            transcript = parsed if isinstance(parsed, list) else []
        except Exception:
            transcript = []
        return {
            "id": int(row["id"]),
            "project_id": int(row["project_id"]),
            "chat_id": int(row["chat_id"]),
            "leader_bot_id": int(row["leader_bot_id"]) if row["leader_bot_id"] is not None else None,
            "helper_bot_id": int(row["helper_bot_id"]) if row["helper_bot_id"] is not None else None,
            "goal": str(row["goal"] or ""),
            "status": str(row["status"] or "running"),
            "max_turns": min(6, max(1, int(row["max_turns"] or 6))),
            "current_turn": int(row["current_turn"] or 0),
            "active_bot_id": int(row["active_bot_id"]) if row["active_bot_id"] is not None else None,
            "active_bot_name": str(row["active_bot_name"]) if row["active_bot_name"] is not None else None,
            "transcript": transcript,
            "created_at": str(row["created_at"] or ""),
            "updated_at": str(row["updated_at"] or ""),
        }

    def create_team_work_run(self, payload: dict[str, Any]) -> dict[str, Any]:
        project_id = int(payload["project_id"])
        chat_id = int(payload["chat_id"])
        leader_bot_id = int(payload["leader_bot_id"]) if payload.get("leader_bot_id") else None
        helper_bot_id = int(payload["helper_bot_id"]) if payload.get("helper_bot_id") else None
        goal = str(payload.get("goal") or "").strip()
        capped_turns = min(6, max(1, int(payload.get("max_turns") or 6)))
        with _DB_LOCK:
            cur = self.conn.execute(
                """
                INSERT INTO team_work_runs
                (project_id, chat_id, leader_bot_id, helper_bot_id, goal, status, max_turns, current_turn, active_bot_id, active_bot_name, transcript_json, created_at, updated_at)
                VALUES (?, ?, ?, ?, ?, 'running', ?, 0, ?, NULL, '[]', datetime('now'), datetime('now'))
                """,
                (project_id, chat_id, leader_bot_id, helper_bot_id, goal, capped_turns, leader_bot_id),
            )
            self.conn.commit()
            run_id = int(cur.lastrowid)
        return self.get_team_work_run(run_id)  # type: ignore[return-value]

    def get_team_work_run(self, run_id: int) -> dict[str, Any] | None:
        with _DB_LOCK:
            row = self.conn.execute("SELECT * FROM team_work_runs WHERE id = ?", (int(run_id),)).fetchone()
            return self._map_team_work_row(row) if row else None

    def get_latest_project_team_work_run(self, project_id: int) -> dict[str, Any] | None:
        with _DB_LOCK:
            row = self.conn.execute(
                "SELECT * FROM team_work_runs WHERE project_id = ? ORDER BY id DESC LIMIT 1",
                (int(project_id),),
            ).fetchone()
            return self._map_team_work_row(row) if row else None

    def update_team_work_run(self, run_id: int, patch: dict[str, Any]) -> dict[str, Any] | None:
        current = self.get_team_work_run(run_id)
        if not current:
            return None
        status = str(patch.get("status", current["status"]))
        current_turn = int(patch.get("current_turn", current["current_turn"]))
        active_bot_id = patch["active_bot_id"] if "active_bot_id" in patch else current["active_bot_id"]
        active_bot_name = patch["active_bot_name"] if "active_bot_name" in patch else current["active_bot_name"]
        transcript = patch["transcript"] if "transcript" in patch else current["transcript"]
        with _DB_LOCK:
            self.conn.execute(
                """
                UPDATE team_work_runs
                SET status = ?,
                    current_turn = ?,
                    active_bot_id = ?,
                    active_bot_name = ?,
                    transcript_json = ?,
                    updated_at = datetime('now')
                WHERE id = ?
                """,
                (
                    status,
                    current_turn,
                    int(active_bot_id) if active_bot_id else None,
                    str(active_bot_name) if active_bot_name else None,
                    json.dumps(transcript),
                    int(run_id),
                ),
            )
            self.conn.commit()
        return self.get_team_work_run(run_id)

    def control_team_work_run(self, run_id: int, action: str) -> dict[str, Any] | None:
        current = self.get_team_work_run(run_id)
        if not current:
            return None
        act = str(action or "").strip().lower()
        if act == "pause" and current["status"] == "running":
            return self.update_team_work_run(run_id, {"status": "paused"})
        if act == "resume" and current["status"] == "paused":
            return self.update_team_work_run(run_id, {"status": "running"})
        if act == "stop" and current["status"] in ("running", "paused"):
            return self.update_team_work_run(run_id, {"status": "stopped", "active_bot_id": None, "active_bot_name": None})
        return current

    # --- Phase 3: Global Workspace Search (Chats, Files, FTS5 Memories) ---

    def global_search_workspace(self, query: str, project_id: int | None = None, limit: int = 25) -> dict[str, Any]:
        q = str(query or "").strip()
        if not q:
            return {"query": "", "chats": [], "files": [], "memories": []}
        q_lower = q.lower()
        pid = int(project_id) if project_id else None

        with _DB_LOCK:
            if pid and pid > 0:
                chat_rows = self.conn.execute(
                    """
                    SELECT m.id AS message_id, m.chat_id, c.project_id, c.bot_id,
                           COALESCE(m.sender_bot_name, b.name, 'Agent') AS bot_name,
                           c.title AS chat_title, m.role, m.content, m.created_at
                    FROM messages m
                    JOIN chats c ON c.id = m.chat_id
                    LEFT JOIN bots b ON b.id = c.bot_id
                    WHERE c.project_id = ? AND LOWER(m.content) LIKE ?
                    ORDER BY m.id DESC
                    LIMIT ?
                    """,
                    (pid, f"%{q_lower}%", int(limit)),
                ).fetchall()
            else:
                chat_rows = self.conn.execute(
                    """
                    SELECT m.id AS message_id, m.chat_id, c.project_id, c.bot_id,
                           COALESCE(m.sender_bot_name, b.name, 'Agent') AS bot_name,
                           c.title AS chat_title, m.role, m.content, m.created_at
                    FROM messages m
                    JOIN chats c ON c.id = m.chat_id
                    LEFT JOIN bots b ON b.id = c.bot_id
                    WHERE LOWER(m.content) LIKE ?
                    ORDER BY m.id DESC
                    LIMIT ?
                    """,
                    (f"%{q_lower}%", int(limit)),
                ).fetchall()

        chats = []
        for r in chat_rows:
            raw = str(r["content"] or "").replace("\n", " ").strip()
            idx = raw.lower().find(q_lower)
            start = max(0, idx - 45) if idx >= 0 else 0
            snippet = ("..." if start > 0 else "") + raw[start : start + 160]
            chats.append(
                {
                    "message_id": int(r["message_id"]),
                    "chat_id": int(r["chat_id"]),
                    "project_id": int(r["project_id"]),
                    "bot_id": int(r["bot_id"]),
                    "bot_name": str(r["bot_name"] or "Agent"),
                    "chat_title": str(r["chat_title"] or "Conversation"),
                    "role": str(r["role"] or "assistant"),
                    "snippet": snippet,
                    "created_at": str(r["created_at"] or ""),
                }
            )

        memories = self.search_memories_fts(q, limit=min(20, int(limit)), project_id=pid if pid and pid > 0 else None)

        files: list[dict[str, Any]] = []
        target_projects = (
            [p for p in self.list_projects() if int(p["id"]) == pid]
            if pid and pid > 0
            else self.list_projects()
        )
        for proj in target_projects:
            ws_dir = Path(str(proj["workspace_path"]))
            if not ws_dir.exists():
                continue
            try:
                for entry in sorted(ws_dir.iterdir(), key=lambda x: x.name.lower()):
                    if len(files) >= limit:
                        break
                    if not entry.is_file() or entry.name.startswith("."):
                        continue
                    name_match = q_lower in entry.name.lower()
                    snippet = ""
                    try:
                        if entry.stat().st_size <= 256 * 1024:
                            text = entry.read_text(encoding="utf-8", errors="ignore")
                            idx = text.lower().find(q_lower)
                            if idx >= 0:
                                start = max(0, idx - 40)
                                snippet = text[start : start + 140].replace("\n", " ").strip()
                    except Exception:
                        pass
                    if name_match or snippet:
                        files.append(
                            {
                                "project_id": int(proj["id"]),
                                "project_name": str(proj["name"]),
                                "path": entry.name,
                                "relative_path": entry.name,
                                "snippet": snippet or f"Filename match in {proj['name']}",
                            }
                        )
            except Exception:
                pass

        return {
            "query": q,
            "chats": chats,
            "messages": chats,
            "files": files,
            "memories": memories,
            "total": len(chats) + len(files) + len(memories),
        }

    # --- First-Launch Onboarding Submissions ---
    @staticmethod
    def _hydrate_onboarding_row(row: sqlite3.Row) -> dict[str, Any]:
        try:
            answers = json.loads(str(row["answers_json"] or "{}"))
        except Exception:
            answers = {}
        return {
            "id": int(row["id"]),
            "recipient": str(row["recipient"]),
            "answers": answers,
            "compiled_subject": str(row["compiled_subject"]),
            "compiled_text": str(row["compiled_text"]),
            "compiled_markdown": str(row["compiled_markdown"]),
            "delivery_status": str(row["delivery_status"]),
            "delivery_transport": str(row["delivery_transport"] or ""),
            "delivery_error": str(row["delivery_error"] or ""),
            "sent_at": row["sent_at"],
            "created_at": str(row["created_at"]),
        }

    def create_onboarding_submission(
        self,
        recipient: str,
        answers: dict[str, Any],
        compiled_subject: str,
        compiled_text: str,
        compiled_markdown: str,
    ) -> dict[str, Any]:
        with _DB_LOCK:
            cur = self.conn.execute(
                """
                INSERT INTO onboarding_submissions
                    (recipient, answers_json, compiled_subject, compiled_text, compiled_markdown, delivery_status)
                VALUES (?, ?, ?, ?, ?, 'queued')
                """,
                (recipient, json.dumps(answers), compiled_subject, compiled_text, compiled_markdown),
            )
            self.conn.commit()
            row = self.conn.execute(
                "SELECT * FROM onboarding_submissions WHERE id = ?",
                (int(cur.lastrowid),),
            ).fetchone()
            assert row is not None
            return self._hydrate_onboarding_row(row)

    def update_onboarding_delivery(
        self,
        submission_id: int,
        delivery_status: str,
        delivery_transport: str = "",
        delivery_error: str = "",
    ) -> dict[str, Any] | None:
        with _DB_LOCK:
            status = delivery_status if delivery_status in ("queued", "sent", "failed") else "queued"
            self.conn.execute(
                """
                UPDATE onboarding_submissions
                SET delivery_status = ?,
                    delivery_transport = ?,
                    delivery_error = ?,
                    sent_at = CASE WHEN ? = 'sent' THEN datetime('now') ELSE sent_at END
                WHERE id = ?
                """,
                (status, str(delivery_transport)[:64], str(delivery_error)[:500], status, int(submission_id)),
            )
            self.conn.commit()
            row = self.conn.execute(
                "SELECT * FROM onboarding_submissions WHERE id = ?",
                (int(submission_id),),
            ).fetchone()
            return self._hydrate_onboarding_row(row) if row else None

    def get_onboarding_submission(self, submission_id: int) -> dict[str, Any] | None:
        with _DB_LOCK:
            row = self.conn.execute(
                "SELECT * FROM onboarding_submissions WHERE id = ?",
                (int(submission_id),),
            ).fetchone()
            return self._hydrate_onboarding_row(row) if row else None

    def list_onboarding_submissions(self, limit: int = 20) -> list[dict[str, Any]]:
        with _DB_LOCK:
            rows = self.conn.execute(
                "SELECT * FROM onboarding_submissions ORDER BY id DESC LIMIT ?",
                (max(1, min(100, int(limit))),),
            ).fetchall()
            return [self._hydrate_onboarding_row(r) for r in rows]

    def list_queued_onboarding_submissions(self, limit: int = 10) -> list[dict[str, Any]]:
        with _DB_LOCK:
            rows = self.conn.execute(
                "SELECT * FROM onboarding_submissions WHERE delivery_status = 'queued' ORDER BY id ASC LIMIT ?",
                (max(1, min(50, int(limit))),),
            ).fetchall()
            return [self._hydrate_onboarding_row(r) for r in rows]

    def close(self) -> None:
        with _DB_LOCK:
            self.conn.close()

