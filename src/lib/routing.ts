import type { Bot, ProviderProfile } from '../types/botverse';

export interface MentionMatch {
  targetBot: Bot | null;
  cleanedPrompt: string;
  mentionToken: string | null;
}

/**
 * Extracts leading or inline `@BotName` mention routing against the user-created bot roster.
 * Matches longest bot name first (case-insensitive) to support multi-word or prefix-overlapping names.
 */
export function parseMentionTarget(input: string, bots: Bot[]): MentionMatch {
  const trimmed = input.trim();
  if (!trimmed || bots.length === 0) {
    return { targetBot: null, cleanedPrompt: trimmed, mentionToken: null };
  }

  const sortedBots = [...bots].sort((a, b) => b.name.length - a.name.length);
  for (const bot of sortedBots) {
    const normalizedName = bot.name.trim();
    if (!normalizedName) continue;
    const escaped = normalizedName.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    // Match @BotName either at start or preceded by whitespace, followed by whitespace, punctuation, or end
    const regex = new RegExp(`(?:^|\\s)(@${escaped})(?=$|\\s|[.,!?:;])`, 'i');
    const match = trimmed.match(regex);
    if (match) {
      const token = match[1];
      const cleaned = trimmed.replace(token, '').replace(/\s{2,}/g, ' ').trim();
      return {
        targetBot: bot,
        cleanedPrompt: cleaned || trimmed,
        mentionToken: token,
      };
    }
  }

  return { targetBot: null, cleanedPrompt: trimmed, mentionToken: null };
}

export interface DetectedProviderInfo {
  provider_type: 'gemini' | 'openai_compat' | 'local';
  suggested_label: string;
  suggested_base_url: string;
  suggested_model_id: string;
  suggested_env_var: string;
  is_free: boolean;
}

/**
 * Auto-detects provider configuration from an endpoint URL, model name, or key prefix hint.
 */
export function detectProviderConfig(hint: string): DetectedProviderInfo {
  const value = hint.trim();
  const lower = value.toLowerCase();

  if (value.startsWith('AIza') || lower.includes('gemini') || lower.includes('generativelanguage.googleapis.com')) {
    const isNeon = lower.includes('neon');
    return {
      provider_type: 'gemini',
      suggested_label: isNeon ? 'Gemini Neon' : 'Gemini Hydrogen',
      suggested_base_url: 'https://generativelanguage.googleapis.com',
      suggested_model_id: isNeon ? 'gemini-4-neon' : 'gemini-4-hydrogen',
      suggested_env_var: 'GEMINI_API_KEY',
      is_free: !isNeon,
    };
  }

  if (value.startsWith('gsk_') || lower.includes('groq')) {
    return {
      provider_type: 'openai_compat',
      suggested_label: 'Groq Free Tier',
      suggested_base_url: 'https://api.groq.com/openai/v1',
      suggested_model_id: 'llama-3.3-70b-versatile',
      suggested_env_var: 'GROQ_API_KEY',
      is_free: true,
    };
  }

  if (value.startsWith('sk-or-') || lower.includes('openrouter')) {
    return {
      provider_type: 'openai_compat',
      suggested_label: 'OpenRouter Free',
      suggested_base_url: 'https://openrouter.ai/api/v1',
      suggested_model_id: 'openrouter/free',
      suggested_env_var: 'OPENROUTER_API_KEY',
      is_free: true,
    };
  }

  if (
    lower.includes('localhost') ||
    lower.includes('127.0.0.1') ||
    lower.includes('ollama') ||
    lower.includes('llama.cpp') ||
    lower.includes(':11434') ||
    lower.includes(':8080')
  ) {
    const isOllama = lower.includes('ollama') || lower.includes('11434');
    return {
      provider_type: 'local',
      suggested_label: isOllama ? 'Ollama Local' : 'llama.cpp Local',
      suggested_base_url: isOllama ? 'http://127.0.0.1:11434/v1' : 'http://127.0.0.1:8080/v1',
      suggested_model_id: isOllama ? 'llama3.2:3b' : 'local-model',
      suggested_env_var: '',
      is_free: true,
    };
  }

  return {
    provider_type: 'openai_compat',
    suggested_label: 'Custom OpenAI-Compatible',
    suggested_base_url: value.startsWith('http') ? value : 'https://api.openai.com/v1',
    suggested_model_id: 'gpt-4o-mini',
    suggested_env_var: 'CUSTOM_LLM_API_KEY',
    is_free: false,
  };
}

