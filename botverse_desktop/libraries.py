"""
Botverse Desktop — Common Folders, Universal File/Folder Import & Built-In Open-Source Library Manager.
Security:
- Strictly allowlisted common folder aliases (shared, desktop, documents, downloads, pictures)
- Blocks hidden dotfiles, symlinks, and credential/key files
- Zero shell execution for open-source library downloads (direct verified registry archive download & safe extraction)
- Strict hostname allowlist + SSRF checks + zip-slip / tar-slip confinement
"""

from __future__ import annotations

import base64
import io
import json
import os
import re
import shutil
import tarfile
import urllib.parse
import urllib.request
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

from knowledge import ensure_knowledge_bases
from paths import get_config_dir, get_knowledge_dir, resolve_sandboxed_path
from plugins import validate_public_url

MAX_IMPORT_FILES = 150
MAX_IMPORT_SINGLE_BYTES = 10 * 1024 * 1024
MAX_IMPORT_TOTAL_BYTES = 40 * 1024 * 1024

MAX_LIB_ARCHIVE_BYTES = 20 * 1024 * 1024
MAX_LIB_EXTRACTED_FILES = 400
MAX_LIB_EXTRACTED_BYTES = 48 * 1024 * 1024

IGNORED_DIRS = {
    "node_modules",
    ".git",
    "__pycache__",
    ".venv",
    "venv",
    ".idea",
    ".vscode",
    ".cache",
    ".next",
    ".DS_Store",
}

SENSITIVE_BASENAMES = {
    ".env",
    ".netrc",
    "id_rsa",
    "id_dsa",
    "id_ecdsa",
    "id_ed25519",
    "known_hosts",
    "authorized_keys",
    "credentials",
    "credentials.json",
    "shadow",
    "passwd",
    "api_keys.md",
}

SENSITIVE_EXTENSIONS = {
    ".pem",
    ".key",
    ".p12",
    ".pfx",
    ".kdbx",
    ".jks",
    ".keystore",
    ".ppk",
}

ALLOWED_REGISTRY_HOSTS = {
    "registry.npmjs.org",
    "pypi.org",
    "files.pythonhosted.org",
    "api.cdnjs.com",
    "cdnjs.cloudflare.com",
    "cdn.jsdelivr.net",
    "data.jsdelivr.com",
}

OPEN_SOURCE_LIBRARY_CATEGORIES: list[dict[str, Any]] = [
    {
        "id": "web-networking",
        "label": "Web & Networking",
        "description": "HTTP clients, API callers, and HTML parsers for fetching remote data, querying REST endpoints, and extracting structured content from web pages.",
    },
    {
        "id": "data-parsing",
        "label": "Data, Schemas & Parsing",
        "description": "Libraries for parsing CSV and YAML files, transforming structured records, and validating data models with strict runtime type checks.",
    },
    {
        "id": "visualization-ui",
        "label": "Charts, Graphics & UI",
        "description": "Visual toolkits for interactive charts, data-driven SVG graphics, 3D WebGL scenes, interactive maps, and crisp vector icons.",
    },
    {
        "id": "documents-templating",
        "label": "Documents, Math & Formatting",
        "description": "Renderers and template engines for Markdown, HTML reports, text-to-diagram flowcharts, LaTeX math typesetting, and syntax highlighting.",
    },
    {
        "id": "cli-utilities",
        "label": "Dates, Archives & CLI",
        "description": "Focused single-purpose utilities for date/time math, .zip archive creation and extraction, and rich formatted terminal output.",
    },
    {
        "id": "mixed",
        "label": "Mixed (Multi-Skill)",
        "description": "Multi-purpose libraries that bridge several skill domains—combining capabilities across data transforms, AJAX networking, reactive UI state, templating, or symbolic math and code generation.",
        "isMixed": True,
    },
]

