"""XDG-compliant local path management and strict workspace sandboxing for Botverse."""

from __future__ import annotations

import os
import re
from pathlib import Path


def get_config_dir() -> Path:
    """Resolve config directory from BOTVERSE_CONFIG_DIR, XDG_CONFIG_HOME/Botverse, or ~/.config/Botverse."""
    override = os.environ.get("BOTVERSE_CONFIG_DIR", "").strip()
    if override:
        config_dir = Path(override).expanduser()
    else:
        xdg = os.environ.get("XDG_CONFIG_HOME", "").strip()
        base = Path(xdg).expanduser() if xdg else Path.home() / ".config"
        config_dir = base / "Botverse"
    config_dir.mkdir(parents=True, exist_ok=True)
    return config_dir


def get_workspaces_root() -> Path:
    """Resolve workspace root from BOTVERSE_WORKSPACE_DIR, BOTVERSE_WORKSPACE_ROOT, or ~/BotverseWorkspace."""
    override = (
        os.environ.get("BOTVERSE_WORKSPACE_DIR", "").strip()
        or os.environ.get("BOTVERSE_WORKSPACE_ROOT", "").strip()
    )
    root = Path(override).expanduser() if override else Path.home() / "BotverseWorkspace"
    root.mkdir(parents=True, exist_ok=True)
    return root


def get_db_path() -> Path:
    return get_config_dir() / "memory.db"


def get_skills_dir() -> Path:
    d = get_config_dir() / "skills"
    d.mkdir(parents=True, exist_ok=True)
    return d


def get_plugins_dir() -> Path:
    d = get_config_dir() / "plugins"
    d.mkdir(parents=True, exist_ok=True)
    return d


def get_backups_dir() -> Path:
    d = get_config_dir() / "backups"
    d.mkdir(parents=True, exist_ok=True)
    return d


def sanitize_folder_name(raw_name: str) -> str:
    """Sanitize a user-provided workspace or skill name into a safe single segment."""
    cleaned = re.sub(r"[^a-zA-Z0-9._ -]", "", raw_name.strip())
    cleaned = re.sub(r"\s+", "_", cleaned).lstrip(".")
    if not cleaned:
        raise ValueError("Name must include at least one alphanumeric character.")
    return cleaned[:64]


def resolve_sandboxed_path(base_dir: Path, requested_path: str) -> Path:
    """Resolve a relative path strictly inside base_dir, blocking traversal and null bytes."""
    if "\x00" in requested_path:
        raise ValueError("Invalid path: null bytes are not permitted.")
    canonical_base = base_dir.resolve()
    rel = requested_path.lstrip("/\\") or "."
    resolved = (canonical_base / rel).resolve()
    if resolved != canonical_base and not resolved.is_relative_to(canonical_base):
        raise ValueError("Path traversal blocked: access is restricted to the active project workspace.")
    return resolved


def ensure_project_workspace(folder_name: str) -> Path:
    safe_name = sanitize_folder_name(folder_name)
    workspace = resolve_sandboxed_path(get_workspaces_root(), safe_name)
    workspace.mkdir(parents=True, exist_ok=True)
    return workspace
