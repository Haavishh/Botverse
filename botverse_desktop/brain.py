"""Multi-agent orchestration, provider routing, failover, tool loops, and rolling compaction."""

from __future__ import annotations

import json
import re
import threading
import time
from pathlib import Path
from typing import Any, Callable
from urllib.error import HTTPError
from urllib.parse import urlparse
from urllib.request import Request, urlopen

try:
    import httpx
except ImportError:
    httpx = None  # type: ignore[assignment]

from browser import browse_with_virtual_browser
from db import BotverseDB
from plugins import (
    evaluate_python_ast,
    extract_pdf_base64_text,
    lightweight_web_search,
    list_skill_files,
    list_skill_folder_entries,
    list_workspace_files,
    load_local_python_plugins,
    read_skill_folder_file,
    read_workspace_file,
    run_allowlisted_terminal,
    validate_public_url,
    write_workspace_file,
)

COMPACTION_THRESHOLD = 14
COMPACTION_KEEP_RECENT = 8
SUBAGENT_FAST_MODEL = "gemini-3.1-flash-lite"

_LOCAL_AI_LOCK = threading.Lock()
_ACTIVE_LOCAL_AI_RUNS = 0


class _TaskStoppedError(RuntimeError):
    """Raised internally when a background task receives a user stop signal."""


_STATUS_QUERY_RE = re.compile(
    r"^(?:status|progress|update|how(?:'s|\s+is)\s+it\s+going|what\s+are\s+you\s+doing|are\s+you\s+done|eta|where\s+are\s+you)\b[?!.\s]*$",
    re.IGNORECASE,
)
_STOP_COMMAND_RE = re.compile(
    r"^(?:stop|cancel|abort|halt|nevermind|never\s+mind|stop\s+task|cancel\s+task)\b[?!.\s]*$",
    re.IGNORECASE,
)
_TRIVIAL_INLINE_RE = re.compile(
    r"^(?:hi|hello|hey|yo|sup|ok|okay|cool|nice|thanks|thank\s+you|thx|bye|good\s+(?:morning|afternoon|evening|night))[!.?\s]*$",
    re.IGNORECASE,
)
_WORK_VERB_RE = re.compile(
    r"\b(?:build|create|write|edit|update|fix|debug|refactor|research|search|browse|fetch|read|list|analyze|audit|install|run|generate|design|plan|summarize|check|review|inspect|make|implement|use|skill|file|folder|script|code|app|website|pdf|docx)\b",
    re.IGNORECASE,
)


def _is_background_worthy(prompt: str, attachments: list[dict[str, Any]]) -> bool:
    trimmed = prompt.strip()
    if attachments:
        return True
    if _TRIVIAL_INLINE_RE.match(trimmed):
        return False
    if len(trimmed) >= 60:
        return True
    if _WORK_VERB_RE.search(trimmed):
        return True
    return len(trimmed.split()) >= 8


def compute_local_num_ctx(max_ram_mb: int) -> int:
    mb = max(512, int(max_ram_mb or 4096))
    if mb <= 1024:
        return 1024
    if mb <= 2048:
        return 2048
    if mb <= 4096:
        return 4096
    if mb <= 8192:
        return 8192
    return 16384


def _read_linux_available_mem_mb() -> int | None:
    try:
        meminfo = Path("/proc/meminfo").read_text(encoding="utf-8")
        for line in meminfo.splitlines():
            if line.startswith("MemAvailable:"):
                kb = int(line.split()[1])
                return kb // 1024
    except Exception:
        return None
    return None


def evaluate_local_ai_guard(
    active_runs: int,
    max_concurrent: int,
    max_ram_mb: int,
    free_mem_mb: int | None = None,
) -> dict[str, Any]:
    safe_concurrent = max(1, min(8, int(max_concurrent or 1)))
    safe_ram_mb = max(512, min(65536, int(max_ram_mb or 4096)))
    if active_runs >= safe_concurrent:
        return {
            "allowed": False,
            "reason": (
                f"Local AI concurrency limit reached ({active_runs}/{safe_concurrent} running). "
                "Wait for the active local run to finish or increase Max Concurrent Local AIs in Settings > General."
            ),
            "num_ctx": compute_local_num_ctx(safe_ram_mb),
        }
    avail = free_mem_mb if free_mem_mb is not None else _read_linux_available_mem_mb()
    if avail is not None and avail < 256:
        return {
            "allowed": False,
            "reason": f"System available memory is critically low ({avail} MB free). Free up RAM before launching a local AI model.",
            "num_ctx": compute_local_num_ctx(safe_ram_mb),
        }
    return {"allowed": True, "num_ctx": compute_local_num_ctx(safe_ram_mb)}


def parse_mention_target(prompt: str, bots: list[dict[str, Any]]) -> dict[str, Any]:
    """Extract an optional leading @BotName directive and match it against active user bots."""
    trimmed = prompt.strip()
    match = re.match(r"^@([a-zA-Z0-9_-]{1,40})\b[:,\s]*(.*)$", trimmed, flags=re.DOTALL)
    if not match:
        return {"target_bot": None, "cleaned_prompt": trimmed}
    handle = match.group(1).lower()
    remainder = match.group(2).strip()
    target = next((b for b in bots if str(b["name"]).lower() == handle), None)
    if not target:
        target = next((b for b in bots if str(b["name"]).lower().startswith(handle)), None)
    if not target:
        return {"target_bot": None, "cleaned_prompt": trimmed}
    return {"target_bot": target, "cleaned_prompt": remainder or trimmed}


OPENROUTER_FREE_PRESETS = [
    {"label": "OpenRouter Auto", "model_id": "openrouter/free"},
    {"label": "Nemotron 3 Ultra 550B", "model_id": "nvidia/nemotron-3-ultra-550b-a55b:free"},
    {"label": "Nemotron 3.5 Lightning", "model_id": "nvidia/nemotron-3.5-lightning:free"},
    {"label": "Recursive Flint v1.0", "model_id": "recursive/flint-v1.0:free"},
]


def detect_provider_config(input_str: str) -> dict[str, Any]:
    """Auto-detect provider configuration from a key prefix, URL, or provider name."""
    raw = input_str.strip()
    lower = raw.lower()
    if raw.startswith("AIza") or "gemini" in lower or "generativelanguage" in lower:
        return {
            "provider_type": "gemini",
            "label": "Gemini Hydrogen",
            "env_var_name": "GEMINI_API_KEY",
            "base_url": "https://generativelanguage.googleapis.com",
            "model_id": "gemini-4-hydrogen",
            "daily_cap": 250,
            "is_free": True,
        }
    if raw.startswith("gsk_") or "groq" in lower:
        return {
            "provider_type": "openai_compat",
            "label": "Groq Llama 3.3",
            "env_var_name": "GROQ_API_KEY",
            "base_url": "https://api.groq.com/openai/v1",
            "model_id": "llama-3.3-70b-versatile",
            "daily_cap": 300,
            "is_free": True,
        }
    if raw.startswith("sk-or-") or "openrouter" in lower:
        return {
            "provider_type": "openai_compat",
            "label": "OpenRouter Auto",
            "env_var_name": "OPENROUTER_API_KEY",
            "base_url": "https://openrouter.ai/api/v1",
            "model_id": "openrouter/free",
            "daily_cap": 200,
            "is_free": True,
        }
    if "11434" in lower or "ollama" in lower:
        return {
            "provider_type": "local",
            "label": "Ollama Local",
            "env_var_name": "",
            "base_url": raw if raw.startswith("http") else "http://127.0.0.1:11434/v1",
            "model_id": "llama3.2:3b",
            "daily_cap": 10000,
            "is_free": True,
        }
    if raw.startswith(("http://", "https://")) or "8080" in lower or "llama" in lower:
        return {
            "provider_type": "local",
            "label": "Local llama.cpp",
            "env_var_name": "",
            "base_url": raw if raw.startswith("http") else "http://127.0.0.1:8080/v1",
            "model_id": "local-model",
            "daily_cap": 10000,
            "is_free": True,
        }
    return {
        "provider_type": "openai_compat",
        "label": "Custom OpenAI Endpoint",
        "env_var_name": "CUSTOM_API_KEY",
        "base_url": "https://api.openai.com/v1",
        "model_id": "gpt-4o-mini",
        "daily_cap": 200,
        "is_free": False,
    }