CURATED_OPEN_SOURCE_LIBRARIES: list[dict[str, Any]] = [
    # Web & Networking
    {
        "ecosystem": "npm",
        "name": "axios",
        "category": "web-networking",
        "description": "Promise-based HTTP client with interceptors and JSON handling for browser and Node.js.",
        "license": "MIT",
    },
    {
        "ecosystem": "pypi",
        "name": "requests",
        "category": "web-networking",
        "description": "Ergonomic synchronous Python HTTP client library for REST APIs and downloads.",
        "license": "Apache-2.0",
    },
    {
        "ecosystem": "pypi",
        "name": "httpx",
        "category": "web-networking",
        "description": "Modern sync and async HTTP/2 client for Python automation and API workflows.",
        "license": "BSD-3-Clause",
    },
    {
        "ecosystem": "pypi",
        "name": "beautifulsoup4",
        "category": "web-networking",
        "description": "HTML and XML parser for reliable structured data extraction from web pages.",
        "license": "MIT",
    },
    # Data, Schemas & Parsing
    {
        "ecosystem": "npm",
        "name": "zod",
        "category": "data-parsing",
        "description": "TypeScript-first schema declaration and runtime data validation library.",
        "license": "MIT",
    },
    {
        "ecosystem": "pypi",
        "name": "pydantic",
        "category": "data-parsing",
        "description": "Fast data validation and settings management driven by Python type hints.",
        "license": "MIT",
    },
    {
        "ecosystem": "npm",
        "name": "papaparse",
        "category": "data-parsing",
        "description": "High-speed CSV parser and serializer for browser and Node.js datasets.",
        "license": "MIT",
    },
    {
        "ecosystem": "pypi",
        "name": "pyyaml",
        "category": "data-parsing",
        "description": "YAML parser and emitter for Python configuration files and structured manifests.",
        "license": "MIT",
    },
    # Charts, Graphics & UI
    {
        "ecosystem": "npm",
        "name": "d3",
        "category": "visualization-ui",
        "description": "Data-driven SVG and canvas engine for custom interactive visualizations.",
        "license": "ISC",
    },
    {
        "ecosystem": "npm",
        "name": "chart.js",
        "category": "visualization-ui",
        "description": "Simple yet flexible HTML5 canvas charting library for standard analytics plots.",
        "license": "MIT",
    },
    {
        "ecosystem": "npm",
        "name": "three",
        "category": "visualization-ui",
        "description": "3D WebGL/WebGPU graphics library for interactive scenes and geometry.",
        "license": "MIT",
    },
    {
        "ecosystem": "cdn",
        "name": "leaflet",
        "category": "visualization-ui",
        "description": "Lightweight, mobile-friendly interactive geographic maps library.",
        "license": "BSD-2-Clause",
    },
    {
        "ecosystem": "npm",
        "name": "lucide",
        "category": "visualization-ui",
        "description": "Clean, consistent open-source SVG icon collection.",
        "license": "ISC",
    },
    # Documents, Math & Formatting
    {
        "ecosystem": "npm",
        "name": "marked",
        "category": "documents-templating",
        "description": "Fast, spec-compliant Markdown parser and HTML compiler.",
        "license": "MIT",
    },
    {
        "ecosystem": "pypi",
        "name": "jinja2",
        "category": "documents-templating",
        "description": "Expressive templating engine for generating HTML, reports, and text in Python.",
        "license": "BSD-3-Clause",
    },
    {
        "ecosystem": "npm",
        "name": "mermaid",
        "category": "documents-templating",
        "description": "Markdown-inspired diagram and flowchart renderer for architecture docs.",
        "license": "MIT",
    },
    {
        "ecosystem": "cdn",
        "name": "katex",
        "category": "documents-templating",
        "description": "Fast LaTeX mathematical typesetting renderer for web documents.",
        "license": "MIT",
    },
    {
        "ecosystem": "cdn",
        "name": "highlight.js",
        "category": "documents-templating",
        "description": "Automatic syntax highlighting for 190+ programming languages in the browser.",
        "license": "BSD-3-Clause",
    },
    # Dates, Archives & CLI
    {
        "ecosystem": "npm",
        "name": "dayjs",
        "category": "cli-utilities",
        "description": "Lightweight 2KB immutable date and time parsing and formatting library.",
        "license": "MIT",
    },
    {
        "ecosystem": "npm",
        "name": "jszip",
        "category": "cli-utilities",
        "description": "Create, inspect, and edit .zip archives directly in JavaScript.",
        "license": "MIT",
    },
    {
        "ecosystem": "pypi",
        "name": "rich",
        "category": "cli-utilities",
        "description": "Rich text, tables, progress bars, and formatting for Python terminals.",
        "license": "MIT",
    },
    # Mixed (Multi-Skill) — kept in a separate Mixed tab
    {
        "ecosystem": "npm",
        "name": "lodash",
        "category": "mixed",
        "skills": ["Data Transforms", "Functional Helpers", "Strings & Objects"],
        "description": "All-in-one utility belt spanning collection transforms, functional pipelines, and string/object helpers.",
        "license": "MIT",
    },
    {
        "ecosystem": "cdn",
        "name": "htmx.org",
        "category": "mixed",
        "skills": ["AJAX Networking", "HTML Templating", "UI Interactivity"],
        "description": "Combines HTTP networking, server-driven HTML swaps, and interactive UI transitions directly in markup.",
        "license": "BSD-2-Clause",
    },
    {
        "ecosystem": "cdn",
        "name": "alpinejs",
        "category": "mixed",
        "skills": ["Reactive State", "UI Components", "DOM Transitions"],
        "description": "Blends reactive state binding, event handling, and lightweight component UI behavior inside HTML.",
        "license": "MIT",
    },
    {
        "ecosystem": "pypi",
        "name": "sympy",
        "category": "mixed",
        "skills": ["Symbolic Math", "Code Generation", "LaTeX Formatting"],
        "description": "Unites symbolic algebra, calculus, code generation, and LaTeX math formatting in pure Python.",
        "license": "BSD-3-Clause",
    },
]


