"""Local model drag-and-drop registration, GGUF/Modelfile parsing, runtime discovery & llama.cpp bridge."""

from __future__ import annotations

import base64
import json
import os
import re
import shutil
import subprocess
import sys
from datetime import datetime, timezone
from pathlib import Path
from typing import Any
from urllib.parse import urlparse
from urllib.request import Request, urlopen

from gpu import build_local_ai_gpu_options, detect_gpu_profile
from paths import get_models_dir, resolve_sandboxed_path

ALLOWED_MODEL_EXTENSIONS = {".gguf", ".ggml", ".bin", ".safetensors", ".onnx", ".modelfile"}
MAX_INLINE_MODEL_UPLOAD_BYTES = 32 * 1024 * 1024  # 32 MB cap for inline base64 uploads

_QUANT_RE = re.compile(
    r"(?:^|[-_.])((?:IQ[1-4]_(?:XXS|XS|S|M|NL)|Q[2-8]_[01K](?:_[SML]|_XS|_XXS)?|F16|F32|BF16|FP16|INT4|INT8))(?:$|[-_.])",
    re.IGNORECASE,
)
_PARAM_RE = re.compile(r"(?:^|[-_.])(\d+(?:\.\d+)?[bBmM])(?:$|[-_.])")


def validate_local_endpoint_url(raw_url: str) -> str:
    """Ensure local model endpoints use http/https and block dangerous schemes or cloud metadata hosts."""
    cleaned = str(raw_url or "").strip()
    if not cleaned:
        return "http://127.0.0.1:11434/v1"
    parsed = urlparse(cleaned)
    if parsed.scheme not in ("http", "https") or not parsed.hostname:
        raise ValueError("Local model endpoint must be a valid http:// or https:// URL.")
    host = parsed.hostname.lower().strip("[]")
    if host == "169.254.169.254" or host.startswith("169.254."):
        raise ValueError("Link-local metadata addresses are not permitted.")
    return cleaned.rstrip("/")


def sanitize_model_filename(raw_name: str) -> str:
    """Strip any directory components and sanitize a dropped model filename."""
    base = Path(str(raw_name or "").replace("\\", "/")).name.strip()
    if not base or "\x00" in base:
        raise ValueError("A valid model filename is required.")
    cleaned = re.sub(r"[^a-zA-Z0-9._-]", "_", base).lstrip(".")
    if not cleaned:
        raise ValueError("Model filename must contain alphanumeric characters.")
    return cleaned[:160]


def is_supported_local_model_filename(filename: str) -> bool:
    base = Path(str(filename or "").replace("\\", "/")).name
    lower = base.lower()
    if lower == "modelfile" or lower.startswith("modelfile."):
        return True
    return Path(lower).suffix in ALLOWED_MODEL_EXTENSIONS


def slugify_model_id(raw: str) -> str:
    slug = re.sub(r"[^a-z0-9._:-]+", "-", str(raw or "").strip().lower())
    slug = re.sub(r"-{2,}", "-", slug).strip("-.")
    return (slug or "local-model")[:80]