def select_eligible_provider(
    providers: list[dict[str, Any]],
    preferred_id: int | None,
    strict_free_only: bool,
    now_ms: int | None = None,
    exclude_ids: set[int] | None = None,
    prefer_fast_subagent: bool = False,
) -> dict[str, Any]:
    """Select the highest-priority eligible connection respecting free-only guardrails, caps, and cooldowns."""
    now = now_ms if now_ms is not None else int(time.time() * 1000)
    excluded = exclude_ids or set()

    def is_eligible(p: dict[str, Any]) -> bool:
        if not p.get("enabled", True):
            return False
        if p.get("configured_on_server") is False:
            return False
        if int(p["id"]) in excluded:
            return False
        if strict_free_only and not p.get("is_free", True):
            return False
        if int(p.get("cooldown_until", 0)) > now:
            return False
        if int(p.get("used_today", 0)) >= int(p.get("daily_cap", 1)):
            return False
        return True

    eligible = sorted(
        [p for p in providers if is_eligible(p)],
        key=lambda p: (int(p.get("priority", 10)), int(p["id"])),
    )

    if prefer_fast_subagent:
        fast = next((p for p in eligible if str(p.get("model_id", "")).lower() == SUBAGENT_FAST_MODEL), None)
        if fast:
            return {"provider": fast, "failover_applied": False, "reason": "Fast subagent routing (gemini-3.1-flash-lite)."}

    if preferred_id is not None:
        preferred = next((p for p in providers if int(p["id"]) == int(preferred_id)), None)
        if preferred and is_eligible(preferred):
            return {"provider": preferred, "failover_applied": False, "reason": "Preferred provider active."}

    if not eligible:
        if not any(p.get("enabled") and p.get("configured_on_server") is not False for p in providers):
            return {
                "provider": None,
                "failover_applied": False,
                "reason": "No API key configured yet. Open Settings > API Keys and enter your own API key (or a local Ollama URL).",
            }
        if strict_free_only and any(p.get("enabled") and not p.get("is_free") for p in providers):
            return {
                "provider": None,
                "failover_applied": False,
                "reason": "Strict Free-Only mode blocked paid connections, and all free connections are capped or cooling down.",
            }
        return {
            "provider": None,
            "failover_applied": False,
            "reason": "No enabled connections available (all reached daily caps or active 429 cooldown).",
        }

    return {
        "provider": eligible[0],
        "failover_applied": preferred_id is not None and int(eligible[0]["id"]) != int(preferred_id),
        "reason": "Rotated to next eligible priority provider." if preferred_id is not None else "Selected highest-priority connection.",
    }


def needs_rolling_compaction(total_messages: int, compacted_count: int) -> bool:
    return total_messages > COMPACTION_THRESHOLD and total_messages - compacted_count >= 6


def _is_rate_limit_error(err: Exception) -> bool:
    msg = str(err)
    return bool(re.search(r"\b429\b|RESOURCE_EXHAUSTED|rate limit|quota", msg, flags=re.IGNORECASE))


def _build_tool_declarations(
    db: BotverseDB,
    bot: dict[str, Any],
    all_bots: list[dict[str, Any]],
    local_py_plugins: dict[str, dict[str, Any]],
) -> list[dict[str, Any]]:
    decls: list[dict[str, Any]] = []
    enabled = set(bot.get("tools", []))

    if "files" in enabled:
        decls.extend(
            [
                {
                    "name": "list_workspace_files",
                    "description": "List files and directories inside the active project workspace folder.",
                    "parameters": {
                        "type": "OBJECT",
                        "properties": {
                            "subpath": {"type": "STRING", "description": "Optional relative subdirectory path."},
                        },
                    },
                },
                {
                    "name": "read_workspace_file",
                    "description": "Read a text or source file inside the active project workspace.",
                    "parameters": {
                        "type": "OBJECT",
                        "properties": {
                            "path": {"type": "STRING", "description": "Relative path inside the project workspace."},
                        },
                        "required": ["path"],
                    },
                },
                {
                    "name": "write_workspace_file",
                    "description": "Create or overwrite a text file inside the active project workspace.",
                    "parameters": {
                        "type": "OBJECT",
                        "properties": {
                            "path": {"type": "STRING", "description": "Relative file path inside the workspace."},
                            "content": {"type": "STRING", "description": "Full UTF-8 text content to write."},
                        },
                        "required": ["path", "content"],
                    },
                },
            ]
        )

    if "python_eval" in enabled:
        decls.append(
            {
                "name": "evaluate_math_logic",
                "description": (
                    "Evaluate a pure Python math, statistics, or logic expression via AST sandbox "
                    "(supports +, -, *, /, //, %, **, sqrt, sin, cos, log, round, min, max, sum, mean, median, stdev, pi, e)."
                ),
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "expression": {"type": "STRING", "description": "Safe math or logic expression to evaluate."},
                    },
                    "required": ["expression"],
                },
            }
        )

    if "terminal" in enabled:
        decls.append(
            {
                "name": "inspect_workspace",
                "description": (
                    "Run an allowlisted read-only inspection command inside the workspace. "
                    "Allowed: pwd, ls [dir], tree, cat <file>, head <file>, tail <file>, wc <file>, grep <text> [file]."
                ),
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "command": {"type": "STRING", "description": "Allowlisted read-only command to execute."},
                    },
                    "required": ["command"],
                },
            }
        )

    if "web_search" in enabled:
        decls.append(
            {
                "name": "web_search",
                "description": "Search the public web for up-to-date information using lightweight HTML search.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "query": {"type": "STRING", "description": "Search query keywords."},
                    },
                    "required": ["query"],
                },
            }
        )

    if "fetch_url" in enabled:
        decls.append(
            {
                "name": "fetch_public_url",
                "description": "Fetch a public http/https webpage or docs URL and extract clean readable text.",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "url": {"type": "STRING", "description": "Public https:// or http:// URL."},
                    },
                    "required": ["url"],
                },
            }
        )

    if "browser" in enabled:
        decls.append(
            {
                "name": "virtual_browser",
                "description": (
                    "Render a public webpage inside a headless Lightpanda virtual browser "
                    "(with JavaScript execution, DOM selectors, and structured extraction)."
                ),
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "url": {"type": "STRING", "description": "Public https:// or http:// URL to open."},
                        "mode": {
                            "type": "STRING",
                            "description": "Extraction mode: markdown (default), text, structured, or html.",
                        },
                        "wait_selector": {
                            "type": "STRING",
                            "description": "Optional CSS selector to wait for after JavaScript execution.",
                        },
                        "extract_selector": {
                            "type": "STRING",
                            "description": "Optional CSS selector to extract only a matching DOM element.",
                        },
                    },
                    "required": ["url"],
                },
            }
        )

    if "memory" in enabled:
        decls.extend(
            [
                {
                    "name": "save_memory",
                    "description": "Save an important preference, fact, or decision into SQLite FTS5 long-term memory.",
                    "parameters": {
                        "type": "OBJECT",
                        "properties": {
                            "fact": {"type": "STRING", "description": "Concise factual statement to remember."},
                            "category": {"type": "STRING", "description": "Short category such as architecture or preference."},
                        },
                        "required": ["fact"],
                    },
                },
                {
                    "name": "search_memories",
                    "description": "Search long-term SQLite FTS5 memories using keywords.",
                    "parameters": {
                        "type": "OBJECT",
                        "properties": {
                            "query": {"type": "STRING", "description": "Keywords to search in long-term memory."},
                        },
                        "required": ["query"],
                    },
                },
            ]
        )

    if "delegate" in enabled:
        peers = [str(b["name"]) for b in all_bots if int(b["id"]) != int(bot["id"])]
        if peers:
            decls.append(
                {
                    "name": "delegate_to_bot",
                    "description": f"Delegate a focused sub-task to another user-created specialist bot. Available: {', '.join(peers)}.",
                    "parameters": {
                        "type": "OBJECT",
                        "properties": {
                            "bot_name": {"type": "STRING", "description": f"Exact name of the specialist bot ({', '.join(peers)})."},
                            "task": {"type": "STRING", "description": "Clear sub-task prompt for the specialist."},
                        },
                        "required": ["bot_name", "task"],
                    },
                }
            )

    for plugin in db.list_plugins():
        if not plugin.get("enabled"):
            continue
        decls.append(
            {
                "name": f"plugin_{plugin['name']}",
                "description": plugin["description"] or f"Invoke webhook plugin {plugin['name']}",
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "payload": {"type": "STRING", "description": "JSON or text payload to send."},
                    },
                },
            }
        )

    for py_name, py_meta in local_py_plugins.items():
        decls.append(
            {
                "name": f"pyplugin_{py_name}",
                "description": py_meta["description"],
                "parameters": {
                    "type": "OBJECT",
                    "properties": {
                        "input": {"type": "STRING", "description": "Text or JSON input passed to the local Python plugin."},
                    },
                },
            }
        )

    if list_skill_files():
        decls.extend(
            [
                {
                    "name": "list_skill_files",
                    "description": (
                        "List files and subfolders (scripts/, references/, assets/, templates/, etc.) "
                        "inside an installed Claude/Botverse skill folder."
                    ),
                    "parameters": {
                        "type": "OBJECT",
                        "properties": {
                            "skill_slug": {
                                "type": "STRING",
                                "description": "Installed skill folder slug (e.g. docx, frontend-design).",
                            },
                            "subpath": {
                                "type": "STRING",
                                "description": "Optional relative subdirectory inside the skill folder (e.g. references or scripts).",
                            },
                        },
                        "required": ["skill_slug"],
                    },
                },
                {
                    "name": "read_skill_file",
                    "description": (
                        "Read a helper markdown doc, reference guide, template, or script "
                        "inside an installed Claude/Botverse skill folder."
                    ),
                    "parameters": {
                        "type": "OBJECT",
                        "properties": {
                            "skill_slug": {
                                "type": "STRING",
                                "description": "Installed skill folder slug (e.g. docx, frontend-design).",
                            },
                            "path": {
                                "type": "STRING",
                                "description": "Relative file path inside the skill folder (e.g. FORMS.md, references/guide.md, scripts/run.py).",
                            },
                        },
                        "required": ["skill_slug", "path"],
                    },
                },
            ]
        )

    return decls