def get_shared_common_dir() -> Path:
    d = get_config_dir() / "shared"
    d.mkdir(parents=True, exist_ok=True)
    return d


def is_sensitive_filename(name: str) -> bool:
    base = Path(str(name or "")).name.strip().lower()
    if not base or base.startswith("."):
        return True
    if base in SENSITIVE_BASENAMES:
        return True
    if base.startswith(".env") or "id_rsa" in base or "id_ed25519" in base:
        return True
    ext = Path(base).suffix
    if ext and ext in SENSITIVE_EXTENSIONS:
        return True
    return False


def _common_folder_defs() -> list[dict[str, Any]]:
    shared_dir = get_shared_common_dir()
    knowledge_dir = get_knowledge_dir()
    home = Path.home()
    return [
        {
            "alias": "shared",
            "label": "Shared Common",
            "description": "Cross-workspace shared files & folders accessible to all agents",
            "dir": shared_dir,
        },
        {
            "alias": "knowledge",
            "label": "Knowledge Base",
            "description": "Code knowledge DB, general knowledge DB, and local environment info",
            "dir": knowledge_dir,
        },
        {"alias": "desktop", "label": "Desktop", "description": "Standard Desktop folder", "dir": home / "Desktop"},
        {"alias": "documents", "label": "Documents", "description": "Standard Documents folder", "dir": home / "Documents"},
        {"alias": "downloads", "label": "Downloads", "description": "Standard Downloads folder", "dir": home / "Downloads"},
        {"alias": "pictures", "label": "Pictures", "description": "Standard Pictures folder", "dir": home / "Pictures"},
    ]


def list_common_folders() -> list[dict[str, Any]]:
    out: list[dict[str, Any]] = []
    for d in _common_folder_defs():
        p: Path = d["dir"]
        available = False
        try:
            available = p.exists() and p.is_dir()
        except OSError:
            available = False
        out.append(
            {
                "alias": d["alias"],
                "label": d["label"],
                "description": d["description"],
                "path": str(p),
                "available": available,
            }
        )
    return out


def _resolve_common_root(alias: str) -> Path:
    clean = str(alias or "").strip().lower()
    if clean == "knowledge":
        ensure_knowledge_bases(refresh_local_info=False)
    for d in _common_folder_defs():
        if d["alias"] == clean:
            p: Path = d["dir"]
            if not p.exists() or not p.is_dir():
                raise ValueError(f'Common folder "{d["label"]}" is not present on this system.')
            return p.resolve()
    raise ValueError(
        f'Unsupported common folder "{alias}". Allowed: shared, knowledge, desktop, documents, downloads, pictures.'
    )


def list_common_folder_files(alias: str, subpath: str = "") -> list[dict[str, Any]]:
    root = _resolve_common_root(alias)
    target = resolve_sandboxed_path(root, subpath)
    if not target.exists():
        return []
    if target.is_symlink() or not target.is_dir():
        raise ValueError("Requested common path is not a readable directory.")

    results: list[dict[str, Any]] = []
    for entry in target.iterdir():
        if entry.name in IGNORED_DIRS or is_sensitive_filename(entry.name):
            continue
        if entry.is_symlink():
            continue
        try:
            st = entry.stat()
        except OSError:
            continue
        rel = entry.relative_to(root).as_posix()
        results.append(
            {
                "name": entry.name,
                "relativePath": rel,
                "isDirectory": entry.is_dir(),
                "size": st.st_size,
                "updatedAt": datetime.fromtimestamp(st.st_mtime, tz=timezone.utc).isoformat(),
            }
        )
    results.sort(key=lambda r: (not r["isDirectory"], r["name"].lower()))
    return results


