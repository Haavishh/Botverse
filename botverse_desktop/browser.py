"""Headless Lightpanda virtual browser integration with SSRF validation and HTTP fallback."""

from __future__ import annotations

import json
import os
import platform
import shutil
import subprocess
import sys
from pathlib import Path
from typing import Any

from paths import get_config_dir
from plugins import fetch_public_url_text, validate_public_url

_VERSION_CACHE: dict[str, str] = {}


def _is_windows() -> bool:
    return os.name == "nt" or sys.platform == "win32" or platform.system() == "Windows"


def _win_no_window_kwargs() -> dict[str, Any]:
    if _is_windows():
        return {"creationflags": getattr(subprocess, "CREATE_NO_WINDOW", 0)}
    return {}


def _is_executable_file(candidate: Path) -> bool:
    try:
        if not candidate.is_file():
            return False
        if not _is_windows():
            return os.access(candidate, os.X_OK)
        return True
    except OSError:
        return False


def _build_subprocess_cmd(binary_path: str, args: list[str]) -> list[str]:
    if _is_windows() and Path(binary_path).suffix.lower() in (".cmd", ".bat"):
        comspec = os.environ.get("ComSpec") or os.environ.get("COMSPEC") or "cmd.exe"
        return [comspec, "/c", binary_path, *args]
    return [binary_path, *args]


def find_lightpanda_binary() -> str | None:
    bin_names = ("lightpanda.exe", "lightpanda.cmd", "lightpanda.bat") if _is_windows() else ("lightpanda",)
    env_path = os.environ.get("LIGHTPANDA_PATH", "").strip()
    if env_path:
        p = Path(env_path).expanduser()
        if _is_executable_file(p):
            return str(p)
        if _is_windows() and p.suffix.lower() not in (".exe", ".cmd", ".bat"):
            for ext in (".exe", ".cmd", ".bat"):
                alt = Path(f"{p}{ext}")
                if _is_executable_file(alt):
                    return str(alt)
        return None

    search_dirs: list[Path] = [Path(__file__).resolve().parent]
    meipass = getattr(sys, "_MEIPASS", None)
    if meipass:
        search_dirs.append(Path(meipass))
    search_dirs.extend(
        [
            get_config_dir() / "bin",
            Path.cwd() / "botverse_data" / "bin",
            Path.home() / ".local" / "bin",
        ]
    )

    candidates: list[Path] = []
    for base_dir in search_dirs:
        for name in bin_names:
            candidates.append(base_dir / name)

    if not _is_windows():
        candidates.extend([Path("/usr/local/bin/lightpanda"), Path("/usr/bin/lightpanda")])

    for name in bin_names:
        which_hit = shutil.which(name)
        if which_hit:
            candidates.append(Path(which_hit))

    for candidate in candidates:
        if _is_executable_file(candidate):
            return str(candidate)
    return None


def get_browser_status() -> dict[str, Any]:
    binary_path = find_lightpanda_binary()
    if not binary_path:
        return {
            "engine": "http-fallback",
            "installed": False,
            "binaryPath": "",
            "version": "",
        }

    version = _VERSION_CACHE.get(binary_path, "")
    if not version:
        try:
            proc = subprocess.run(
                _build_subprocess_cmd(binary_path, ["version"]),
                capture_output=True,
                text=True,
                timeout=2.5,
                shell=False,
                check=False,
                **_win_no_window_kwargs(),
            )
            version = (proc.stdout or "").strip()[:80] or "unknown"
        except Exception:
            version = "unknown"
        _VERSION_CACHE[binary_path] = version

    return {
        "engine": "lightpanda",
        "installed": True,
        "binaryPath": binary_path,
        "version": version,
    }


