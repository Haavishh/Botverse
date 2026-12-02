"""Zero-latency, synchronous Complexity & Tool Selector for Botverse.

Classifies incoming requests in <1ms using pure Python stdlib AST and regex heuristics
with zero extra LLM calls and zero external dependencies.
"""

from __future__ import annotations

import ast
import math
import operator
import re
import statistics
import time
from typing import Any, Sequence

TIER_TRIVIAL = "trivial"
TIER_STANDARD = "standard"
TIER_DEEP = "deep_reasoning"

SELECTED_TIER_TRIVIAL = "trivial"
SELECTED_TIER_STANDARD = "standard"
SELECTED_TIER_DEEP = "deep"

MODEL_HYDROGEN = "gemini-4-hydrogen"
MODEL_FLASH_LITE = "gemini-3.1-flash-lite"
MODEL_NEON = "gemini-4-neon"
MODEL_CARBON = "gemini-4-carbon"

_GREETING_RE = re.compile(
    r"^(?:hi+|hello+|hey+|yo+|sup|hiya|howdy|bro|bruh|ok|okay|k|kk|thanks|thank\s+you|thx|ty|"
    r"cool|nice|great|awesome|got\s+it|bye|goodbye|cya|gm|gn|"
    r"good\s+(?:morning|afternoon|evening|night)|yes|no|yep|nope|sure)"
    r"(?:[\s,]+(?:bro|man|dude|team|bot|there|friend|all|everyone))?[!?.~\s]*$",
    re.IGNORECASE,
)

_MATH_PREFIX_RE = re.compile(
    r"^(?:what(?:'s|\s+is)|calc(?:ulate)?|eval(?:uate)?|compute|solve)?\s*(.+?)\s*(?:=\s*\?|\?|=)?$",
    re.IGNORECASE,
)

_CODE_BLOCK_RE = re.compile(r"```[\s\S]*?```|~~~[\s\S]*?~~~")

_DEEP_REASONING_RE = re.compile(
    r"\b(?:refactor|multi[\s-]?file|multifile|cross[\s-]?file|across\s+files|architecture|architectural|"
    r"system\s+design|security|vulnerability|vulnerabilities|exploit|xss|csrf|ssrf|sql\s+injection|"
    r"encryption|threat\s+model|audit|debug(?:ging)?|stack\s*trace|traceback|root\s+cause|"
    r"race\s+condition|deadlock|memory\s+leak|database\s+migration|schema\s+design|concurrency|"
    r"end[\s-]to[\s-]end|full[\s-]stack)\b",
    re.IGNORECASE,
)

_MULTI_STEP_RE = re.compile(
    r"\b(?:step[\s-]by[\s-]step|and\s+then|after\s+that|followed\s+by|phase\s+\d+|"
    r"multiple\s+steps|multi[\s-]step|requirements?:|constraints?:)\b",
    re.IGNORECASE,
)

_NUMBERED_STEPS_RE = re.compile(r"(?:^|\n)\s*(?:\d+\.|[-*])\s+\S+", re.MULTILINE)

_LEADER_PLANNING_RE = re.compile(
    r"\b(?:plan|coordinate|delegate|roadmap|strategy|prioritize|lead|orchestrate|"
    r"break\s+down|breakdown|assign|architect|approve|synthesize|workflow|rollout|sprint|milestone)\b",
    re.IGNORECASE,
)

_FRAMEWORK_JS_NAME_RE = re.compile(
    r"\b(?:node|react|vue|next|nuxt|three|express|angular|d3|chart|p5|anime|alpine|solid)\.js\b",
    re.IGNORECASE,
)

_FILE_PATH_OR_EXT_RE = re.compile(
    r"(?:[a-zA-Z0-9_.-]+/[a-zA-Z0-9_./-]+|"
    r"\b[a-zA-Z0-9_.-]+\.(?:py|ts|tsx|js|jsx|json|md|html|css|yml|yaml|toml|sh|sql|txt|rs|go|java|cpp|c|h)\b)",
    re.IGNORECASE,
)

