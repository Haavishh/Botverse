"""Sandboxed workspace tools, AST-checked Python evaluator, drop-in skills/plugins, and OS-native alerts."""

from __future__ import annotations

import ast
import base64
import importlib.util
import io
import ipaddress
import math
import operator
import platform
import re
import shlex
import shutil
import statistics
import subprocess
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlencode, urlparse
from urllib.request import Request, urlopen

try:
    import httpx
except ImportError:
    httpx = None  # type: ignore[assignment]

from paths import get_plugins_dir, get_skills_dir, resolve_sandboxed_path, sanitize_folder_name


# --- Zero-RAM OS-Native Desktop Notifications ---
def send_desktop_notification(title: str, body: str) -> bool:
    """Dispatch a desktop alert using built-in OS tools (0 MB Python RAM, no dbus wheels)."""
    clean_title = title.strip()[:80] or "Botverse"
    clean_body = body.strip()[:240]
    system = platform.system()
    try:
        if system == "Linux" and shutil.which("notify-send"):
            subprocess.run(
                ["notify-send", "-a", "Botverse", clean_title, clean_body],
                check=False,
                timeout=3,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            return True
        if system == "Darwin" and shutil.which("osascript"):
            escaped_title = clean_title.replace("\\", "\\\\").replace('"', '\\"')
            escaped_body = clean_body.replace("\\", "\\\\").replace('"', '\\"')
            script = f'display notification "{escaped_body}" with title "{escaped_title}"'
            subprocess.run(
                ["osascript", "-e", script],
                check=False,
                timeout=3,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
            )
            return True
        if system == "Windows" and shutil.which("powershell"):
            safe_title = clean_title.replace("'", "''")
            safe_body = clean_body.replace("'", "''")
            ps = (
                "Add-Type -AssemblyName System.Windows.Forms;"
                "$n = New-Object System.Windows.Forms.NotifyIcon;"
                "$n.Icon = [System.Drawing.SystemIcons]::Information;"
                "$n.Visible = $true;"
                f"$n.ShowBalloonTip(4000, '{safe_title}', '{safe_body}', [System.Windows.Forms.ToolTipIcon]::Info);"
            )
            subprocess.run(
                ["powershell", "-NoProfile", "-WindowStyle", "Hidden", "-Command", ps],
                check=False,
                timeout=4,
                stdout=subprocess.DEVNULL,
                stderr=subprocess.DEVNULL,
                creationflags=getattr(subprocess, "CREATE_NO_WINDOW", 0),
            )
            return True
    except Exception:
        return False
    return False


# --- Workspace File Operations (Sandboxed) ---
def list_workspace_files(workspace_dir: Path, subpath: str = "") -> list[dict[str, Any]]:
    target = resolve_sandboxed_path(workspace_dir, subpath)
    if not target.exists() or not target.is_dir():
        return []
    entries: list[dict[str, Any]] = []
    for child in target.iterdir():
        if child.name.startswith("."):
            continue
        stat = child.stat()
        rel = child.relative_to(workspace_dir.resolve()).as_posix()
        entries.append(
            {
                "name": child.name,
                "relativePath": rel,
                "isDirectory": child.is_dir(),
                "size": stat.st_size,
                "updatedAt": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
            }
        )
    entries.sort(key=lambda e: (not e["isDirectory"], e["name"].lower()))
    return entries


def read_workspace_file(workspace_dir: Path, rel_path: str, max_bytes: int = 65536) -> str:
    target = resolve_sandboxed_path(workspace_dir, rel_path)
    if not target.exists():
        raise FileNotFoundError(f"File not found: {rel_path}")
    if target.is_dir():
        raise IsADirectoryError(f"Path is a directory, not a file: {rel_path}")
    raw = target.read_bytes()
    if len(raw) > max_bytes:
        return raw[:max_bytes].decode("utf-8", errors="replace") + f"\n...[truncated at {max_bytes} bytes]"
    return raw.decode("utf-8", errors="replace")


def write_workspace_file(workspace_dir: Path, rel_path: str, content: str) -> dict[str, Any]:
    target = resolve_sandboxed_path(workspace_dir, rel_path)
    if target == workspace_dir.resolve():
        raise ValueError("Must specify a filename inside the project workspace.")
    target.parent.mkdir(parents=True, exist_ok=True)
    data = content.encode("utf-8")
    target.write_bytes(data)
    return {
        "path": target.relative_to(workspace_dir.resolve()).as_posix(),
        "bytes": len(data),
    }


# --- Allowlisted Read-Only Workspace Inspection Commands (Zero shell=True) ---
def run_allowlisted_terminal(workspace_dir: Path, command_str: str) -> str:
    """Execute strictly allowlisted workspace inspection commands safely in Python (no shell)."""
    trimmed = command_str.strip()
    if not trimmed:
        return "Empty command."
    try:
        parts = shlex.split(trimmed)
    except ValueError as exc:
        return f"Invalid command syntax: {exc}"
    if not parts:
        return "Empty command."

    cmd = parts[0].lower()
    args = parts[1:]

    if cmd == "pwd":
        return str(workspace_dir.resolve())

    if cmd == "ls":
        sub = args[0] if args else ""
        items = list_workspace_files(workspace_dir, sub)
        if not items:
            return "(empty directory)"
        return "\n".join(
            f"{'[dir] ' if i['isDirectory'] else '      '}{i['relativePath']} ({i['size']} B)" for i in items
        )

    if cmd == "cat":
        if not args:
            return "Usage: cat <relative-file-path>"
        return read_workspace_file(workspace_dir, args[0], 16384)

    if cmd in ("head", "tail"):
        if not args:
            return f"Usage: {cmd} <relative-file-path>"
        lines = read_workspace_file(workspace_dir, args[0], 65536).splitlines()
        sliced = lines[:20] if cmd == "head" else lines[-20:]
        return "\n".join(sliced)

    if cmd == "wc":
        if not args:
            return "Usage: wc <relative-file-path>"
        text = read_workspace_file(workspace_dir, args[0], 131072)
        lines = len(text.splitlines()) if text else 0
        words = len(text.split())
        byte_len = len(text.encode("utf-8"))
        return f"{lines} lines, {words} words, {byte_len} bytes ({args[0]})"

    if cmd == "grep":
        if not args:
            return "Usage: grep <search-text> [relative-file-path]"
        needle = args[0].lower()
        targets = (
            [args[1]]
            if len(args) > 1
            else [e["relativePath"] for e in list_workspace_files(workspace_dir) if not e["isDirectory"]]
        )
        matches: list[str] = []
        for rel in targets[:30]:
            try:
                content = read_workspace_file(workspace_dir, rel, 65536)
                for idx, line in enumerate(content.splitlines(), start=1):
                    if needle in line.lower():
                        matches.append(f"{rel}:{idx}: {line.strip()}")
            except Exception:
                continue
        return "\n".join(matches[:50]) if matches else f'No matches found for "{args[0]}".'

    if cmd == "tree":
        out: list[str] = []

        def walk(sub: str, depth: int) -> None:
            if depth > 3 or len(out) >= 80:
                return
            for item in list_workspace_files(workspace_dir, sub):
                prefix = "  " * depth + ("+ " if item["isDirectory"] else "- ")
                out.append(f"{prefix}{item['name']}")
                if item["isDirectory"]:
                    walk(item["relativePath"], depth + 1)

        walk("", 0)
        return "\n".join(out) if out else "(empty workspace)"

    return (
        f'Command "{cmd}" is not permitted in the workspace sandbox. '
        "Allowed commands: pwd, ls, tree, cat, head, tail, wc, grep."
    )


# --- AST-Checked Python Math & Logic Evaluator ---
_SAFE_BINOPS: dict[type[ast.operator], Any] = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
    ast.Pow: lambda a, b: a ** b if abs(b) <= 1000 else (_ for _ in ()).throw(ValueError("Exponent too large.")),
}