def _resolve_dump_mode(requested_mode: str | None, has_selector: bool) -> str:
    norm = str(requested_mode or "markdown").strip().lower()
    if norm in ("structured", "structured_data"):
        return "structured_data"
    if norm == "html":
        return "html"
    if norm in ("text", "semantic_tree_text"):
        return "semantic_tree_text"
    # Lightpanda disallows --dump markdown combined with --wait-selector or --dump-selector
    return "semantic_tree_text" if has_selector else "markdown"


def _format_content(raw_content: Any, max_chars: int) -> str:
    if isinstance(raw_content, str):
        return raw_content.strip()[:max_chars]
    if isinstance(raw_content, (dict, list)):
        return json.dumps(raw_content, indent=2)[:max_chars]
    return ""


def browse_with_virtual_browser(
    url: str,
    mode: str = "markdown",
    wait_selector: str = "",
    extract_selector: str = "",
    max_bytes: int = 8000,
    timeout_ms: int = 12000,
) -> str:
    safe_url = validate_public_url(str(url or ""))
    clamped_bytes = max(1000, min(24000, int(max_bytes or 8000)))
    clamped_timeout = max(2000, min(30000, int(timeout_ms or 12000)))
    clean_wait = str(wait_selector or "").strip()
    clean_extract = str(extract_selector or "").strip()

    binary_path = find_lightpanda_binary()
    if not binary_path:
        fallback = fetch_public_url_text(safe_url, max_chars=min(clamped_bytes, 8000))
        return fallback.replace("):\n", ") [http-fallback]:\n", 1)

    dump_mode = _resolve_dump_mode(mode, bool(clean_wait or clean_extract))
    args = [binary_path, "fetch", "--json", "--dump", dump_mode]
    if dump_mode == "markdown":
        args.extend(["--strip-mode", "clutter"])
    if dump_mode != "structured_data":
        args.extend(["--dump-max-bytes", str(clamped_bytes)])
    args.extend(
        [
            "--http-timeout",
            str(clamped_timeout),
            "--terminate-ms",
            str(clamped_timeout),
            "--watchdog-ms",
            str(clamped_timeout + 2000),
            "--v8-max-heap-mb",
            "256",
        ]
    )
    if clean_wait:
        args.extend(["--wait-selector", clean_wait])
    if clean_extract:
        args.extend(["--dump-selector", clean_extract])
    args.append(safe_url)

    env = {**os.environ, "LIGHTPANDA_DISABLE_TELEMETRY": "true"}
    proc = subprocess.run(
        _build_subprocess_cmd(binary_path, args),
        capture_output=True,
        text=True,
        timeout=(clamped_timeout / 1000.0) + 4.0,
        shell=False,
        env=env,
        check=False,
        **_win_no_window_kwargs(),
    )
    stdout = (proc.stdout or "").strip()
    if proc.returncode != 0 and not stdout.startswith("{"):
        err_msg = (proc.stderr or "").strip() or f"exit code {proc.returncode}"
        raise RuntimeError(f"Virtual browser failed: {err_msg[:260]}")

    try:
        parsed = json.loads(stdout)
    except json.JSONDecodeError:
        if stdout:
            from urllib.parse import urlparse

            return f"HTTP 200 [lightpanda/{dump_mode}] ({urlparse(safe_url).hostname}):\n{stdout[:clamped_bytes]}"
        raise RuntimeError("Virtual browser returned empty or unparseable output.")

    from urllib.parse import urlparse

    final_url = validate_public_url(str(parsed.get("url") or safe_url))
    raw_payload = parsed.get("content")
    if raw_payload is None and parsed.get("dump") != dump_mode:
        raw_payload = parsed.get("dump")
    extracted = _format_content(raw_payload, clamped_bytes)

    if parsed.get("error") and not extracted:
        raise RuntimeError(f"Virtual browser error ({urlparse(final_url).hostname}): {parsed['error']}")

    status_code = int(parsed.get("http_status") or 200)
    return (
        f"HTTP {status_code} [lightpanda/{dump_mode}] ({urlparse(final_url).hostname}):\n"
        f"{extracted or '(empty rendered page)'}"
    )