def parse_local_model_filename(
    filename: str,
    file_size: int = 0,
    header_bytes: bytes | None = None,
    modelfile_text: str | None = None,
) -> dict[str, Any]:
    """Extract clean label, model_id, format, quantization, param count, and GGUF magic check."""
    safe_name = sanitize_model_filename(filename)
    lower = safe_name.lower()
    if not is_supported_local_model_filename(safe_name):
        raise ValueError(
            "Unsupported model file. Drop a .gguf, .ggml, .bin, .safetensors, .onnx, or Ollama Modelfile."
        )

    is_modelfile = lower == "modelfile" or lower.startswith("modelfile.") or lower.endswith(".modelfile")
    ext = ".modelfile" if is_modelfile else Path(lower).suffix
    fmt = ext.lstrip(".")
    stem = safe_name[: -len(ext)] if (not is_modelfile and ext) else safe_name

    from_ref = ""
    if is_modelfile and modelfile_text:
        for line in modelfile_text.splitlines():
            m = re.match(r"^\s*FROM\s+(.+?)\s*$", line, flags=re.IGNORECASE)
            if m:
                from_ref = m.group(1).strip().strip('"').strip("'")
                break
        if from_ref:
            ref_name = Path(from_ref.replace("\\", "/")).name
            stem = Path(ref_name).stem or stem

    quant_match = _QUANT_RE.search(stem)
    quantization = quant_match.group(1).upper() if quant_match else ""
    param_match = _PARAM_RE.search(stem)
    parameter_size = param_match.group(1).upper() if param_match else ""

    gguf_valid: bool | None = None
    if fmt == "gguf" and header_bytes:
        gguf_valid = header_bytes[:4] == b"GGUF"

    # Build clean human-readable display label
    display_core = stem
    if quantization:
        display_core = re.sub(rf"[-_.]{re.escape(quantization)}(?=$|[-_.])", "", display_core, flags=re.IGNORECASE)
    display_core = re.sub(r"[-_]+", " ", display_core).strip()
    pretty_tokens: list[str] = []
    for tok in display_core.split():
        if re.fullmatch(r"\d+(?:\.\d+)?[bBmM]", tok):
            pretty_tokens.append(tok.upper())
        elif tok.islower() and len(tok) > 2:
            pretty_tokens.append(tok.capitalize())
        else:
            pretty_tokens.append(tok)
    pretty_name = " ".join(pretty_tokens) or "Local Model"
    label = f"{pretty_name} ({quantization})" if quantization else pretty_name
    model_id = slugify_model_id(stem)

    return {
        "safe_filename": safe_name,
        "label": label[:80],
        "model_id": model_id,
        "format": fmt,
        "quantization": quantization,
        "parameter_size": parameter_size,
        "file_size": max(0, int(file_size or 0)),
        "gguf_valid": gguf_valid,
        "from_ref": from_ref,
    }


def _manifest_path() -> Path:
    return get_models_dir() / "manifest.json"


def load_local_model_manifest() -> dict[str, dict[str, Any]]:
    path = _manifest_path()
    if not path.exists():
        return {}
    try:
        data = json.loads(path.read_text(encoding="utf-8"))
        return data if isinstance(data, dict) else {}
    except Exception:
        return {}


def save_local_model_manifest(entries: dict[str, dict[str, Any]]) -> None:
    path = _manifest_path()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(entries, indent=2), encoding="utf-8")


def get_manifest_entry(model_id: str) -> dict[str, Any] | None:
    entries = load_local_model_manifest()
    return entries.get(str(model_id or "").strip())


def build_ollama_modelfile(from_target: str, num_ctx: int, gpu_profile: dict[str, Any] | None = None) -> str:
    prof = gpu_profile or detect_gpu_profile()
    gpu_opts = build_local_ai_gpu_options(4096, num_ctx, prof)
    lines = [
        f"FROM {from_target}",
        f"PARAMETER num_ctx {int(gpu_opts.get('num_ctx', num_ctx))}",
    ]
    if "num_gpu" in gpu_opts:
        lines.append(f"PARAMETER num_gpu {int(gpu_opts['num_gpu'])}")
    return "\n".join(lines) + "\n"


def _ollama_root_from_base_url(base_url: str) -> str:
    clean = base_url.rstrip("/")
    if clean.endswith("/v1"):
        return clean[:-3]
    return clean


def _probe_json(url: str, timeout: float = 2.0) -> tuple[bool, Any]:
    try:
        req = Request(url, method="GET")
        with urlopen(req, timeout=timeout) as resp:
            raw = resp.read().decode("utf-8", errors="replace")
            return (200 <= resp.status < 300), json.loads(raw)
    except Exception:
        return False, None