_SAFE_UNARYOPS: dict[type[ast.unaryop], Any] = {
    ast.UAdd: operator.pos,
    ast.USub: operator.neg,
    ast.Not: operator.not_,
}

_SAFE_CMPOPS: dict[type[ast.cmpop], Any] = {
    ast.Eq: operator.eq,
    ast.NotEq: operator.ne,
    ast.Lt: operator.lt,
    ast.LtE: operator.le,
    ast.Gt: operator.gt,
    ast.GtE: operator.ge,
}

_SAFE_NAMES: dict[str, Any] = {
    "pi": math.pi,
    "e": math.e,
    "tau": math.tau,
    "True": True,
    "False": False,
}

_SAFE_FUNCS: dict[str, Any] = {
    "abs": abs,
    "round": round,
    "min": min,
    "max": max,
    "sum": sum,
    "len": len,
    "sorted": sorted,
    "pow": pow,
    "sqrt": math.sqrt,
    "cbrt": getattr(math, "cbrt", lambda x: math.copysign(abs(x) ** (1 / 3), x)),
    "sin": math.sin,
    "cos": math.cos,
    "tan": math.tan,
    "log": math.log,
    "log10": math.log10,
    "log2": math.log2,
    "exp": math.exp,
    "floor": math.floor,
    "ceil": math.ceil,
    "mean": lambda *args: statistics.mean(args[0] if len(args) == 1 and isinstance(args[0], (list, tuple)) else args),
    "median": lambda *args: statistics.median(args[0] if len(args) == 1 and isinstance(args[0], (list, tuple)) else args),
    "stdev": lambda *args: statistics.stdev(args[0] if len(args) == 1 and isinstance(args[0], (list, tuple)) else args),
}