def _assemble_system_instruction(
    bot: dict[str, Any],
    workspace_dir: Path,
    verbosity: str,
    rolling_summary: str,
    recalled_memories: list[str],
    skills_markdown: list[str],
    all_bots: list[dict[str, Any]] | None = None,
) -> str:
    style = (
        "Be concise, direct, and structured. Keep answers crisp unless depth is explicitly requested."
        if verbosity == "concise"
        else "Provide thorough, step-by-step explanations with concrete examples and edge cases."
    )
    role_tier = str(bot.get("role_tier") or "Specialist").strip() or "Specialist"
    team_label = str(bot.get("team_label") or "").strip()
    role_tag = f"{role_tier} ({team_label})" if team_label else role_tier

    sections = [
        f'You are "{bot["name"]}", a {role_tag} AI agent inside Botverse.',
        f"Specialist Instructions:\n{bot['system_prompt']}"
        if bot.get("system_prompt")
        else "Respond accurately, clearly, and helpfully.",
        f"Response Style: {style}",
        "Strict Formatting Rule: Never use emojis anywhere in your responses.",
        f"Active Project Workspace: {workspace_dir} (file tools operate strictly inside this directory).",
    ]

    peers = [
        b
        for b in (all_bots or [])
        if int(b["id"]) != int(bot["id"])
        and (bot.get("project_id") is None or b.get("project_id") is None or int(b["project_id"]) == int(bot["project_id"]))
    ]
    hierarchy_lines = [f"Your Role: {role_tier}" + (f" | Team / Squad: {team_label}" if team_label else "")]
    if peers:
        peer_lines = []
        for p in peers:
            p_role = str(p.get("role_tier") or "Specialist").strip() or "Specialist"
            p_team = str(p.get("team_label") or "").strip()
            p_tag = f"{p_role} · {p_team}" if p_team else p_role
            peer_lines.append(f"- @{p['name']} ({p_tag})")
        hierarchy_lines.append("Workspace Team Roster:\n" + "\n".join(peer_lines))
        if role_tier.lower() in ("leader", "subleader"):
            hierarchy_lines.append(
                "Delegation Guidance: As a team lead, coordinate tasks and delegate focused sub-tasks to the appropriate teammates using delegate_to_bot when helpful."
            )
    sections.append("Team Hierarchy & Collaboration:\n" + "\n".join(hierarchy_lines))

    if skills_markdown:
        sections.append(
            "Installed Claude / Botverse Skills (if a skill lists bundled files or subfolders like scripts/, references/, assets/, or templates/, use read_skill_file / list_skill_files to inspect and follow them):\n"
            + "\n\n---\n\n".join(skills_markdown)
        )
    if recalled_memories:
        sections.append("Relevant Long-Term Memories (SQLite FTS5):\n" + "\n".join(recalled_memories))
    if rolling_summary:
        sections.append(f"Earlier Conversation Summary (Compacted):\n{rolling_summary}")
    return "\n\n".join(sections)