def _try_register_in_ollama(ollama_root: str, model_id: str, modelfile_content: str, gguf_path: str | None) -> tuple[bool, str]:
    """Attempt to register a local GGUF/Modelfile into a running local Ollama daemon."""
    ok, _ = _probe_json(f"{ollama_root}/api/tags", timeout=1.5)
    if not ok:
        return False, ""
    if not gguf_path and not modelfile_content:
        return False, ""
    payload: dict[str, Any] = {"name": model_id, "model": model_id, "stream": False}
    if gguf_path:
        payload["from"] = gguf_path
    if modelfile_content:
        payload["modelfile"] = modelfile_content
    try:
        body = json.dumps(payload).encode("utf-8")
        req = Request(
            f"{ollama_root}/api/create",
            data=body,
            headers={"Content-Type": "application/json"},
            method="POST",
        )
        with urlopen(req, timeout=25.0) as resp:
            if 200 <= resp.status < 300:
                return True, f"Registered '{model_id}' directly in local Ollama ({ollama_root})."
    except Exception as exc:
        return False, f"Ollama create skipped ({str(exc)[:120]})."
    return False, ""


def find_llama_cli_binary() -> str | None:
    for candidate in ("llama-cli", "llama-cpp", "llamafile"):
        found = shutil.which(candidate)
        if found:
            return found
    return None


def discover_local_models(
    db: Any,
    ollama_base_url: str = "http://127.0.0.1:11434/v1",
    llama_server_url: str = "http://127.0.0.1:8080/v1",
) -> dict[str, Any]:
    """Discover running local Ollama models, llama-server models, and dropped local files in models/."""
    existing_ids = {
        str(p.get("model_id", "")).strip().lower()
        for p in db.list_providers()
        if p.get("provider_type") == "local"
    }
    discovered: list[dict[str, Any]] = []
    seen_keys: set[tuple[str, str]] = set()

    ollama_clean = validate_local_endpoint_url(ollama_base_url)
    ollama_root = _ollama_root_from_base_url(ollama_clean)
    ollama_ok, tags_data = _probe_json(f"{ollama_root}/api/tags", timeout=1.8)
    if ollama_ok and isinstance(tags_data, dict):
        for m in tags_data.get("models") or []:
            mid = str(m.get("name") or m.get("model") or "").strip()
            if not mid:
                continue
            key = ("ollama", mid.lower())
            if key in seen_keys:
                continue
            seen_keys.add(key)
            details = m.get("details") or {}
            discovered.append(
                {
                    "model_id": mid,
                    "label": f"Ollama · {mid}",
                    "runtime": "ollama",
                    "base_url": f"{ollama_root}/v1",
                    "size_bytes": int(m.get("size") or 0),
                    "quantization": str(details.get("quantization_level") or ""),
                    "parameter_size": str(details.get("parameter_size") or ""),
                    "already_registered": mid.lower() in existing_ids,
                }
            )

    llama_clean = validate_local_endpoint_url(llama_server_url)
    llama_ok, models_data = _probe_json(f"{llama_clean}/models", timeout=1.5)
    if llama_ok and isinstance(models_data, dict):
        for m in models_data.get("data") or []:
            mid = str(m.get("id") or "").strip()
            if not mid:
                continue
            key = ("llama-server", mid.lower())
            if key in seen_keys:
                continue
            seen_keys.add(key)
            discovered.append(
                {
                    "model_id": mid,
                    "label": f"llama.cpp · {Path(mid).stem}",
                    "runtime": "llama-server",
                    "base_url": llama_clean,
                    "size_bytes": 0,
                    "quantization": "",
                    "parameter_size": "",
                    "already_registered": mid.lower() in existing_ids,
                }
            )

    manifest = load_local_model_manifest()
    for mid, meta in manifest.items():
        key = ("local-file", mid.lower())
        if key in seen_keys:
            continue
        seen_keys.add(key)
        discovered.append(
            {
                "model_id": mid,
                "label": str(meta.get("label") or mid),
                "runtime": "local-file",
                "base_url": str(meta.get("base_url") or ollama_clean),
                "size_bytes": int(meta.get("file_size") or 0),
                "quantization": str(meta.get("quantization") or ""),
                "parameter_size": str(meta.get("parameter_size") or ""),
                "source_path": str(meta.get("saved_model_path") or meta.get("source_path") or ""),
                "already_registered": mid.lower() in existing_ids,
            }
        )

    return {
        "models": discovered,
        "modelsDir": str(get_models_dir()),
        "ollamaOnline": ollama_ok,
        "llamaServerOnline": llama_ok,
        "llamaCliAvailable": bool(find_llama_cli_binary()),
    }


