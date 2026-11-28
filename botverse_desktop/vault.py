"""Local Markdown API key store (`api_keys.md`) for Botverse (zero third-party dependencies).

Stores Gemini, OpenRouter, Groq, and Ollama credentials in a clean, human-editable
`api_keys.md` file (`0o600` owner-only) inside the Botverse config directory —
completely separate from `memory.db` so SQLite WAL backups never include secrets.

Credentials are read directly from `api_keys.md` strictly inside backend provider
routing (`brain.py`) and never returned as plaintext through `BotverseApi` to the UI.
"""

from __future__ import annotations

import os
import re
import threading
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse

from paths import get_config_dir

_VAULT_LOCK = threading.RLock()

VAULT_PROVIDERS: tuple[dict[str, Any], ...] = (
    {
        "id": "gemini",
        "label": "Google Gemini",
        "description": "Powers all Gemini models (Hydrogen, Flash-Lite, Neon, and custom Gemini routes).",
        "placeholder": "AIza...",
        "is_local": False,
        "default_base_url": "",
    },
    {
        "id": "openrouter",
        "label": "OpenRouter",
        "description": "Powers OpenRouter Auto, Nemotron 3 Ultra 550B, Lightning, and Flint routes.",
        "placeholder": "sk-or-v1-...",
        "is_local": False,
        "default_base_url": "",
    },
    {
        "id": "groq",
        "label": "Groq",
        "description": "Powers Groq ultra-fast inference routes (Llama 3.3, Mixtral, Qwen).",
        "placeholder": "gsk_...",
        "is_local": False,
        "default_base_url": "",
    },
    {
        "id": "ollama",
        "label": "Ollama (Local)",
        "description": "Local Ollama or llama.cpp OpenAI-compatible endpoint URL and optional bearer token.",
        "placeholder": "Optional local bearer token",
        "is_local": True,
        "default_base_url": "http://127.0.0.1:11434/v1",
    },
)

ALLOWED_VAULT_PROVIDERS = frozenset(p["id"] for p in VAULT_PROVIDERS)

_KEY_ALIASES: dict[str, str] = {
    "gemini": "gemini",
    "gemini_api_key": "gemini",
    "google_gemini": "gemini",
    "google_api_key": "gemini",
    "openrouter": "openrouter",
    "openrouter_api_key": "openrouter",
    "groq": "groq",
    "groq_api_key": "groq",
    "ollama": "ollama_url",
    "ollama_url": "ollama_url",
    "ollama_base_url": "ollama_url",
    "ollama_endpoint": "ollama_url",
    "ollama_token": "ollama_token",
    "ollama_api_key": "ollama_token",
}

_LINE_RE = re.compile(r"^[*_`]*([a-zA-Z0-9_.-]+)[*_`]*\s*[:=]\s*(.*)$")
_ROUTE_RE = re.compile(r"^route_(\d+)$")


def _chmod_owner_only(path: Path) -> None:
    try:
        os.chmod(path, 0o600)
    except OSError:
        pass


def _sanitize_line_value(raw: str) -> str:
    return str(raw or "").replace("\r", "").replace("\n", "").replace("\0", "").strip()


def _strip_markdown_value(raw: str) -> str:
    val = str(raw or "").strip()
    if not val:
        return ""
    if re.match(r"^<!--.*-->$", val):
        return ""
    if re.match(r"^\((?:not set|empty|none)\)$", val, flags=re.IGNORECASE):
        return ""
    if len(val) >= 2 and val[0] == val[-1] and val[0] in ("`", '"', "'"):
        val = val[1:-1].strip()
    return _sanitize_line_value(val)


def _empty_doc() -> dict[str, Any]:
    return {
        "providers": {
            "gemini": "",
            "openrouter": "",
            "groq": "",
            "ollama_url": "",
            "ollama_token": "",
        },
        "overrides": {},
    }


def parse_api_keys_markdown(markdown: str) -> dict[str, Any]:
    """Parse `api_keys.md` into provider keys and optional per-route overrides."""
    doc = _empty_doc()
    for raw_line in str(markdown or "").replace("\r\n", "\n").split("\n"):
        line = raw_line.strip()
        if not line or line.startswith(("#", ">", "<!--", "```")):
            continue
        cleaned = re.sub(r"^[-*+]\s+", "", line).strip()
        match = _LINE_RE.match(cleaned)
        if not match:
            continue
        raw_key = match.group(1).strip().lower().replace("-", "_")
        value = _strip_markdown_value(match.group(2))
        if raw_key in _KEY_ALIASES:
            doc["providers"][_KEY_ALIASES[raw_key]] = value
            continue
        route_match = _ROUTE_RE.match(raw_key)
        if route_match and value:
            doc["overrides"][route_match.group(1)] = value
    return doc


