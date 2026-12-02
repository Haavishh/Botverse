"""XDG-compliant local path management and strict workspace sandboxing for Botverse."""

from __future__ import annotations

import json
import os
import re
import shutil
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import unquote, urlparse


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


def get_models_dir() -> Path:
    override = os.environ.get("BOTVERSE_MODELS_DIR", "").strip()
    d = Path(override).expanduser() if override else get_config_dir() / "models"
    d.mkdir(parents=True, exist_ok=True)
    return d


def get_knowledge_dir() -> Path:
    override = os.environ.get("BOTVERSE_KNOWLEDGE_DIR", "").strip()
    d = Path(override).expanduser() if override else get_config_dir() / "knowledge"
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


PROJECT_MANIFEST_FILE = ".botverse-project.json"

_FORBIDDEN_SYSTEM_PREFIXES = (
    "/bin",
    "/sbin",
    "/usr",
    "/etc",
    "/var",
    "/sys",
    "/proc",
    "/dev",
    "/boot",
    "/lib",
    "/lib64",
    "/root",
    "/System",
    "/Library",
    "/Applications",
)


def _is_protected_system_string(raw_or_resolved: str) -> bool:
    norm = str(raw_or_resolved or "").replace("\\", "/").strip()
    if not norm:
        return False
    if norm == "/" or re.fullmatch(r"[A-Za-z]:/?", norm):
        return True

    posix_part = re.sub(r"^[A-Za-z]:", "", norm).rstrip("/") or "/"
    for prefix in _FORBIDDEN_SYSTEM_PREFIXES:
        if posix_part == prefix or posix_part.startswith(prefix + "/"):
            return True

    lower = norm.lower().rstrip("/")
    if re.match(r"^[a-z]:/(?:windows|program files|program files \(x86\))(?:/|$)", lower):
        return True

    for env_key in ("SystemRoot", "WINDIR", "ProgramFiles", "ProgramFiles(x86)", "ProgramW6432"):
        env_val = os.environ.get(env_key, "").strip()
        if not env_val:
            continue
        env_norm = env_val.replace("\\", "/").rstrip("/").lower()
        if env_norm and (lower == env_norm or lower.startswith(env_norm + "/")):
            return True
    return False


def normalize_dropped_folder_path(raw_input: str) -> Path:
    raw = str(raw_input or "").strip()
    if not raw:
        raise ValueError("Folder path is required.")
    if "\x00" in raw:
        raise ValueError("Invalid folder path: null bytes are not permitted.")
    if (raw.startswith('"') and raw.endswith('"')) or (raw.startswith("'") and raw.endswith("'")):
        raw = raw[1:-1].strip()
    lines = [ln.strip() for ln in raw.splitlines() if ln.strip() and not ln.strip().startswith("#")]
    if lines:
        raw = lines[0]
    if raw.lower().startswith("file://"):
        parsed = urlparse(raw)
        decoded = unquote(parsed.path)
        if sys.platform == "win32" and re.match(r"^/[a-zA-Z]:", decoded):
            decoded = decoded[1:]
        raw = decoded
    return Path(raw).expanduser().resolve()


def is_forbidden_project_dir(target: Path) -> bool:
    if _is_protected_system_string(str(target)):
        return True
    resolved = target.resolve()
    if resolved == resolved.parent:
        return True
    if _is_protected_system_string(str(resolved)):
        return True
    exact_blocked = {
        Path.home().resolve(),
        Path.cwd().resolve(),
        get_config_dir().resolve(),
        get_workspaces_root().resolve(),
        get_skills_dir().resolve(),
        get_plugins_dir().resolve(),
        get_backups_dir().resolve(),
        get_models_dir().resolve(),
        get_knowledge_dir().resolve(),
    }
    if resolved in exact_blocked:
        return True
    for internal in (
        get_skills_dir().resolve(),
        get_plugins_dir().resolve(),
        get_backups_dir().resolve(),
        get_models_dir().resolve(),
        get_knowledge_dir().resolve(),
    ):
        if resolved.is_relative_to(internal):
            return True
    return False


def read_project_manifest(workspace_dir: Path) -> dict[str, Any] | None:
    try:
        manifest_path = workspace_dir.resolve() / PROJECT_MANIFEST_FILE
        if not manifest_path.exists():
            return None
        parsed = json.loads(manifest_path.read_text(encoding="utf-8"))
        if isinstance(parsed, dict) and parsed.get("app") == "Botverse" and isinstance(parsed.get("projectId"), int):
            return {
                "app": "Botverse",
                "version": 1,
                "projectId": int(parsed["projectId"]),
                "name": str(parsed.get("name") or ""),
                "folderName": str(parsed.get("folderName") or workspace_dir.name),
                "updatedAt": str(parsed.get("updatedAt") or ""),
            }
        return None
    except Exception:
        return None


def write_project_manifest(workspace_dir: Path, *, project_id: int, name: str, folder_name: str) -> None:
    target = workspace_dir.resolve()
    target.mkdir(parents=True, exist_ok=True)
    payload = {
        "app": "Botverse",
        "version": 1,
        "projectId": int(project_id),
        "name": str(name or ""),
        "folderName": str(folder_name or target.name),
        "updatedAt": datetime.now(timezone.utc).isoformat(),
    }
    (target / PROJECT_MANIFEST_FILE).write_text(json.dumps(payload, indent=2) + "\n", encoding="utf-8")