def evaluate_python_ast(expression: str) -> str:
    """Parse and evaluate a pure math/logic Python expression via strict AST whitelisting."""
    src = expression.strip()
    if not src:
        raise ValueError("Expression cannot be empty.")
    if len(src) > 500:
        raise ValueError("Expression exceeds 500-character safety limit.")

    tree = ast.parse(src, mode="eval")

    def _eval(node: ast.AST) -> Any:
        if isinstance(node, ast.Expression):
            return _eval(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float, bool, str)):
            return node.value
        if isinstance(node, ast.Name):
            if node.id in _SAFE_NAMES:
                return _SAFE_NAMES[node.id]
            raise ValueError(f"Blocked or unknown identifier: {node.id}")
        if isinstance(node, (ast.List, ast.Tuple)):
            if len(node.elts) > 100:
                raise ValueError("Collection exceeds 100-item safety limit.")
            return [_eval(el) for el in node.elts]
        if isinstance(node, ast.UnaryOp) and type(node.op) in _SAFE_UNARYOPS:
            return _SAFE_UNARYOPS[type(node.op)](_eval(node.operand))
        if isinstance(node, ast.BinOp) and type(node.op) in _SAFE_BINOPS:
            return _SAFE_BINOPS[type(node.op)](_eval(node.left), _eval(node.right))
        if isinstance(node, ast.BoolOp):
            vals = [_eval(v) for v in node.values]
            return all(vals) if isinstance(node.op, ast.And) else any(vals)
        if isinstance(node, ast.Compare):
            left = _eval(node.left)
            for op_node, comparator in zip(node.ops, node.comparators):
                if type(op_node) not in _SAFE_CMPOPS:
                    raise ValueError(f"Unsupported comparison operator: {type(op_node).__name__}")
                right = _eval(comparator)
                if not _SAFE_CMPOPS[type(op_node)](left, right):
                    return False
                left = right
            return True
        if isinstance(node, ast.Call):
            if not isinstance(node.func, ast.Name) or node.func.id not in _SAFE_FUNCS:
                raise ValueError("Only whitelisted math and statistics functions are permitted.")
            if node.keywords:
                raise ValueError("Keyword arguments are not allowed in sandboxed calls.")
            fn = _SAFE_FUNCS[node.func.id]
            args = [_eval(a) for a in node.args]
            return fn(*args)
        raise ValueError(f"Blocked AST construct: {type(node).__name__}")

    result = _eval(tree)
    return str(result)


# --- Public URL SSRF Validator & Lightweight Web Research ---
def validate_public_url(raw_url: str) -> str:
    parsed = urlparse(raw_url.strip())
    if parsed.scheme not in ("http", "https"):
        raise ValueError("Only http and https URLs are permitted.")
    host = (parsed.hostname or "").lower().strip("[]")
    if not host:
        raise ValueError("URL must include a hostname.")
    if host in ("localhost", "0.0.0.0", "::1") or host.endswith((".local", ".internal")):
        raise ValueError("Loopback and internal hostnames are blocked.")
    try:
        ip = ipaddress.ip_address(host)
        if ip.is_private or ip.is_loopback or ip.is_link_local or ip.is_reserved or ip.is_multicast:
            raise ValueError("Private, loopback, and link-local IP ranges are blocked.")
    except ValueError as exc:
        if "blocked" in str(exc).lower():
            raise
    return parsed.geturl()


def fetch_public_url_text(raw_url: str, max_chars: int = 6000) -> str:
    safe_url = validate_public_url(raw_url)
    if httpx is not None:
        def _ssrf_hook(request: Any) -> None:
            validate_public_url(str(request.url))

        with httpx.Client(
            timeout=10.0,
            follow_redirects=True,
            headers={"User-Agent": "Botverse/1.0"},
            event_hooks={"request": [_ssrf_hook]},
        ) as client:
            resp = client.get(safe_url)
            validate_public_url(str(resp.url))
            status_code = resp.status_code
            html = resp.text
    else:
        req = Request(safe_url, headers={"User-Agent": "Botverse/1.0"})
        with urlopen(req, timeout=10.0) as resp:
            validate_public_url(resp.geturl())
            status_code = resp.status
            html = resp.read().decode("utf-8", errors="replace")
    clean = re.sub(r"<(script|style)[\s\S]*?</\1>", " ", html, flags=re.IGNORECASE)
    clean = re.sub(r"<[^>]+>", " ", clean)
    clean = re.sub(r"\s+", " ", clean).strip()
    return f"HTTP {status_code} ({urlparse(safe_url).hostname}):\n{clean[:max_chars] or '(empty page)'}"


def lightweight_web_search(query: str, max_results: int = 5) -> str:
    """Zero-API-key lightweight HTML web search via DuckDuckGo HTML endpoint."""
    q = query.strip()
    if not q:
        return "Empty search query."
    if httpx is not None:
        with httpx.Client(timeout=10.0, headers={"User-Agent": "Botverse/1.0"}) as client:
            resp = client.get("https://html.duckduckgo.com/html/", params={"q": q})
            html = resp.text
    else:
        url = "https://html.duckduckgo.com/html/?" + urlencode({"q": q})
        req = Request(url, headers={"User-Agent": "Botverse/1.0"})
        with urlopen(req, timeout=10.0) as resp:
            html = resp.read().decode("utf-8", errors="replace")
    links = re.findall(r'<a[^>]+class="result__a"[^>]+href="([^"]+)"[^>]*>([\s\S]*?)</a>', html)
    snippets = re.findall(r'class="result__snippet"[^>]*>([\s\S]*?)</(?:a|div|span)>', html)
    results: list[str] = []
    for idx, (href, title_raw) in enumerate(links[:max_results]):
        title = re.sub(r"<[^>]+>", "", title_raw).strip()
        snippet = re.sub(r"<[^>]+>", "", snippets[idx]).strip() if idx < len(snippets) else ""
        results.append(f"- {title} ({href}): {snippet}")
    return "\n".join(results) if results else f'No search results extracted for "{q}".'