_TOOL_INTENT_PATTERNS: dict[str, re.Pattern[str]] = {
    "file_ops": re.compile(
        r"(?:\b(?:file|files|folder|folders|dir|directory|directories|workspace|repo|repository|"
        r"read|write|edit|patch|modify|update|save|create|delete|rename|typo|bug|fix|code|"
        r"script|function|class|module|component|import|export|package|library|libraries|npm|pypi|"
        r"diff|line\s+\d+|snippet|source)\b|"
        r"[a-zA-Z0-9_.-]+/[a-zA-Z0-9_./-]+|"
        r"\b[a-zA-Z0-9_.-]+\.(?:py|ts|tsx|js|jsx|json|md|html|css|yml|yaml|toml|sh|sql|txt|rs|go)\b)",
        re.IGNORECASE,
    ),
    "web_search": re.compile(
        r"\b(?:search|web|online|internet|latest|current|today|recent|news|release|version|"
        r"look\s*up|lookup|docs|documentation|changelog|price|weather|stock|compare\s+online)\b",
        re.IGNORECASE,
    ),
    "fetch_url": re.compile(
        r"(?:https?://\S+|\b(?:fetch|url|link|webpage|web\s+page|scrape|read\s+page|endpoint)\b)",
        re.IGNORECASE,
    ),
    "browser": re.compile(
        r"\b(?:browser|lightpanda|render|dom|click|selector|css\s+selector|open\s+site|headless|screenshot)\b",
        re.IGNORECASE,
    ),
    "python_eval": re.compile(
        r"(?:\d+\s*(?:\*\*|//|[+\-*/%^])\s*\d+|"
        r"\b(?:calculate|compute|math|arithmetic|equation|formula|percent|percentage|statistics|"
        r"sum|mean|median|stdev|average|sqrt|evaluate\s+expression)\b)",
        re.IGNORECASE,
    ),
    "terminal": re.compile(
        r"\b(?:terminal|shell|bash|cmd|command|cli|grep|ls|pwd|tree|wc|cat|pytest|unittest|"
        r"npm\s+test|npm\s+run|tsc|build|compile|execute|exit\s+code|stdout|stderr|logs)\b",
        re.IGNORECASE,
    ),
    "memory": re.compile(
        r"\b(?:remember|memory|memories|recall|preference|preferences|convention|earlier\s+decision|"
        r"save\s+note|don't\s+forget|knowledge|knowledge\s*base|local\s+info|system\s+info|"
        r"hardware|os\s+version|environment\s+info)\b",
        re.IGNORECASE,
    ),
    "delegate": re.compile(
        r"(?:@[a-zA-Z0-9_-]{2,40}\b|\b(?:delegate|assign|teammate|specialist|hand\s*off|handoff|coordinate\s+with)\b)",
        re.IGNORECASE,
    ),
}

_CANONICAL_TOOL_ALIASES: dict[str, str] = {
    "files": "file_ops",
    "file": "file_ops",
    "file_ops": "file_ops",
    "fileops": "file_ops",
    "fs": "file_ops",
    "filesystem": "file_ops",
    "workspace_files": "file_ops",
    "web_search": "web_search",
    "search": "web_search",
    "google_search": "web_search",
    "fetch_url": "fetch_url",
    "fetch": "fetch_url",
    "http_fetch": "fetch_url",
    "browser": "browser",
    "virtual_browser": "browser",
    "lightpanda": "browser",
    "python_eval": "python_eval",
    "math": "python_eval",
    "math_eval": "python_eval",
    "calculator": "python_eval",
    "terminal": "terminal",
    "shell": "terminal",
    "bash": "terminal",
    "cmd": "terminal",
    "memory": "memory",
    "memories": "memory",
    "fts": "memory",
    "delegate": "delegate",
    "delegate_to_bot": "delegate",
    "delegation": "delegate",
}

_AST_BINOPS: dict[type[ast.operator], Any] = {
    ast.Add: operator.add,
    ast.Sub: operator.sub,
    ast.Mult: operator.mul,
    ast.Div: operator.truediv,
    ast.FloorDiv: operator.floordiv,
    ast.Mod: operator.mod,
    ast.Pow: lambda a, b: a ** b if abs(b) <= 1000 else (_ for _ in ()).throw(ValueError("Exponent too large.")),
}