def ensure_project_workspace(folder_name: str, custom_path: str | None = None) -> Path:
    safe_name = sanitize_folder_name(folder_name)
    if custom_path and str(custom_path).strip():
        resolved = normalize_dropped_folder_path(str(custom_path))
        if is_forbidden_project_dir(resolved):
            raise ValueError("Selected project folder location is restricted. Choose a regular subfolder inside your user directories.")
        resolved.mkdir(parents=True, exist_ok=True)
        return resolved
    workspace = resolve_sandboxed_path(get_workspaces_root(), safe_name)
    workspace.mkdir(parents=True, exist_ok=True)
    return workspace


def resolve_dedicated_project_folder(
    folder_name: str,
    custom_location_input: str,
    *,
    mode: str = "create",
    project_id: int | None = None,
) -> Path:
    safe_name = sanitize_folder_name(folder_name)
    dropped = normalize_dropped_folder_path(custom_location_input)

    if mode == "relink":
        if is_forbidden_project_dir(dropped):
            raise ValueError("Cannot link a project directly to a system, root, or home directory.")
        dropped.mkdir(parents=True, exist_ok=True)
        return dropped

    candidate = dropped
    base_matches = dropped.name.lower() == safe_name.lower()
    existing_manifest = read_project_manifest(dropped) if dropped.exists() else None
    owns_dropped = (
        existing_manifest is not None
        and project_id is not None
        and int(existing_manifest["projectId"]) == int(project_id)
    )
    dropped_empty_or_missing = not dropped.exists() or (
        dropped.is_dir() and not [p for p in dropped.iterdir() if p.name != PROJECT_MANIFEST_FILE]
    )

    if not (base_matches and (owns_dropped or dropped_empty_or_missing)):
        candidate = (dropped / safe_name).resolve()

    if is_forbidden_project_dir(candidate):
        raise ValueError("Cannot place a project folder inside a protected system directory. Pick another location.")

    if _is_protected_system_string(str(candidate.parent)) or _is_protected_system_string(str(candidate.parent.resolve())):
        raise ValueError("Cannot create a project folder inside a protected system directory.")
    return candidate


def move_project_workspace_dir(old_path: Path, new_path: Path) -> None:
    src = old_path.resolve()
    dst = new_path.resolve()
    if src == dst:
        return
    if is_forbidden_project_dir(dst):
        raise ValueError("Destination folder is restricted.")
    if dst.is_relative_to(src):
        raise ValueError("Cannot move a project folder inside itself.")
    if src.is_relative_to(dst):
        raise ValueError("Cannot move a project folder onto its own parent directory.")
    dst.parent.mkdir(parents=True, exist_ok=True)
    if not src.exists():
        dst.mkdir(parents=True, exist_ok=True)
        return
    if dst.exists():
        if any(dst.iterdir()):
            raise ValueError(f'Destination folder "{dst}" already exists and is not empty.')
        dst.rmdir()
    shutil.move(str(src), str(dst))


def count_workspace_disk_entries(workspace_dir: Path) -> dict[str, Any]:
    root = workspace_dir.resolve()
    if not root.exists():
        return {"fileCount": 0, "folderCount": 0, "exists": False}
    file_count = 0
    folder_count = 0
    max_nodes = 4000
    seen = 0

    def _walk(d: Path, depth: int) -> None:
        nonlocal file_count, folder_count, seen
        if depth > 10 or seen >= max_nodes:
            return
        try:
            entries = list(d.iterdir())
        except OSError:
            return
        for entry in entries:
            if seen >= max_nodes:
                break
            if entry.name == PROJECT_MANIFEST_FILE or entry.is_symlink():
                continue
            seen += 1
            if entry.is_dir():
                folder_count += 1
                _walk(entry, depth + 1)
            else:
                file_count += 1

    _walk(root, 0)
    return {"fileCount": file_count, "folderCount": folder_count, "exists": True}


def permanently_delete_project_dir(workspace_dir: Path, expected_project_id: int | None = None) -> dict[str, Any]:
    target = workspace_dir.resolve()
    if is_forbidden_project_dir(target):
        raise ValueError("Safety guard blocked deleting a protected root or system directory.")
    if not target.exists():
        return {"deleted": False, "path": str(target)}
    if target.is_symlink():
        raise ValueError("Safety guard blocked recursively deleting a symbolic link.")
    manifest = read_project_manifest(target)
    if manifest and expected_project_id is not None and int(manifest["projectId"]) != int(expected_project_id):
        raise ValueError("Safety guard blocked deletion: folder manifest belongs to a different project.")
    shutil.rmtree(target)
    return {"deleted": not target.exists(), "path": str(target)}


def get_suggested_location_presets() -> list[dict[str, Any]]:
    home = Path.home()
    candidates = [
        {"id": "default", "label": "Default Workspaces", "path": str(get_workspaces_root())},
        {"id": "desktop", "label": "Desktop", "path": str(home / "Desktop")},
        {"id": "documents", "label": "Documents", "path": str(home / "Documents")},
        {"id": "downloads", "label": "Downloads", "path": str(home / "Downloads")},
    ]
    for c in candidates:
        c["exists"] = Path(c["path"]).exists()
    return candidates