def _execute_tool(
    db: BotverseDB,
    name: str,
    args: dict[str, Any],
    bot: dict[str, Any],
    all_bots: list[dict[str, Any]],
    project_id: int,
    workspace_dir: Path,
    depth: int,
    strict_free_only: bool,
    verbosity: str,
    local_py_plugins: dict[str, dict[str, Any]],
) -> dict[str, Any]:
    started = time.monotonic()
    try:
        if name == "list_workspace_files":
            items = list_workspace_files(workspace_dir, str(args.get("subpath", "")))
            result = (
                "Workspace directory is empty."
                if not items
                else "\n".join(
                    f"{'[dir]' if i['isDirectory'] else '[file]'} {i['relativePath']} ({i['size']} bytes)" for i in items
                )
            )
        elif name == "read_workspace_file":
            result = read_workspace_file(workspace_dir, str(args.get("path", "")))
        elif name == "list_skill_files":
            entries = list_skill_folder_entries(str(args.get("skill_slug", "")), str(args.get("subpath", "")))
            result = (
                "Skill folder is empty."
                if not entries
                else "\n".join(
                    f"{'[dir]' if i['isDirectory'] else '[file]'} {i['relativePath']} ({i['size']} bytes)" for i in entries
                )
            )
        elif name == "read_skill_file":
            result = read_skill_folder_file(str(args.get("skill_slug", "")), str(args.get("path", "")))
        elif name == "write_workspace_file":
            out = write_workspace_file(workspace_dir, str(args.get("path", "")), str(args.get("content", "")))
            result = f"Wrote {out['bytes']} bytes to {out['path']}"
        elif name == "evaluate_math_logic":
            result = f"Result: {evaluate_python_ast(str(args.get('expression', '')))}"
        elif name == "inspect_workspace":
            result = run_allowlisted_terminal(workspace_dir, str(args.get("command", "")))
        elif name == "web_search":
            result = lightweight_web_search(str(args.get("query", "")))
        elif name == "fetch_public_url":
            result = browse_with_virtual_browser(str(args.get("url", "")), mode="markdown", max_bytes=6000)
        elif name == "virtual_browser":
            result = browse_with_virtual_browser(
                url=str(args.get("url", "")),
                mode=str(args.get("mode", "markdown")),
                wait_selector=str(args.get("wait_selector", "")),
                extract_selector=str(args.get("extract_selector", "")),
                max_bytes=8000,
            )
        elif name == "save_memory":
            saved = db.add_memory(
                str(args.get("fact", "")),
                str(args.get("category", "general")),
                project_id=project_id,
                bot_id=int(bot["id"]),
            )
            result = f"Saved memory #{saved['id']} [{saved['category']}]: {saved['fact']}"
        elif name == "search_memories":
            matches = db.search_memories_fts(str(args.get("query", "")), limit=6)
            result = (
                "No matching memories found."
                if not matches
                else "\n".join(f"- [{m['category']}] {m['fact']}" for m in matches)
            )
        elif name == "delegate_to_bot":
            if depth >= 2:
                raise RuntimeError("Maximum delegation depth (2) reached.")
            target_name = str(args.get("bot_name", "")).strip().lower()
            target_bot = next(
                (b for b in all_bots if str(b["name"]).lower() == target_name and int(b["id"]) != int(bot["id"])),
                None,
            )
            if not target_bot:
                raise RuntimeError(f'Specialist bot "{args.get("bot_name", "")}" not found.')
            sub = run_single_turn_completion(
                db=db,
                bot=target_bot,
                all_bots=all_bots,
                project_id=project_id,
                workspace_dir=workspace_dir,
                user_prompt=str(args.get("task", "")),
                history_messages=[],
                rolling_summary="",
                attachments=[],
                depth=depth + 1,
                strict_free_only=strict_free_only,
                verbosity=verbosity,
            )
            result = f"[Response from @{target_bot['name']} via {sub['model_trace']}]:\n{sub['text']}"
        elif name.startswith("plugin_"):
            plugin_name = name[len("plugin_") :]
            plugin = next((p for p in db.list_plugins() if p["name"] == plugin_name and p["enabled"]), None)
            if not plugin:
                raise RuntimeError(f'Plugin "{plugin_name}" not found or disabled.')
            safe_url = validate_public_url(plugin["webhook_url"])
            status_code, resp_text = _http_request(
                method=plugin["method"],
                url=safe_url,
                headers={"Content-Type": "application/json"},
                json_body={"payload": args.get("payload", "")} if plugin["method"] == "POST" else None,
                timeout=10.0,
            )
            result = f"Webhook {plugin_name} returned HTTP {status_code}: {resp_text[:2000]}"
        elif name.startswith("pyplugin_"):
            py_name = name[len("pyplugin_") :]
            py_meta = local_py_plugins.get(py_name)
            if not py_meta:
                raise RuntimeError(f'Local Python plugin "{py_name}" not found.')
            result = str(py_meta["run"](args, workspace_dir))[:4000]
        else:
            raise RuntimeError(f"Unknown tool: {name}")

        return {
            "tool": name,
            "args": args,
            "result": result,
            "status": "ok",
            "duration_ms": int((time.monotonic() - started) * 1000),
        }
    except Exception as exc:
        return {
            "tool": name,
            "args": args,
            "result": str(exc),
            "status": "error",
            "duration_ms": int((time.monotonic() - started) * 1000),
        }


def _http_request(
    method: str,
    url: str,
    headers: dict[str, str],
    json_body: dict[str, Any] | None = None,
    timeout: float = 35.0,
) -> tuple[int, str]:
    if httpx is not None:
        with httpx.Client(timeout=timeout) as client:
            resp = client.request(method, url, headers=headers, json=json_body)
            return resp.status_code, resp.text
    raw_data = json.dumps(json_body).encode("utf-8") if json_body is not None else None
    req = Request(url, data=raw_data, headers=headers, method=method)
    try:
        with urlopen(req, timeout=timeout) as resp:
            return resp.status, resp.read().decode("utf-8", errors="replace")
    except HTTPError as err:
        return err.code, err.read().decode("utf-8", errors="replace")


def _call_gemini_generate(
    api_key: str,
    model_id: str,
    system_instruction: str,
    contents: list[dict[str, Any]],
    function_declarations: list[dict[str, Any]],
    verbosity: str,
    max_tokens: int = 0,
) -> dict[str, Any]:
    url = f"https://generativelanguage.googleapis.com/v1beta/models/{model_id}:generateContent"
    payload: dict[str, Any] = {
        "systemInstruction": {"parts": [{"text": system_instruction}]},
        "contents": contents,
    }
    if function_declarations:
        payload["tools"] = [{"functionDeclarations": function_declarations}]
    gen_config: dict[str, Any] = {}
    if re.match(r"^gemini-4-", model_id, flags=re.IGNORECASE):
        gen_config["thinkingConfig"] = {"thinkingLevel": "LOW" if verbosity == "concise" else "MEDIUM"}
    if max_tokens and max_tokens > 0:
        gen_config["maxOutputTokens"] = int(max_tokens)
    if gen_config:
        payload["generationConfig"] = gen_config

    status_code, resp_text = _http_request(
        method="POST",
        url=url,
        headers={
            "Content-Type": "application/json",
            "x-goog-api-key": api_key,
        },
        json_body=payload,
        timeout=45.0,
    )
    if status_code == 429:
        raise RuntimeError("HTTP 429 RESOURCE_EXHAUSTED rate limit exceeded")
    if status_code >= 400:
        raise RuntimeError(f"HTTP {status_code}: {resp_text[:300]}")
    return json.loads(resp_text)


def _to_openai_tools(function_declarations: list[dict[str, Any]]) -> list[dict[str, Any]]:
    """Convert Gemini-style function declarations into OpenAI/OpenRouter tool schemas."""
    def _normalize_schema(node: Any) -> Any:
        if isinstance(node, dict):
            out: dict[str, Any] = {}
            for k, v in node.items():
                if k == "type" and isinstance(v, str):
                    out[k] = v.lower()
                else:
                    out[k] = _normalize_schema(v)
            return out
        if isinstance(node, list):
            return [_normalize_schema(item) for item in node]
        return node

    tools: list[dict[str, Any]] = []
    for decl in function_declarations:
        params = _normalize_schema(decl.get("parameters") or {"type": "object", "properties": {}})
        if "properties" not in params:
            params["properties"] = {}
        tools.append(
            {
                "type": "function",
                "function": {
                    "name": str(decl["name"]),
                    "description": str(decl.get("description") or ""),
                    "parameters": params,
                },
            }
        )
    return tools