def serialize_api_keys_markdown(doc: dict[str, Any]) -> str:
    """Render provider keys and route overrides into clean, human-editable Markdown."""
    p = doc.get("providers") or {}

    def _fmt(val: Any) -> str:
        clean = _sanitize_line_value(str(val or ""))
        return f" {clean}" if clean else ""

    lines = [
        "# Botverse API Keys",
        "",
        "> Local API key configuration (owner-only 0600, excluded from SQLite backups).",
        "> Edit values directly in this Markdown file or update them in Settings -> API Keys.",
        "",
        "## Providers",
        f"- gemini:{_fmt(p.get('gemini'))}",
        f"- openrouter:{_fmt(p.get('openrouter'))}",
        f"- groq:{_fmt(p.get('groq'))}",
        f"- ollama_url:{_fmt(p.get('ollama_url'))}",
        f"- ollama_token:{_fmt(p.get('ollama_token'))}",
    ]

    overrides = doc.get("overrides") or {}
    clean_overrides = [
        (str(k), _sanitize_line_value(str(v)))
        for k, v in overrides.items()
        if _sanitize_line_value(str(v))
    ]
    clean_overrides.sort(key=lambda pair: int(pair[0]) if pair[0].isdigit() else 0)
    if clean_overrides:
        lines.extend(["", "## Route Overrides"])
        for route_id, secret in clean_overrides:
            lines.append(f"- route_{route_id}: {secret}")

    lines.append("")
    return "\n".join(lines)


def mask_secret_hint(secret: str) -> str:
    clean = secret.strip()
    if not clean:
        return ""
    if len(clean) <= 4:
        return "••••"
    return f"••••{clean[-4:]}"


def _sanitize_local_base_url(raw_url: str) -> str:
    trimmed = _sanitize_line_value(raw_url)
    if not trimmed:
        return ""
    parsed = urlparse(trimmed)
    if parsed.scheme not in ("http", "https") or not parsed.netloc:
        raise ValueError("Ollama base URL must be a valid http:// or https:// URL.")
    return trimmed.rstrip("/")


def infer_vault_family(provider: dict[str, Any]) -> str | None:
    ptype = str(provider.get("provider_type") or "").lower()
    url = str(provider.get("base_url") or "").lower()
    env = str(provider.get("env_var_name") or "").upper()
    label = str(provider.get("label") or "").lower()

    if ptype == "gemini" or env == "GEMINI_API_KEY" or "generativelanguage.googleapis.com" in url:
        return "gemini"
    if "openrouter.ai" in url or env.startswith("OPENROUTER_API_KEY") or "openrouter" in label:
        return "openrouter"
    if "api.groq.com" in url or env == "GROQ_API_KEY" or "groq" in label:
        return "groq"
    if ptype == "local" or "11434" in url or "ollama" in label:
        return "ollama"
    return None


