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
if str(APP_DIR) not in sys.path:
    sys.path.insert(0, str(APP_DIR))

from brain import handle_chat_turn, run_scheduled_routine_prompt, test_provider_connection
from browser import get_browser_status
from db import BotverseDB
from paths import get_skills_dir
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

    def attach_window(self, window: Any) -> None:
        self._window = window

    def bootstrap(self) -> dict[str, Any]:
        return {
            "projects": self.db.list_projects(),
            "bots": self.db.list_bots(),
            "providers": self.db.list_providers(),
            "vault": self.db.get_vault_status(),
            "vaultPath": self.db.get_vault_path(),
            "settings": self.db.get_settings(),
            "jobs": self.db.list_jobs(),
            "skills": list_skill_files(),
            "skillsDir": str(get_skills_dir()),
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

    def create_project(self, name: str) -> dict[str, Any]:
        return self.db.create_project(name)

    def rename_project(self, project_id: int, name: str) -> dict[str, Any]:
        updated = self.db.rename_project(int(project_id), str(name or ""))
        if not updated:
            raise ValueError("Project not found.")
        return updated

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

    def create_bot(self, payload: dict[str, Any]) -> dict[str, Any]:
        return self.db.create_bot(payload or {})

    def update_bot(self, bot_id: int, payload: dict[str, Any]) -> dict[str, Any]:
        updated = self.db.update_bot(int(bot_id), payload or {})
        if not updated:
            raise ValueError("Agent not found.")
        return updated

    def delete_bot(self, bot_id: int) -> dict[str, bool]:
        self.db.delete_bot(int(bot_id))
        return {"ok": True}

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
            "activeTask": self.db.get_running_task_for_chat(cid),
            "tasks": self.db.list_active_tasks(cid, 10),
            "providers": self.db.list_providers(),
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

    def search_memories(self, query: str = "") -> dict[str, Any]:
        q = str(query or "").strip()
        items = self.db.search_memories_fts(q, limit=30) if q else self.db.list_memories(50)
        return {"memories": items, "total": self.db.count_memories()}

    def add_memory(self, fact: str, category: str = "general", project_id: int | None = None) -> dict[str, Any]:
        item = self.db.add_memory(fact, category, project_id=int(project_id) if project_id else None)
        return {"memory": item, "total": self.db.count_memories()}

    def delete_memory(self, memory_id: int) -> dict[str, Any]:
        self.db.delete_memory(int(memory_id))
        return {"ok": True, "total": self.db.count_memories()}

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

        dialog_type = getattr(
            getattr(webview, "FileDialog", None),
            "FOLDER",
            getattr(webview, "FOLDER_DIALOG", 20),
        )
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
        while not stop_event.wait(60.0):
            now = datetime.now(timezone.utc)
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


def _configure_linux_webview_env() -> None:
    """Disable WebKit2GTK hardware compositing & DMA-BUF on Linux to prevent black/blank windows on older Intel GPUs (e.g. Intel HD 3000 on Debian XFCE)."""
    if platform.system() != "Linux":
        return
    os.environ.setdefault("WEBKIT_DISABLE_COMPOSITING_MODE", "1")
    os.environ.setdefault("WEBKIT_DISABLE_DMABUF_RENDERER", "1")


def main() -> None:
    _configure_linux_webview_env()
    import webview

    db = BotverseDB()
    api = BotverseApi(db)
    stop_event = threading.Event()
    _start_scheduler_thread(db, stop_event)

    ui_entry = APP_DIR / "ui" / "index.html"
    if not ui_entry.exists():
        raise FileNotFoundError(f"Botverse UI entry missing: {ui_entry}")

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

    system = platform.system()
    try:
        if system == "Linux":
            # Prefer lightweight GTK3 + WebKit2GTK on Debian XFCE/X11
            webview.start(gui="gtk", debug=os.environ.get("BOTVERSE_DEBUG") == "1")
        elif system == "Windows":
            webview.start(gui="edgechromium", debug=os.environ.get("BOTVERSE_DEBUG") == "1")
        else:
            webview.start(debug=os.environ.get("BOTVERSE_DEBUG") == "1")
    finally:
        stop_event.set()
        db.close()


if __name__ == "__main__":
    main()