def _parse_tool_call_args(raw_args: Any) -> dict[str, Any]:
    if isinstance(raw_args, dict):
        return raw_args
    if isinstance(raw_args, str) and raw_args.strip():
        try:
            parsed = json.loads(raw_args)
            if isinstance(parsed, dict):
                return parsed
        except json.JSONDecodeError:
            return {}
    return {}


def _build_chat_completions_url(raw_base_url: str, is_local: bool = False) -> str:
    trimmed = str(raw_base_url or "").strip().rstrip("/")
    if not trimmed:
        return ""
    if trimmed.lower().endswith("/chat/completions"):
        return trimmed
    parsed = urlparse(trimmed)
    clean_path = (parsed.path or "").rstrip("/")
    if not clean_path and (is_local or parsed.port == 11434 or parsed.hostname in ("localhost", "127.0.0.1")):
        return f"{trimmed}/v1/chat/completions"
    return f"{trimmed}/chat/completions"


def _extract_openai_message_text(content: Any) -> str:
    if isinstance(content, str):
        return content.strip()
    if isinstance(content, list):
        chunks: list[str] = []
        for part in content:
            if isinstance(part, str):
                chunks.append(part)
            elif isinstance(part, dict) and "text" in part:
                chunks.append(str(part.get("text") or ""))
        return "\n".join(chunks).strip()
    return ""


def _format_provider_error(provider_label: str, exc: Exception) -> RuntimeError:
    raw = str(exc)
    if re.search(r"timed out|timeout", raw, flags=re.IGNORECASE):
        return RuntimeError(f'Request to "{provider_label}" timed out. Check your network or local server.')
    if re.search(
        r"connection refused|urlopen error|connecterror|all connection attempts failed|network is unreachable|name or service not known|nodename nor servname",
        raw,
        flags=re.IGNORECASE,
    ):
        return RuntimeError(f'Could not connect to "{provider_label}". Verify the endpoint is reachable and running.')
    if re.search(r"\b(401|403)\b|API_KEY_INVALID|PERMISSION_DENIED|invalid api key|unauthorized", raw, flags=re.IGNORECASE):
        return RuntimeError(
            f'Authentication failed for "{provider_label}". Check your key in Settings > API Keys (api_keys.md).'
        )
    return exc if isinstance(exc, RuntimeError) else RuntimeError(raw)


def _call_openai_compat(
    provider: dict[str, Any],
    api_key: str,
    system_instruction: str,
    history: list[dict[str, str]],
    user_prompt: str,
    default_max_tokens: int = 0,
    local_max_ram_mb: int = 4096,
    local_max_concurrent: int = 1,
    function_declarations: list[dict[str, Any]] | None = None,
    tool_executor: Callable[[str, dict[str, Any]], dict[str, Any]] | None = None,
    tools_used_out: list[dict[str, Any]] | None = None,
    max_tool_rounds: int = 4,
    task_inbox_hook: Callable[[], tuple[str, list[str]]] | None = None,
    task_progress_hook: Callable[[str], None] | None = None,
) -> str:
    global _ACTIVE_LOCAL_AI_RUNS
    is_local = provider["provider_type"] == "local"
    base_url = str(provider.get("base_url", "")).rstrip("/")
    completions_url = _build_chat_completions_url(base_url, is_local=is_local)
    if not completions_url:
        raise RuntimeError(f'Provider "{provider["label"]}" is missing a base URL.')
    headers = {"Content-Type": "application/json"}
    local_num_ctx = 4096

    if is_local:
        if api_key:
            headers["Authorization"] = f"Bearer {api_key}"
        with _LOCAL_AI_LOCK:
            guard = evaluate_local_ai_guard(
                active_runs=_ACTIVE_LOCAL_AI_RUNS,
                max_concurrent=local_max_concurrent,
                max_ram_mb=local_max_ram_mb,
            )
            if not guard["allowed"]:
                raise RuntimeError(guard["reason"])
            local_num_ctx = int(guard["num_ctx"])
            _ACTIVE_LOCAL_AI_RUNS += 1
    elif provider["provider_type"] == "openai_compat":
        if not api_key:
            raise RuntimeError(
                f'No API key entered for "{provider["label"]}". Open Settings > API Keys and paste your own API key.'
            )
        headers["Authorization"] = f"Bearer {api_key}"
        if "openrouter.ai" in base_url:
            headers["HTTP-Referer"] = "http://localhost:3000"
            headers["X-Title"] = "Botverse"

    try:
        messages: list[dict[str, Any]] = [
            {"role": "system", "content": system_instruction},
            *history,
            {"role": "user", "content": user_prompt},
        ]
        max_tokens = int(provider.get("max_tokens") or 0) or int(default_max_tokens or 0)
        openai_tools = (
            _to_openai_tools(function_declarations)
            if (function_declarations and tool_executor is not None)
            else []
        )
        tools_enabled = bool(openai_tools)
        rounds = max(1, int(max_tool_rounds)) if tools_enabled else 1
        last_text = ""

        for round_idx in range(rounds):
            if task_inbox_hook is not None:
                signal, inbox_notes = task_inbox_hook()
                if signal == "stop":
                    raise _TaskStoppedError("Stopped by user.")
                if inbox_notes:
                    joined_notes = "\n".join(f"- {n}" for n in inbox_notes)
                    messages.append({"role": "user", "content": f"[User Mid-Task Steering Update]:\n{joined_notes}"})
                    if task_progress_hook is not None:
                        task_progress_hook(f"Applying user update: {inbox_notes[-1][:80]}")

            if task_progress_hook is not None:
                task_progress_hook(f"Round {round_idx + 1}: Calling {provider['label']}...")

            req_body: dict[str, Any] = {"model": provider["model_id"], "messages": messages}
            if max_tokens > 0:
                req_body["max_tokens"] = max_tokens
            if is_local:
                req_body["options"] = {"num_ctx": local_num_ctx}
            if tools_enabled and openai_tools and (rounds == 1 or round_idx < rounds - 1):
                req_body["tools"] = openai_tools
                req_body["tool_choice"] = "auto"

            status_code, resp_text = _http_request(
                method="POST",
                url=completions_url,
                headers=headers,
                json_body=req_body,
                timeout=35.0,
            )

            # Fallback gracefully if a specific OpenRouter/local model does not support tool calling
            if (
                tools_enabled
                and round_idx == 0
                and status_code in (400, 422)
                and re.search(r"tool|function", resp_text, flags=re.IGNORECASE)
            ):
                tools_enabled = False
                req_body.pop("tools", None)
                req_body.pop("tool_choice", None)
                status_code, resp_text = _http_request(
                    method="POST",
                    url=completions_url,
                    headers=headers,
                    json_body=req_body,
                    timeout=35.0,
                )

            if status_code == 429:
                raise RuntimeError("HTTP 429 rate limit exceeded")
            if status_code >= 400:
                raise RuntimeError(f"HTTP {status_code}: {resp_text[:280]}")

            data = json.loads(resp_text)
            choices = data.get("choices") or []
            if not choices:
                return last_text or "No response text returned by provider."

            message = choices[0].get("message") or {}
            content_raw = message.get("content")
            content_text = _extract_openai_message_text(content_raw)
            if content_text:
                last_text = content_text

            tool_calls = message.get("tool_calls") or []
            if tool_calls and tool_executor is not None and tools_enabled and round_idx < rounds - 1:
                messages.append(
                    {
                        "role": "assistant",
                        "content": content_raw if isinstance(content_raw, str) else content_text,
                        "tool_calls": tool_calls,
                    }
                )
                for idx, call in enumerate(tool_calls):
                    fn = call.get("function") or {}
                    fn_name = str(fn.get("name") or "unknown")
                    fn_args = _parse_tool_call_args(fn.get("arguments"))
                    if task_progress_hook is not None:
                        task_progress_hook(f"Step {round_idx + 1}: {fn_name}")
                    record = tool_executor(fn_name, fn_args)
                    if tools_used_out is not None:
                        tools_used_out.append(record)
                    messages.append(
                        {
                            "role": "tool",
                            "tool_call_id": str(call.get("id") or f"call_{round_idx}_{idx}"),
                            "name": fn_name,
                            "content": json.dumps({"output": record["result"], "status": record["status"]}),
                        }
                    )
                continue

            return content_text or last_text or "No response text returned by provider."

        return last_text or "Completed tool calls without text output."
    finally:
        if is_local:
            with _LOCAL_AI_LOCK:
                _ACTIVE_LOCAL_AI_RUNS = max(0, _ACTIVE_LOCAL_AI_RUNS - 1)