_AST_UNARYOPS: dict[type[ast.unaryop], Any] = {
    ast.UAdd: operator.pos,
    ast.USub: operator.neg,
}

_AST_CONSTANTS: dict[str, float] = {
    "pi": math.pi,
    "e": math.e,
    "tau": math.tau,
}

_AST_FUNCS: dict[str, Any] = {
    "abs": abs,
    "round": round,
    "min": min,
    "max": max,
    "sum": sum,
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
}


def evaluate_safe_local_math(text: str) -> str | None:
    """Safely evaluate a pure arithmetic expression via Python AST without calling any API."""
    raw = str(text or "").strip()
    if not raw or len(raw) > 220 or "\n" in raw or "`" in raw:
        return None
    stripped_eq = re.sub(r"\s*=\s*\??\s*$", "", raw)
    if "=" in stripped_eq:
        return None
    if re.search(r"\.[a-zA-Z_]", raw) or any(tok in raw for tok in ("__", "import", ";", "[", "]", "{", "}")):
        return None

    m = _MATH_PREFIX_RE.match(raw)
    candidate = (m.group(1) if m else raw).strip()
    if not candidate:
        return None
    # Require at least one numeric digit or math constant/call and disallow multi-word prose
    if not re.search(r"\d", candidate) and not re.search(r"\b(?:pi|e|tau|sqrt|sin|cos|tan|log|abs|round|pow|mean)\b", candidate):
        return None
    # Normalize caret '^' used for exponentiation only in clean math expressions without spaces around words
    candidate_py = candidate.replace("^", "**")
    try:
        tree = ast.parse(candidate_py, mode="eval")
    except SyntaxError:
        return None

    has_computation = False

    def _eval(node: ast.AST) -> Any:
        nonlocal has_computation
        if isinstance(node, ast.Expression):
            return _eval(node.body)
        if isinstance(node, ast.Constant) and isinstance(node.value, (int, float)) and not isinstance(node.value, bool):
            return node.value
        if isinstance(node, ast.Name):
            if node.id in _AST_CONSTANTS:
                return _AST_CONSTANTS[node.id]
            raise ValueError(f"Unsupported identifier: {node.id}")
        if isinstance(node, (ast.List, ast.Tuple)):
            if len(node.elts) > 50:
                raise ValueError("Collection too large")
            return [_eval(el) for el in node.elts]
        if isinstance(node, ast.UnaryOp) and type(node.op) in _AST_UNARYOPS:
            has_computation = True
            return _AST_UNARYOPS[type(node.op)](_eval(node.operand))
        if isinstance(node, ast.BinOp) and type(node.op) in _AST_BINOPS:
            has_computation = True
            return _AST_BINOPS[type(node.op)](_eval(node.left), _eval(node.right))
        if isinstance(node, ast.Call):
            if not isinstance(node.func, ast.Name) or node.func.id not in _AST_FUNCS or node.keywords:
                raise ValueError("Unsupported call")
            has_computation = True
            args = [_eval(a) for a in node.args]
            return _AST_FUNCS[node.func.id](*args)
        raise ValueError("Unsupported AST node")

    try:
        value = _eval(tree)
        if not has_computation or not isinstance(value, (int, float)):
            return None
        if isinstance(value, float):
            if not math.isfinite(value):
                return None
            if value.is_integer():
                return str(int(value))
            return f"{value:.10g}"
        return str(value)
    except Exception:
        return None


def _is_leader_role(role: str) -> bool:
    clean = str(role or "").strip().lower()
    return clean in ("leader", "subleader", "commander", "manager", "project leader") or (
        "leader" in clean and "worker" not in clean
    )


def canonical_tool_key(tool_name: str) -> str:
    clean = str(tool_name or "").strip().lower()
    if clean in _CANONICAL_TOOL_ALIASES:
        return _CANONICAL_TOOL_ALIASES[clean]
    return clean


