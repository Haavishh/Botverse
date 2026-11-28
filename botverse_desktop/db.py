"""WAL-mode SQLite persistence with FTS5 semantic memory and native online backup."""

from __future__ import annotations

import json
import os
import random
import re
import sqlite3
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from paths import (
    ensure_project_workspace,
    get_backups_dir,
    get_db_path,
    sanitize_folder_name,
)
from vault import LocalKeyVault, infer_vault_family, mask_secret_hint

_DB_LOCK = threading.RLock()


def _utc_today() -> str:
    return datetime.now(timezone.utc).strftime("%Y-%m-%d")


def _utc_now_iso() -> str:
    return datetime.now(timezone.utc).isoformat()


class BotverseDB:
    """Thread-safe single-process SQLite WAL + FTS5 storage layer."""

    def __init__(self, db_path: Path | None = None) -> None:
        self.db_path = db_path or get_db_path()
        self.db_path.parent.mkdir(parents=True, exist_ok=True)
        self.vault = LocalKeyVault(self.db_path.parent)
        self.conn = sqlite3.connect(str(self.db_path), check_same_thread=False)
        self.conn.row_factory = sqlite3.Row
        with _DB_LOCK:
            self._configure_pragmas()
            self._init_schema()
            self._seed_defaults()
            self._migrate_bots_table()
            self._migrate_plaintext_keys_to_vault()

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
                provider_id INTEGER REFERENCES keys(id) ON DELETE SET NULL,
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
            """
        )
        cols = {str(r["name"]) for r in self.conn.execute("PRAGMA table_info(keys)").fetchall()}
        if "max_tokens" not in cols:
            self.conn.execute("ALTER TABLE keys ADD COLUMN max_tokens INTEGER NOT NULL DEFAULT 0")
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
            "verbosity": "concise",
            "strict_free_only": "false",
            "active_project_id": str(default_project_id),
            "user_email": "",
            "max_output_tokens": "0",
            "local_max_ram_mb": "4096",
            "local_max_concurrent": "1",
        }
        self.conn.executemany(
            "INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)",
            list(defaults.items()),
        )
        self.conn.commit()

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
            return {
                "theme": "light" if data.get("theme") == "light" else "dark",
                "verbosity": "detailed" if data.get("verbosity") == "detailed" else "concise",
                "strict_free_only": data.get("strict_free_only", "false") == "true",
                "active_project_id": int(active_raw) if active_raw.isdigit() else None,
                "user_email": data.get("user_email", ""),
                "max_output_tokens": max_tokens_val,
                "local_max_ram_mb": local_ram_val,
                "local_max_concurrent": local_conc_val,
            }

    def update_settings(self, partial: dict[str, Any]) -> dict[str, Any]:
        with _DB_LOCK:
            upsert = "INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value"
            if "theme" in partial:
                self.conn.execute(upsert, ("theme", "light" if partial["theme"] == "light" else "dark"))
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
            self.conn.commit()
            return self.get_settings()

    # --- Projects ---
    def list_projects(self) -> list[dict[str, Any]]:
        with _DB_LOCK:
            rows = self.conn.execute("SELECT id, name, folder_name, created_at FROM projects ORDER BY id ASC").fetchall()
            return [
                {
                    "id": int(r["id"]),
                    "name": str(r["name"]),
                    "folder_name": str(r["folder_name"]),
                    "workspace_path": str(ensure_project_workspace(str(r["folder_name"]))),
                    "created_at": str(r["created_at"]),
                }
                for r in rows
            ]

    def get_project(self, project_id: int) -> dict[str, Any] | None:
        with _DB_LOCK:
            r = self.conn.execute(
                "SELECT id, name, folder_name, created_at FROM projects WHERE id = ?", (project_id,)
            ).fetchone()
            if not r:
                return None
            return {
                "id": int(r["id"]),
                "name": str(r["name"]),
                "folder_name": str(r["folder_name"]),
                "workspace_path": str(ensure_project_workspace(str(r["folder_name"]))),
                "created_at": str(r["created_at"]),
            }

    def create_project(self, name: str) -> dict[str, Any]:
        clean_name = name.strip()[:64]
        if not clean_name:
            raise ValueError("Project name is required.")
        folder_name = sanitize_folder_name(clean_name)
        workspace = ensure_project_workspace(folder_name)
        with _DB_LOCK:
            cur = self.conn.execute("INSERT INTO projects (name, folder_name) VALUES (?, ?)", (clean_name, folder_name))
            project_id = int(cur.lastrowid)
            self.conn.commit()
        self.update_settings({"active_project_id": project_id})
        return {
            "id": project_id,
            "name": clean_name,
            "folder_name": folder_name,
            "workspace_path": str(workspace),
            "created_at": _utc_now_iso(),
        }

    def rename_project(self, project_id: int, name: str) -> dict[str, Any] | None:
        clean_name = str(name or "").strip()[:64]
        if not clean_name:
            raise ValueError("Project name is required.")
        with _DB_LOCK:
            existing = self.conn.execute(
                "SELECT id, name, folder_name, created_at FROM projects WHERE id = ?", (project_id,)
            ).fetchone()
            if not existing:
                return None
            dup = self.conn.execute(
                "SELECT id FROM projects WHERE LOWER(name) = LOWER(?) AND id != ? LIMIT 1",
                (clean_name, project_id),
            ).fetchone()
            if dup:
                raise ValueError(f'A project named "{clean_name}" already exists.')
            self.conn.execute("UPDATE projects SET name = ? WHERE id = ?", (clean_name, project_id))
            self.conn.commit()
        return self.get_project(project_id)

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

        self.conn.execute(
            "CREATE UNIQUE INDEX IF NOT EXISTS idx_bots_project_name_ci ON bots(project_id, LOWER(name));"
        )
        self.conn.commit()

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
            return [
                {
                    "id": int(r["id"]),
                    "project_id": int(r["project_id"]),
                    "name": str(r["name"]),
                    "description": str(r["description"] or ""),
                    "system_prompt": str(r["system_prompt"] or ""),
                    "provider_id": int(r["provider_id"]) if r["provider_id"] is not None else None,
                    "tools": json.loads(str(r["tools_json"] or "[]")),
                    "accent_hue": int(r["accent_hue"]),
                    "avatar_seed": int(r["avatar_seed"]),
                    "role_tier": str(r["role_tier"] or "Specialist"),
                    "team_label": str(r["team_label"] or ""),
                    "last_message_preview": str(r["last_message_preview"] or "")[:90],
                    "last_active_at": str(r["last_active_at"]) if r["last_active_at"] else None,
                    "created_at": str(r["created_at"]),
                }
                for r in rows
            ]

    def create_bot(self, payload: dict[str, Any]) -> dict[str, Any]:
        name = str(payload.get("name", "")).strip()[:48]
        if not name:
            raise ValueError("Agent name is required.")
        tools = payload.get("tools")
        if not isinstance(tools, list):
            tools = ["files", "memory", "python_eval", "terminal", "web_search", "fetch_url", "browser", "delegate"]
        provider_id = payload.get("provider_id")
        provider_val = int(provider_id) if provider_id not in (None, "") else None
        hue = int(payload.get("accent_hue", 150))
        raw_seed = payload.get("avatar_seed")
        seed = max(0, int(raw_seed)) if raw_seed not in (None, "") else random.randint(0, 7)
        role_tier = self._normalize_role_tier(payload.get("role_tier"))
        team_label = str(payload.get("team_label", "")).strip()[:32]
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
                    project_id, name, description, system_prompt,
                    provider_id, tools_json, accent_hue, avatar_seed,
                    role_tier, team_label
                )
                VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
                """,
                (
                    project_id,
                    name,
                    str(payload.get("description", "")).strip()[:180],
                    str(payload.get("system_prompt", "")).strip(),
                    provider_val,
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
        next_name = str(payload.get("name", existing["name"])).strip()[:48]
        if not next_name:
            raise ValueError("Agent name is required.")
        raw_pid = payload.get("project_id", existing["project_id"])
        target_project_id = int(raw_pid) if raw_pid not in (None, "") else int(existing["project_id"])
        provider_id = payload.get("provider_id", existing["provider_id"])
        provider_val = int(provider_id) if provider_id not in (None, "") else None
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
                SET project_id = ?, name = ?, description = ?, system_prompt = ?,
                    provider_id = ?, tools_json = ?, accent_hue = ?, avatar_seed = ?,
                    role_tier = ?, team_label = ?
                WHERE id = ?
                """,
                (
                    target_project_id,
                    next_name,
                    str(payload.get("description", existing["description"])).strip()[:180],
                    str(payload.get("system_prompt", existing["system_prompt"])).strip(),
                    provider_val,
                    json.dumps(tools),
                    int(payload.get("accent_hue", existing["accent_hue"])),
                    next_seed,
                    role_tier,
                    team_label,
                    bot_id,
                ),
            )
            self.conn.commit()
        return next((b for b in self.list_bots() if b["id"] == bot_id), None)

    def delete_bot(self, bot_id: int) -> None:
        with _DB_LOCK:
            self.conn.execute("DELETE FROM bots WHERE id = ?", (bot_id,))
            self.conn.commit()

    # --- Chats & Messages ---
    def _map_chat(self, r: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": int(r["id"]),
            "bot_id": int(r["bot_id"]),
            "project_id": int(r["project_id"]),
            "title": str(r["title"]),
            "rolling_summary": str(r["rolling_summary"] or ""),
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

    def list_messages(self, chat_id: int) -> list[dict[str, Any]]:
        with _DB_LOCK:
            rows = self.conn.execute("SELECT * FROM messages WHERE chat_id = ? ORDER BY id ASC", (chat_id,)).fetchall()
            return [
                {
                    "id": int(r["id"]),
                    "chat_id": int(r["chat_id"]),
                    "role": str(r["role"]),
                    "sender_bot_id": int(r["sender_bot_id"]) if r["sender_bot_id"] is not None else None,
                    "sender_bot_name": str(r["sender_bot_name"]) if r["sender_bot_name"] else None,
                    "content": str(r["content"]),
                    "tools_used": json.loads(str(r["tools_used_json"] or "[]")),
                    "attachments": json.loads(str(r["attachments_json"] or "[]")),
                    "model_trace": str(r["model_trace"] or ""),
                    "created_at": str(r["created_at"]),
                }
                for r in rows
            ]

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
    ) -> dict[str, Any]:
        with _DB_LOCK:
            cur = self.conn.execute(
                """
                INSERT INTO messages (
                    chat_id, role, sender_bot_id, sender_bot_name, content,
                    tools_used_json, attachments_json, model_trace
                ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)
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
                "created_at": str(r["created_at"]),
            }

    def update_chat_summary(self, chat_id: int, summary: str, compacted_count: int) -> None:
        with _DB_LOCK:
            self.conn.execute(
                "UPDATE chats SET rolling_summary = ?, compacted_count = ? WHERE id = ?",
                (summary, compacted_count, chat_id),
            )
            self.conn.commit()

    # --- Semantic Memory (SQLite FTS5) ---
    def _map_memory(self, r: sqlite3.Row) -> dict[str, Any]:
        return {
            "id": int(r["id"]),
            "project_id": int(r["project_id"]) if r["project_id"] is not None else None,
            "bot_id": int(r["bot_id"]) if r["bot_id"] is not None else None,
            "fact": str(r["fact"]),
            "category": str(r["category"] or "general"),
            "created_at": str(r["created_at"]),
        }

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
            r = self.conn.execute("SELECT * FROM memories WHERE id = ?", (mid,)).fetchone()
            return self._map_memory(r)

    def list_memories(self, limit: int = 50) -> list[dict[str, Any]]:
        with _DB_LOCK:
            rows = self.conn.execute("SELECT * FROM memories ORDER BY id DESC LIMIT ?", (limit,)).fetchall()
            return [self._map_memory(r) for r in rows]

    def count_memories(self) -> int:
        with _DB_LOCK:
            return int(self.conn.execute("SELECT COUNT(*) AS c FROM memories").fetchone()["c"])

    def search_memories_fts(self, query: str, limit: int = 12) -> list[dict[str, Any]]:
        tokens = [re.sub(r"[^a-zA-Z0-9_-]", "", tok) for tok in query.strip().split()]
        tokens = [t for t in tokens if len(t) >= 2][:8]
        if not tokens:
            return self.list_memories(limit)
        fts_expr = " OR ".join(f'"{t}"*' for t in tokens)
        with _DB_LOCK:
            try:
                rows = self.conn.execute(
                    """
                    SELECT m.* FROM memories_fts f
                    JOIN memories m ON m.id = f.rowid
                    WHERE memories_fts MATCH ?
                    ORDER BY bm25(memories_fts) ASC
                    LIMIT ?
                    """,
                    (fts_expr, limit),
                ).fetchall()
                return [self._map_memory(r) for r in rows]
            except sqlite3.OperationalError:
                return self.list_memories(limit)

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

    def close(self) -> None:
        with _DB_LOCK:
            self.conn.close()