def import_local_model(db: Any, payload: dict[str, Any]) -> dict[str, Any]:
    """Register a dragged-and-dropped or browsed local model (.gguf / Modelfile / etc.) and wire it for chat."""
    data = payload or {}
    source_path_raw = str(data.get("source_path") or "").strip()
    filename_raw = str(data.get("filename") or "").strip()
    if not filename_raw and source_path_raw:
        filename_raw = Path(source_path_raw).name
    if not filename_raw:
        raise ValueError("Drop a local model file (.gguf, .ggml, .bin, .safetensors, or Modelfile).")

    file_size = int(data.get("file_size") or 0)
    header_bytes: bytes | None = None
    header_b64 = str(data.get("header_b64") or "").strip()
    if header_b64:
        try:
            header_bytes = base64.b64decode(header_b64[:256], validate=False)[:64]
        except Exception:
            header_bytes = None

    content_bytes: bytes | None = None
    content_b64 = data.get("content_b64")
    text_content = data.get("text_content")
    if isinstance(content_b64, str) and content_b64.strip():
        raw_bytes = base64.b64decode(content_b64, validate=False)
        if len(raw_bytes) > MAX_INLINE_MODEL_UPLOAD_BYTES:
            raise ValueError("Inline model upload exceeds 32 MB. Drop multi-GB GGUFs by reference or use Browse on desktop.")
        content_bytes = raw_bytes
        if not header_bytes:
            header_bytes = raw_bytes[:64]
        if not file_size:
            file_size = len(raw_bytes)
    elif isinstance(text_content, str) and text_content.strip():
        content_bytes = text_content.encode("utf-8")
        if not file_size:
            file_size = len(content_bytes)

    resolved_disk_path: Path | None = None
    if source_path_raw:
        candidate = Path(source_path_raw).expanduser().resolve()
        if candidate.is_file() and is_supported_local_model_filename(candidate.name):
            resolved_disk_path = candidate
            if not file_size:
                file_size = candidate.stat().st_size
            if not header_bytes:
                try:
                    with candidate.open("rb") as fh:
                        header_bytes = fh.read(64)
                except OSError:
                    pass

    modelfile_text = (
        content_bytes.decode("utf-8", errors="ignore")
        if content_bytes is not None and (filename_raw.lower().endswith(".modelfile") or Path(filename_raw).name.lower().startswith("modelfile"))
        else None
    )

    meta = parse_local_model_filename(
        filename=filename_raw,
        file_size=file_size,
        header_bytes=header_bytes,
        modelfile_text=modelfile_text,
    )
    if meta["format"] == "gguf" and meta["gguf_valid"] is False:
        raise ValueError(f'"{meta["safe_filename"]}" does not have a valid GGUF binary header.')

    custom_label = str(data.get("label") or "").strip()[:80]
    custom_model_id = str(data.get("model_id") or "").strip()[:120]
    label = custom_label or meta["label"]
    model_id = slugify_model_id(custom_model_id) if custom_model_id else meta["model_id"]

    settings = db.get_settings()
    gpu_profile = detect_gpu_profile(gpu_mode=settings.get("gpu_mode"))
    default_ollama = db.vault.get_ollama_base_url() if hasattr(db, "vault") else ""
    endpoint_url = validate_local_endpoint_url(
        str(data.get("base_url") or default_ollama or "http://127.0.0.1:11434/v1")
    )

    models_dir = get_models_dir()
    saved_model_path = ""
    if content_bytes is not None and meta["format"] != "modelfile":
        dest = resolve_sandboxed_path(models_dir, meta["safe_filename"])
        dest.write_bytes(content_bytes)
        saved_model_path = str(dest)
        resolved_disk_path = dest
    elif resolved_disk_path is not None:
        saved_model_path = str(resolved_disk_path)

    # Always generate/save a companion Modelfile in models/
    from_target = saved_model_path or meta.get("from_ref") or f"./{meta['safe_filename']}"
    num_ctx = 4096 if int(settings.get("local_max_ram_mb", 4096)) <= 4096 else 8192
    modelfile_body = (
        modelfile_text
        if modelfile_text and modelfile_text.strip()
        else build_ollama_modelfile(from_target, num_ctx=num_ctx, gpu_profile=gpu_profile)
    )
    modelfile_dest = resolve_sandboxed_path(models_dir, f"{slugify_model_id(model_id)}.Modelfile")
    modelfile_dest.write_text(modelfile_body, encoding="utf-8")

    # Probe local runtime and auto-register in Ollama when reachable with a real file path
    runtime_status = "registered_pending_runtime"
    runtime_message = (
        f'Saved "{label}" ({model_id}). Start Ollama and run: ollama create {model_id} -f "{modelfile_dest}"'
    )
    ollama_root = _ollama_root_from_base_url(endpoint_url)
    ollama_ok, tags_data = _probe_json(f"{ollama_root}/api/tags", timeout=1.5)
    if ollama_ok:
        installed_names = {
            str(m.get("name") or m.get("model") or "").strip().lower()
            for m in (tags_data.get("models") or [])
            if isinstance(tags_data, dict)
        }
        if model_id.lower() in installed_names or f"{model_id.lower()}:latest" in installed_names:
            runtime_status = "ollama_ready"
            runtime_message = f'Connected "{model_id}" to running Ollama ({endpoint_url}).'
        elif saved_model_path or modelfile_text:
            reg_ok, reg_msg = _try_register_in_ollama(
                ollama_root=ollama_root,
                model_id=model_id,
                modelfile_content=modelfile_body,
                gguf_path=saved_model_path if saved_model_path else None,
            )
            if reg_ok:
                runtime_status = "ollama_registered"
                runtime_message = reg_msg
            else:
                runtime_status = "ollama_ready"
                runtime_message = (
                    f'Ollama is running at {ollama_root}. To load this GGUF file, run: ollama create {model_id} -f "{modelfile_dest}"'
                )
    else:
        llama_ok, _ = _probe_json(f"{endpoint_url}/models", timeout=1.2)
        if llama_ok:
            runtime_status = "llama_server_ready"
            runtime_message = f'Connected "{label}" to running llama.cpp server ({endpoint_url}).'
        elif saved_model_path and find_llama_cli_binary():
            runtime_status = "llama_cli_ready"
            runtime_message = f'Registered "{label}" for direct local llama-cli inference ({saved_model_path}).'

    # Persist in local manifest so brain.py can invoke direct GGUF fallback or show exact instructions
    manifest = load_local_model_manifest()
    manifest[model_id] = {
        "model_id": model_id,
        "label": label,
        "safe_filename": meta["safe_filename"],
        "format": meta["format"],
        "quantization": meta["quantization"],
        "parameter_size": meta["parameter_size"],
        "file_size": meta["file_size"],
        "base_url": endpoint_url,
        "saved_model_path": saved_model_path,
        "modelfile_path": str(modelfile_dest),
        "runtime_status": runtime_status,
        "updated_at": datetime.now(timezone.utc).isoformat(),
    }
    save_local_model_manifest(manifest)

    # Create or update matching local provider route in SQLite
    existing = next(
        (
            p
            for p in db.list_providers()
            if p.get("provider_type") == "local" and str(p.get("model_id", "")).lower() == model_id.lower()
        ),
        None,
    )
    if existing:
        provider = db.update_provider(
            int(existing["id"]),
            {"label": label, "base_url": endpoint_url, "enabled": True, "is_free": True},
        )
    else:
        provider = db.create_provider(
            {
                "label": label,
                "provider_type": "local",
                "env_var_name": "",
                "base_url": endpoint_url,
                "model_id": model_id,
                "daily_cap": 10000,
                "max_tokens": 0,
                "is_free": True,
                "priority": 9,
            }
        )

    assigned_bot: dict[str, Any] | None = None
    assign_bot_id_raw = data.get("assign_bot_id")
    if assign_bot_id_raw is not None and str(assign_bot_id_raw).strip() != "":
        try:
            assigned_bot = db.update_bot(int(assign_bot_id_raw), {"provider_id": int(provider["id"])})
        except Exception:
            assigned_bot = None

    return {
        "provider": provider,
        "providers": db.list_providers(),
        "bot": assigned_bot,
        "bots": db.list_bots(),
        "model_id": model_id,
        "label": label,
        "format": meta["format"],
        "quantization": meta["quantization"],
        "parameter_size": meta["parameter_size"],
        "file_size": meta["file_size"],
        "gguf_valid": meta["gguf_valid"],
        "modelfile_path": str(modelfile_dest),
        "saved_model_path": saved_model_path,
        "runtime_status": runtime_status,
        "runtime_message": runtime_message,
        "assigned_bot_id": int(assigned_bot["id"]) if assigned_bot else None,
    }


