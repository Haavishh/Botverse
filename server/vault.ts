import fs from 'node:fs';
import path from 'node:path';
import { DATA_ROOT, ensureDataDirectories } from './sandbox';
import type { VaultEntryStatus, VaultProviderId } from '../src/types/botverse';

export const VAULT_PROVIDERS: readonly {
  id: VaultProviderId;
  label: string;
  description: string;
  placeholder: string;
  isLocal?: boolean;
  defaultBaseUrl?: string;
}[] = [
  {
    id: 'gemini',
    label: 'Google Gemini',
    description: 'Powers all Gemini models (Hydrogen, Flash-Lite, Neon, and custom Gemini routes).',
    placeholder: 'AIza...',
  },
  {
    id: 'openrouter',
    label: 'OpenRouter',
    description: 'Powers OpenRouter Auto, Nemotron 3 Ultra 550B, Lightning, and Flint routes.',
    placeholder: 'sk-or-v1-...',
  },
  {
    id: 'groq',
    label: 'Groq',
    description: 'Powers Groq ultra-fast inference routes (Llama 3.3, Mixtral, Qwen).',
    placeholder: 'gsk_...',
  },
  {
    id: 'ollama',
    label: 'Ollama (Local)',
    description: 'Local Ollama or llama.cpp OpenAI-compatible endpoint URL and optional bearer token.',
    placeholder: 'Optional local bearer token',
    isLocal: true,
    defaultBaseUrl: 'http://127.0.0.1:11434/v1',
  },
] as const;

const ALLOWED_PROVIDERS = new Set<string>(VAULT_PROVIDERS.map((p) => p.id));

interface ParsedKeysDocument {
  providers: {
    gemini: string;
    openrouter: string;
    groq: string;
    ollama_url: string;
    ollama_token: string;
  };
  overrides: Record<string, string>;
}

const KEY_ALIASES: Record<string, keyof ParsedKeysDocument['providers']> = {
  gemini: 'gemini',
  gemini_api_key: 'gemini',
  google_gemini: 'gemini',
  google_api_key: 'gemini',
  openrouter: 'openrouter',
  openrouter_api_key: 'openrouter',
  groq: 'groq',
  groq_api_key: 'groq',
  ollama: 'ollama_url',
  ollama_url: 'ollama_url',
  ollama_base_url: 'ollama_url',
  ollama_endpoint: 'ollama_url',
  ollama_token: 'ollama_token',
  ollama_api_key: 'ollama_token',
};

function isValidVaultProvider(id: string): id is VaultProviderId {
  return ALLOWED_PROVIDERS.has(id);
}

export function getVaultFilePath(): string {
  const envOverride = String(process.env.BOTVERSE_API_KEYS_FILE || '').trim();
  if (envOverride) {
    return path.resolve(envOverride);
  }
  return path.join(DATA_ROOT, 'api_keys.md');
}

function emptyDocument(): ParsedKeysDocument {
  return {
    providers: {
      gemini: '',
      openrouter: '',
      groq: '',
      ollama_url: '',
      ollama_token: '',
    },
    overrides: {},
  };
}

function sanitizeLineValue(raw: string): string {
  return raw.replace(/[\r\n\0]/g, '').trim();
}

function stripMarkdownValue(raw: string): string {
  let val = raw.trim();
  if (!val) return '';
  // Ignore HTML comments or common empty placeholders
  if (/^<!--[\s\S]*-->$/.test(val)) return '';
  if (/^\((?:not set|empty|none)\)$/i.test(val)) return '';
  // Strip wrapping backticks or matching single/double quotes
  if (
    (val.startsWith('`') && val.endsWith('`') && val.length >= 2) ||
    (val.startsWith('"') && val.endsWith('"') && val.length >= 2) ||
    (val.startsWith("'") && val.endsWith("'") && val.length >= 2)
  ) {
    val = val.slice(1, -1).trim();
  }
  return sanitizeLineValue(val);
}

export function parseApiKeysMarkdown(markdown: string): ParsedKeysDocument {
  const doc = emptyDocument();
  const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');

  for (const rawLine of lines) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#') || line.startsWith('>') || line.startsWith('<!--') || line.startsWith('```')) {
      continue;
    }

    // Accept "- key: value", "* key: value", "**key**: value", "key: value", or "KEY=value"
    const cleaned = line.replace(/^[-*+]\s+/, '').trim();
    const match = /^[*_`]*([a-zA-Z0-9_.-]+)[*_`]*\s*[:=]\s*(.*)$/.exec(cleaned);
    if (!match) continue;

    const rawKey = match[1].trim().toLowerCase().replace(/-/g, '_');
    const value = stripMarkdownValue(match[2] ?? '');

    if (rawKey in KEY_ALIASES) {
      const target = KEY_ALIASES[rawKey];
      doc.providers[target] = value;
      continue;
    }

    const routeMatch = /^route_(\d+)$/.exec(rawKey);
    if (routeMatch && value) {
      doc.overrides[routeMatch[1]] = value;
    }
  }

  return doc;
}