# --- PDF Attachment Text Extraction (via pypdf) ---
def extract_pdf_base64_text(b64_data: str, max_chars: int = 24000) -> str:
    try:
        from pypdf import PdfReader
    except ImportError:
        return "[PDF attached; install pypdf to extract full text locally.]"
    raw = base64.b64decode(b64_data)
    reader = PdfReader(io.BytesIO(raw))
    chunks: list[str] = []
    total = 0
    for page in reader.pages:
        txt = page.extract_text() or ""
        if txt:
            chunks.append(txt)
            total += len(txt)
            if total >= max_chars:
                break
    return "\n".join(chunks)[:max_chars] or "[No extractable text found in PDF.]"


# --- Drop-In Skills (~/.config/Botverse/skills/<skill-slug>/SKILL.md or *.md) ---
_IGNORED_SKILL_SUBDIRS = {"__pycache__", "node_modules", ".git"}
MAX_ZIP_ARCHIVE_BYTES = 16 * 1024 * 1024
MAX_ZIP_ENTRIES = 500
MAX_ZIP_SINGLE_FILE_BYTES = 2 * 1024 * 1024
MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES = 32 * 1024 * 1024


def normalize_skill_slug(raw: str) -> str:
    slug = re.sub(r"\.md$", "", str(raw or "").strip().lower(), flags=re.IGNORECASE)
    slug = re.sub(r"[^a-z0-9]+", "-", slug).strip("-")[:64]
    return slug or "custom-skill"


def parse_skill_frontmatter(content: str) -> dict[str, str]:
    normalized = str(content or "").lstrip("\ufeff").replace("\r\n", "\n")
    name = ""
    description = ""
    body = normalized

    fm_match = re.match(r"^---\n([\s\S]*?)\n---(?:\n|$)", normalized)
    if fm_match:
        fm_lines = fm_match.group(1).split("\n")
        body = normalized[fm_match.end() :]
        i = 0
        while i < len(fm_lines):
            line = fm_lines[i]
            kv = re.match(r"^([a-zA-Z0-9_-]+):\s*(.*)$", line)
            if kv:
                key = kv.group(1).lower()
                val = kv.group(2).strip()
                if val in (">", ">-", "|", "|-"):
                    block_lines: list[str] = []
                    j = i + 1
                    while j < len(fm_lines) and (re.match(r"^\s+", fm_lines[j]) or fm_lines[j].strip() == ""):
                        if fm_lines[j].strip():
                            block_lines.append(fm_lines[j].strip())
                        j += 1
                    val = " ".join(block_lines).strip()
                    i = j - 1
                else:
                    val = val.strip("'\"").strip()
                if key == "name" and not name:
                    name = val
                elif key == "description" and not description:
                    description = val
            i += 1

    if not name:
        heading = re.search(r"^#\s+(.+)$", body, flags=re.MULTILINE)
        if heading:
            name = heading.group(1).strip()

    if not description:
        for raw_line in body.split("\n"):
            trimmed = raw_line.strip()
            if not trimmed or trimmed.startswith("#") or trimmed.startswith("```") or trimmed.startswith("---"):
                continue
            description = re.sub(r"^[-*]\s+", "", trimmed)[:220]
            break

    return {"name": name[:80], "description": description[:260]}


def _find_skill_md(folder: Path) -> Path | None:
    exact = folder / "SKILL.md"
    if exact.is_file():
        return exact
    for child in folder.iterdir():
        if child.is_file() and child.name.lower() == "skill.md":
            return child
    return None


def _collect_skill_relative_files(folder: Path, max_files: int = 200) -> list[str]:
    out: list[str] = []
    root = folder.resolve()

    def _walk(cur: Path) -> None:
        if len(out) >= max_files:
            return
        for child in sorted(cur.iterdir(), key=lambda p: p.name.lower()):
            if len(out) >= max_files:
                break
            if child.name.startswith(".") or child.name in _IGNORED_SKILL_SUBDIRS:
                continue
            if child.is_symlink():
                continue
            if child.is_dir():
                _walk(child)
            elif child.is_file():
                rel = child.resolve().relative_to(root).as_posix()
                if rel.lower() != "skill.md":
                    out.append(rel)

    _walk(folder)
    return out


def list_skill_folder_entries(
    skill_slug: str, subpath: str = "", skills_root: Path | None = None
) -> list[dict[str, Any]]:
    skills_dir = skills_root or get_skills_dir()
    clean_slug = str(skill_slug or "").strip()
    if not clean_slug:
        raise ValueError("Skill slug is required.")
    skill_dir = resolve_sandboxed_path(skills_dir, clean_slug)
    if not skill_dir.is_dir():
        raise ValueError(f'Skill folder "{clean_slug}" not found.')
    return list_workspace_files(skill_dir, subpath)