def run_llama_cli_completion(
    gguf_path: str,
    system_instruction: str,
    history: list[dict[str, Any]],
    user_prompt: str,
    num_ctx: int,
    max_tokens: int,
    gpu_profile: dict[str, Any] | None = None,
) -> str:
    """Safely invoke local llama-cli binary with explicit argv list (zero shell interpolation)."""
    binary = find_llama_cli_binary()
    if not binary:
        raise RuntimeError("llama-cli binary not found on PATH.")
    resolved = Path(gguf_path).expanduser().resolve()
    if not resolved.is_file() or resolved.suffix.lower() not in (".gguf", ".ggml"):
        raise RuntimeError(f"Local GGUF model file not found: {gguf_path}")

    prof = gpu_profile or detect_gpu_profile()
    gpu_opts = build_local_ai_gpu_options(4096, num_ctx, prof)
    ngl = int(gpu_opts.get("num_gpu", 0))

    transcript_parts = [f"System:\n{system_instruction.strip()}\n"]
    for msg in history[-6:]:
        role = "User" if msg.get("role") == "user" else "Assistant"
        transcript_parts.append(f"{role}:\n{str(msg.get('content') or '').strip()}\n")
    transcript_parts.append(f"User:\n{user_prompt.strip()}\nAssistant:\n")
    full_prompt = "\n".join(transcript_parts)

    n_predict = max(64, min(4096, int(max_tokens or 512)))
    argv = [
        binary,
        "-m",
        str(resolved),
        "-c",
        str(max(512, int(num_ctx or 2048))),
        "-n",
        str(n_predict),
        "-ngl",
        str(ngl),
        "--no-display-prompt",
        "-p",
        full_prompt,
    ]
    run_kwargs: dict[str, Any] = {
        "capture_output": True,
        "text": True,
        "timeout": 90,
        "check": False,
    }
    if sys.platform == "win32":
        run_kwargs["creationflags"] = getattr(subprocess, "CREATE_NO_WINDOW", 0)
    proc = subprocess.run(argv, **run_kwargs)
    if proc.returncode != 0:
        err = (proc.stderr or proc.stdout or "").strip()[:260]
        raise RuntimeError(f"llama-cli failed (exit {proc.returncode}): {err}")
    out = (proc.stdout or "").strip()
    return out or "Local model completed without text output."