def run_single_turn_completion(
    db: BotverseDB,
    bot: dict[str, Any],
    all_bots: list[dict[str, Any]],
    project_id: int,
    workspace_dir: Path,
    user_prompt: str,
    history_messages: list[dict[str, Any]],
    rolling_summary: str,
    attachments: list[dict[str, Any]],
    depth: int,
    strict_free_only: bool,
    verbosity: str,
    default_max_tokens: int = 0,
    local_max_ram_mb: int = 4096,
    local_max_concurrent: int = 1,
    task_id: int | None = None,
) -> dict[str, Any]:
    skills_markdown: list[str] = []
    for s in list_skill_files():
        header = (
            f"[Skill: {s['title']} ({s['filename']})"
            + (f" — {s['description']}" if s.get("description") else "")
            + "]"
        )
        bundled = s.get("files") or []
        file_list = (
            f'\nBundled folder files (slug="{s["filename"]}"): {", ".join(bundled[:60])}'
            if bundled
            else ""
        )
        skills_markdown.append(f"{header}{file_list}\n{str(s['content'])[:6000]}")
    recalled_memories = [f"- [{m['category']}] {m['fact']}" for m in db.search_memories_fts(user_prompt, limit=5)]
    system_instruction = _assemble_system_instruction(
        bot=bot,
        workspace_dir=workspace_dir,
        verbosity=verbosity,
        rolling_summary=rolling_summary,
        recalled_memories=recalled_memories,
        skills_markdown=skills_markdown,
        all_bots=all_bots,
    )
    local_py_plugins = load_local_python_plugins()

    attempted_ids: set[int] = set()
    last_error: Exception | None = None
    started = time.monotonic()

    for _ in range(4):
        if task_id is not None:
            sig, _notes = db.drain_task_inbox(task_id)
            if sig == "stop":
                raise _TaskStoppedError("Stopped by user.")

        providers = db.list_providers()
        selection = select_eligible_provider(
            providers=providers,
            preferred_id=bot.get("provider_id"),
            strict_free_only=strict_free_only,
            exclude_ids=attempted_ids,
            prefer_fast_subagent=depth > 0,
        )
        provider = selection["provider"]
        if not provider:
            raise last_error or RuntimeError(selection["reason"])

        attempted_ids.add(int(provider["id"]))
        api_key = db.get_provider_secret(int(provider["id"]))

        try:
            tools_used: list[dict[str, Any]] = []
            final_text = ""

            if provider["provider_type"] == "gemini":
                if not api_key:
                    raise RuntimeError(
                        f'No API key entered for "{provider["label"]}". Open Settings > API Keys and paste your own API key.'
                    )
                fn_decls = _build_tool_declarations(db, bot, all_bots, local_py_plugins)
                recent_history = history_messages[-COMPACTION_KEEP_RECENT:]
                contents: list[dict[str, Any]] = [
                    {"role": "user" if m["role"] == "user" else "model", "parts": [{"text": m["content"]}]}
                    for m in recent_history
                ]

                current_parts: list[dict[str, Any]] = []
                for att in attachments:
                    if att.get("base64Data") and att.get("mimeType") == "application/pdf":
                        pdf_text = extract_pdf_base64_text(str(att["base64Data"]))
                        current_parts.append({"text": f"[Attached PDF: {att.get('name', 'document.pdf')}]\n{pdf_text}"})
                    elif att.get("textContent"):
                        current_parts.append(
                            {"text": f"[Attached file: {att.get('name', 'file')}]\n{str(att['textContent'])[:24000]}"}
                        )
                current_parts.append({"text": user_prompt})
                contents.append({"role": "user", "parts": current_parts})

                effective_max_tokens = int(provider.get("max_tokens") or 0) or int(default_max_tokens or 0)
                max_gemini_rounds = 4
                for round_idx in range(max_gemini_rounds):
                    if task_id is not None:
                        signal, inbox_notes = db.drain_task_inbox(task_id)
                        if signal == "stop":
                            raise _TaskStoppedError("Stopped by user.")
                        if inbox_notes:
                            joined_notes = "\n".join(f"- {n}" for n in inbox_notes)
                            contents.append(
                                {
                                    "role": "user",
                                    "parts": [{"text": f"[User Mid-Task Steering Update]:\n{joined_notes}"}],
                                }
                            )
                            db.update_task_progress(task_id, f"Applying user update: {inbox_notes[-1][:80]}")
                        db.update_task_progress(task_id, f"Round {round_idx + 1}: Calling {provider['label']}...")

                    allow_tools_this_round = bool(fn_decls) and round_idx < max_gemini_rounds - 1
                    data = _call_gemini_generate(
                        api_key=api_key,
                        model_id=provider["model_id"],
                        system_instruction=system_instruction,
                        contents=contents,
                        function_declarations=fn_decls if allow_tools_this_round else [],
                        verbosity=verbosity,
                        max_tokens=effective_max_tokens,
                    )
                    candidates = data.get("candidates") or []
                    model_content = candidates[0].get("content") if candidates else None
                    parts = (model_content or {}).get("parts") or []
                    fn_calls = [p["functionCall"] for p in parts if "functionCall" in p]

                    if fn_calls and model_content and round_idx < max_gemini_rounds - 1:
                        contents.append(model_content)
                        resp_parts: list[dict[str, Any]] = []
                        for call in fn_calls:
                            tool_name = str(call.get("name", "unknown"))
                            if task_id is not None:
                                db.update_task_progress(task_id, f"Step {round_idx + 1}: {tool_name}")
                            record = _execute_tool(
                                db=db,
                                name=tool_name,
                                args=call.get("args") or {},
                                bot=bot,
                                all_bots=all_bots,
                                project_id=project_id,
                                workspace_dir=workspace_dir,
                                depth=depth,
                                strict_free_only=strict_free_only,
                                verbosity=verbosity,
                                local_py_plugins=local_py_plugins,
                            )
                            tools_used.append(record)
                            resp_parts.append(
                                {
                                    "functionResponse": {
                                        "name": tool_name,
                                        "response": {"output": record["result"], "status": record["status"]},
                                    }
                                }
                            )
                        contents.append({"role": "user", "parts": resp_parts})
                        continue

                    text_chunks = [str(p.get("text", "")) for p in parts if "text" in p]
                    final_text = "\n".join(c for c in text_chunks if c).strip() or "Completed without text output."
                    break
            else:
                fn_decls = _build_tool_declarations(db, bot, all_bots, local_py_plugins)
                att_blocks: list[str] = []
                for att in attachments:
                    if att.get("base64Data") and att.get("mimeType") == "application/pdf":
                        att_blocks.append(f"[Attached PDF: {att.get('name', 'doc.pdf')}]\n{extract_pdf_base64_text(str(att['base64Data']))}")
                    elif att.get("textContent"):
                        att_blocks.append(f"[Attached file: {att.get('name', 'file')}]\n{str(att['textContent'])[:12000]}")
                combined_prompt = ("\n\n".join(att_blocks) + "\n\n" + user_prompt) if att_blocks else user_prompt
                recent = [
                    {"role": m["role"], "content": m["content"]}
                    for m in history_messages[-COMPACTION_KEEP_RECENT:]
                ]
                final_text = _call_openai_compat(
                    provider,
                    api_key,
                    system_instruction,
                    recent,
                    combined_prompt,
                    default_max_tokens=default_max_tokens,
                    local_max_ram_mb=local_max_ram_mb,
                    local_max_concurrent=local_max_concurrent,
                    function_declarations=fn_decls,
                    tool_executor=lambda tool_name, tool_args: _execute_tool(
                        db=db,
                        name=tool_name,
                        args=tool_args,
                        bot=bot,
                        all_bots=all_bots,
                        project_id=project_id,
                        workspace_dir=workspace_dir,
                        depth=depth,
                        strict_free_only=strict_free_only,
                        verbosity=verbosity,
                        local_py_plugins=local_py_plugins,
                    ),
                    tools_used_out=tools_used,
                    task_inbox_hook=(lambda: db.drain_task_inbox(task_id)) if task_id is not None else None,
                    task_progress_hook=(lambda note: db.update_task_progress(task_id, note)) if task_id is not None else None,
                )

            db.increment_provider_usage(int(provider["id"]))
            elapsed_ms = int((time.monotonic() - started) * 1000)
            failover_tag = " · Failover" if selection["failover_applied"] else ""
            trace = f"{provider['label']} ({provider['model_id']}){failover_tag} · {elapsed_ms}ms"
            return {"text": final_text, "tools_used": tools_used, "model_trace": trace, "provider": provider}
        except _TaskStoppedError:
            raise
        except Exception as exc:
            last_error = _format_provider_error(str(provider["label"]), exc)
            if _is_rate_limit_error(exc):
                db.set_provider_cooldown(int(provider["id"]), 60_000)
                continue
            continue

    raise last_error or RuntimeError("All eligible connections failed.")