def read_skill_folder_file(
    skill_slug: str, rel_path: str, max_bytes: int = 65536, skills_root: Path | None = None
) -> str:
    skills_dir = skills_root or get_skills_dir()
    clean_slug = str(skill_slug or "").strip()
    if not clean_slug:
        raise ValueError("Skill slug is required.")
    skill_dir = resolve_sandboxed_path(skills_dir, clean_slug)
    if not skill_dir.is_dir():
        raise ValueError(f'Skill folder "{clean_slug}" not found.')
    return read_workspace_file(skill_dir, rel_path, max_bytes=max_bytes)


def list_skill_files(skills_root: Path | None = None) -> list[dict[str, Any]]:
    skills_dir = skills_root or get_skills_dir()
    skills_dir.mkdir(parents=True, exist_ok=True)
    items: list[dict[str, Any]] = []

    for child in skills_dir.iterdir():
        if child.name.startswith(".") or child.name == "__MACOSX":
            continue
        try:
            safe_child = resolve_sandboxed_path(skills_dir, child.name)
        except ValueError:
            continue
        if safe_child.is_dir():
            skill_md = _find_skill_md(safe_child)
            if not skill_md:
                continue
            try:
                safe_md = resolve_sandboxed_path(safe_child, skill_md.name)
            except ValueError:
                continue
            stat = safe_md.stat()
            content = safe_md.read_text(encoding="utf-8", errors="replace")
            meta = parse_skill_frontmatter(content)
            subfolders = sorted(
                sub.name
                for sub in safe_child.iterdir()
                if sub.is_dir() and not sub.name.startswith(".") and sub.name not in _IGNORED_SKILL_SUBDIRS
            )
            files = _collect_skill_relative_files(safe_child)
            items.append(
                {
                    "filename": child.name,
                    "slug": child.name,
                    "title": meta["name"] or child.name,
                    "description": meta["description"],
                    "source_type": "folder",
                    "subfolders": subfolders,
                    "files": files,
                    "content": content,
                    "updated_at": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
                }
            )
        elif safe_child.is_file() and safe_child.suffix.lower() == ".md":
            stat = safe_child.stat()
            content = safe_child.read_text(encoding="utf-8", errors="replace")
            meta = parse_skill_frontmatter(content)
            items.append(
                {
                    "filename": child.name,
                    "slug": normalize_skill_slug(child.stem),
                    "title": meta["name"] or child.stem,
                    "description": meta["description"],
                    "source_type": "file",
                    "subfolders": [],
                    "files": [],
                    "content": content,
                    "updated_at": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
                }
            )

    items.sort(key=lambda s: str(s["title"]).lower())
    return items


def save_skill_file(raw_filename: str, content: str, skills_root: Path | None = None) -> dict[str, Any]:
    skills_dir = skills_root or get_skills_dir()
    skills_dir.mkdir(parents=True, exist_ok=True)
    meta = parse_skill_frontmatter(content)
    slug = normalize_skill_slug(raw_filename or meta["name"] or "custom-skill")
    folder = resolve_sandboxed_path(skills_dir, slug)
    folder.mkdir(parents=True, exist_ok=True)
    target = resolve_sandboxed_path(folder, "SKILL.md")
    target.write_text(content, encoding="utf-8")
    stat = target.stat()
    return {
        "filename": slug,
        "slug": slug,
        "title": meta["name"] or slug,
        "description": meta["description"],
        "source_type": "folder",
        "subfolders": [],
        "content": content,
        "updated_at": datetime.fromtimestamp(stat.st_mtime, tz=timezone.utc).isoformat(),
    }


def _normalize_zip_member_path(raw_name: str) -> str:
    if "\x00" in raw_name:
        raise ValueError("Invalid archive entry containing null bytes.")
    cleaned = raw_name.replace("\\", "/")
    if cleaned.startswith("/") or re.match(r"^[a-zA-Z]:", cleaned):
        raise ValueError(f"Absolute path blocked in archive: {raw_name}")
    parts = [p for p in cleaned.split("/") if p]
    if any(p in (".", "..") for p in parts):
        raise ValueError(f"Path traversal blocked in archive: {raw_name}")
    return "/".join(parts)