def import_from_common_folder(
    workspace_dir: Path,
    alias: str,
    rel_path: str,
    dest_subpath: str = "",
) -> dict[str, Any]:
    root = _resolve_common_root(alias)
    clean_rel = str(rel_path or "").strip()
    if not clean_rel:
        raise ValueError("Specify a file or folder path inside the common folder to import.")
    src = resolve_sandboxed_path(root, clean_rel)
    if not src.exists():
        raise ValueError(f"Item not found in {alias}: {clean_rel}")
    if src.is_symlink():
        raise ValueError("Symbolic links cannot be imported for security reasons.")
    if is_sensitive_filename(src.name):
        raise ValueError("Hidden or credential files cannot be imported.")

    dest_root = resolve_sandboxed_path(workspace_dir, dest_subpath.strip()) if dest_subpath.strip() else workspace_dir.resolve()
    dest_root.mkdir(parents=True, exist_ok=True)

    imported_files: list[str] = []
    skipped = 0
    total_bytes = 0

    def copy_one(sfile: Path, dfile: Path) -> None:
        nonlocal skipped, total_bytes
        if is_sensitive_filename(sfile.name) or sfile.is_symlink() or not sfile.is_file():
            skipped += 1
            return
        size = sfile.stat().st_size
        if size > MAX_IMPORT_SINGLE_BYTES or len(imported_files) >= MAX_IMPORT_FILES or total_bytes + size > MAX_IMPORT_TOTAL_BYTES:
            skipped += 1
            return
        safe_dst = resolve_sandboxed_path(workspace_dir, dfile.relative_to(workspace_dir).as_posix())
        safe_dst.parent.mkdir(parents=True, exist_ok=True)
        shutil.copy2(sfile, safe_dst)
        total_bytes += size
        imported_files.append(safe_dst.relative_to(workspace_dir).as_posix())

    if src.is_file():
        copy_one(src, resolve_sandboxed_path(dest_root, src.name))
    elif src.is_dir():
        target_dir = resolve_sandboxed_path(dest_root, src.name)

        def walk(curr_src: Path, curr_dst: Path) -> None:
            nonlocal skipped
            if len(imported_files) >= MAX_IMPORT_FILES:
                return
            for entry in curr_src.iterdir():
                if entry.name in IGNORED_DIRS or is_sensitive_filename(entry.name) or entry.is_symlink():
                    skipped += 1
                    continue
                next_dst = resolve_sandboxed_path(curr_dst, entry.name)
                if entry.is_dir():
                    walk(entry, next_dst)
                elif entry.is_file():
                    copy_one(entry, next_dst)

        walk(src, target_dir)

    if not imported_files:
        raise ValueError("No eligible files were imported (check file size limits or hidden file restrictions).")

    return {
        "importedFiles": imported_files,
        "skippedCount": skipped,
        "totalBytes": total_bytes,
        "destination": dest_root.relative_to(workspace_dir).as_posix() if dest_root != workspace_dir.resolve() else ".",
    }


def _sanitize_import_rel_path(raw_path: str) -> str | None:
    norm = str(raw_path or "").replace("\\", "/").lstrip("/").strip()
    if not norm or "\x00" in norm:
        return None
    parts = [p for p in norm.split("/") if p]
    if not parts:
        return None
    safe: list[str] = []
    for idx, seg in enumerate(parts):
        if seg in (".", "..") or seg.startswith("."):
            return None
        if idx < len(parts) - 1 and seg in IGNORED_DIRS:
            return None
        cleaned = re.sub(r'[<>:"|?*\x00-\x1f]', "_", seg).strip()
        if not cleaned or cleaned in (".", ".."):
            return None
        safe.append(cleaned)
    if is_sensitive_filename(safe[-1]):
        return None
    return "/".join(safe)