export function serializeApiKeysMarkdown(doc: ParsedKeysDocument): string {
  const fmt = (val: string) => (val ? ` ${sanitizeLineValue(val)}` : '');
  const lines: string[] = [
    '# Botverse API Keys',
    '',
    '> Local API key configuration (owner-only 0600, excluded from SQLite backups).',
    '> Edit values directly in this Markdown file or update them in Settings -> API Keys.',
    '',
    '## Providers',
    `- gemini:${fmt(doc.providers.gemini)}`,
    `- openrouter:${fmt(doc.providers.openrouter)}`,
    `- groq:${fmt(doc.providers.groq)}`,
    `- ollama_url:${fmt(doc.providers.ollama_url)}`,
    `- ollama_token:${fmt(doc.providers.ollama_token)}`,
  ];

  const overrideEntries = Object.entries(doc.overrides)
    .filter(([, val]) => Boolean(sanitizeLineValue(val)))
    .sort(([a], [b]) => Number(a) - Number(b));

  if (overrideEntries.length > 0) {
    lines.push('', '## Route Overrides');
    for (const [id, val] of overrideEntries) {
      lines.push(`- route_${id}: ${sanitizeLineValue(val)}`);
    }
  }

  lines.push('');
  return lines.join('\n');
}

function writeKeysFile(doc: ParsedKeysDocument): void {
  ensureDataDirectories();
  const target = getVaultFilePath();
  fs.mkdirSync(path.dirname(target), { recursive: true });
  const content = serializeApiKeysMarkdown(doc);
  const tmpFile = `${target}.tmp.${process.pid}.${Date.now()}`;
  fs.writeFileSync(tmpFile, content, { encoding: 'utf8', mode: 0o600 });
  try {
    fs.chmodSync(tmpFile, 0o600);
  } catch {
    // Best-effort permission lock on platforms without POSIX chmod
  }
  fs.renameSync(tmpFile, target);
}

export function ensureVaultFile(): string {
  ensureDataDirectories();
  const target = getVaultFilePath();
  if (!fs.existsSync(target)) {
    writeKeysFile(emptyDocument());
  }
  return target;
}

function readKeysDocument(): { doc: ParsedKeysDocument; mtimeIso: string | null } {
  const target = ensureVaultFile();
  try {
    const raw = fs.readFileSync(target, 'utf8');
    const stat = fs.statSync(target);
    return {
      doc: parseApiKeysMarkdown(raw),
      mtimeIso: stat.mtime.toISOString(),
    };
  } catch {
    return { doc: emptyDocument(), mtimeIso: null };
  }
}

export function maskSecretHint(secret: string): string {
  const clean = secret.trim();
  if (!clean) return '';
  if (clean.length <= 4) return '••••';
  return `••••${clean.slice(-4)}`;
}

function sanitizeLocalBaseUrl(rawUrl: string): string {
  const trimmed = sanitizeLineValue(rawUrl);
  if (!trimmed) return '';
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    throw new Error('Ollama base URL must be a valid http:// or https:// URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Ollama base URL must use http:// or https://.');
  }
  return trimmed.replace(/\/+$/, '');
}

/**
 * Infer which API key family owns a given provider route row.
 */
export function inferVaultFamily(provider: {
  provider_type: string;
  base_url?: string;
  label?: string;
  env_var_name?: string;
}): VaultProviderId | null {
  const ptype = String(provider.provider_type || '').toLowerCase();
  const url = String(provider.base_url || '').toLowerCase();
  const env = String(provider.env_var_name || '').toUpperCase();
  const label = String(provider.label || '').toLowerCase();

  if (ptype === 'gemini' || env === 'GEMINI_API_KEY' || url.includes('generativelanguage.googleapis.com')) {
    return 'gemini';
  }
  if (url.includes('openrouter.ai') || env.startsWith('OPENROUTER_API_KEY') || label.includes('openrouter')) {
    return 'openrouter';
  }
  if (url.includes('api.groq.com') || env === 'GROQ_API_KEY' || label.includes('groq')) {
    return 'groq';
  }
  if (ptype === 'local' || url.includes('11434') || label.includes('ollama')) {
    return 'ollama';
  }
  return null;
}

/**
 * Returns safe, non-secret status metadata for the Settings UI. Never returns raw keys.
 */
