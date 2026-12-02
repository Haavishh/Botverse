import { evaluateSafeExpression } from '../src/lib/routing';
import type { ProviderProfile } from '../src/types/botverse';

export type SelectorTierName = 'trivial' | 'standard' | 'deep_reasoning';
export type SelectedTier = 'trivial' | 'standard' | 'deep';

export const MODEL_HYDROGEN = 'gemini-4-hydrogen';
export const MODEL_FLASH_LITE = 'gemini-3.1-flash-lite';
export const MODEL_NEON = 'gemini-4-neon';
export const MODEL_CARBON = 'gemini-4-carbon';

export interface SelectorDecision {
  tier: SelectorTierName;
  selected_tier: SelectedTier;
  tier_number: 0 | 1 | 2;
  recommended_model: string;
  fallback_models: string[];
  minimal_system_prompt: boolean;
  active_tools: string[];
  pruned_tools: string[];
  active_tools_summary: string;
  local_answer: string | null;
  local_handled: boolean;
  reason: string;
  latency_ms: number;
}

const GREETING_RE =
  /^(?:hi+|hello+|hey+|yo+|sup|hiya|howdy|bro|bruh|ok|okay|k|kk|thanks|thank\s+you|thx|ty|cool|nice|great|awesome|got\s+it|bye|goodbye|cya|gm|gn|good\s+(?:morning|afternoon|evening|night)|yes|no|yep|nope|sure)(?:[\s,]+(?:bro|man|dude|team|bot|there|friend|all|everyone))?[!?.~\s]*$/i;