def import_workspace_files_payload(
    workspace_dir: Path,
    files: list[dict[str, Any]],
    dest_subpath: str = "",
    extract_zips: bool = False,
) -> dict[str, Any]:
    if not isinstance(files, list) or not files:
        raise ValueError("No files provided for workspace import.")

    dest_base = resolve_sandboxed_path(workspace_dir, dest_subpath.strip()) if dest_subpath.strip() else workspace_dir.resolve()
    dest_base.mkdir(parents=True, exist_ok=True)

    imported_files: list[str] = []
    skipped = 0
    total_bytes = 0

    for item in files:
        if len(imported_files) >= MAX_IMPORT_FILES:
            skipped += 1
            continue
        safe_rel = _sanitize_import_rel_path(str(item.get("relativePath") or ""))
        if not safe_rel:
            skipped += 1
            continue

        b64 = item.get("base64Data")
        txt = item.get("textContent")
        if isinstance(b64, str) and b64:
            raw = base64.b64decode(b64)
        elif isinstance(txt, str):
            raw = txt.encode("utf-8")
        else:
            skipped += 1
            continue

        if len(raw) > MAX_IMPORT_SINGLE_BYTES or total_bytes + len(raw) > MAX_IMPORT_TOTAL_BYTES:
            skipped += 1
            continue

        if extract_zips and safe_rel.lower().endswith(".zip"):
            folder_slug = re.sub(r"[^a-zA-Z0-9._-]", "_", Path(safe_rel).stem) or "archive"
            zip_dest = resolve_sandboxed_path(dest_base, folder_slug)
            with zipfile.ZipFile(io.BytesIO(raw)) as zf:
                for info in zf.infolist():
                    if info.is_dir():
                        continue
                    if len(imported_files) >= MAX_IMPORT_FILES:
                        skipped += 1
                        continue
                    entry_rel = _sanitize_import_rel_path(info.filename)
                    if not entry_rel:
                        skipped += 1
                        continue
                    if info.file_size > MAX_IMPORT_SINGLE_BYTES or total_bytes + info.file_size > MAX_IMPORT_TOTAL_BYTES:
                        skipped += 1
                        continue
                    data = zf.read(info.filename)
                    target = resolve_sandboxed_path(zip_dest, entry_rel)
                    target.parent.mkdir(parents=True, exist_ok=True)
                    target.write_bytes(data)
                    total_bytes += len(data)
                    imported_files.append(target.relative_to(workspace_dir).as_posix())
            continue

        target = resolve_sandboxed_path(dest_base, safe_rel)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(raw)
        total_bytes += len(raw)
        imported_files.append(target.relative_to(workspace_dir).as_posix())

    if not imported_files:
        raise ValueError("No eligible files could be imported (hidden/credential files and oversized files are skipped).")

    return {"importedFiles": imported_files, "skippedCount": skipped, "totalBytes": total_bytes}


def create_workspace_folder(workspace_dir: Path, rel_path: str) -> dict[str, str]:
    clean = str(rel_path or "").strip()
    if not clean:
        raise ValueError("Folder path is required.")
    target = resolve_sandboxed_path(workspace_dir, clean)
    if target == workspace_dir.resolve():
        raise ValueError("Specify a subfolder name inside the workspace.")
    target.mkdir(parents=True, exist_ok=True)
    return {"path": target.relative_to(workspace_dir).as_posix()}


# ---------------------------------------------------------------------------
# Open-Source Library Search, Download & Safe Extraction (Zero Shell Execution)
# ---------------------------------------------------------------------------


def validate_library_name(ecosystem: str, raw_name: str) -> str:
    name = str(raw_name or "").strip()
    if not name or len(name) > 100 or ".." in name or "\\" in name:
        raise ValueError("Invalid library name.")
    if ecosystem == "pypi":
        if not re.match(r"^[a-zA-Z0-9]([a-zA-Z0-9._-]*[a-zA-Z0-9])?$", name):
            raise ValueError(f'Invalid PyPI package name: "{name}".')
        return name.lower()
    if not re.match(r"^(@[a-z0-9-~][a-z0-9-._~]*/)?[a-z0-9-~][a-z0-9-._~]*$", name, re.I):
        raise ValueError(f'Invalid {ecosystem} package name: "{name}".')
    return name.lower()


def validate_library_version(raw_version: str | None) -> str:
    version = str(raw_version or "").strip()
    if not version or version.lower() == "latest":
        return ""
    if not re.match(r"^[a-zA-Z0-9.+_-]{1,40}$", version) or ".." in version:
        raise ValueError(f'Invalid version specifier: "{version}".')
    return version


def _assert_allowed_registry_url(raw_url: str) -> str:
    validated = validate_public_url(raw_url)
    host = (urllib.parse.urlparse(validated).hostname or "").lower()
    if host not in ALLOWED_REGISTRY_HOSTS:
        raise ValueError(f'Download blocked: host "{host}" is not an approved open-source registry.')
    return validated


def _fetch_registry_json(raw_url: str) -> dict[str, Any]:
    safe_url = _assert_allowed_registry_url(raw_url)
    req = urllib.request.Request(
        safe_url,
        headers={"Accept": "application/json", "User-Agent": "Botverse-LibraryManager/1.0"},
    )
    with urllib.request.urlopen(req, timeout=18) as resp:
        return json.loads(resp.read().decode("utf-8"))


def _fetch_registry_bytes(raw_url: str, max_bytes: int = MAX_LIB_ARCHIVE_BYTES) -> bytes:
    safe_url = _assert_allowed_registry_url(raw_url)
    req = urllib.request.Request(safe_url, headers={"User-Agent": "Botverse-LibraryManager/1.0"})
    with urllib.request.urlopen(req, timeout=30) as resp:
        data = resp.read(max_bytes + 1)
        if len(data) > max_bytes:
            raise ValueError(f"Archive exceeds the {max_bytes // (1024 * 1024)} MB safety limit.")
        return data