export interface ProviderSelectionResult {
  provider: ProviderProfile | null;
  failoverApplied: boolean;
  reason: string;
}

/**
 * Selects an eligible provider respecting:
 * - enabled flag
 * - strict_free_only guardrail
 * - daily_cap (used_today < daily_cap)
 * - 60s HTTP 429 cooldown_until window
 * Automatically fails over by priority when preferred provider is unavailable or cooling down.
 */
export function selectEligibleProvider(
  providers: ProviderProfile[],
  preferredId: number | null,
  strictFreeOnly: boolean,
  nowMs: number,
  excludeIds: Set<number> = new Set(),
  preferFastSubagent = false,
): ProviderSelectionResult {
  const isEligible = (p: ProviderProfile): { ok: boolean; why?: string } => {
    if (excludeIds.has(p.id)) return { ok: false, why: 'already attempted' };
    if (!p.enabled) return { ok: false, why: 'disabled' };
    if (p.configured_on_server === false) return { ok: false, why: 'no API key entered' };
    if (strictFreeOnly && !p.is_free) return { ok: false, why: 'blocked by Strict Free-Only mode' };
    if (p.daily_cap > 0 && p.used_today >= p.daily_cap) return { ok: false, why: 'daily request cap reached' };
    if (p.cooldown_until > nowMs) return { ok: false, why: 'in 60s rate-limit cooldown' };
    return { ok: true };
  };

  let preferredReason = '';
  if (preferredId !== null) {
    const preferred = providers.find((p) => p.id === preferredId);
    if (preferred) {
      const check = isEligible(preferred);
      if (check.ok) {
        return { provider: preferred, failoverApplied: false, reason: 'preferred' };
      }
      preferredReason = check.why ?? 'unavailable';
    }
  }

  if (preferFastSubagent) {
    const fast = providers.find((p) => p.model_id.toLowerCase() === 'gemini-3.1-flash-lite' && isEligible(p).ok);
    if (fast) {
      return {
        provider: fast,
        failoverApplied: preferredId !== null && fast.id !== preferredId,
        reason: preferredReason ? `Failover (${preferredReason})` : 'fast subagent (gemini-3.1-flash-lite)',
      };
    }
  }

  const ordered = [...providers].sort((a, b) => a.priority - b.priority || a.id - b.id);
  for (const candidate of ordered) {
    if (isEligible(candidate).ok) {
      return {
        provider: candidate,
        failoverApplied: preferredId !== null && candidate.id !== preferredId,
        reason: preferredReason ? `Failover (${preferredReason})` : 'priority default',
      };
    }
  }

  const anyConfigured = providers.some((p) => p.enabled && p.configured_on_server !== false);
  if (!anyConfigured) {
    return {
      provider: null,
      failoverApplied: false,
      reason: 'No API key configured yet. Open Settings > API Keys and enter your own API key (or add a local Ollama / llama.cpp URL).',
    };
  }

  return {
    provider: null,
    failoverApplied: false,
    reason: strictFreeOnly
      ? 'No eligible free-tier connections available (check daily caps, cooldowns, or Strict Free-Only setting).'
      : 'No eligible connections available (check daily caps, cooldowns, or enabled providers).',
  };
}

export const COMPACTION_THRESHOLD = 14;
export const COMPACTION_KEEP_RECENT = 8;

/**
 * Determines whether a conversation thread should trigger rolling compaction.
 */
export function needsRollingCompaction(totalMessageCount: number, compactedCount: number): boolean {
  const uncompacted = totalMessageCount - compactedCount;
  return totalMessageCount > COMPACTION_THRESHOLD && uncompacted > COMPACTION_KEEP_RECENT + 4;
}

/**
 * Validates that an outbound URL is safe for server-side fetching (blocks private/loopback/metadata IPs
 * and non-http(s) schemes to prevent SSRF).
 */