const MATH_PREFIX_RE =
  /^(?:what(?:'s|\s+is)|calc(?:ulate)?|eval(?:uate)?|compute|solve)?\s*(.+?)\s*(?:=\s*\?|\?|=)?$/i;

const CODE_BLOCK_RE = /```[\s\S]*?```|~~~[\s\S]*?~~~/;

const DEEP_REASONING_RE =
  /\b(?:refactor|multi[\s-]?file|multifile|cross[\s-]?file|across\s+files|architecture|architectural|system\s+design|security|vulnerability|vulnerabilities|exploit|xss|csrf|ssrf|sql\s+injection|encryption|threat\s+model|audit|debug(?:ging)?|stack\s*trace|traceback|root\s+cause|race\s+condition|deadlock|memory\s+leak|database\s+migration|schema\s+design|concurrency|end[\s-]to[\s-]end|full[\s-]stack)\b/i;

const MULTI_STEP_RE =
  /\b(?:step[\s-]by[\s-]step|and\s+then|after\s+that|followed\s+by|phase\s+\d+|multiple\s+steps|multi[\s-]step|requirements?:|constraints?:)\b/i;

const NUMBERED_STEPS_RE = /(?:^|\n)\s*(?:\d+\.|[-*])\s+\S+/gm;

const LEADER_PLANNING_RE =
  /\b(?:plan|coordinate|delegate|roadmap|strategy|prioritize|lead|orchestrate|break\s+down|breakdown|assign|architect|approve|synthesize|workflow|rollout|sprint|milestone)\b/i;

const FRAMEWORK_JS_NAME_RE =
  /\b(?:node|react|vue|next|nuxt|three|express|angular|d3|chart|p5|anime|alpine|solid)\.js\b/gi;

const FILE_PATH_OR_EXT_RE =
  /(?:[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_./-]+|\b[a-zA-Z0-9_.-]+\.(?:py|ts|tsx|js|jsx|json|md|html|css|yml|yaml|toml|sh|sql|txt|rs|go|java|cpp|c|h)\b)/i;

const TOOL_INTENT_PATTERNS: Record<string, RegExp> = {
  file_ops:
    /(?:\b(?:file|files|folder|folders|dir|directory|directories|workspace|repo|repository|read|write|edit|patch|modify|update|save|create|delete|rename|typo|bug|fix|code|script|function|class|module|component|import|export|package|library|libraries|npm|pypi|diff|line\s+\d+|snippet|source)\b|[a-zA-Z0-9_.-]+\/[a-zA-Z0-9_./-]+|\b[a-zA-Z0-9_.-]+\.(?:py|ts|tsx|js|jsx|json|md|html|css|yml|yaml|toml|sh|sql|txt|rs|go)\b)/i,
  web_search:
    /\b(?:search|web|online|internet|latest|current|today|recent|news|release|version|look\s*up|lookup|docs|documentation|changelog|price|weather|stock|compare\s+online)\b/i,
  fetch_url: /(?:https?:\/\/\S+|\b(?:fetch|url|link|webpage|web\s+page|scrape|read\s+page|endpoint)\b)/i,
  browser: /\b(?:browser|lightpanda|render|dom|click|selector|css\s+selector|open\s+site|headless|screenshot)\b/i,
  python_eval:
    /(?:\d+\s*(?:\*\*|\/\/|[+\-*/%^])\s*\d+|\b(?:calculate|compute|math|arithmetic|equation|formula|percent|percentage|statistics|sum|mean|median|stdev|average|sqrt|evaluate\s+expression)\b)/i,
  terminal:
    /\b(?:terminal|shell|bash|cmd|command|cli|grep|ls|pwd|tree|wc|cat|pytest|unittest|npm\s+test|npm\s+run|tsc|build|compile|execute|exit\s+code|stdout|stderr|logs)\b/i,
  memory:
    /\b(?:remember|memory|memories|recall|preference|preferences|convention|earlier\s+decision|save\s+note|don't\s+forget|knowledge|knowledge\s*base|local\s+info|system\s+info|hardware|os\s+version|environment\s+info)\b/i,
  delegate:
    /(?:@[a-zA-Z0-9_-]{2,40}\b|\b(?:delegate|assign|teammate|specialist|hand\s*off|handoff|coordinate\s+with)\b)/i,
};

const CANONICAL_TOOL_ALIASES: Record<string, string> = {
  files: 'file_ops',
  file: 'file_ops',
  file_ops: 'file_ops',
  fileops: 'file_ops',
  fs: 'file_ops',
  filesystem: 'file_ops',
  workspace_files: 'file_ops',
  web_search: 'web_search',
  search: 'web_search',
  google_search: 'web_search',
  fetch_url: 'fetch_url',
  fetch: 'fetch_url',
  http_fetch: 'fetch_url',
  browser: 'browser',
  virtual_browser: 'browser',
  lightpanda: 'browser',
  python_eval: 'python_eval',
  math: 'python_eval',
  math_eval: 'python_eval',
  calculator: 'python_eval',
  terminal: 'terminal',
  shell: 'terminal',
  bash: 'terminal',
  cmd: 'terminal',
  memory: 'memory',
  memories: 'memory',
  fts: 'memory',
  delegate: 'delegate',
  delegate_to_bot: 'delegate',
  delegation: 'delegate',
};

export function evaluateSafeLocalMath(text: string): string | null {
  const raw = String(text ?? '').trim();
  if (!raw || raw.length > 220 || raw.includes('\n') || raw.includes('`')) return null;

  const match = MATH_PREFIX_RE.exec(raw);
  const candidate = (match?.[1] ?? raw).trim();
  if (!candidate) return null;

  const hasOpOrFn =
    /(?:\*\*|\/\/|[+\-*/%^])/.test(candidate) ||
    /\b(?:sqrt|cbrt|sin|cos|tan|log|log10|log2|exp|floor|ceil|abs|round|pow|min|max|sum|mean)\s*\(/i.test(
      candidate,
    );
  const hasDigitOrConst = /\d/.test(candidate) || /\b(?:pi|e|tau)\b/i.test(candidate);
  if (!hasOpOrFn || !hasDigitOrConst) return null;

  try {
    const out = evaluateSafeExpression(candidate);
    if (typeof out.result === 'number' && Number.isFinite(out.result)) {
      return out.formatted;
    }
    return null;
  } catch {
    return null;
  }
}

export function isLeaderRole(role: string): boolean {
  const clean = String(role ?? '').trim().toLowerCase();
  return (
    clean === 'leader' ||
    clean === 'subleader' ||
    clean === 'commander' ||
    clean === 'manager' ||
    clean === 'project leader' ||
    (clean.includes('leader') && !clean.includes('worker'))
  );
}

export function canonicalToolKey(toolName: string): string {
  const clean = String(toolName ?? '').trim().toLowerCase();
  return CANONICAL_TOOL_ALIASES[clean] ?? clean;
}

export function selectMatchingTools(
  text: string,
  availableTools?: readonly string[] | null,
  hasAttachments = false,
): string[] {
  if (!availableTools || availableTools.length === 0) return [];
  const rawText = String(text ?? '');
  const fileCheckText = rawText.replace(FRAMEWORK_JS_NAME_RE, ' ');
  const lowerText = rawText.toLowerCase();
  const selected: string[] = [];
  const seen = new Set<string>();

  for (const rawTool of availableTools) {
    const toolStr = String(rawTool ?? '').trim();
    if (!toolStr || seen.has(toolStr)) continue;
    const canon = canonicalToolKey(toolStr);
    let matched = false;
    if (hasAttachments && canon === 'file_ops') {
      matched = true;
    } else if (canon === 'file_ops') {
      matched = TOOL_INTENT_PATTERNS[canon].test(fileCheckText);
    } else if (canon in TOOL_INTENT_PATTERNS) {
      matched = TOOL_INTENT_PATTERNS[canon].test(rawText);
      if (!matched && canon === 'browser' && /https?:\/\/\S+/i.test(rawText)) {
        matched = true;
      }
    } else {
      const tokens = canon.split(/[_\-\s]+/).filter((t) => t.length >= 3);
      matched = tokens.some((tok) => lowerText.includes(tok));
    }
    if (matched) {
      seen.add(toolStr);
      selected.push(toolStr);
    }
  }
  return selected;
}

export function formatActiveToolsSummary(activeTools?: readonly string[] | null): string {
  const items = (activeTools ?? []).map((t) => String(t).trim()).filter(Boolean);
  if (items.length === 0) return '0 tools';
  if (items.length <= 2) return items.join(', ');
  return `${items[0]}, ${items[1]} (+${items.length - 2})`;
}

export function isAutoModelSelection(modelOverride?: string | null, providerId?: number | null): boolean {
  if (providerId !== null && providerId !== undefined) return false;
  const clean = String(modelOverride ?? '').trim().toLowerCase();
  return clean === '' || clean === 'auto' || clean === 'auto (smart tiered)' || clean === 'smart' || clean === 'auto-route';
}

export function classifyRequest(
  text: string,
  role = 'Specialist',
  availableTools?: readonly string[] | null,
  options?: {
    hasAttachments?: boolean;
    localFastAnswer?: boolean;
    teamWork?: boolean;
  },
): SelectorDecision {
  const t0 = performance.now();
  const raw = String(text ?? '').trim();
  const toolsList = (availableTools ?? []).map((t) => String(t).trim()).filter(Boolean);
  const words = raw ? raw.split(/\s+/) : [];
  const wordCount = words.length;
  const hasAttachments = Boolean(options?.hasAttachments);
  const localFastAnswer = Boolean(options?.localFastAnswer);
  const teamWork = Boolean(options?.teamWork);
  const hasCodeBlock = CODE_BLOCK_RE.test(raw);
  const leaderRole = isLeaderRole(role);

  const finish = (params: {
    tier: SelectorTierName;
    selected_tier: SelectedTier;
    tier_number: 0 | 1 | 2;
    recommended_model: string;
    fallback_models: string[];
    minimal_system_prompt: boolean;
    active_tools: string[];
    reason: string;
    local_answer?: string | null;
  }): SelectorDecision => {
    const activeSet = new Set(params.active_tools);
    const pruned_tools = toolsList.filter((t) => !activeSet.has(t));
    const localAnswer = params.local_answer ?? null;
    return {
      tier: params.tier,
      selected_tier: params.selected_tier,
      tier_number: params.tier_number,
      recommended_model: params.recommended_model,
      fallback_models: params.fallback_models,
      minimal_system_prompt: params.minimal_system_prompt,
      active_tools: params.active_tools,
      pruned_tools,
      active_tools_summary: formatActiveToolsSummary(params.active_tools),
      local_answer: localAnswer,
      local_handled: localAnswer !== null,
      reason: params.reason,
      latency_ms: Number((performance.now() - t0).toFixed(4)),
    };
  };

  // 1. Pure arithmetic fast-path
  const mathVal = !hasAttachments ? evaluateSafeLocalMath(raw) : null;
  if (mathVal !== null) {
    return finish({
      tier: 'trivial',
      selected_tier: 'trivial',
      tier_number: 0,
      recommended_model: MODEL_HYDROGEN,
      fallback_models: [MODEL_FLASH_LITE],
      minimal_system_prompt: true,
      active_tools: [],
      reason: 'pure arithmetic expression',
      local_answer: localFastAnswer ? mathVal : null,
    });
  }

  // 2. Short greetings
  if (!hasAttachments && raw && wordCount <= 5 && GREETING_RE.test(raw)) {
    return finish({
      tier: 'trivial',
      selected_tier: 'trivial',
      tier_number: 0,
      recommended_model: MODEL_HYDROGEN,
      fallback_models: [MODEL_FLASH_LITE],
      minimal_system_prompt: true,
      active_tools: [],
      reason: 'short greeting',
    });
  }

  const matchedTools = selectMatchingTools(raw, toolsList, hasAttachments);
  const numberedMatches = raw.match(NUMBERED_STEPS_RE) ?? [];
  const hasMultiStep =
    MULTI_STEP_RE.test(raw) ||
    numberedMatches.length >= 2 ||
    (/\bfirst\b/i.test(raw) && /\bthen\b/i.test(raw));
  const hasDeepSignal = hasCodeBlock || wordCount > 80 || hasMultiStep || DEEP_REASONING_RE.test(raw);

  // 3. Tier 2 (deep_reasoning)
  const leaderPlanning =
    leaderRole && (teamWork || LEADER_PLANNING_RE.test(raw) || wordCount >= 12 || matchedTools.length > 0);
  if (leaderPlanning || hasDeepSignal) {
    const reason =
      leaderPlanning && !hasDeepSignal
        ? 'project leader planning turn'
        : hasCodeBlock
          ? 'code block / deep reasoning'
          : wordCount > 80
            ? 'long multi-constraint prompt (>80 words)'
            : hasMultiStep
              ? 'multi-step constraints'
              : 'architecture / security / debugging / refactor';
    return finish({
      tier: 'deep_reasoning',
      selected_tier: 'deep',
      tier_number: 2,
      recommended_model: MODEL_NEON,
      fallback_models: [MODEL_CARBON, MODEL_HYDROGEN],
      minimal_system_prompt: false,
      active_tools: [...toolsList],
      reason,
    });
  }

  // 4. Tier 0 basic single-sentence lookup
  const looksSingleSentence =
    !raw.includes('\n') && raw.split(/[.!?]+/).filter((s) => s.trim().length > 0).length <= 1;
  const fileCheckRaw = raw.replace(FRAMEWORK_JS_NAME_RE, ' ');
  const hasWorkspaceOrActionIntent =
    matchedTools.length > 0 ||
    FILE_PATH_OR_EXT_RE.test(fileCheckRaw) ||
    /\b(?:implement|build|create|write|edit|fix|patch|deploy|install|test|add|update|remove|delete|summarize|analyze|generate|migrate|design|scripts?|schema)\b/i.test(
      raw,
    );

  if (!hasAttachments && !teamWork && wordCount > 0 && wordCount < 12 && looksSingleSentence && !hasWorkspaceOrActionIntent) {
    return finish({
      tier: 'trivial',
      selected_tier: 'trivial',
      tier_number: 0,
      recommended_model: MODEL_HYDROGEN,
      fallback_models: [MODEL_FLASH_LITE],
      minimal_system_prompt: true,
      active_tools: [],
      reason: 'simple single-sentence lookup',
    });
  }

  // 5. Tier 1 (standard)
  return finish({
    tier: 'standard',
    selected_tier: 'standard',
    tier_number: 1,
    recommended_model: MODEL_HYDROGEN,
    fallback_models: [MODEL_FLASH_LITE],
    minimal_system_prompt: false,
    active_tools: matchedTools,
    reason: teamWork ? 'team work worker turn' : 'standard coding & tool turn',
  });
}

export function selectTieredProvider(opts: {
  providers: ProviderProfile[];
  preferredId: number | null;
  strictFreeOnly: boolean;
  modelOverride?: string | null;
  decision?: SelectorDecision | null;
  nowMs?: number;
  excludeIds?: Set<number>;
  preferFastSubagent?: boolean;
}): { provider: ProviderProfile | null; failoverApplied: boolean; reason: string } {
  const now = opts.nowMs ?? Date.now();
  const excluded = opts.excludeIds ?? new Set<number>();
  const cleanOverride = String(opts.modelOverride ?? '').trim();
  const autoModel = isAutoModelSelection(cleanOverride, opts.preferredId);

  const isEligible = (p: ProviderProfile): boolean => {
    if (!p.enabled) return false;
    if (p.configured_on_server === false) return false;
    if (excluded.has(p.id)) return false;
    if (opts.strictFreeOnly && !p.is_free) return false;
    if (p.cooldown_until > now) return false;
    if (p.daily_cap > 0 && p.used_today >= p.daily_cap) return false;
    return true;
  };

  const eligible = [...opts.providers]
    .filter(isEligible)
    .sort((a, b) => a.priority - b.priority || a.id - b.id);

  if (opts.preferredId !== null) {
    const preferred = opts.providers.find((p) => p.id === opts.preferredId);
    if (preferred && isEligible(preferred)) {
      const effModel =
        cleanOverride && !['auto', 'auto (smart tiered)'].includes(cleanOverride.toLowerCase())
          ? cleanOverride
          : preferred.model_id;
      return {
        provider: { ...preferred, model_id: effModel },
        failoverApplied: false,
        reason: 'Pinned provider active.',
      };
    }
  }

  if (!autoModel && cleanOverride && opts.preferredId === null) {
    const exactProv = eligible.find((p) => p.model_id.toLowerCase() === cleanOverride.toLowerCase());
    const baseProv = exactProv ?? eligible.find((p) => p.provider_type === 'gemini') ?? eligible[0];
    if (baseProv) {
      return {
        provider: { ...baseProv, model_id: cleanOverride },
        failoverApplied: false,
        reason: `Manual model override (${cleanOverride}).`,
      };
    }
  }

  if (opts.decision) {
    const desired = [opts.decision.recommended_model, ...opts.decision.fallback_models];
    for (let idx = 0; idx < desired.length; idx++) {
      const target = desired[idx].toLowerCase();
      const match = eligible.find((p) => p.model_id.trim().toLowerCase() === target);
      if (match) {
        return {
          provider: { ...match },
          failoverApplied: idx > 0,
          reason:
            idx === 0
              ? `Smart Tier '${opts.decision.selected_tier}' routed to ${match.model_id}.`
              : `Smart Tier fallback to ${match.model_id}.`,
        };
      }
    }

    const geminiEligible = eligible.filter((p) => p.provider_type === 'gemini');
    if (geminiEligible.length > 0) {
      let targetModel = desired[0] || MODEL_HYDROGEN;
      if (targetModel.toLowerCase() === MODEL_NEON && opts.strictFreeOnly) {
        targetModel = MODEL_HYDROGEN;
      }
      return {
        provider: { ...geminiEligible[0], model_id: targetModel },
        failoverApplied: false,
        reason: `Smart Tier '${opts.decision.selected_tier}' routed to ${targetModel}.`,
      };
    }
  }

  if (opts.preferFastSubagent) {
    const fast = eligible.find((p) => p.model_id.toLowerCase() === MODEL_FLASH_LITE);
    if (fast) {
      return {
        provider: { ...fast },
        failoverApplied: opts.preferredId !== null && fast.id !== opts.preferredId,
        reason: 'Fast subagent routing (gemini-3.1-flash-lite).',
      };
    }
  }

  if (eligible.length === 0) {
    const anyConfigured = opts.providers.some((p) => p.enabled && p.configured_on_server !== false);
    if (!anyConfigured) {
      return {
        provider: null,
        failoverApplied: false,
        reason:
          'No API key configured yet. Open Settings > API Keys and enter your own API key (or a local Ollama URL).',
      };
    }
    return {
      provider: null,
      failoverApplied: false,
      reason: opts.strictFreeOnly
        ? 'No eligible free-tier connections available (check daily caps, cooldowns, or Strict Free-Only setting).'
        : 'No eligible connections available (check daily caps, cooldowns, or enabled providers).',
    };
  }

  return {
    provider: { ...eligible[0] },
    failoverApplied: opts.preferredId !== null && eligible[0].id !== opts.preferredId,
    reason: opts.preferredId !== null ? 'Failover to next eligible provider.' : 'Priority default.',
  };
}