def select_matching_tools(text: str, available_tools: Sequence[str] | None, has_attachments: bool = False) -> list[str]:
    """Return only tools from available_tools whose intent/keywords match text."""
    if not available_tools:
        return []
    selected: list[str] = []
    seen: set[str] = set()
    raw_text = str(text or "")
    file_check_text = _FRAMEWORK_JS_NAME_RE.sub(" ", raw_text)
    lower_text = raw_text.lower()

    for tool in available_tools:
        tool_str = str(tool or "").strip()
        if not tool_str or tool_str in seen:
            continue
        canon = canonical_tool_key(tool_str)
        matched = False
        if has_attachments and canon == "file_ops":
            matched = True
        elif canon == "file_ops":
            matched = bool(_TOOL_INTENT_PATTERNS[canon].search(file_check_text))
        elif canon in _TOOL_INTENT_PATTERNS:
            matched = bool(_TOOL_INTENT_PATTERNS[canon].search(raw_text))
            # If user pasted an explicit URL and has browser enabled without fetch_url, allow browser
            if not matched and canon == "browser" and re.search(r"https?://\S+", raw_text):
                matched = True
        else:
            # Custom/plugin tool: match by normalized stem tokens
            tokens = [tok for tok in re.split(r"[_\-\s]+", canon) if len(tok) >= 3]
            matched = any(tok in lower_text for tok in tokens)
        if matched:
            seen.add(tool_str)
            selected.append(tool_str)
    return selected


def format_active_tools_summary(active_tools: Sequence[str] | None) -> str:
    items = [str(t) for t in (active_tools or []) if str(t).strip()]
    if not items:
        return "0 tools"
    if len(items) <= 2:
        return ", ".join(items)
    return f"{items[0]}, {items[1]} (+{len(items) - 2})"


def is_auto_model_selection(model_override: str | None = "", provider_id: int | None = None) -> bool:
    clean = str(model_override or "").strip().lower()
    if provider_id is not None:
        return False
    return clean in ("", "auto", "auto (smart tiered)", "smart", "auto-route")