def _strip_leading_segment(raw_path: str) -> str:
    parts = [p for p in raw_path.replace("\\", "/").lstrip("/").split("/") if p]
    if len(parts) <= 1:
        return parts[0] if parts else ""
    return "/".join(parts[1:])


def _package_folder_slug(name: str) -> str:
    return re.sub(r"[^a-zA-Z0-9._-]", "_", name.lstrip("@").replace("/", "__"))


def _manifest_path(workspace_dir: Path) -> Path:
    return resolve_sandboxed_path(workspace_dir, "libs/libraries.json")


def list_workspace_libraries(workspace_dir: Path) -> list[dict[str, Any]]:
    mf = _manifest_path(workspace_dir)
    if not mf.exists():
        return []
    try:
        data = json.loads(mf.read_text(encoding="utf-8"))
        return data if isinstance(data, list) else []
    except Exception:
        return []


def _save_workspace_libraries(workspace_dir: Path, libs: list[dict[str, Any]]) -> None:
    mf = _manifest_path(workspace_dir)
    mf.parent.mkdir(parents=True, exist_ok=True)
    mf.write_text(json.dumps(libs, indent=2), encoding="utf-8")


def search_open_source_libraries(query: str, ecosystem: str = "all") -> list[dict[str, Any]]:
    q = str(query or "").strip().lower()
    eco = str(ecosystem or "all").strip().lower()
    cat_by_id = {c["id"]: c for c in OPEN_SOURCE_LIBRARY_CATEGORIES}
    curated: list[dict[str, Any]] = []
    for item in CURATED_OPEN_SOURCE_LIBRARIES:
        if eco != "all" and item["ecosystem"] != eco:
            continue
        if not q:
            curated.append(item)
            continue
        cat_meta = cat_by_id.get(item.get("category", ""), {})
        skills_text = " ".join(item.get("skills") or []).lower()
        if (
            q in item["name"].lower()
            or q in item["description"].lower()
            or q in str(item.get("category", "")).lower()
            or q in str(cat_meta.get("label", "")).lower()
            or q in str(cat_meta.get("description", "")).lower()
            or q in skills_text
        ):
            curated.append(item)
    if not q:
        return curated

    results: list[dict[str, Any]] = []
    seen: set[str] = set()

    def push_unique(item: dict[str, Any]) -> None:
        key = f'{item["ecosystem"]}:{item["name"].lower()}'
        if key in seen:
            return
        seen.add(key)
        results.append(item)

    if eco in ("all", "npm"):
        try:
            data = _fetch_registry_json(f"https://registry.npmjs.org/-/v1/search?text={urllib.parse.quote(q)}&size=8")
            for obj in data.get("objects") or []:
                pkg = obj.get("package") or {}
                if not pkg.get("name"):
                    continue
                push_unique(
                    {
                        "ecosystem": "npm",
                        "name": str(pkg["name"]),
                        "version": str(pkg.get("version") or ""),
                        "description": str(pkg.get("description") or "Open-source npm package"),
                        "homepage": str((pkg.get("links") or {}).get("homepage") or ""),
                    }
                )
        except Exception:
            pass

    if eco in ("all", "cdn"):
        try:
            data = _fetch_registry_json(
                f"https://api.cdnjs.com/libraries?search={urllib.parse.quote(q)}&fields=description,version,homepage&limit=6"
            )
            for rec in data.get("results") or []:
                if not rec.get("name"):
                    continue
                push_unique(
                    {
                        "ecosystem": "cdn",
                        "name": str(rec["name"]),
                        "version": str(rec.get("version") or ""),
                        "description": str(rec.get("description") or "Browser-ready open-source CDN library"),
                        "homepage": str(rec.get("homepage") or ""),
                    }
                )
        except Exception:
            pass

    if eco in ("all", "pypi") and re.match(r"^[a-zA-Z0-9]([a-zA-Z0-9._-]*[a-zA-Z0-9])?$", q):
        try:
            data = _fetch_registry_json(f"https://pypi.org/pypi/{urllib.parse.quote(q)}/json")
            info = data.get("info") or {}
            if info.get("name"):
                push_unique(
                    {
                        "ecosystem": "pypi",
                        "name": str(info["name"]),
                        "version": str(info.get("version") or ""),
                        "description": str(info.get("summary") or "Open-source Python package on PyPI"),
                        "license": str(info.get("license") or "")[:48],
                        "homepage": str(info.get("home_page") or ""),
                    }
                )
        except Exception:
            pass

    for item in curated:
        push_unique(item)
    return results[:16]