def _import_normalized_skill_entries(
    raw_file_entries: list[tuple[str, bytes]],
    fallback_stem: str,
    skills_dir: Path,
) -> list[dict[str, Any]]:
    ignored_segs = {"__MACOSX", ".git", ".github", ".svn", ".hg", "node_modules", "__pycache__"}
    file_entries: list[tuple[str, bytes]] = []
    for norm, data in raw_file_entries:
        parts = norm.split("/")
        if any(seg in ignored_segs for seg in parts):
            continue
        leaf = parts[-1]
        if leaf in (".DS_Store", "Thumbs.db") or leaf.startswith("._"):
            continue
        file_entries.append((norm, data))

    if not file_entries:
        raise ValueError("The selected skill package or folder contains no skill files.")

    skill_md_entries = sorted(
        [(norm, data) for norm, data in file_entries if norm.split("/")[-1].lower() == "skill.md"],
        key=lambda item: (len(item[0].split("/")), item[0]),
    )
    if not skill_md_entries:
        raise ValueError("Skill .zip archive or folder must include at least one SKILL.md file.")

    skill_groups: list[tuple[str, bytes]] = []
    for norm, data in skill_md_entries:
        prefix = norm.rsplit("/", 1)[0] if "/" in norm else ""
        nested = any(
            existing_prefix == "" or prefix == existing_prefix or prefix.startswith(f"{existing_prefix}/")
            for existing_prefix, _ in skill_groups
        )
        if not nested:
            skill_groups.append((prefix, data))

    used_slugs: set[str] = set()
    imported_slugs: list[str] = []

    for prefix, md_bytes in skill_groups:
        group_entries = [
            (norm, data)
            for norm, data in file_entries
            if prefix == "" or norm.startswith(f"{prefix}/")
        ]
        skill_text = md_bytes.decode("utf-8", errors="replace").lstrip("\ufeff")
        meta = parse_skill_frontmatter(skill_text)

        if not prefix:
            slug_source = (
                meta["name"]
                or ("custom-skill" if fallback_stem.lower() == "skill" else fallback_stem)
                or "custom-skill"
            )
        else:
            leaf = prefix.rsplit("/", 1)[-1]
            is_single_branch = "/" not in prefix and bool(re.search(r"-(?:main|master)$", leaf, re.IGNORECASE))
            if is_single_branch:
                stripped = re.sub(r"-(?:main|master)$", "", leaf, flags=re.IGNORECASE)
                if stripped and stripped.lower() not in ("skills", "skill"):
                    slug_source = stripped
                else:
                    slug_source = meta["name"] or stripped or leaf
            elif leaf.lower() in ("skill", "skills"):
                slug_source = meta["name"] or leaf
            else:
                slug_source = leaf

        base_slug = normalize_skill_slug(slug_source)
        final_slug = base_slug
        suffix = 2
        while final_slug in used_slugs:
            final_slug = f"{base_slug[:58]}-{suffix}"
            suffix += 1
        used_slugs.add(final_slug)

        dest_folder = resolve_sandboxed_path(skills_dir, final_slug)
        if dest_folder.exists():
            shutil.rmtree(dest_folder)
        dest_folder.mkdir(parents=True, exist_ok=True)

        for norm, data in group_entries:
            rel = norm if prefix == "" else norm[len(prefix) + 1 :]
            if not rel:
                continue
            if rel.lower() == "skill.md":
                rel = "SKILL.md"
            out_path = resolve_sandboxed_path(dest_folder, rel)
            out_path.parent.mkdir(parents=True, exist_ok=True)
            if rel == "SKILL.md":
                out_path.write_text(skill_text, encoding="utf-8")
            else:
                out_path.write_bytes(data)

        imported_slugs.append(final_slug)

    all_skills = list_skill_files(skills_dir)
    by_name = {s["filename"]: s for s in all_skills}
    imported = [by_name[slug] for slug in imported_slugs if slug in by_name]
    if not imported:
        raise RuntimeError("Failed to load extracted skill package.")
    return imported


def import_skill_folder_from_disk(folder_path: Path | str, skills_root: Path | None = None) -> list[dict[str, Any]]:
    skills_dir = skills_root or get_skills_dir()
    skills_dir.mkdir(parents=True, exist_ok=True)
    src = Path(folder_path).resolve()
    if not src.is_dir():
        raise ValueError(f"Selected path is not a folder: {folder_path}")

    ignored_dirs = {"__MACOSX", ".git", ".github", ".svn", ".hg", "node_modules", "__pycache__"}
    raw_entries: list[tuple[str, bytes]] = []
    total_bytes = 0
    for item in sorted(src.rglob("*"), key=lambda p: p.as_posix()):
        if len(raw_entries) >= MAX_ZIP_ENTRIES:
            raise ValueError(f"Selected folder contains too many files (max {MAX_ZIP_ENTRIES}).")
        if item.is_symlink():
            continue
        rel_parts = item.relative_to(src).parts
        if any(part in ignored_dirs or part.startswith("._") or part in (".DS_Store", "Thumbs.db") for part in rel_parts):
            continue
        if not item.is_file():
            continue
        size = item.stat().st_size
        if size > MAX_ZIP_SINGLE_FILE_BYTES:
            raise ValueError(f'File "{item.name}" exceeds the 2 MB single-file limit.')
        total_bytes += size
        if total_bytes > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES:
            total_mb = MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES // (1024 * 1024)
            raise ValueError(f"Selected skill folder exceeds the {total_mb} MB total limit.")
        prefixed = f"{src.name}/{item.relative_to(src).as_posix()}"
        raw_entries.append((prefixed, item.read_bytes()))

    return _import_normalized_skill_entries(raw_entries, src.name, skills_dir)