def maybe_compact_conversation(db: BotverseDB, chat_id: int, provider: dict[str, Any]) -> None:
    chat = db.get_chat(chat_id)
    if not chat:
        return
    messages = db.list_messages(chat_id)
    if not needs_rolling_compaction(len(messages), int(chat["compacted_count"])):
        return
    to_compact = messages[: len(messages) - COMPACTION_KEEP_RECENT]
    transcript = "\n".join(
        f"{'User' if m['role'] == 'user' else m.get('sender_bot_name') or 'Assistant'}: {str(m['content'])[:400]}"
        for m in to_compact
    )
    if provider["provider_type"] != "gemini":
        return
    api_key = db.get_provider_secret(int(provider["id"]))
    if not api_key:
        return
    try:
        prompt = (
            "Compress the following conversation history into 4 to 6 concise factual bullet points "
            "preserving decisions, files modified, and open tasks. Do not use emojis.\n\n"
            f"Previous summary:\n{chat.get('rolling_summary') or 'None'}\n\nTurns to compact:\n{transcript}"
        )
        data = _call_gemini_generate(
            api_key=api_key,
            model_id=SUBAGENT_FAST_MODEL,
            system_instruction="Produce a concise factual summary without emojis.",
            contents=[{"role": "user", "parts": [{"text": prompt}]}],
            function_declarations=[],
            verbosity="concise",
        )
        parts = ((data.get("candidates") or [{}])[0].get("content") or {}).get("parts") or []
        summary = "\n".join(str(p.get("text", "")) for p in parts if "text" in p).strip()
        if summary:
            db.update_chat_summary(chat_id, summary, len(to_compact))
    except Exception:
        pass