def classify_request(
    text: str,
    role: str = "Specialist",
    available_tools: Sequence[str] | None = None,
    *,
    has_attachments: bool = False,
    local_fast_answer: bool = False,
    team_work: bool = False,
) -> dict[str, Any]:
    """Synchronously classify a user request in <1ms into Tier 0/1/2 and prune unused tools."""
    t0 = time.perf_counter()
    raw = str(text or "").strip()
    tools_list = [str(t) for t in (available_tools or []) if str(t).strip()]
    words = raw.split()
    word_count = len(words)
    has_code_block = bool(_CODE_BLOCK_RE.search(raw))
    leader_role = _is_leader_role(role)

    def _finish(
        *,
        tier: str,
        selected_tier: str,
        tier_number: int,
        recommended_model: str,
        fallback_models: list[str],
        minimal_prompt: bool,
        active_tools: list[str],
        reason: str,
        local_answer: str | None = None,
    ) -> dict[str, Any]:
        active_set = set(active_tools)
        pruned_tools = [t for t in tools_list if t not in active_set]
        elapsed_ms = round((time.perf_counter() - t0) * 1000.0, 4)
        return {
            "tier": tier,
            "selected_tier": selected_tier,
            "tier_number": tier_number,
            "recommended_model": recommended_model,
            "fallback_models": fallback_models,
            "minimal_system_prompt": minimal_prompt,
            "active_tools": active_tools,
            "pruned_tools": pruned_tools,
            "active_tools_summary": format_active_tools_summary(active_tools),
            "local_answer": local_answer,
            "local_handled": local_answer is not None,
            "reason": reason,
            "latency_ms": elapsed_ms,
        }

    # 1. Pure arithmetic fast-path (always Tier 0 trivial)
    math_val = evaluate_safe_local_math(raw) if not has_attachments else None
    if math_val is not None:
        return _finish(
            tier=TIER_TRIVIAL,
            selected_tier=SELECTED_TIER_TRIVIAL,
            tier_number=0,
            recommended_model=MODEL_HYDROGEN,
            fallback_models=[MODEL_FLASH_LITE],
            minimal_prompt=True,
            active_tools=[],
            reason="pure arithmetic expression",
            local_answer=math_val if local_fast_answer else None,
        )

    # 2. Short greeting fast-path (always Tier 0 trivial)
    if not has_attachments and raw and word_count <= 5 and _GREETING_RE.match(raw):
        return _finish(
            tier=TIER_TRIVIAL,
            selected_tier=SELECTED_TIER_TRIVIAL,
            tier_number=0,
            recommended_model=MODEL_HYDROGEN,
            fallback_models=[MODEL_FLASH_LITE],
            minimal_prompt=True,
            active_tools=[],
            reason="short greeting",
        )

    matched_tools = select_matching_tools(raw, tools_list, has_attachments=has_attachments)
    has_multi_step = bool(_MULTI_STEP_RE.search(raw)) or len(_NUMBERED_STEPS_RE.findall(raw)) >= 2 or (
        bool(re.search(r"\bfirst\b", raw, re.IGNORECASE)) and bool(re.search(r"\bthen\b", raw, re.IGNORECASE))
    )
    has_deep_signal = (
        has_code_block
        or word_count > 80
        or has_multi_step
        or bool(_DEEP_REASONING_RE.search(raw))
    )

    # 3. Tier 2 (deep_reasoning) checks:
    #    - Leader planning / coordination turns (even moderate prompts for Leader escalate)
    #    - Multi-file refactors, architecture/security/debugging, code blocks, >80 words, multi-step constraints
    leader_planning = leader_role and (
        team_work
        or bool(_LEADER_PLANNING_RE.search(raw))
        or word_count >= 12
        or bool(matched_tools)
    )
    if leader_planning or has_deep_signal:
        reason = (
            "project leader planning turn"
            if leader_planning and not has_deep_signal
            else "code block / deep reasoning"
            if has_code_block
            else "long multi-constraint prompt (>80 words)"
            if word_count > 80
            else "multi-step constraints"
            if has_multi_step
            else "architecture / security / debugging / refactor"
        )
        return _finish(
            tier=TIER_DEEP,
            selected_tier=SELECTED_TIER_DEEP,
            tier_number=2,
            recommended_model=MODEL_NEON,
            fallback_models=[MODEL_CARBON, MODEL_HYDROGEN],
            minimal_prompt=False,
            active_tools=list(tools_list),
            reason=reason,
        )

    # 4. Tier 0 (trivial) basic single-sentence lookup (< 12 words, no code, no multi-step, no workspace/tool intent)
    looks_single_sentence = raw.count("\n") == 0 and len([s for s in re.split(r"[.!?]+", raw) if s.strip()]) <= 1
    file_check_raw = _FRAMEWORK_JS_NAME_RE.sub(" ", raw)
    has_workspace_or_action_intent = bool(matched_tools) or bool(_FILE_PATH_OR_EXT_RE.search(file_check_raw)) or (
        bool(
            re.search(
                r"\b(?:implement|build|create|write|edit|fix|patch|deploy|install|test|add|update|remove|delete|summarize|analyze|generate|migrate|design|scripts?|schema)\b",
                raw,
                re.IGNORECASE,
            )
        )
    )
    if (
        not has_attachments
        and not team_work
        and word_count > 0
        and word_count < 12
        and looks_single_sentence
        and not has_workspace_or_action_intent
    ):
        return _finish(
            tier=TIER_TRIVIAL,
            selected_tier=SELECTED_TIER_TRIVIAL,
            tier_number=0,
            recommended_model=MODEL_HYDROGEN,
            fallback_models=[MODEL_FLASH_LITE],
            minimal_prompt=True,
            active_tools=[],
            reason="simple single-sentence lookup",
        )

    # 5. Tier 1 (standard): normal coding help, explanations, single-file edits, Team Work worker execution
    return _finish(
        tier=TIER_STANDARD,
        selected_tier=SELECTED_TIER_STANDARD,
        tier_number=1,
        recommended_model=MODEL_HYDROGEN,
        fallback_models=[MODEL_FLASH_LITE],
        minimal_prompt=False,
        active_tools=matched_tools,
        reason="team work worker turn" if team_work else "standard coding & tool turn",
    )