def _extract_tar_gz_safe(gz_bytes: bytes) -> list[tuple[str, bytes]]:
    out: list[tuple[str, bytes]] = []
    total = 0
    with tarfile.open(fileobj=io.BytesIO(gz_bytes), mode="r:gz") as tf:
        for member in tf.getmembers():
            if not member.isfile():
                continue
            if len(out) >= MAX_LIB_EXTRACTED_FILES:
                break
            fobj = tf.extractfile(member)
            if fobj is None:
                continue
            data = fobj.read(MAX_LIB_EXTRACTED_BYTES - total + 1)
            total += len(data)
            if total > MAX_LIB_EXTRACTED_BYTES:
                raise ValueError("Extracted library exceeds maximum uncompressed size limit.")
            out.append((_strip_leading_segment(member.name), data))
    return [(p, d) for p, d in out if p]


def _extract_zip_safe(zip_bytes: bytes) -> list[tuple[str, bytes]]:
    out: list[tuple[str, bytes]] = []
    total = 0
    with zipfile.ZipFile(io.BytesIO(zip_bytes)) as zf:
        for info in zf.infolist():
            if info.is_dir():
                continue
            if len(out) >= MAX_LIB_EXTRACTED_FILES:
                break
            data = zf.read(info.filename)
            total += len(data)
            if total > MAX_LIB_EXTRACTED_BYTES:
                raise ValueError("Extracted library exceeds maximum uncompressed size limit.")
            out.append((info.filename, data))
    return out