export function getVaultStatus(): VaultEntryStatus[] {
  const { doc, mtimeIso } = readKeysDocument();
  return VAULT_PROVIDERS.map((meta) => {
    const secret =
      meta.id === 'ollama' ? doc.providers.ollama_token : doc.providers[meta.id];
    const baseUrl = meta.id === 'ollama' ? doc.providers.ollama_url : '';
    const configured = meta.isLocal ? Boolean(baseUrl) : Boolean(secret);
    return {
      provider: meta.id,
      label: meta.label,
      description: meta.description,
      is_local: Boolean(meta.isLocal),
      configured,
      masked_hint: secret ? maskSecretHint(secret) : '',
      base_url: meta.isLocal ? baseUrl : '',
      default_base_url: meta.defaultBaseUrl || '',
      updated_at: configured ? mtimeIso : null,
    };
  });
}

export function setVaultCredential(
  providerId: string,
  payload: { api_key?: string; base_url?: string },
): VaultEntryStatus[] {
  const slug = String(providerId || '').trim().toLowerCase();
  if (!isValidVaultProvider(slug)) {
    throw new Error('Unsupported provider. Must be gemini, openrouter, groq, or ollama.');
  }

  const { doc } = readKeysDocument();

  if (slug === 'ollama') {
    const nextBaseUrl =
      payload.base_url !== undefined
        ? sanitizeLocalBaseUrl(String(payload.base_url))
        : doc.providers.ollama_url || 'http://127.0.0.1:11434/v1';
    if (!nextBaseUrl) {
      throw new Error('Enter a valid Ollama URL (for example http://127.0.0.1:11434/v1).');
    }
    doc.providers.ollama_url = nextBaseUrl;
    if (payload.api_key !== undefined) {
      doc.providers.ollama_token = sanitizeLineValue(String(payload.api_key));
    }
  } else {
    const cleanKey = sanitizeLineValue(String(payload.api_key ?? ''));
    if (!cleanKey) {
      throw new Error(`Enter a non-empty API key for ${slug}.`);
    }
    if (cleanKey.length > 512) {
      throw new Error('API key exceeds maximum allowed length.');
    }
    doc.providers[slug] = cleanKey;
  }

  writeKeysFile(doc);
  return getVaultStatus();
}

export function clearVaultCredential(providerId: string): VaultEntryStatus[] {
  const slug = String(providerId || '').trim().toLowerCase();
  if (!isValidVaultProvider(slug)) {
    throw new Error('Unsupported provider. Must be gemini, openrouter, groq, or ollama.');
  }
  const { doc } = readKeysDocument();
  if (slug === 'ollama') {
    doc.providers.ollama_url = '';
    doc.providers.ollama_token = '';
  } else {
    doc.providers[slug] = '';
  }
  writeKeysFile(doc);
  return getVaultStatus();
}

/**
 * Per-connection override key stored inside api_keys.md under ## Route Overrides.
 */
export function setProviderOverrideSecret(providerRowId: number, rawSecret: string): void {
  const { doc } = readKeysDocument();
  const key = String(providerRowId);
  const clean = sanitizeLineValue(rawSecret);
  if (!clean) {
    delete doc.overrides[key];
  } else {
    doc.overrides[key] = clean;
  }
  writeKeysFile(doc);
}

export function clearProviderOverrideSecret(providerRowId: number): void {
  const { doc } = readKeysDocument();
  const key = String(providerRowId);
  if (key in doc.overrides) {
    delete doc.overrides[key];
    writeKeysFile(doc);
  }
}

/**
 * INTERNAL ROUTING-ONLY: Resolve the API key from api_keys.md for a provider row.
 * Never expose this return value over HTTP or to UI state.
 */
export function resolveVaultSecret(provider: {
  id: number;
  provider_type: string;
  base_url?: string;
  label?: string;
  env_var_name?: string;
}): string {
  const { doc } = readKeysDocument();
  const override = doc.overrides[String(provider.id)];
  if (override) return override;

  const family = inferVaultFamily(provider);
  if (!family) return '';
  if (family === 'ollama') return doc.providers.ollama_token;
  return doc.providers[family] || '';
}

/**
 * INTERNAL ROUTING-ONLY: Resolve the API key for a specific provider family from api_keys.md.
 */
export function resolveVaultFamilySecret(family: VaultProviderId): string {
  const { doc } = readKeysDocument();
  if (family === 'ollama') return doc.providers.ollama_token;
  return doc.providers[family] || '';
}

export function getVaultOllamaBaseUrl(): string {
  const { doc } = readKeysDocument();
  return doc.providers.ollama_url || '';
}
