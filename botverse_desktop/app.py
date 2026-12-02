#!/usr/bin/env python3
"""Botverse native desktop application entry point (pywebview + GTK3/WebKit2GTK / WebView2 / WKWebView)."""

from __future__ import annotations

import os
import platform
import sys
import threading
import time
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

# Ensure sibling modules resolve cleanly regardless of current working directory
APP_DIR = Path(__file__).resolve().parent
BUNDLE_DIR = Path(getattr(sys, "_MEIPASS", APP_DIR))
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))


def _folder_dialog_type(webview_mod: Any) -> Any:
    return getattr(
        getattr(webview_mod, "FileDialog", None),
        "FOLDER",
        getattr(webview_mod, "FOLDER_DIALOG", 20),
    )

from brain import (
    execute_team_work_steps,
    handle_chat_turn,
    run_bulk_process,
    run_scheduled_routine_prompt,
    start_team_work_session,
    test_provider_connection,
)
from browser import get_browser_status
from db import BotverseDB
from gpu import configure_linux_gpu_env, detect_gpu_profile
import knowledge
from knowledge import ensure_knowledge_bases
from mailer import (
    get_intake_recipient,
    retry_queued_onboarding_emails_bg,
    submit_first_launch_onboarding,
)
from libraries import (
    CURATED_OPEN_SOURCE_LIBRARIES,
    OPEN_SOURCE_LIBRARY_CATEGORIES,
    create_workspace_folder,
    download_open_source_library,
    import_from_common_folder,
    import_workspace_files_payload,
    list_common_folder_files,
    list_common_folders,
    list_workspace_libraries,
    remove_workspace_library,
    search_open_source_libraries,
)
from terminals import (
    bind_terminal_db,
    get_terminal_pool_snapshot,
    prune_project_terminal_history,
    purge_terminal_pool,
    reset_terminal_pool,
    run_in_terminal_pool,
    summarize_project_terminal_history,
)
from local_models import discover_local_models, import_local_model
from paths import get_backups_dir, get_knowledge_dir, get_models_dir, get_skills_dir, get_suggested_location_presets
from plugins import (
    delete_skill_file,
    import_skill_files_payload,
    import_skill_folder_from_disk,
    import_skill_packages,
    list_skill_files,
    list_workspace_files,
    read_workspace_file,
    save_skill_file,
    send_desktop_notification,
    validate_public_url,
    write_workspace_file,
)