def select_tiered_provider(
    providers: list[dict[str, Any]],
    preferred_id: int | None,
    strict_free_only: bool,
    model_override: str = "",
    *,
    decision: dict[str, Any] | None = None,
    now_ms: int | None = None,
    exclude_ids: set[int] | None = None,
    prefer_fast_subagent: bool = False,
) -> dict[str, Any]:
    """Select an eligible provider honoring manual overrides OR selector tier routing + SQLite priority fallback."""
    now = now_ms if now_ms is not None else int(time.time() * 1000)
    excluded = exclude_ids or set()
    clean_override = str(model_override or "").strip()
    auto_model = is_auto_model_selection(clean_override, preferred_id)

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

    # 1. Explicit pinned provider or explicit model override
    if preferred_id is not None:
        preferred = next((p for p in providers if int(p["id"]) == int(preferred_id)), None)
        if preferred and is_eligible(preferred):
            eff_model = (
                clean_override
                if clean_override and clean_override.lower() not in ("auto", "auto (smart tiered)")
                else str(preferred.get("model_id") or "")
            )
            chosen = {**preferred, "model_id": eff_model}
            return {"provider": chosen, "failover_applied": False, "reason": "Pinned provider active."}

    if not auto_model and clean_override and preferred_id is None:
        matching_prov = next((p for p in eligible if str(p.get("model_id") or "").lower() == clean_override.lower()), None)
        base_prov = matching_prov or next((p for p in eligible if p.get("provider_type") == "gemini"), None) or (eligible[0] if eligible else None)
        if base_prov:
            chosen = {**base_prov, "model_id": clean_override}
            return {"provider": chosen, "failover_applied": False, "reason": f"Manual model override ({clean_override})."}

    # 2. Automatic smart-tiered model routing
    if decision:
        desired_models = [str(decision.get("recommended_model") or MODEL_HYDROGEN)] + [
            str(m) for m in (decision.get("fallback_models") or [])
        ]
        if prefer_fast_subagent and decision.get("selected_tier") == SELECTED_TIER_TRIVIAL:
            desired_models = [MODEL_HYDROGEN, MODEL_FLASH_LITE]

        for idx, target_model in enumerate(desired_models):
            exact = next(
                (p for p in eligible if str(p.get("model_id") or "").strip().lower() == target_model.lower()),
                None,
            )
            if exact:
                return {
                    "provider": dict(exact),
                    "failover_applied": idx > 0,
                    "reason": (
                        f"Smart Tier '{decision.get('selected_tier')}' routed to {exact['model_id']}."
                        if idx == 0
                        else f"Smart Tier fallback to {exact['model_id']}."
                    ),
                }

        # No exact row for e.g. gemini-4-carbon -> synthesize on an eligible Gemini provider when Neon isn't eligible
        gemini_eligible = [p for p in eligible if p.get("provider_type") == "gemini"]
        if gemini_eligible:
            target_model = desired_models[0]
            # Respect strict_free_only if recommended is paid tier (Neon)
            if target_model.lower() == MODEL_NEON and strict_free_only:
                target_model = MODEL_HYDROGEN
            chosen = {**gemini_eligible[0], "model_id": target_model}
            return {
                "provider": chosen,
                "failover_applied": False,
                "reason": f"Smart Tier '{decision.get('selected_tier')}' routed to {target_model}.",
            }

    if prefer_fast_subagent:
        fast = next((p for p in eligible if str(p.get("model_id", "")).lower() == MODEL_FLASH_LITE), None)
        if fast:
            return {
                "provider": dict(fast),
                "failover_applied": preferred_id is not None and int(fast["id"]) != int(preferred_id),
                "reason": "Fast subagent routing (gemini-3.1-flash-lite).",
            }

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
        "provider": dict(eligible[0]),
        "failover_applied": preferred_id is not None and int(eligible[0]["id"]) != int(preferred_id),
        "reason": "Rotated to next eligible priority provider." if preferred_id is not None else "Selected highest-priority connection.",
    }