def handle_chat_turn(
    db: BotverseDB,
    chat_id: int,
    active_bot_id: int,
    project_id: int,
    prompt: str,
    attachments: list[dict[str, Any]] | None = None,
    allow_background: bool = True,
) -> dict[str, Any]:
    workspace_bots = db.list_bots(project_id=project_id)
    active_bot = next((b for b in workspace_bots if int(b["id"]) == int(active_bot_id)), None)
    if not active_bot:
        active_bot = next((b for b in db.list_bots() if int(b["id"]) == int(active_bot_id)), None)
        if active_bot:
            workspace_bots = [*workspace_bots, active_bot]
    if not active_bot:
        raise ValueError("Selected agent does not exist.")
    project = db.get_project(project_id)
    if not project:
        raise ValueError("Active project workspace not found.")
    chat = db.get_chat(chat_id)
    if not chat:
        raise ValueError("Conversation thread not found.")

    atts = attachments or []
    prior_messages = db.list_messages(chat_id)
    user_msg = db.insert_message(
        chat_id=chat_id,
        role="user",
        content=prompt,
        attachments=[{"name": a.get("name", ""), "mimeType": a.get("mimeType", ""), "size": int(a.get("size", 0))} for a in atts],
    )

    mention = parse_mention_target(prompt, workspace_bots)
    routed_bot = mention["target_bot"] or active_bot
    effective_prompt = mention["cleaned_prompt"] if mention["target_bot"] else prompt

    # Fast chat dispatcher: if a background task is already running on this thread, handle status/stop/steering without blocking!
    running = db.get_running_task_for_chat(chat_id)
    if running:
        if _STOP_COMMAND_RE.match(effective_prompt):
            updated_task = db.request_task_stop(int(running["id"])) or running
            assistant_msg = db.insert_message(
                chat_id=chat_id,
                role="assistant",
                content=f"Stopping Task #{running['id']} after the current step finishes.",
                sender_bot_id=int(routed_bot["id"]),
                sender_bot_name=str(routed_bot["name"]),
                model_trace="Task Control",
            )
            return {
                "userMessage": user_msg,
                "assistantMessage": assistant_msg,
                "routedBot": routed_bot,
                "activeTask": updated_task,
                "background": True,
                "providers": db.list_providers(),
                "bots": db.list_bots(),
                "memoryCount": db.count_memories(),
            }
        if _STATUS_QUERY_RE.match(effective_prompt):
            progress = running.get("progress_note") or "Working in background..."
            assistant_msg = db.insert_message(
                chat_id=chat_id,
                role="assistant",
                content=f"Task #{running['id']} is running.\nCurrent step: {progress}\nGoal: {running['goal']}",
                sender_bot_id=int(routed_bot["id"]),
                sender_bot_name=str(routed_bot["name"]),
                model_trace="Task Status",
            )
            return {
                "userMessage": user_msg,
                "assistantMessage": assistant_msg,
                "routedBot": routed_bot,
                "activeTask": running,
                "background": True,
                "providers": db.list_providers(),
                "bots": db.list_bots(),
                "memoryCount": db.count_memories(),
            }
        updated_task = db.append_task_inbox_note(int(running["id"]), effective_prompt) or running
        assistant_msg = db.insert_message(
            chat_id=chat_id,
            role="assistant",
            content=f"Sent update to running Task #{running['id']} — applying on the next step.",
            sender_bot_id=int(routed_bot["id"]),
            sender_bot_name=str(routed_bot["name"]),
            model_trace="Task Inbox",
        )
        return {
            "userMessage": user_msg,
            "assistantMessage": assistant_msg,
            "routedBot": routed_bot,
            "activeTask": updated_task,
            "background": True,
            "providers": db.list_providers(),
            "bots": db.list_bots(),
            "memoryCount": db.count_memories(),
        }

    settings = db.get_settings()

    if allow_background and _is_background_worthy(effective_prompt, atts):
        task = db.create_active_task(int(routed_bot["id"]), chat_id, project_id, effective_prompt)
        assistant_msg = db.insert_message(
            chat_id=chat_id,
            role="assistant",
            content=(
                f"On it (Task #{task['id']}). Working in the background — "
                "ask for status, send steering notes, or say stop anytime."
            ),
            sender_bot_id=int(routed_bot["id"]),
            sender_bot_name=str(routed_bot["name"]),
            model_trace="Background Dispatch",
        )

        def _worker() -> None:
            tid = int(task["id"])
            try:
                completion = run_single_turn_completion(
                    db=db,
                    bot=routed_bot,
                    all_bots=workspace_bots,
                    project_id=project_id,
                    workspace_dir=Path(project["workspace_path"]),
                    user_prompt=effective_prompt,
                    history_messages=prior_messages,
                    rolling_summary=chat["rolling_summary"],
                    attachments=atts,
                    depth=0,
                    strict_free_only=settings["strict_free_only"],
                    verbosity=settings["verbosity"],
                    default_max_tokens=int(settings.get("max_output_tokens") or 0),
                    local_max_ram_mb=int(settings.get("local_max_ram_mb") or 4096),
                    local_max_concurrent=int(settings.get("local_max_concurrent") or 1),
                    task_id=tid,
                )
                db.finish_active_task(tid, "done", completion["text"], completion["model_trace"])
                db.insert_message(
                    chat_id=chat_id,
                    role="assistant",
                    content=completion["text"],
                    sender_bot_id=int(routed_bot["id"]),
                    sender_bot_name=str(routed_bot["name"]),
                    tools_used=completion["tools_used"],
                    model_trace=completion["model_trace"],
                )
                maybe_compact_conversation(db, chat_id, completion["provider"])
            except _TaskStoppedError:
                db.finish_active_task(tid, "stopped", "Stopped by user request.", "Task Stopped")
                db.insert_message(
                    chat_id=chat_id,
                    role="assistant",
                    content=f"Stopped Task #{tid}.",
                    sender_bot_id=int(routed_bot["id"]),
                    sender_bot_name=str(routed_bot["name"]),
                    model_trace="Task Stopped",
                )
            except Exception as exc:
                err_text = str(exc)
                db.finish_active_task(tid, "error", err_text, "Task Error")
                db.insert_message(
                    chat_id=chat_id,
                    role="assistant",
                    content=f"Task #{tid} failed: {err_text}",
                    sender_bot_id=int(routed_bot["id"]),
                    sender_bot_name=str(routed_bot["name"]),
                    model_trace="Task Error",
                )

        threading.Thread(target=_worker, name=f"botverse-task-{task['id']}", daemon=True).start()
        return {
            "userMessage": user_msg,
            "assistantMessage": assistant_msg,
            "routedBot": routed_bot,
            "activeTask": task,
            "background": True,
            "providers": db.list_providers(),
            "bots": db.list_bots(),
            "memoryCount": db.count_memories(),
        }

    completion = run_single_turn_completion(
        db=db,
        bot=routed_bot,
        all_bots=workspace_bots,
        project_id=project_id,
        workspace_dir=Path(project["workspace_path"]),
        user_prompt=effective_prompt,
        history_messages=prior_messages,
        rolling_summary=chat["rolling_summary"],
        attachments=atts,
        depth=0,
        strict_free_only=settings["strict_free_only"],
        verbosity=settings["verbosity"],
        default_max_tokens=int(settings.get("max_output_tokens") or 0),
        local_max_ram_mb=int(settings.get("local_max_ram_mb") or 4096),
        local_max_concurrent=int(settings.get("local_max_concurrent") or 1),
    )

    assistant_msg = db.insert_message(
        chat_id=chat_id,
        role="assistant",
        content=completion["text"],
        sender_bot_id=int(routed_bot["id"]),
        sender_bot_name=str(routed_bot["name"]),
        tools_used=completion["tools_used"],
        model_trace=completion["model_trace"],
    )

    maybe_compact_conversation(db, chat_id, completion["provider"])

    return {
        "userMessage": user_msg,
        "assistantMessage": assistant_msg,
        "routedBot": routed_bot,
        "activeTask": None,
        "background": False,
        "providers": db.list_providers(),
        "bots": db.list_bots(),
        "memoryCount": db.count_memories(),
    }


def run_scheduled_routine_prompt(db: BotverseDB, bot_id: int, project_id: int, prompt: str) -> str:
    workspace_bots = db.list_bots(project_id=project_id)
    bot = next((b for b in workspace_bots if int(b["id"]) == int(bot_id)), None)
    if not bot:
        bot = next((b for b in db.list_bots() if int(b["id"]) == int(bot_id)), None)
        if bot:
            workspace_bots = [*workspace_bots, bot]
    project = db.get_project(project_id)
    if not bot or not project:
        raise ValueError("Routine bot or project no longer exists.")
    settings = db.get_settings()
    result = run_single_turn_completion(
        db=db,
        bot=bot,
        all_bots=workspace_bots,
        project_id=project_id,
        workspace_dir=Path(project["workspace_path"]),
        user_prompt=prompt,
        history_messages=[],
        rolling_summary="",
        attachments=[],
        depth=0,
        strict_free_only=settings["strict_free_only"],
        verbosity=settings["verbosity"],
        default_max_tokens=int(settings.get("max_output_tokens") or 0),
        local_max_ram_mb=int(settings.get("local_max_ram_mb") or 4096),
        local_max_concurrent=int(settings.get("local_max_concurrent") or 1),
    )
    return result["text"]


def test_provider_connection(db: BotverseDB, provider: dict[str, Any]) -> dict[str, Any]:
    started = time.monotonic()
    try:
        api_key = db.get_provider_secret(int(provider["id"]))
        settings = db.get_settings()
        if provider["provider_type"] == "gemini":
            if not api_key:
                raise RuntimeError(
                    f'No API key entered for "{provider["label"]}". Open Settings > API Keys and paste your own API key.'
                )
            data = _call_gemini_generate(
                api_key=api_key,
                model_id=provider["model_id"],
                system_instruction="Reply concisely without emojis.",
                contents=[{"role": "user", "parts": [{"text": "Reply with exactly the word READY."}]}],
                function_declarations=[],
                verbosity="concise",
            )
            parts = ((data.get("candidates") or [{}])[0].get("content") or {}).get("parts") or []
            reply = " ".join(str(p.get("text", "")) for p in parts if "text" in p).strip() or "OK"
        else:
            reply = _call_openai_compat(
                provider,
                api_key,
                "Reply concisely.",
                [],
                "Reply with READY.",
                local_max_ram_mb=int(settings.get("local_max_ram_mb") or 4096),
                local_max_concurrent=int(settings.get("local_max_concurrent") or 1),
            )
        return {
            "ok": True,
            "latencyMs": int((time.monotonic() - started) * 1000),
            "message": f"Connected ({provider['model_id']}): {reply[:60]}",
        }
    except Exception as exc:
        formatted = _format_provider_error(str(provider["label"]), exc)
        return {
            "ok": False,
            "latencyMs": int((time.monotonic() - started) * 1000),
            "message": str(formatted),
        }