class BotverseApi:
    """JavaScript-callable bridge exposed to the zero-dependency vanilla UI via window.pywebview.api."""

    def __init__(self, db: BotverseDB) -> None:
        self.db = db
        self._window: Any = None
        bind_terminal_db(db)
        try:
            ensure_knowledge_bases(refresh_local_info=True)
        except Exception:
            pass
        try:
            retry_queued_onboarding_emails_bg(db)
        except Exception:
            pass

    def attach_window(self, window: Any) -> None:
        self._window = window

    def bootstrap(self) -> dict[str, Any]:
        settings = self.db.get_settings()
        return {
            "projects": self.db.list_projects(),
            "bots": self.db.list_bots(),
            "providers": self.db.list_providers(),
            "modelPresets": self.db.get_model_presets(),
            "vault": self.db.get_vault_status(),
            "vaultPath": self.db.get_vault_path(),
            "settings": settings,
            "jobs": self.db.list_jobs(),
            "skills": list_skill_files(),
            "skillsDir": str(get_skills_dir()),
            "modelsDir": str(get_models_dir()),
            "knowledgeDir": str(get_knowledge_dir()),
            "gpu": detect_gpu_profile(gpu_mode=settings.get("gpu_mode")),
            "plugins": self.db.list_plugins(),
            "browser": get_browser_status(),
            "memoryCount": self.db.count_memories(),
            "dbPath": str(self.db.db_path),
            "runtime": "pywebview",
        }

    def get_browser_status(self) -> dict[str, Any]:
        return get_browser_status()

    def update_settings(self, partial: dict[str, Any]) -> dict[str, Any]:
        return self.db.update_settings(partial or {})

    def get_onboarding_status(self) -> dict[str, Any]:
        settings = self.db.get_settings()
        return {
            "first_launch_completed": bool(settings.get("first_launch_completed")),
            "recipient": get_intake_recipient(),
            "submissions": self.db.list_onboarding_submissions(10),
        }

    def submit_onboarding_intake(self, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        submission, _ = submit_first_launch_onboarding(self.db, payload or {}, background=True)
        settings = self.db.get_settings()
        return {"ok": True, "submission": submission, "settings": settings}

    def skip_onboarding_intake(self) -> dict[str, Any]:
        settings = self.db.update_settings(
            {
                "first_launch_completed": True,
                "first_launch_completed_at": datetime.now(timezone.utc).isoformat(),
            }
        )
        return {"ok": True, "settings": settings}

    def get_project_location_presets(self) -> dict[str, Any]:
        return {"presets": get_suggested_location_presets()}

    def pick_folder_location(self) -> dict[str, Any]:
        if self._window is None:
            return {"cancelled": True, "path": ""}
        try:
            import webview  # type: ignore

            chosen = self._window.create_file_dialog(_folder_dialog_type(webview))
            if chosen and len(chosen) > 0:
                return {"cancelled": False, "path": str(chosen[0])}
        except Exception:
            pass
        return {"cancelled": True, "path": ""}

    def open_project_folder(self, project_id: int) -> dict[str, Any]:
        project = self.db.get_project(int(project_id))
        if not project:
            raise ValueError("Project not found.")
        ws = Path(project["workspace_path"]).resolve()
        if not ws.exists():
            raise ValueError("Project folder does not exist at the tracked location.")
        import subprocess

        if sys.platform == "darwin":
            subprocess.Popen(["open", str(ws)])
        elif sys.platform == "win32":
            os.startfile(str(ws))  # type: ignore[attr-defined]
        else:
            subprocess.Popen(["xdg-open", str(ws)])
        return {"ok": True, "path": str(ws)}

    def create_project(self, name: str, custom_path: str = "") -> dict[str, Any]:
        return self.db.create_project(name, custom_location=custom_path or None)

    def rename_project(self, project_id: int, name: str) -> dict[str, Any]:
        updated = self.db.rename_project(int(project_id), str(name or ""))
        if not updated:
            raise ValueError("Project not found.")
        return updated

    def update_project_location(self, project_id: int, custom_path: str = "", mode: str = "move") -> dict[str, Any]:
        return self.db.update_project_location(int(project_id), str(custom_path or ""), mode=str(mode or "move"))

    def get_project_delete_preview(self, project_id: int) -> dict[str, Any]:
        preview = self.db.get_project_deletion_preview(int(project_id))
        if not preview:
            raise ValueError("Project not found.")
        return preview

    def delete_project_permanently(
        self,
        project_id: int,
        confirm_permanent: bool = False,
        confirm_name: str = "",
    ) -> dict[str, Any]:
        pid = int(project_id)
        purge_terminal_pool(pid)
        result = self.db.delete_project_permanently(
            pid,
            confirm_permanent=bool(confirm_permanent),
            confirm_name=str(confirm_name or ""),
        )
        return {
            "ok": True,
            **result,
            "bots": self.db.list_bots(),
            "jobs": self.db.list_jobs(),
            "memoryCount": self.db.count_memories(),
            "settings": self.db.get_settings(),
        }

    def list_project_files(self, project_id: int, subpath: str = "") -> dict[str, Any]:
        project = self.db.get_project(int(project_id))
        if not project:
            raise ValueError("Project not found.")
        return {
            "files": list_workspace_files(Path(project["workspace_path"]), subpath),
            "workspacePath": project["workspace_path"],
        }

    def read_project_file(self, project_id: int, rel_path: str) -> dict[str, Any]:
        project = self.db.get_project(int(project_id))
        if not project:
            raise ValueError("Project not found.")
        return {"path": rel_path, "content": read_workspace_file(Path(project["workspace_path"]), rel_path)}

    def write_project_file(self, project_id: int, rel_path: str, content: str) -> dict[str, Any]:
        project = self.db.get_project(int(project_id))
        if not project:
            raise ValueError("Project not found.")
        return write_workspace_file(Path(project["workspace_path"]), rel_path, content)

    def create_project_folder(self, project_id: int, rel_path: str) -> dict[str, Any]:
        project = self.db.get_project(int(project_id))
        if not project:
            raise ValueError("Project not found.")
        ws = Path(project["workspace_path"])
        out = create_workspace_folder(ws, rel_path)
        return {**out, "files": list_workspace_files(ws)}

    def import_project_files(self, project_id: int, payload: dict[str, Any]) -> dict[str, Any]:
        project = self.db.get_project(int(project_id))
        if not project:
            raise ValueError("Project not found.")
        data = payload or {}
        files = data.get("files") if isinstance(data.get("files"), list) else []
        dest_subpath = str(data.get("destSubpath") or "")
        extract_zips = bool(data.get("extractZips"))
        ws = Path(project["workspace_path"])
        out = import_workspace_files_payload(ws, files, dest_subpath=dest_subpath, extract_zips=extract_zips)
        return {**out, "files": list_workspace_files(ws, dest_subpath)}

    def list_common_folders(self, alias: str = "", subpath: str = "") -> dict[str, Any]:
        folders = list_common_folders()
        clean_alias = str(alias or "").strip()
        if not clean_alias:
            return {"folders": folders}
        return {
            "folders": folders,
            "alias": clean_alias,
            "subpath": subpath,
            "entries": list_common_folder_files(clean_alias, subpath),
        }

    def import_common_item(self, project_id: int, alias: str, rel_path: str, dest_subpath: str = "") -> dict[str, Any]:
        project = self.db.get_project(int(project_id))
        if not project:
            raise ValueError("Project not found.")
        ws = Path(project["workspace_path"])
        out = import_from_common_folder(ws, alias, rel_path, dest_subpath)
        return {**out, "files": list_workspace_files(ws, dest_subpath)}

    def search_open_source_libraries(self, query: str = "", ecosystem: str = "all") -> dict[str, Any]:
        return {"results": search_open_source_libraries(query, ecosystem)}

    def list_project_libraries(self, project_id: int) -> dict[str, Any]:
        project = self.db.get_project(int(project_id))
        if not project:
            raise ValueError("Project not found.")
        return {
            "installed": list_workspace_libraries(Path(project["workspace_path"])),
            "catalog": CURATED_OPEN_SOURCE_LIBRARIES,
            "categories": OPEN_SOURCE_LIBRARY_CATEGORIES,
        }

    def download_project_library(
        self, project_id: int, ecosystem: str, name: str, version: str = ""
    ) -> dict[str, Any]:
        project = self.db.get_project(int(project_id))
        if not project:
            raise ValueError("Project not found.")
        ws = Path(project["workspace_path"])
        lib = download_open_source_library(ws, ecosystem, name, version)
        return {
            "library": lib,
            "installed": list_workspace_libraries(ws),
            "files": list_workspace_files(ws),
        }

    def remove_project_library(self, project_id: int, ecosystem: str, name: str) -> dict[str, Any]:
        project = self.db.get_project(int(project_id))
        if not project:
            raise ValueError("Project not found.")
        ws = Path(project["workspace_path"])
        installed = remove_workspace_library(ws, ecosystem, name)
        return {"ok": True, "installed": installed, "files": list_workspace_files(ws)}

    def get_project_terminals(self, project_id: int) -> dict[str, Any]:
        project = self.db.get_project(int(project_id))
        if not project:
            raise ValueError("Project not found.")
        return get_terminal_pool_snapshot(int(project["id"]), db=self.db)

    def run_project_terminal(
        self,
        project_id: int,
        command: str,
        bot_name: str = "User",
        preferred_terminal: int | None = None,
    ) -> dict[str, Any]:
        project = self.db.get_project(int(project_id))
        if not project:
            raise ValueError("Project not found.")
        return run_in_terminal_pool(
            project_id=int(project["id"]),
            workspace_dir=Path(project["workspace_path"]),
            command=command,
            bot_name=bot_name or "User",
            preferred_terminal=preferred_terminal,
            db=self.db,
        )

    def reset_project_terminals(self, project_id: int) -> dict[str, Any]:
        project = self.db.get_project(int(project_id))
        if not project:
            raise ValueError("Project not found.")
        return reset_terminal_pool(int(project["id"]), db=self.db)

    def summarize_project_terminals(self, project_id: int) -> dict[str, Any]:
        project = self.db.get_project(int(project_id))
        if not project:
            raise ValueError("Project not found.")
        return summarize_project_terminal_history(int(project["id"]), db=self.db)

    def prune_project_terminals(self, project_id: int, options: dict[str, Any] | None = None) -> dict[str, Any]:
        project = self.db.get_project(int(project_id))
        if not project:
            raise ValueError("Project not found.")
        opts = options or {}
        return prune_project_terminal_history(
            int(project["id"]),
            db=self.db,
            older_than_days=float(opts["olderThanDays"]) if opts.get("olderThanDays") is not None else 7,
            previous_boots_only=bool(opts.get("previousBootsOnly")),
            include_summaries=bool(opts.get("includeSummaries")),
            clear_all=bool(opts.get("clearAll")),
        )

    def create_bot(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self.db.create_bot(payload or {})

    def update_bot(self, bot_id: int, payload: dict[str, Any]) -> dict[str, Any]:
        updated = self.db.update_bot(int(bot_id), payload or {})
        if not updated:
            raise ValueError("Agent not found.")
        return updated

    def assign_bot_api(self, bot_id: int, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        data = payload or {}
        raw_pid = data.get("provider_id")
        prov_id = int(raw_pid) if raw_pid not in (None, "") else None
        mod_override = str(data.get("model_override")) if "model_override" in data and data.get("model_override") is not None else None
        raw_cid = data.get("chat_id")
        chat_id = int(raw_cid) if raw_cid not in (None, "") else None
        updated = self.db.assign_bot_api(int(bot_id), prov_id, model_override=mod_override, chat_id=chat_id)
        out: dict[str, Any] = {
            **updated,
            "bots": self.db.list_bots(),
        }
        if chat_id is not None:
            out["messages"] = self.db.list_messages(chat_id)
            out["activeChat"] = self.db.get_chat(chat_id)
        return out

    def cancel_pending_bot_switch(self, bot_id: int) -> dict[str, Any]:
        updated = self.db.cancel_pending_bot_switch(int(bot_id))
        return {
            **updated,
            "bots": self.db.list_bots(),
        }

    def get_model_presets(self) -> dict[str, Any]:
        return {"modelPresets": self.db.get_model_presets()}

    def delete_bot(self, bot_id: int) -> dict[str, Any]:
        stats = self.db.delete_bot(int(bot_id))
        return {
            "ok": True,
            **stats,
            "bots": self.db.list_bots(),
            "jobs": self.db.list_jobs(),
            "memoryCount": self.db.count_memories(),
        }

    def create_provider(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self.db.create_provider(payload or {})

    def update_provider(self, provider_id: int, updates: dict[str, Any]) -> dict[str, Any]:
        updated = self.db.update_provider(int(provider_id), updates or {})
        if not updated:
            raise ValueError("Connection not found.")
        return updated

    def delete_provider(self, provider_id: int) -> dict[str, bool]:
        self.db.delete_provider(int(provider_id))
        return {"ok": True}

    def get_vault_status(self) -> dict[str, Any]:
        return {
            "vault": self.db.get_vault_status(),
            "vaultPath": self.db.get_vault_path(),
            "providers": self.db.list_providers(),
        }

    def save_vault_credential(self, provider: str, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        data = payload or {}
        api_key = str(data["api_key"]) if "api_key" in data and data["api_key"] is not None else None
        base_url = str(data["base_url"]) if "base_url" in data and data["base_url"] is not None else None
        return self.db.save_vault_credential(str(provider), api_key=api_key, base_url=base_url)

    def clear_vault_credential(self, provider: str) -> dict[str, Any]:
        return self.db.clear_vault_credential(str(provider))

    def test_provider(self, provider_id: int) -> dict[str, Any]:
        provider = next((p for p in self.db.list_providers() if int(p["id"]) == int(provider_id)), None)
        if not provider:
            raise ValueError("Connection not found.")
        return test_provider_connection(self.db, provider)

    def discover_local_models(self) -> dict[str, Any]:
        return discover_local_models(self.db)

    def import_local_model(self, payload: dict[str, Any]) -> dict[str, Any]:
        return import_local_model(self.db, payload or {})

    def pick_local_model_file(self, assign_bot_id: Any = None, base_url: str = "") -> dict[str, Any]:
        if not self._window:
            raise RuntimeError("Desktop file picker unavailable.")
        import webview

        dialog_type = getattr(
            getattr(webview, "FileDialog", None),
            "OPEN",
            getattr(webview, "OPEN_DIALOG", 10),
        )
        file_types = (
            "Local AI Models (*.gguf;*.ggml;*.bin;*.safetensors;*.onnx;*.modelfile)",
            "All files (*.*)",
        )
        selected = self._window.create_file_dialog(dialog_type, allow_multiple=False, file_types=file_types)
        if not selected:
            return {"cancelled": True, "providers": self.db.list_providers(), "bots": self.db.list_bots()}
        file_path = selected[0] if isinstance(selected, (list, tuple)) else selected
        if not file_path:
            return {"cancelled": True, "providers": self.db.list_providers(), "bots": self.db.list_bots()}
        result = import_local_model(
            self.db,
            {
                "source_path": str(file_path),
                "base_url": str(base_url or "").strip(),
                "assign_bot_id": assign_bot_id,
            },
        )
        return {"cancelled": False, **result}

    def load_bot_chat(self, bot_id: int, project_id: int) -> dict[str, Any]:
        active = self.db.get_or_create_chat(int(bot_id), int(project_id), force_new=False)
        return {
            "activeChat": active,
            "threads": self.db.list_chats(int(bot_id), int(project_id)),
            "messages": self.db.list_messages(int(active["id"])),
            "activeTask": self.db.get_running_task_for_chat(int(active["id"])),
        }

    def create_new_chat(self, bot_id: int, project_id: int) -> dict[str, Any]:
        chat = self.db.get_or_create_chat(int(bot_id), int(project_id), force_new=True)
        return {
            "activeChat": chat,
            "threads": self.db.list_chats(int(bot_id), int(project_id)),
            "messages": [],
            "activeTask": None,
        }

    def load_chat_messages(self, chat_id: int) -> dict[str, Any]:
        cid = int(chat_id)
        return {
            "messages": self.db.list_messages(cid),
            "activeTask": self.db.get_running_task_for_chat(cid),
        }

    def poll_chat_tasks(self, chat_id: int) -> dict[str, Any]:
        cid = int(chat_id)
        return {
            "messages": self.db.list_messages(cid),
            "activeChat": self.db.get_chat(cid),
            "activeTask": self.db.get_running_task_for_chat(cid),
            "tasks": self.db.list_active_tasks(cid, 10),
            "providers": self.db.list_providers(),
            "bots": self.db.list_bots(),
            "memoryCount": self.db.count_memories(),
        }

    def stop_chat_task(self, task_id: int) -> dict[str, Any]:
        task = self.db.request_task_stop(int(task_id))
        return {
            "task": task,
            "activeTask": task if task and task.get("status") == "running" else None,
        }

    def send_chat_message(
        self,
        chat_id: int,
        bot_id: int,
        project_id: int,
        prompt: str,
        attachments: list[dict[str, Any]] | None = None,
    ) -> dict[str, Any]:
        return handle_chat_turn(
            db=self.db,
            chat_id=int(chat_id),
            active_bot_id=int(bot_id),
            project_id=int(project_id),
            prompt=str(prompt).strip(),
            attachments=attachments or [],
        )

    def run_bulk_process(
        self,
        bot_ids: list[int],
        project_id: int,
        prompt: str,
        attachments: list[dict[str, Any]] | None = None,
        save_to_threads: bool = True,
    ) -> dict[str, Any]:
        return run_bulk_process(
            db=self.db,
            bot_ids=[int(x) for x in (bot_ids or [])],
            project_id=int(project_id),
            prompt=str(prompt).strip(),
            attachments=attachments or [],
            save_to_threads=bool(save_to_threads),
        )

    def get_project_governance(self, project_id: int) -> dict[str, Any]:
        pid = int(project_id)
        return {
            "governance": self.db.get_project_governance(pid),
            "latestTeamWork": self.db.get_latest_project_team_work_run(pid),
        }

    def update_project_governance(self, project_id: int, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        pid = int(project_id)
        gov = self.db.update_project_governance(pid, payload or {})
        return {
            "governance": gov,
            "latestTeamWork": self.db.get_latest_project_team_work_run(pid),
        }

    def get_project_team_work(self, project_id: int) -> dict[str, Any]:
        pid = int(project_id)
        latest = self.db.get_latest_project_team_work_run(pid)
        chat_id = int(latest["chat_id"]) if latest and latest.get("chat_id") else None
        return {
            "run": latest,
            "governance": self.db.get_project_governance(pid),
            "messages": self.db.list_messages(chat_id) if chat_id else [],
        }

    def start_team_work(self, payload: dict[str, Any] | None = None) -> dict[str, Any]:
        data = payload or {}
        project_id = int(data.get("projectId") or 1)
        chat_id = int(data.get("chatId") or 0)
        bot_id = int(data.get("botId") or 0)
        goal = str(data.get("goal") or "").strip()
        max_turns = int(data.get("maxTurns") or 4)
        auto_run = data.get("autoRun") is not False
        if not chat_id:
            bots = self.db.list_bots()
            fallback_bot_id = bot_id or (int(bots[0]["id"]) if bots else 1)
            chat = self.db.get_or_create_chat(fallback_bot_id, project_id, force_new=False)
            chat_id = int(chat["id"])
        out = start_team_work_session(
            db=self.db,
            project_id=project_id,
            chat_id=chat_id,
            goal=goal,
            max_turns=max_turns,
            auto_run=auto_run,
        )
        return {
            **out,
            "bots": self.db.list_bots(),
            "providers": self.db.list_providers(),
            "memoryCount": self.db.count_memories(),
        }

    def control_team_work(self, run_id: int, action: str) -> dict[str, Any]:
        rid = int(run_id)
        act = str(action or "").strip().lower()
        if act == "step":
            current = self.db.get_team_work_run(rid)
            if not current:
                raise ValueError("Team Work run not found.")
            if current["status"] == "paused":
                self.db.control_team_work_run(rid, "resume")
            out = execute_team_work_steps(self.db, rid, steps_to_run=1)
            paused = (
                self.db.control_team_work_run(rid, "pause") or out["run"]
                if out["run"]["status"] == "running"
                else out["run"]
            )
            return {
                "run": paused,
                "messages": out["messages"],
                "governance": out["governance"],
                "bots": self.db.list_bots(),
            }
        updated = self.db.control_team_work_run(rid, act)
        if not updated:
            raise ValueError("Team Work run not found.")
        if act == "resume" and updated["status"] == "running":
            out = execute_team_work_steps(self.db, rid, steps_to_run=6)
            return {
                **out,
                "bots": self.db.list_bots(),
            }
        return {
            "run": updated,
            "messages": self.db.list_messages(int(updated["chat_id"])),
            "governance": self.db.get_project_governance(int(updated["project_id"])),
            "bots": self.db.list_bots(),
        }

    def global_search(self, query: str = "", project_id: Any = None) -> dict[str, Any]:
        pid = int(project_id) if project_id not in (None, "", "0", 0) else None
        return self.db.global_search_workspace(str(query or ""), project_id=pid)

    def get_memory_distribution(self) -> dict[str, Any]:
        return self.db.get_memory_fts_distribution()

    def get_project_metrics(self, project_id: int, days: Any = 30, bot_id: Any = None) -> dict[str, Any]:
        days_val: int | None
        if days is None or str(days).strip().lower() in ("all", "0", ""):
            days_val = None
        else:
            try:
                days_val = max(1, min(365, int(days)))
            except (TypeError, ValueError):
                days_val = 30
        bid_val: int | None = None
        if bot_id is not None and str(bot_id).strip() != "":
            try:
                parsed = int(bot_id)
                if parsed > 0:
                    bid_val = parsed
            except (TypeError, ValueError):
                bid_val = None
        return self.db.get_project_agent_metrics(int(project_id), days=days_val, bot_id=bid_val)

    def search_memories(self, query: str = "", project_id: Any = None, record: bool = True) -> dict[str, Any]:
        q = str(query or "").strip()
        pid: int | None = None
        if project_id == "global" or project_id == 0 or project_id == "0":
            pid = 0
        elif project_id is not None and str(project_id).strip() != "":
            pid = int(project_id)
        items = self.db.search_memories_fts(q, limit=30, project_id=pid) if q else self.db.list_memories(50, project_id=pid)
        if q and record:
            try:
                self.db.record_search_history(
                    "memory",
                    q,
                    project_id=pid if pid and pid > 0 else None,
                    result_count=len(items),
                )
            except Exception:
                pass
        return {
            "memories": items,
            "total": self.db.count_memories(),
            "distribution": self.db.get_memory_fts_distribution(),
        }

    def list_search_history(
        self,
        scope: str | None = None,
        project_id: int | None = None,
        limit: int = 60,
    ) -> dict[str, Any]:
        return {
            "entries": self.db.list_search_history(
                scope=scope,
                project_id=int(project_id) if project_id else None,
                limit=int(limit or 60),
            )
        }

    def record_search_history(
        self,
        scope: str,
        query: str,
        project_id: int | None = None,
        result_count: int = 0,
    ) -> dict[str, Any]:
        entry = self.db.record_search_history(
            scope,
            query,
            project_id=int(project_id) if project_id else None,
            result_count=int(result_count or 0),
        )
        return {"entry": entry}

    def delete_search_history_entry(self, entry_id: int) -> dict[str, Any]:
        return {"ok": True, "deleted": self.db.delete_search_history_entry(int(entry_id))}

    def prune_search_history(self, options: dict[str, Any] | None = None) -> dict[str, Any]:
        opts = options or {}
        scope = str(opts["scope"]) if opts.get("scope") else None
        pid = int(opts["projectId"]) if opts.get("projectId") else None
        out = self.db.prune_old_search_history(
            older_than_days=float(opts["olderThanDays"]) if opts.get("olderThanDays") is not None else 7,
            scope=scope,
            project_id=pid,
            clear_all=bool(opts.get("clearAll")),
        )
        return {
            "ok": True,
            **out,
            "entries": self.db.list_search_history(scope=scope, project_id=pid, limit=60),
        }

    def add_memory(self, fact: str, category: str = "general", project_id: int | None = None) -> dict[str, Any]:
        item = self.db.add_memory(fact, category, project_id=int(project_id) if project_id else None)
        return {
            "memory": item,
            "total": self.db.count_memories(),
            "distribution": self.db.get_memory_fts_distribution(),
        }

    def delete_memory(self, memory_id: int) -> dict[str, Any]:
        self.db.delete_memory(int(memory_id))
        return {
            "ok": True,
            "total": self.db.count_memories(),
            "distribution": self.db.get_memory_fts_distribution(),
        }

    def create_job(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self.db.create_job(payload or {})

    def toggle_job(self, job_id: int, enabled: bool) -> dict[str, Any]:
        self.db.toggle_job(int(job_id), bool(enabled))
        return {"jobs": self.db.list_jobs()}

    def run_job_now(self, job_id: int) -> dict[str, Any]:
        job = next((j for j in self.db.list_jobs() if int(j["id"]) == int(job_id)), None)
        if not job:
            raise ValueError("Routine not found.")
        output = run_scheduled_routine_prompt(self.db, int(job["bot_id"]), int(job["project_id"]), job["prompt"])
        next_run = datetime.fromtimestamp(time.time() + int(job["interval_minutes"]) * 60, tz=timezone.utc).isoformat()
        self.db.update_job_run(int(job["id"]), output, next_run, disable_after=job["schedule_type"] == "once")
        send_desktop_notification(f"Routine: {job['title']}", output[:180])
        return {"jobs": self.db.list_jobs(), "output": output}

    def delete_job(self, job_id: int) -> dict[str, bool]:
        self.db.delete_job(int(job_id))
        return {"ok": True}

    def list_skills(self) -> dict[str, Any]:
        return {"skills": list_skill_files(), "skillsDir": str(get_skills_dir())}

    def save_skill(self, filename: str, content: str) -> dict[str, Any]:
        saved = save_skill_file(filename, content)
        return {"skill": saved, "skills": list_skill_files(), "skillsDir": str(get_skills_dir())}

    def import_skill(self, payload: dict[str, Any]) -> dict[str, Any]:
        data = payload or {}
        imported_list = import_skill_packages(
            filename=str(data.get("filename", "")),
            base64_data=data.get("base64Data"),
            text_content=data.get("textContent"),
        )
        return {
            "skill": imported_list[0],
            "importedCount": len(imported_list),
            "skills": list_skill_files(),
            "skillsDir": str(get_skills_dir()),
        }

    def import_skill_files(self, payload: dict[str, Any]) -> dict[str, Any]:
        data = payload or {}
        files = data.get("files") if isinstance(data.get("files"), list) else []
        imported_list = import_skill_files_payload(
            files=files,
            folder_name=str(data.get("folderName") or "custom-skill"),
        )
        return {
            "skill": imported_list[0],
            "importedCount": len(imported_list),
            "skills": list_skill_files(),
            "skillsDir": str(get_skills_dir()),
        }

    def import_skill_folder(self) -> dict[str, Any]:
        if not self._window:
            raise RuntimeError("Desktop folder picker unavailable.")
        import webview

        dialog_type = _folder_dialog_type(webview)
        selected = self._window.create_file_dialog(dialog_type, allow_multiple=False)
        if not selected:
            return {"cancelled": True, "skills": list_skill_files(), "skillsDir": str(get_skills_dir())}
        folder_path = selected[0] if isinstance(selected, (list, tuple)) else selected
        if not folder_path:
            return {"cancelled": True, "skills": list_skill_files(), "skillsDir": str(get_skills_dir())}
        imported_list = import_skill_folder_from_disk(str(folder_path))
        return {
            "cancelled": False,
            "skill": imported_list[0],
            "importedCount": len(imported_list),
            "skills": list_skill_files(),
            "skillsDir": str(get_skills_dir()),
        }

    def delete_skill(self, filename: str) -> dict[str, Any]:
        delete_skill_file(filename)
        return {"ok": True, "skills": list_skill_files(), "skillsDir": str(get_skills_dir())}

    def create_plugin(self, payload: dict[str, Any]) -> dict[str, Any]:
        safe_url = validate_public_url(str((payload or {}).get("webhook_url", "")))
        return self.db.create_plugin({**(payload or {}), "webhook_url": safe_url})

    def delete_plugin(self, plugin_id: int) -> dict[str, bool]:
        self.db.delete_plugin(int(plugin_id))
        return {"ok": True}

    def create_backup(self) -> dict[str, Any]:
        return self.db.create_backup()


def _start_scheduler_thread(db: BotverseDB, stop_event: threading.Event) -> threading.Thread:
    def _loop() -> None:
        last_sweep_day = datetime.now(timezone.utc).strftime("%Y-%m-%d")
        while not stop_event.wait(60.0):
            now = datetime.now(timezone.utc)
            today_str = now.strftime("%Y-%m-%d")
            if today_str != last_sweep_day:
                last_sweep_day = today_str
                try:
                    db.run_daily_terminal_summary_sweep(summary_date=today_str)
                except Exception:
                    pass
            for job in db.list_jobs():
                if not job.get("enabled"):
                    continue
                try:
                    due_at = datetime.fromisoformat(str(job["next_run_at"]).replace("Z", "+00:00"))
                    if due_at <= now:
                        output = run_scheduled_routine_prompt(db, int(job["bot_id"]), int(job["project_id"]), job["prompt"])
                        next_run = datetime.fromtimestamp(
                            time.time() + int(job["interval_minutes"]) * 60, tz=timezone.utc
                        ).isoformat()
                        db.update_job_run(int(job["id"]), output, next_run, disable_after=job["schedule_type"] == "once")
                        send_desktop_notification(f"Routine: {job['title']}", output[:180])
                except Exception as exc:
                    next_run = datetime.fromtimestamp(
                        time.time() + int(job["interval_minutes"]) * 60, tz=timezone.utc
                    ).isoformat()
                    db.update_job_run(int(job["id"]), f"Error: {exc}", next_run, disable_after=False)

    thread = threading.Thread(target=_loop, name="botverse-scheduler", daemon=True)
    thread.start()
    return thread


def _configure_linux_webview_env(
    gpu_mode: str | None = None,
    *,
    drm_root: str | Path = "/sys/class/drm",
    dri_root: str | Path = "/dev/dri",
) -> dict[str, Any]:
    """Detect Linux integrated/discrete GPUs and tune WebKit2GTK & Mesa env vars for maximum safe acceleration."""
    return configure_linux_gpu_env(gpu_mode=gpu_mode, drm_root=drm_root, dri_root=dri_root)


def _apply_gtk_webkit_gpu_settings(window: Any, gpu_profile: dict[str, Any]) -> None:
    """Apply WebKit2GTK HardwareAccelerationPolicy, WebGL, and accelerated 2D canvas on Linux GTK windows."""
    if platform.system() != "Linux":
        return
    try:
        native = getattr(window, "native", None)
        webview_widget = getattr(native, "webview", None) if native is not None else None
        if webview_widget is None or not hasattr(webview_widget, "get_settings"):
            return
        wk_settings = webview_widget.get_settings()
        if wk_settings is None:
            return
        accel_mode = str(gpu_profile.get("accel_mode") or "software")
        use_hw = accel_mode != "software"
        try:
            import gi

            gi.require_version("WebKit2", "4.1")
            from gi.repository import WebKit2  # type: ignore[import-not-found]

            policy_enum = getattr(WebKit2, "HardwareAccelerationPolicy", None)
            if policy_enum is not None and hasattr(wk_settings, "set_hardware_acceleration_policy"):
                policy = policy_enum.ALWAYS if use_hw else policy_enum.NEVER
                wk_settings.set_hardware_acceleration_policy(policy)
        except Exception:
            pass
        if hasattr(wk_settings, "set_enable_webgl"):
            wk_settings.set_enable_webgl(use_hw)
        if hasattr(wk_settings, "set_enable_accelerated_2d_canvas"):
            wk_settings.set_enable_accelerated_2d_canvas(use_hw)
        if hasattr(wk_settings, "set_enable_smooth_scrolling"):
            wk_settings.set_enable_smooth_scrolling(True)
    except Exception:
        pass


def _start_loopback_http_server(api: BotverseApi, ui_dir: Path, port: int = 0) -> tuple[Any, int]:
    """Lightweight embedded local loopback HTTP server fallback (no Qt/CEF needed; keeps binary <35 MB)."""
    import json
    import mimetypes
    import re
    from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer
    from urllib.parse import parse_qs, unquote, urlparse

    ui_root = ui_dir.resolve()
    assets_root = (BUNDLE_DIR / "assets").resolve()

    class LoopbackHandler(BaseHTTPRequestHandler):
        def log_message(self, format: str, *args: Any) -> None:
            if os.environ.get("BOTVERSE_DEBUG") == "1":
                super().log_message(format, *args)

        def _send_json(self, status: int, payload: Any) -> None:
            raw = json.dumps(payload).encode("utf-8")
            self.send_response(status)
            self.send_header("Content-Type", "application/json; charset=utf-8")
            self.send_header("Content-Length", str(len(raw)))
            self.send_header("Cache-Control", "no-store")
            self.end_headers()
            self.wfile.write(raw)

        def _send_bytes(self, status: int, data: bytes, ctype: str) -> None:
            self.send_response(status)
            self.send_header("Content-Type", ctype or "application/octet-stream")
            self.send_header("Content-Length", str(len(data)))
            self.end_headers()
            self.wfile.write(data)

        def _read_json_body(self) -> dict[str, Any]:
            length = int(self.headers.get("Content-Length") or 0)
            if length <= 0:
                return {}
            raw = self.rfile.read(length).decode("utf-8", errors="replace")
            try:
                parsed = json.loads(raw)
                return parsed if isinstance(parsed, dict) else {}
            except Exception:
                return {}

        def _handle_error(self, exc: Exception) -> None:
            if isinstance(exc, PermissionError):
                return self._send_json(403, {"error": str(exc)})
            if isinstance(exc, FileNotFoundError):
                return self._send_json(404, {"error": str(exc)})
            return self._send_json(400, {"error": str(exc)})

        def do_GET(self) -> None:
            parsed = urlparse(self.path)
            route = parsed.path
            qs = parse_qs(parsed.query)
            try:
                if route == "/api/bootstrap":
                    return self._send_json(200, api.bootstrap())
                if route == "/api/model-presets":
                    presets = api.db.get_model_presets()
                    return self._send_json(200, {"modelPresets": presets, "presets": presets})
                if route == "/api/browser/status":
                    return self._send_json(200, api.get_browser_status())
                if route == "/api/projects":
                    return self._send_json(200, api.db.list_projects())
                if route == "/api/project-location-presets":
                    return self._send_json(200, api.get_project_location_presets())
                if route == "/api/common-folders":
                    alias = (qs.get("alias") or [""])[0]
                    subpath = (qs.get("subpath") or [""])[0]
                    return self._send_json(200, api.list_common_folders(alias, subpath))
                if route == "/api/libraries/search":
                    q = (qs.get("q") or [""])[0]
                    eco = (qs.get("ecosystem") or ["all"])[0]
                    return self._send_json(200, api.search_open_source_libraries(q, eco))
                if route == "/api/bots":
                    return self._send_json(200, api.db.list_bots())
                if route == "/api/providers":
                    return self._send_json(200, api.db.list_providers())
                if route == "/api/vault":
                    return self._send_json(200, api.get_vault_status())
                if route == "/api/local-models/discover":
                    return self._send_json(200, api.discover_local_models())
                if route == "/api/chats":
                    bot_id = int((qs.get("botId") or ["1"])[0])
                    proj_id = int((qs.get("projectId") or ["1"])[0])
                    return self._send_json(200, api.load_bot_chat(bot_id, proj_id))
                if route == "/api/global-search":
                    q = (qs.get("q") or [""])[0]
                    pid = (qs.get("projectId") or [""])[0]
                    return self._send_json(200, api.global_search(q, pid or None))
                if route == "/api/memories/distribution":
                    return self._send_json(200, api.get_memory_distribution())
                if route == "/api/memories":
                    q = (qs.get("q") or [""])[0]
                    pid = (qs.get("projectId") or [None])[0]
                    return self._send_json(200, api.search_memories(q, pid))
                if route == "/api/search-history":
                    scope = (qs.get("scope") or [None])[0]
                    pid_raw = (qs.get("projectId") or [""])[0]
                    pid_val = int(pid_raw) if pid_raw else None
                    limit_raw = (qs.get("limit") or ["60"])[0]
                    return self._send_json(200, api.list_search_history(scope, pid_val, int(limit_raw or 60)))
                if route == "/api/jobs":
                    return self._send_json(200, api.db.list_jobs())
                if route == "/api/skills":
                    return self._send_json(200, api.list_skills())
                if route == "/api/plugins":
                    return self._send_json(200, api.db.list_plugins())

                m = re.fullmatch(r"/api/projects/(\d+)/delete-preview", route)
                if m:
                    return self._send_json(200, api.get_project_delete_preview(int(m.group(1))))
                m = re.fullmatch(r"/api/projects/(\d+)/files", route)
                if m:
                    subpath = (qs.get("subpath") or [""])[0]
                    return self._send_json(200, api.list_project_files(int(m.group(1)), subpath))
                m = re.fullmatch(r"/api/projects/(\d+)/file", route)
                if m:
                    rel_path = (qs.get("path") or [""])[0]
                    return self._send_json(200, api.read_project_file(int(m.group(1)), rel_path))
                m = re.fullmatch(r"/api/projects/(\d+)/libraries", route)
                if m:
                    return self._send_json(200, api.list_project_libraries(int(m.group(1))))
                m = re.fullmatch(r"/api/projects/(\d+)/terminals", route)
                if m:
                    return self._send_json(200, api.get_project_terminals(int(m.group(1))))
                m = re.fullmatch(r"/api/projects/(\d+)/governance", route)
                if m:
                    return self._send_json(200, api.get_project_governance(int(m.group(1))))
                m = re.fullmatch(r"/api/projects/(\d+)/team-work", route)
                if m:
                    return self._send_json(200, api.get_project_team_work(int(m.group(1))))
                m = re.fullmatch(r"/api/projects/(\d+)/metrics", route)
                if m:
                    days = (qs.get("days") or ["30"])[0]
                    bot_id = (qs.get("botId") or [None])[0]
                    return self._send_json(200, api.get_project_metrics(int(m.group(1)), days, bot_id))
                m = re.fullmatch(r"/api/chats/(\d+)/messages", route)
                if m:
                    return self._send_json(200, api.load_chat_messages(int(m.group(1))))
                m = re.fullmatch(r"/api/chats/(\d+)/tasks", route)
                if m:
                    return self._send_json(200, api.poll_chat_tasks(int(m.group(1))))
                m = re.fullmatch(r"/api/backup/download/([^/]+)", route)
                if m:
                    fname = unquote(m.group(1))
                    backups_root = get_backups_dir().resolve()
                    backup_target = (backups_root / fname).resolve()
                    if backup_target == backups_root or not backup_target.is_relative_to(backups_root):
                        return self._send_json(403, {"error": "Invalid backup path."})
                    if not backup_target.is_file():
                        return self._send_json(404, {"error": "Backup file not found."})
                    return self._send_bytes(200, backup_target.read_bytes(), "application/octet-stream")

                if route.startswith("/api/"):
                    return self._send_json(404, {"error": f"Unknown GET route: {route}"})

                # Static file serving from ui/ or bundled assets/ with traversal confinement
                rel = "index.html" if route in ("/", "") else unquote(route.lstrip("/"))
                if rel.startswith("assets/"):
                    root = assets_root
                    target = (assets_root / rel[len("assets/"):]).resolve()
                else:
                    root = ui_root
                    target = (ui_root / rel).resolve()

                if target != root and not target.is_relative_to(root):
                    return self._send_json(403, {"error": "Access denied outside static asset root."})

                if not target.exists() or not target.is_file():
                    target = (ui_root / "index.html").resolve()
                ctype, _ = mimetypes.guess_type(str(target))
                return self._send_bytes(200, target.read_bytes(), ctype or "application/octet-stream")
            except Exception as exc:
                self._handle_error(exc)

        def do_POST(self) -> None:
            parsed = urlparse(self.path)
            route = parsed.path
            body = self._read_json_body()
            try:
                if route == "/api/projects":
                    return self._send_json(201, api.create_project(str(body.get("name", "")), str(body.get("customPath", ""))))
                if route == "/api/bots":
                    return self._send_json(201, api.create_bot(body))
                if route == "/api/providers":
                    return self._send_json(201, api.create_provider(body))
                if route == "/api/local-models/import":
                    return self._send_json(200, api.import_local_model(body))
                if route == "/api/chats":
                    return self._send_json(201, api.create_new_chat(int(body.get("botId", 1)), int(body.get("projectId", 1))))
                if route == "/api/bulk-process":
                    return self._send_json(
                        200,
                        api.run_bulk_process(
                            body.get("botIds") or [],
                            int(body.get("projectId", 1)),
                            str(body.get("prompt", "")),
                            body.get("attachments") or [],
                            body.get("saveToThreads") is not False,
                        ),
                    )
                if route == "/api/team-work/start":
                    return self._send_json(200, api.start_team_work(body))
                if route == "/api/memories":
                    pid = body.get("project_id")
                    return self._send_json(
                        201,
                        api.add_memory(
                            str(body.get("fact", "")),
                            str(body.get("category") or "general"),
                            int(pid) if pid not in (None, "") else None,
                        ),
                    )
                if route == "/api/search-history":
                    pid = body.get("projectId")
                    return self._send_json(
                        201,
                        api.record_search_history(
                            str(body.get("scope") or "memory"),
                            str(body.get("query") or ""),
                            int(pid) if pid not in (None, "") else None,
                            int(body.get("resultCount") or 0),
                        ),
                    )
                if route == "/api/search-history/prune":
                    return self._send_json(200, api.prune_search_history(body))
                if route == "/api/jobs":
                    return self._send_json(201, api.create_job(body))
                if route == "/api/skills":
                    return self._send_json(200, api.save_skill(str(body.get("filename", "")), str(body.get("content", ""))))
                if route == "/api/skills/import":
                    return self._send_json(200, api.import_skill(body))
                if route == "/api/skills/import-files":
                    return self._send_json(200, api.import_skill_files(body))
                if route == "/api/plugins":
                    return self._send_json(201, api.create_plugin(body))
                if route == "/api/backup":
                    backup = api.create_backup()
                    return self._send_json(200, {**backup, "downloadUrl": f"/api/backup/download/{backup['filename']}"})

                m = re.fullmatch(r"/api/projects/(\d+)/file", route)
                if m:
                    return self._send_json(200, api.write_project_file(int(m.group(1)), str(body.get("path", "")), str(body.get("content", ""))))
                m = re.fullmatch(r"/api/projects/(\d+)/folders", route)
                if m:
                    return self._send_json(201, api.create_project_folder(int(m.group(1)), str(body.get("path", ""))))
                m = re.fullmatch(r"/api/projects/(\d+)/import-files", route)
                if m:
                    return self._send_json(200, api.import_project_files(int(m.group(1)), body))
                m = re.fullmatch(r"/api/projects/(\d+)/import-common", route)
                if m:
                    return self._send_json(
                        200,
                        api.import_common_item(
                            int(m.group(1)),
                            str(body.get("alias", "")),
                            str(body.get("path", "")),
                            str(body.get("destSubpath", "")),
                        ),
                    )
                m = re.fullmatch(r"/api/projects/(\d+)/libraries/download", route)
                if m:
                    return self._send_json(
                        200,
                        api.download_project_library(
                            int(m.group(1)),
                            str(body.get("ecosystem", "")),
                            str(body.get("name", "")),
                            str(body.get("version", "")),
                        ),
                    )
                m = re.fullmatch(r"/api/projects/(\d+)/terminals/run", route)
                if m:
                    pref = body.get("preferredTerminal")
                    return self._send_json(
                        200,
                        api.run_project_terminal(
                            int(m.group(1)),
                            str(body.get("command", "")),
                            str(body.get("botName") or "User"),
                            int(pref) if pref not in (None, "") else None,
                        ),
                    )
                m = re.fullmatch(r"/api/projects/(\d+)/terminals/reset", route)
                if m:
                    return self._send_json(200, api.reset_project_terminals(int(m.group(1))))
                m = re.fullmatch(r"/api/projects/(\d+)/terminals/summarize", route)
                if m:
                    return self._send_json(200, api.summarize_project_terminals(int(m.group(1))))
                m = re.fullmatch(r"/api/projects/(\d+)/terminals/prune", route)
                if m:
                    return self._send_json(200, api.prune_project_terminals(int(m.group(1)), body))
                m = re.fullmatch(r"/api/providers/(\d+)/test", route)
                if m:
                    return self._send_json(200, api.test_provider(int(m.group(1))))
                m = re.fullmatch(r"/api/chats/(\d+)/send", route)
                if m:
                    return self._send_json(
                        200,
                        api.send_chat_message(
                            int(m.group(1)),
                            int(body.get("botId", 1)),
                            int(body.get("projectId", 1)),
                            str(body.get("prompt", "")),
                            body.get("attachments") or [],
                        ),
                    )
                m = re.fullmatch(r"/api/tasks/(\d+)/stop", route)
                if m:
                    return self._send_json(200, api.stop_chat_task(int(m.group(1))))
                m = re.fullmatch(r"/api/team-work/(\d+)/control", route)
                if m:
                    return self._send_json(200, api.control_team_work(int(m.group(1)), str(body.get("action", ""))))
                m = re.fullmatch(r"/api/jobs/(\d+)/run", route)
                if m:
                    return self._send_json(200, api.run_job_now(int(m.group(1))))

                self._send_json(404, {"error": f"Unknown POST route: {route}"})
            except Exception as exc:
                self._handle_error(exc)

        def do_PATCH(self) -> None:
            parsed = urlparse(self.path)
            route = parsed.path
            body = self._read_json_body()
            try:
                if route == "/api/settings":
                    return self._send_json(200, api.update_settings(body))
                m = re.fullmatch(r"/api/projects/(\d+)", route)
                if m:
                    return self._send_json(200, api.rename_project(int(m.group(1)), str(body.get("name", ""))))
                m = re.fullmatch(r"/api/projects/(\d+)/location", route)
                if m:
                    return self._send_json(
                        200,
                        api.update_project_location(
                            int(m.group(1)),
                            str(body.get("customPath", "")),
                            str(body.get("mode") or "move"),
                        ),
                    )
                m = re.fullmatch(r"/api/bots/(\d+)", route)
                if m:
                    bid = int(m.group(1))
                    if body.get("has_pending_switch") is False:
                        return self._send_json(200, api.cancel_pending_bot_switch(bid))
                    if "chat_id" in body and "name" not in body and ("provider_id" in body or "model_override" in body):
                        return self._send_json(200, api.assign_bot_api(bid, body))
                    return self._send_json(200, api.update_bot(bid, body))
                m = re.fullmatch(r"/api/providers/(\d+)", route)
                if m:
                    return self._send_json(200, api.update_provider(int(m.group(1)), body))
                m = re.fullmatch(r"/api/jobs/(\d+)", route)
                if m:
                    return self._send_json(200, api.toggle_job(int(m.group(1)), bool(body.get("enabled"))))
                self._send_json(404, {"error": f"Unknown PATCH route: {route}"})
            except Exception as exc:
                self._handle_error(exc)

        def do_PUT(self) -> None:
            parsed = urlparse(self.path)
            route = parsed.path
            body = self._read_json_body()
            try:
                m = re.fullmatch(r"/api/projects/(\d+)/governance", route)
                if m:
                    return self._send_json(200, api.update_project_governance(int(m.group(1)), body))
                m = re.fullmatch(r"/api/vault/([^/]+)", route)
                if m:
                    return self._send_json(200, api.save_vault_credential(unquote(m.group(1)), body))
                self._send_json(404, {"error": f"Unknown PUT route: {route}"})
            except Exception as exc:
                self._handle_error(exc)

        def do_DELETE(self) -> None:
            parsed = urlparse(self.path)
            route = parsed.path
            body = self._read_json_body()
            try:
                m = re.fullmatch(r"/api/projects/(\d+)", route)
                if m:
                    return self._send_json(
                        200,
                        api.delete_project_permanently(
                            int(m.group(1)),
                            bool(body.get("confirmPermanent")),
                            str(body.get("confirmName", "")),
                        ),
                    )
                m = re.fullmatch(r"/api/projects/(\d+)/libraries", route)
                if m:
                    return self._send_json(
                        200,
                        api.remove_project_library(
                            int(m.group(1)),
                            str(body.get("ecosystem", "")),
                            str(body.get("name", "")),
                        ),
                    )
                m = re.fullmatch(r"/api/bots/(\d+)", route)
                if m:
                    return self._send_json(200, api.delete_bot(int(m.group(1))))
                m = re.fullmatch(r"/api/providers/(\d+)", route)
                if m:
                    return self._send_json(200, api.delete_provider(int(m.group(1))))
                m = re.fullmatch(r"/api/vault/([^/]+)", route)
                if m:
                    return self._send_json(200, api.clear_vault_credential(unquote(m.group(1))))
                m = re.fullmatch(r"/api/memories/(\d+)", route)
                if m:
                    return self._send_json(200, api.delete_memory(int(m.group(1))))
                m = re.fullmatch(r"/api/search-history/(\d+)", route)
                if m:
                    return self._send_json(200, api.delete_search_history_entry(int(m.group(1))))
                m = re.fullmatch(r"/api/jobs/(\d+)", route)
                if m:
                    return self._send_json(200, api.delete_job(int(m.group(1))))
                m = re.fullmatch(r"/api/skills/([^/]+)", route)
                if m:
                    return self._send_json(200, api.delete_skill(unquote(m.group(1))))
                m = re.fullmatch(r"/api/plugins/(\d+)", route)
                if m:
                    return self._send_json(200, api.delete_plugin(int(m.group(1))))
                self._send_json(404, {"error": f"Unknown DELETE route: {route}"})
            except Exception as exc:
                self._handle_error(exc)

    server = ThreadingHTTPServer(("127.0.0.1", port), LoopbackHandler)
    actual_port = int(server.server_address[1])
    thread = threading.Thread(target=server.serve_forever, name="botverse-loopback-http", daemon=True)
    thread.start()
    return server, actual_port


def _ensure_stdio_streams() -> None:
    """In PyInstaller --windowed builds on Windows, sys.stdout/sys.stderr can be None."""
    if sys.stdout is None:
        sys.stdout = open(os.devnull, "w", encoding="utf-8")
    if sys.stderr is None:
        sys.stderr = open(os.devnull, "w", encoding="utf-8")


def main() -> None:
    _ensure_stdio_streams()
    db = BotverseDB()
    settings = db.get_settings()
    gpu_profile = _configure_linux_webview_env(settings.get("gpu_mode"))
    api = BotverseApi(db)
    stop_event = threading.Event()
    _start_scheduler_thread(db, stop_event)

    ui_dir = BUNDLE_DIR / "ui"
    ui_entry = ui_dir / "index.html"
    if not ui_entry.exists():
        raise FileNotFoundError(f"Botverse UI entry missing: {ui_entry}")

    force_loopback = os.environ.get("BOTVERSE_LOOPBACK_BROWSER") == "1"
    system = platform.system()

    try:
        if not force_loopback:
            try:
                import webview  # type: ignore

                window = webview.create_window(
                    title="Botverse",
                    url=ui_entry.as_uri(),
                    js_api=api,
                    width=1280,
                    height=820,
                    min_size=(360, 360),
                    background_color="#121316",
                )
                api.attach_window(window)

                if system == "Linux" and hasattr(window, "events") and hasattr(window.events, "loaded"):
                    window.events.loaded += lambda: _apply_gtk_webkit_gpu_settings(window, gpu_profile)

                if system == "Linux":
                    webview.start(gui="gtk", debug=os.environ.get("BOTVERSE_DEBUG") == "1")
                elif system == "Windows":
                    # Strictly use Evergreen WebView2 (edgechromium) — no Qt/CEF bloat (<35 MB binary)
                    webview.start(gui="edgechromium", debug=os.environ.get("BOTVERSE_DEBUG") == "1")
                else:
                    webview.start(debug=os.environ.get("BOTVERSE_DEBUG") == "1")
                return
            except Exception as webview_err:
                print(
                    f"[Botverse] Native WebView unavailable ({webview_err}); falling back to Embedded Local Loopback Server in default browser.",
                    file=sys.stderr,
                )

        import webbrowser

        server, port = _start_loopback_http_server(api, ui_dir)
        url = f"http://127.0.0.1:{port}"
        print(f"[Botverse] Running Embedded Local Loopback Server at {url}")
        webbrowser.open(url)
        try:
            while not stop_event.is_set():
                time.sleep(1.0)
        except KeyboardInterrupt:
            pass
        finally:
            server.shutdown()
    finally:
        stop_event.set()
        knowledge.close()
        db.close()


if __name__ == "__main__":
    main()