def import_skill_files_payload(
    files: list[dict[str, Any]],
    folder_name: str = "custom-skill",
    skills_root: Path | None = None,
) -> list[dict[str, Any]]:
    skills_dir = skills_root or get_skills_dir()
    skills_dir.mkdir(parents=True, exist_ok=True)
    if not files:
        raise ValueError("No files were found in the selected skill folder.")
    if len(files) > MAX_ZIP_ENTRIES:
        raise ValueError(f"Selected skill folder contains too many files (max {MAX_ZIP_ENTRIES}).")

    raw_entries: list[tuple[str, bytes]] = []
    total_bytes = 0
    for item in files:
        norm = _normalize_zip_member_path(str(item.get("relativePath") or ""))
        if not norm:
            continue
        b64 = item.get("base64Data")
        txt = item.get("textContent")
        if isinstance(b64, str) and b64:
            data = base64.b64decode(b64)
        elif isinstance(txt, str):
            data = txt.encode("utf-8")
        else:
            data = b""
        if len(data) > MAX_ZIP_SINGLE_FILE_BYTES:
            raise ValueError(f'File "{norm}" exceeds the 2 MB single-file limit.')
        total_bytes += len(data)
        if total_bytes > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES:
            total_mb = MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES // (1024 * 1024)
            raise ValueError(f"Selected skill folder exceeds the {total_mb} MB total limit.")
        raw_entries.append((norm, data))

    return _import_normalized_skill_entries(raw_entries, folder_name or "custom-skill", skills_dir)


def import_skill_packages(
    filename: str,
    raw_bytes_or_path: bytes | bytearray | Path | str | None = None,
    *,
    base64_data: str | None = None,
    text_content: str | None = None,
    skills_root: Path | None = None,
) -> list[dict[str, Any]]:
    skills_dir = skills_root or get_skills_dir()
    skills_dir.mkdir(parents=True, exist_ok=True)
    original_name = Path(str(filename or "").strip()).name
    lower_name = original_name.lower()

    def _read_path_limited(file_path: Path, limit_bytes: int, label: str) -> bytes:
        if not file_path.is_file():
            raise FileNotFoundError(f"Skill file not found: {file_path}")
        if file_path.stat().st_size > limit_bytes:
            raise ValueError(label)
        return file_path.read_bytes()

    if lower_name.endswith(".md"):
        text = text_content if isinstance(text_content, str) else ""
        if not text and raw_bytes_or_path is not None:
            if isinstance(raw_bytes_or_path, (bytes, bytearray)):
                raw_bytes = bytes(raw_bytes_or_path)
                if len(raw_bytes) > MAX_ZIP_SINGLE_FILE_BYTES:
                    raise ValueError("Markdown skill file exceeds the 2 MB limit.")
                text = raw_bytes.decode("utf-8", errors="replace")
            elif isinstance(raw_bytes_or_path, Path):
                raw_bytes = _read_path_limited(
                    raw_bytes_or_path, MAX_ZIP_SINGLE_FILE_BYTES, "Markdown skill file exceeds the 2 MB limit."
                )
                text = raw_bytes.decode("utf-8", errors="replace")
            elif isinstance(raw_bytes_or_path, str):
                candidate = Path(raw_bytes_or_path)
                if "\n" not in raw_bytes_or_path and len(raw_bytes_or_path) < 512 and candidate.is_file():
                    raw_bytes = _read_path_limited(
                        candidate, MAX_ZIP_SINGLE_FILE_BYTES, "Markdown skill file exceeds the 2 MB limit."
                    )
                    text = raw_bytes.decode("utf-8", errors="replace")
                else:
                    text = raw_bytes_or_path
        if not text and isinstance(base64_data, str) and base64_data:
            raw_bytes = base64.b64decode(base64_data)
            if len(raw_bytes) > MAX_ZIP_SINGLE_FILE_BYTES:
                raise ValueError("Markdown skill file exceeds the 2 MB limit.")
            text = raw_bytes.decode("utf-8", errors="replace")
        text = text.lstrip("\ufeff")
        if not text.strip():
            raise ValueError("Uploaded SKILL.md file is empty.")
        if len(text.encode("utf-8")) > MAX_ZIP_SINGLE_FILE_BYTES:
            raise ValueError("Markdown skill file exceeds the 2 MB limit.")
        meta = parse_skill_frontmatter(text)
        stem = re.sub(r"\.md$", "", original_name, flags=re.IGNORECASE)
        slug_source = meta["name"] or ("custom-skill" if stem.lower() == "skill" else stem)
        slug = normalize_skill_slug(slug_source)
        folder = resolve_sandboxed_path(skills_dir, slug)
        folder.mkdir(parents=True, exist_ok=True)
        target = resolve_sandboxed_path(folder, "SKILL.md")
        target.write_text(text, encoding="utf-8")
        found = next((s for s in list_skill_files(skills_dir) if s["filename"] == slug), None)
        if not found:
            raise RuntimeError("Failed to load imported skill.")
        return [found]

    if lower_name.endswith(".zip"):
        raw_zip: bytes | None = None
        max_mb = MAX_ZIP_ARCHIVE_BYTES // (1024 * 1024)
        if isinstance(raw_bytes_or_path, (bytes, bytearray)):
            raw_zip = bytes(raw_bytes_or_path)
        elif isinstance(raw_bytes_or_path, Path):
            raw_zip = _read_path_limited(
                raw_bytes_or_path, MAX_ZIP_ARCHIVE_BYTES, f"Skill .zip archive exceeds the {max_mb} MB limit."
            )
        elif isinstance(raw_bytes_or_path, str) and raw_bytes_or_path:
            candidate = Path(raw_bytes_or_path)
            if "\n" not in raw_bytes_or_path and len(raw_bytes_or_path) < 512 and candidate.is_file():
                raw_zip = _read_path_limited(
                    candidate, MAX_ZIP_ARCHIVE_BYTES, f"Skill .zip archive exceeds the {max_mb} MB limit."
                )
            else:
                raw_zip = base64.b64decode(raw_bytes_or_path)
        elif isinstance(base64_data, str) and base64_data:
            raw_zip = base64.b64decode(base64_data)

        if not raw_zip:
            raise ValueError("Missing .zip archive payload.")
        if len(raw_zip) > MAX_ZIP_ARCHIVE_BYTES:
            raise ValueError(f"Skill .zip archive exceeds the {max_mb} MB limit.")
        if not zipfile.is_zipfile(io.BytesIO(raw_zip)):
            raise ValueError("Invalid .zip archive.")

        file_entries: list[tuple[str, bytes]] = []
        total_uncompressed = 0
        total_mb = MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES // (1024 * 1024)
        with zipfile.ZipFile(io.BytesIO(raw_zip), "r") as zf:
            infos = zf.infolist()
            if len(infos) > MAX_ZIP_ENTRIES:
                raise ValueError(f"Archive contains too many entries (max {MAX_ZIP_ENTRIES}).")
            for info in infos:
                if info.flag_bits & 0x1:
                    raise ValueError("Encrypted .zip archives are not supported.")
                unix_mode = (info.external_attr >> 16) & 0o170000
                if unix_mode == 0o120000:
                    raise ValueError(f"Symlink entries are blocked in archives: {info.filename}")
                norm = _normalize_zip_member_path(info.filename)
                if not norm or info.is_dir():
                    continue
                if info.file_size > MAX_ZIP_SINGLE_FILE_BYTES:
                    raise ValueError(f"File exceeds 2 MB limit in archive: {norm}")
                data = zf.read(info)
                if len(data) > MAX_ZIP_SINGLE_FILE_BYTES:
                    raise ValueError(f"File exceeds 2 MB limit in archive: {norm}")
                total_uncompressed += len(data)
                if total_uncompressed > MAX_ZIP_TOTAL_UNCOMPRESSED_BYTES:
                    raise ValueError(f"Extracted archive exceeds the {total_mb} MB safety limit.")
                file_entries.append((norm, data))

        zip_stem = re.sub(r"\.zip$", "", original_name, flags=re.IGNORECASE)
        return _import_normalized_skill_entries(file_entries, zip_stem, skills_dir)

    raise ValueError("Unsupported skill file type. Upload a .zip skill archive or a SKILL.md (.md) file.")