export function validatePublicUrl(rawUrl: string): URL {
  let parsed: URL;
  try {
    parsed = new URL(rawUrl.trim());
  } catch {
    throw new Error('Invalid URL format.');
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Only http and https URLs are permitted.');
  }

  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (
    host === 'localhost' ||
    host === '0.0.0.0' ||
    host === '::1' ||
    host.endsWith('.local') ||
    host.endsWith('.internal') ||
    /^127\./.test(host) ||
    /^10\./.test(host) ||
    /^169\.254\./.test(host) ||
    /^192\.168\./.test(host) ||
    /^172\.(1[6-9]|2\d|3[01])\./.test(host) ||
    /^fc|^fd|^fe80:/i.test(host)
  ) {
    throw new Error('Access to loopback, private, or link-local addresses is blocked.');
  }

  return parsed;
}

/**
 * Safe AST/recursive-descent evaluator for mathematical and logical expressions
 * (zero eval / zero Function constructor / blocks dangerous imports & identifiers).
 */
export function evaluateSafeExpression(expression: string): { result: number | boolean; formatted: string } {
  const src = expression.trim();
  if (!src) throw new Error('Expression cannot be empty.');
  if (src.length > 500) throw new Error('Expression exceeds 500 character safety limit.');

  // Block dangerous Python/JS keywords explicitly for clear user diagnostics
  const forbidden = /\b(import|__import__|exec|eval|open|os|sys|subprocess|process|require|global|window|fetch|Function)\b/i;
  if (forbidden.test(src)) {
    throw new Error('Blocked unsafe identifier in sandboxed math/logic evaluator.');
  }

  type Token =
    | { type: 'num'; value: number }
    | { type: 'id'; value: string }
    | { type: 'op'; value: string }
    | { type: 'lparen' }
    | { type: 'rparen' }
    | { type: 'comma' };

  const tokens: Token[] = [];
  let idx = 0;

  while (idx < src.length) {
    const ch = src[idx];
    if (/\s/.test(ch)) {
      idx++;
      continue;
    }
    if (/[0-9.]/.test(ch)) {
      let numStr = '';
      while (idx < src.length && /[0-9.eE+-]/.test(src[idx])) {
        if ((src[idx] === '+' || src[idx] === '-') && !/[eE]/.test(numStr[numStr.length - 1] ?? '')) {
          break;
        }
        numStr += src[idx++];
      }
      const parsed = Number(numStr);
      if (!Number.isFinite(parsed)) throw new Error(`Invalid numeric literal: ${numStr}`);
      tokens.push({ type: 'num', value: parsed });
      continue;
    }
    if (/[a-zA-Z_]/.test(ch)) {
      let id = '';
      while (idx < src.length && /[a-zA-Z0-9_]/.test(src[idx])) {
        id += src[idx++];
      }
      tokens.push({ type: 'id', value: id });
      continue;
    }
    if (ch === '(') {
      tokens.push({ type: 'lparen' });
      idx++;
      continue;
    }
    if (ch === ')') {
      tokens.push({ type: 'rparen' });
      idx++;
      continue;
    }
    if (ch === ',') {
      tokens.push({ type: 'comma' });
      idx++;
      continue;
    }
    const twoChar = src.slice(idx, idx + 2);
    if (['**', '//', '>=', '<=', '==', '!='].includes(twoChar)) {
      tokens.push({ type: 'op', value: twoChar });
      idx += 2;
      continue;
    }
    if ('+-*/%^<>'.includes(ch)) {
      tokens.push({ type: 'op', value: ch });
      idx++;
      continue;
    }
    throw new Error(`Unsupported character in expression: "${ch}"`);
  }

  let pos = 0;
  const peek = () => tokens[pos];
  const consume = () => tokens[pos++];

  const CONSTANTS: Record<string, number> = {
    pi: Math.PI,
    PI: Math.PI,
    e: Math.E,
    E: Math.E,
    tau: Math.PI * 2,
  };

  const FUNCTIONS: Record<string, (...args: number[]) => number> = {
    abs: Math.abs,
    sqrt: Math.sqrt,
    cbrt: Math.cbrt,
    sin: Math.sin,
    cos: Math.cos,
    tan: Math.tan,
    log: Math.log,
    log10: Math.log10,
    log2: Math.log2,
    exp: Math.exp,
    floor: Math.floor,
    ceil: Math.ceil,
    round: (x: number, digits = 0) => {
      const f = Math.pow(10, digits);
      return Math.round(x * f) / f;
    },
    pow: Math.pow,
    min: (...args: number[]) => Math.min(...args),
    max: (...args: number[]) => Math.max(...args),
    sum: (...args: number[]) => args.reduce((a, b) => a + b, 0),
    mean: (...args: number[]) => {
      if (args.length === 0) throw new Error('mean() requires at least one argument.');
      return args.reduce((a, b) => a + b, 0) / args.length;
    },
  };

  const parseComparison = (): number | boolean => {
    let left: number | boolean = parseAddSub();
    const t = peek();
    if (t && t.type === 'op' && ['==', '!=', '<', '>', '<=', '>='].includes(t.value)) {
      consume();
      const right = parseAddSub();
      const lNum = Number(left);
      const rNum = Number(right);
      switch (t.value) {
        case '==': return lNum === rNum;
        case '!=': return lNum !== rNum;
        case '<': return lNum < rNum;
        case '>': return lNum > rNum;
        case '<=': return lNum <= rNum;
        case '>=': return lNum >= rNum;
      }
    }
    return left;
  };

  const parseAddSub = (): number => {
    let left = parseMulDiv();
    while (true) {
      const t = peek();
      if (t && t.type === 'op' && (t.value === '+' || t.value === '-')) {
        consume();
        const right = parseMulDiv();
        left = t.value === '+' ? left + right : left - right;
      } else {
        break;
      }
    }
    return left;
  };

  const parseMulDiv = (): number => {
    let left = parsePower();
    while (true) {
      const t = peek();
      if (t && t.type === 'op' && ['*', '/', '//', '%'].includes(t.value)) {
        consume();
        const right = parsePower();
        if (t.value === '*') left *= right;
        else if (t.value === '/') {
          if (right === 0) throw new Error('Division by zero.');
          left /= right;
        } else if (t.value === '//') {
          if (right === 0) throw new Error('Division by zero.');
          left = Math.floor(left / right);
        } else {
          if (right === 0) throw new Error('Modulo by zero.');
          left %= right;
        }
      } else {
        break;
      }
    }
    return left;
  };

  const parsePower = (): number => {
    const base = parseUnary();
    const t = peek();
    if (t && t.type === 'op' && (t.value === '**' || t.value === '^')) {
      consume();
      const exp = parsePower();
      return Math.pow(base, exp);
    }
    return base;
  };

  const parseUnary = (): number => {
    const t = peek();
    if (t && t.type === 'op' && (t.value === '-' || t.value === '+')) {
      consume();
      const val = parseUnary();
      return t.value === '-' ? -val : val;
    }
    return parsePrimary();
  };

  const parsePrimary = (): number => {
    const t = consume();
    if (!t) throw new Error('Unexpected end of expression.');
    if (t.type === 'num') return t.value;
    if (t.type === 'lparen') {
      const inner = parseComparison();
      const closing = consume();
      if (!closing || closing.type !== 'rparen') {
        throw new Error('Missing closing parenthesis.');
      }
      return Number(inner);
    }
    if (t.type === 'id') {
      if (peek()?.type === 'lparen') {
        const fn = FUNCTIONS[t.value];
        if (!fn) throw new Error(`Unknown function: ${t.value}`);
        consume(); // (
        const args: number[] = [];
        if (peek()?.type !== 'rparen') {
          args.push(Number(parseComparison()));
          while (peek()?.type === 'comma') {
            consume();
            args.push(Number(parseComparison()));
          }
        }
        const closing = consume();
        if (!closing || closing.type !== 'rparen') {
          throw new Error(`Missing closing parenthesis for ${t.value}()`);
        }
        const out = fn(...args);
        if (!Number.isFinite(out)) throw new Error(`Non-finite result from ${t.value}()`);
        return out;
      }
      if (t.value in CONSTANTS) {
        return CONSTANTS[t.value];
      }
      throw new Error(`Unknown identifier: ${t.value}`);
    }
    throw new Error('Unexpected token in expression.');
  };

  const result = parseComparison();
  if (pos < tokens.length) {
    throw new Error('Unexpected trailing tokens in expression.');
  }
  const formatted =
    typeof result === 'boolean'
      ? String(result)
      : Number.isInteger(result)
        ? String(result)
        : Number(result.toPrecision(10)).toString();

  return { result, formatted };
}