class LocalKeyVault:
    """Thread-safe local Markdown (`api_keys.md`) key store bound to a Botverse config directory."""

    def __init__(self, config_dir: Path | None = None) -> None:
        self.config_dir = config_dir or get_config_dir()
        self.ensure_file()

    @property
    def file_path(self) -> Path:
        self.config_dir.mkdir(parents=True, exist_ok=True)
        return self.config_dir / "api_keys.md"

    def ensure_file(self) -> Path:
        with _VAULT_LOCK:
            target = self.file_path
            if not target.exists():
                self._write_doc(_empty_doc())
            return target

    def _read_doc(self) -> tuple[dict[str, Any], str | None]:
        target = self.ensure_file()
        try:
            text = target.read_text(encoding="utf-8")
            mtime = datetime.fromtimestamp(target.stat().st_mtime, tz=timezone.utc).isoformat()
            return parse_api_keys_markdown(text), mtime
        except Exception:
            return _empty_doc(), None

    def _write_doc(self, doc: dict[str, Any]) -> None:
        target = self.file_path
        content = serialize_api_keys_markdown(doc).encode("utf-8")
        tmp_path = target.with_suffix(f".tmp.{os.getpid()}")
        fd = os.open(str(tmp_path), os.O_WRONLY | os.O_CREAT | os.O_TRUNC, 0o600)
        try:
            os.write(fd, content)
        finally:
            os.close(fd)
        _chmod_owner_only(tmp_path)
        os.replace(tmp_path, target)

    def get_status(self) -> list[dict[str, Any]]:
        """Return safe, masked status metadata for the Settings UI (never plaintext keys)."""
        with _VAULT_LOCK:
            doc, mtime = self._read_doc()
            p = doc["providers"]
            out: list[dict[str, Any]] = []
            for meta in VAULT_PROVIDERS:
                pid = meta["id"]
                secret = str(p.get("ollama_token") or "") if pid == "ollama" else str(p.get(pid) or "")
                base_url = str(p.get("ollama_url") or "") if pid == "ollama" else ""
                configured = bool(base_url) if meta["is_local"] else bool(secret)
                out.append(
                    {
                        "provider": pid,
                        "label": meta["label"],
                        "description": meta["description"],
                        "is_local": bool(meta["is_local"]),
                        "configured": configured,
                        "masked_hint": mask_secret_hint(secret) if secret else "",
                        "base_url": base_url if meta["is_local"] else "",
                        "default_base_url": meta["default_base_url"],
                        "updated_at": mtime if configured else None,
                    }
                )
            return out

    def set_credential(self, provider_id: str, api_key: str | None = None, base_url: str | None = None) -> list[dict[str, Any]]:
        slug = str(provider_id or "").strip().lower()
        if slug not in ALLOWED_VAULT_PROVIDERS:
            raise ValueError("Unsupported provider. Must be gemini, openrouter, groq, or ollama.")

        with _VAULT_LOCK:
            doc, _ = self._read_doc()
            if slug == "ollama":
                next_url = (
                    _sanitize_local_base_url(base_url)
                    if base_url is not None
                    else str(doc["providers"].get("ollama_url") or "http://127.0.0.1:11434/v1")
                )
                if not next_url:
                    raise ValueError("Enter a valid Ollama URL (for example http://127.0.0.1:11434/v1).")
                doc["providers"]["ollama_url"] = next_url
                if api_key is not None:
                    doc["providers"]["ollama_token"] = _sanitize_line_value(api_key)
            else:
                clean_key = _sanitize_line_value(str(api_key or ""))
                if not clean_key:
                    raise ValueError(f"Enter a non-empty API key for {slug}.")
                if len(clean_key) > 512:
                    raise ValueError("API key exceeds maximum allowed length.")
                doc["providers"][slug] = clean_key

            self._write_doc(doc)
        return self.get_status()

    def clear_credential(self, provider_id: str) -> list[dict[str, Any]]:
        slug = str(provider_id or "").strip().lower()
        if slug not in ALLOWED_VAULT_PROVIDERS:
            raise ValueError("Unsupported provider. Must be gemini, openrouter, groq, or ollama.")
        with _VAULT_LOCK:
            doc, _ = self._read_doc()
            if slug == "ollama":
                doc["providers"]["ollama_url"] = ""
                doc["providers"]["ollama_token"] = ""
            else:
                doc["providers"][slug] = ""
            self._write_doc(doc)
        return self.get_status()

    def set_provider_override(self, provider_row_id: int, raw_secret: str) -> None:
        with _VAULT_LOCK:
            doc, _ = self._read_doc()
            key = str(int(provider_row_id))
            clean = _sanitize_line_value(raw_secret)
            if not clean:
                doc["overrides"].pop(key, None)
            else:
                doc["overrides"][key] = clean
            self._write_doc(doc)

    def clear_provider_override(self, provider_row_id: int) -> None:
        with _VAULT_LOCK:
            doc, _ = self._read_doc()
            key = str(int(provider_row_id))
            if key in doc["overrides"]:
                doc["overrides"].pop(key, None)
                self._write_doc(doc)

    def resolve_secret(self, provider: dict[str, Any]) -> str:
        """INTERNAL ROUTING-ONLY: Read credential from api_keys.md for provider execution."""
        with _VAULT_LOCK:
            doc, _ = self._read_doc()
            override = doc["overrides"].get(str(int(provider["id"])))
            if override:
                return str(override)

            family = infer_vault_family(provider)
            if not family:
                return ""
            if family == "ollama":
                return str(doc["providers"].get("ollama_token") or "")
            return str(doc["providers"].get(family) or "")

    def resolve_family_secret(self, family: str) -> str:
        with _VAULT_LOCK:
            doc, _ = self._read_doc()
            if family == "ollama":
                return str(doc["providers"].get("ollama_token") or "")
            return str(doc["providers"].get(family) or "")

    def get_ollama_base_url(self) -> str:
        with _VAULT_LOCK:
            doc, _ = self._read_doc()
            return str(doc["providers"].get("ollama_url") or "")