def import_skill_package(
    filename: str,
    raw_bytes_or_path: bytes | bytearray | Path | str | None = None,
    *,
    base64_data: str | None = None,
    text_content: str | None = None,
    skills_root: Path | None = None,
) -> dict[str, Any]:
    return import_skill_packages(
        filename,
        raw_bytes_or_path,
        base64_data=base64_data,
        text_content=text_content,
        skills_root=skills_root,
    )[0]


def delete_skill_file(filename: str, skills_root: Path | None = None) -> None:
    skills_dir = skills_root or get_skills_dir()
    clean_id = str(filename or "").strip()
    if not clean_id:
        return
    target = resolve_sandboxed_path(skills_dir, clean_id)
    if target == skills_dir.resolve():
        raise ValueError("Cannot delete the skills root directory.")
    if not target.exists():
        return
    if target.is_dir():
        shutil.rmtree(target)
    elif target.suffix.lower() == ".md":
        target.unlink()


# --- Drop-In Local Python Plugins (~/.config/Botverse/plugins/*.py) ---
def load_local_python_plugins() -> dict[str, dict[str, Any]]:
    """Discover drop-in Python modules exposing PLUGIN_NAME and run(args, workspace)."""
    loaded: dict[str, dict[str, Any]] = {}
    for py_file in sorted(get_plugins_dir().glob("*.py")):
        if py_file.name.startswith("_"):
            continue
        try:
            spec = importlib.util.spec_from_file_location(f"botverse_plugin_{py_file.stem}", py_file)
            if not spec or not spec.loader:
                continue
            mod = importlib.util.module_from_spec(spec)
            spec.loader.exec_module(mod)
            plugin_name = getattr(mod, "PLUGIN_NAME", None)
            run_fn = getattr(mod, "run", None)
            if isinstance(plugin_name, str) and callable(run_fn):
                safe_name = re.sub(r"[^a-zA-Z0-9_]", "_", plugin_name.strip())[:48]
                loaded[safe_name] = {
                    "name": safe_name,
                    "description": str(getattr(mod, "PLUGIN_DESCRIPTION", f"Local Python plugin {safe_name}")),
                    "run": run_fn,
                }
        except Exception:
            continue
    return loaded