def download_open_source_library(
    workspace_dir: Path,
    ecosystem: str,
    name: str,
    version: str = "",
) -> dict[str, Any]:
    eco = str(ecosystem or "").strip().lower()
    if eco not in ("npm", "pypi", "cdn"):
        raise ValueError('Ecosystem must be "npm", "pypi", or "cdn".')
    pkg_name = validate_library_name(eco, name)
    req_ver = validate_library_version(version)

    install_rel = f"libs/{eco}/{_package_folder_slug(pkg_name)}"
    dest_dir = resolve_sandboxed_path(workspace_dir, install_rel)

    resolved_version = req_ver or "latest"
    description = ""
    license_str = "Open Source"
    homepage = ""
    files_to_write: list[tuple[str, bytes]] = []

    if eco == "npm":
        encoded = urllib.parse.quote(pkg_name, safe="@")
        if pkg_name.startswith("@") and "/" in pkg_name:
            scope, rest = pkg_name.split("/", 1)
            encoded = f"{urllib.parse.quote(scope, safe='@')}%2F{urllib.parse.quote(rest)}"
        meta_url = (
            f"https://registry.npmjs.org/{encoded}/{urllib.parse.quote(req_ver)}"
            if req_ver
            else f"https://registry.npmjs.org/{encoded}/latest"
        )
        meta = _fetch_registry_json(meta_url)
        resolved_version = str(meta.get("version") or resolved_version)
        description = str(meta.get("description") or "")
        lic = meta.get("license")
        license_str = lic if isinstance(lic, str) and lic else "MIT"
        homepage = str(meta.get("homepage") or f"https://www.npmjs.com/package/{pkg_name}")
        tarball_url = str((meta.get("dist") or {}).get("tarball") or "")
        if not tarball_url:
            raise ValueError(f'No tarball URL found for npm package "{pkg_name}".')
        files_to_write = _extract_tar_gz_safe(_fetch_registry_bytes(tarball_url))

    elif eco == "pypi":
        meta_url = (
            f"https://pypi.org/pypi/{urllib.parse.quote(pkg_name)}/{urllib.parse.quote(req_ver)}/json"
            if req_ver
            else f"https://pypi.org/pypi/{urllib.parse.quote(pkg_name)}/json"
        )
        meta = _fetch_registry_json(meta_url)
        info = meta.get("info") or {}
        resolved_version = str(info.get("version") or resolved_version)
        description = str(info.get("summary") or "")
        lic = str(info.get("license") or "").strip()
        license_str = lic[:48] if lic else "Open Source"
        homepage = str(info.get("home_page") or f"https://pypi.org/project/{pkg_name}/")
        urls = meta.get("urls") or []
        wheel = next((u for u in urls if u.get("packagetype") == "bdist_wheel" and "none-any.whl" in str(u.get("filename") or "")), None) or next(
            (u for u in urls if u.get("packagetype") == "bdist_wheel"), None
        )
        sdist = next((u for u in urls if u.get("packagetype") == "sdist" and str(u.get("filename") or "").endswith(".tar.gz")), None)
        chosen = wheel or sdist
        if not chosen or not chosen.get("url"):
            raise ValueError(f'No downloadable wheel or source archive found on PyPI for "{pkg_name}".')
        archive_bytes = _fetch_registry_bytes(str(chosen["url"]))
        fname = str(chosen.get("filename") or "")
        files_to_write = _extract_zip_safe(archive_bytes) if fname.endswith((".whl", ".zip")) else _extract_tar_gz_safe(archive_bytes)

    else:
        downloaded_cdnjs = False
        try:
            meta = _fetch_registry_json(f"https://api.cdnjs.com/libraries/{urllib.parse.quote(pkg_name)}")
            latest = str(meta.get("latest") or "")
            if latest.startswith("https://"):
                resolved_version = req_ver or str(meta.get("version") or "latest")
                description = str(meta.get("description") or "")
                lic = meta.get("license")
                license_str = lic if isinstance(lic, str) and lic else "Open Source"
                homepage = str(meta.get("homepage") or f"https://cdnjs.com/libraries/{pkg_name}")
                asset_url = (
                    f"https://cdnjs.cloudflare.com/ajax/libs/{urllib.parse.quote(pkg_name)}/{urllib.parse.quote(req_ver)}/{meta['filename']}"
                    if req_ver and meta.get("filename")
                    else latest
                )
                asset_bytes = _fetch_registry_bytes(asset_url)
                asset_name = Path(urllib.parse.urlparse(asset_url).path).name or f"{pkg_name}.min.js"
                files_to_write = [(asset_name, asset_bytes)]
                downloaded_cdnjs = True
        except Exception:
            downloaded_cdnjs = False

        if not downloaded_cdnjs:
            ver_suffix = f"@{urllib.parse.quote(req_ver)}" if req_ver else ""
            bundle_url = f"https://cdn.jsdelivr.net/npm/{pkg_name}{ver_suffix}"
            asset_bytes = _fetch_registry_bytes(bundle_url)
            files_to_write = [(f"{_package_folder_slug(pkg_name)}.bundle.js", asset_bytes)]
            description = description or f"Browser-ready CDN bundle from jsDelivr for {pkg_name}"
            homepage = homepage or f"https://www.jsdelivr.com/package/npm/{pkg_name}"

    if not files_to_write:
        raise ValueError(f'Archive for "{pkg_name}" contained no extractable files.')

    if dest_dir.exists():
        shutil.rmtree(dest_dir)
    dest_dir.mkdir(parents=True, exist_ok=True)

    written_count = 0
    written_bytes = 0
    entry_files: list[str] = []

    for rel, data in files_to_write:
        if written_count >= MAX_LIB_EXTRACTED_FILES:
            break
        norm = rel.replace("\\", "/").lstrip("/")
        if not norm or ".." in norm or "\x00" in norm:
            continue
        if written_bytes + len(data) > MAX_LIB_EXTRACTED_BYTES:
            break
        target = resolve_sandboxed_path(dest_dir, norm)
        target.parent.mkdir(parents=True, exist_ok=True)
        target.write_bytes(data)
        written_count += 1
        written_bytes += len(data)
        ws_rel = target.relative_to(workspace_dir).as_posix()
        if len(entry_files) < 6 and (
            re.search(r"\.(m?js|cjs|ts|d\.ts|py|css|md)$", norm, re.I) or norm == "package.json"
        ):
            entry_files.append(ws_rel)

    record = {
        "id": f"{eco}:{pkg_name}",
        "ecosystem": eco,
        "name": pkg_name,
        "version": resolved_version,
        "description": description,
        "license": license_str,
        "homepage": homepage,
        "installPath": install_rel,
        "fileCount": written_count,
        "totalBytes": written_bytes,
        "entryFiles": entry_files,
        "installedAt": datetime.now(timezone.utc).isoformat(),
    }
    existing = [l for l in list_workspace_libraries(workspace_dir) if l.get("id") != record["id"]]
    _save_workspace_libraries(workspace_dir, [record, *existing])
    return record


def remove_workspace_library(workspace_dir: Path, ecosystem: str, raw_name: str) -> list[dict[str, Any]]:
    eco = str(ecosystem or "").strip().lower()
    if eco not in ("npm", "pypi", "cdn"):
        raise ValueError('Ecosystem must be "npm", "pypi", or "cdn".')
    pkg_name = validate_library_name(eco, raw_name)
    install_rel = f"libs/{eco}/{_package_folder_slug(pkg_name)}"
    dest_dir = resolve_sandboxed_path(workspace_dir, install_rel)
    if dest_dir.exists():
        shutil.rmtree(dest_dir)
    remaining = [l for l in list_workspace_libraries(workspace_dir) if l.get("id") != f"{eco}:{pkg_name}"]
    _save_workspace_libraries(workspace_dir, remaining)
    return remaining
