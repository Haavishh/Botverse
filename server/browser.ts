import { execFile, execFileSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { validatePublicUrl } from '../src/lib/routing';
import { DATA_ROOT } from './sandbox';

const execFileAsync = promisify(execFile);

export type VirtualBrowserMode = 'markdown' | 'text' | 'structured' | 'html';

export interface VirtualBrowserStatus {
  engine: 'lightpanda' | 'http-fallback';
  installed: boolean;
  binaryPath: string;
  version: string;
}

export interface BrowseOptions {
  url: string;
  mode?: VirtualBrowserMode | string;
  waitSelector?: string;
  extractSelector?: string;
  maxBytes?: number;
  timeoutMs?: number;
}

const versionCache = new Map<string, string>();

function isExecutableFile(candidate: string): boolean {
  if (!candidate) return false;
  try {
    const stat = fs.statSync(candidate);
    if (!stat.isFile()) return false;
    if (process.platform !== 'win32') {
      fs.accessSync(candidate, fs.constants.X_OK);
    }
    return true;
  } catch {
    return false;
  }
}

export function findLightpandaBinary(): string | null {
  const binName = process.platform === 'win32' ? 'lightpanda.exe' : 'lightpanda';
  const envPath = process.env.LIGHTPANDA_PATH?.trim();

  // If LIGHTPANDA_PATH is explicitly set, honor it strictly (even if non-existent, for testability & overrides)
  if (envPath) {
    return isExecutableFile(envPath) ? envPath : null;
  }

  const moduleDir = path.dirname(fileURLToPath(import.meta.url));
  const candidates: string[] = [
    path.join(moduleDir, binName),
    path.join(moduleDir, '..', 'botverse_desktop', binName),
    path.join(DATA_ROOT, 'bin', binName),
    path.join(os.homedir(), '.local', 'bin', binName),
    '/usr/local/bin/lightpanda',
    '/usr/bin/lightpanda',
  ];

  const pathEnv = process.env.PATH || '';
  for (const dir of pathEnv.split(path.delimiter)) {
    const trimmed = dir.trim();
    if (trimmed) {
      candidates.push(path.join(trimmed, binName));
    }
  }

  for (const candidate of candidates) {
    if (isExecutableFile(candidate)) {
      return candidate;
    }
  }
  return null;
}

export function getBrowserStatus(): VirtualBrowserStatus {
  const binaryPath = findLightpandaBinary();
  if (!binaryPath) {
    return {
      engine: 'http-fallback',
      installed: false,
      binaryPath: '',
      version: '',
    };
  }

  let version = versionCache.get(binaryPath) ?? '';
  if (!version) {
    try {
      version = execFileSync(binaryPath, ['version'], {
        timeout: 2500,
        encoding: 'utf8',
        stdio: ['ignore', 'pipe', 'ignore'],
      })
        .trim()
        .slice(0, 80);
      if (version) {
        versionCache.set(binaryPath, version);
      }
    } catch {
      version = 'unknown';
    }
  }

  return {
    engine: 'lightpanda',
    installed: true,
    binaryPath,
    version,
  };
}

function resolveLightpandaDumpMode(
  requestedMode: string | undefined,
  hasSelector: boolean,
): 'markdown' | 'semantic_tree_text' | 'structured_data' | 'html' {
  const norm = String(requestedMode || 'markdown').trim().toLowerCase();
  if (norm === 'structured' || norm === 'structured_data') return 'structured_data';
  if (norm === 'html') return 'html';
  if (norm === 'text' || norm === 'semantic_tree_text') return 'semantic_tree_text';
  // Lightpanda disallows --dump markdown combined with --wait-selector or --dump-selector
  return hasSelector ? 'semantic_tree_text' : 'markdown';
}

function formatLightpandaContent(rawContent: unknown, maxChars: number): string {
  if (typeof rawContent === 'string') {
    return rawContent.trim().slice(0, maxChars);
  }
  if (rawContent && typeof rawContent === 'object') {
    return JSON.stringify(rawContent, null, 2).slice(0, maxChars);
  }
  return '';
}

async function fetchHttpFallback(safeUrl: URL, maxChars: number, timeoutMs: number): Promise<string> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(safeUrl.toString(), {
      signal: controller.signal,
      redirect: 'follow',
      headers: { 'User-Agent': 'Botverse-Agent/1.0' },
    });
    const finalUrl = res.url ? validatePublicUrl(res.url) : safeUrl;
    const raw = await res.text();
    const stripped = raw
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
      .replace(/\s+/g, ' ')
      .trim()
      .slice(0, maxChars);
    return `HTTP ${res.status} [http-fallback] (${finalUrl.hostname}):\n${stripped || '(empty page text)'}`;
  } finally {
    clearTimeout(timer);
  }
}

export async function browseWithVirtualBrowser(opts: BrowseOptions): Promise<string> {
  const safeUrl = validatePublicUrl(String(opts.url ?? ''));
  const maxBytes = Math.max(1000, Math.min(24000, Math.floor(Number(opts.maxBytes) || 8000)));
  const timeoutMs = Math.max(2000, Math.min(30000, Math.floor(Number(opts.timeoutMs) || 12000)));
  const waitSelector = String(opts.waitSelector ?? '').trim();
  const extractSelector = String(opts.extractSelector ?? '').trim();

  const binaryPath = findLightpandaBinary();
  if (!binaryPath) {
    return fetchHttpFallback(safeUrl, Math.min(maxBytes, 8000), Math.min(timeoutMs, 10000));
  }

  const dumpMode = resolveLightpandaDumpMode(opts.mode, Boolean(waitSelector || extractSelector));
  const args: string[] = ['fetch', '--json', '--dump', dumpMode];
  if (dumpMode === 'markdown') {
    args.push('--strip-mode', 'clutter');
  }
  if (dumpMode !== 'structured_data') {
    args.push('--dump-max-bytes', String(maxBytes));
  }
  args.push(
    '--http-timeout',
    String(timeoutMs),
    '--terminate-ms',
    String(timeoutMs),
    '--watchdog-ms',
    String(timeoutMs + 2000),
    '--v8-max-heap-mb',
    '256',
  );
  if (waitSelector) {
    args.push('--wait-selector', waitSelector);
  }
  if (extractSelector) {
    args.push('--dump-selector', extractSelector);
  }
  args.push(safeUrl.toString());

  let stdout = '';
  try {
    const execResult = await execFileAsync(binaryPath, args, {
      timeout: timeoutMs + 4000,
      maxBuffer: 2 * 1024 * 1024,
      encoding: 'utf8',
      env: {
        ...process.env,
        LIGHTPANDA_DISABLE_TELEMETRY: 'true',
      },
    });
    stdout = execResult.stdout;
  } catch (err) {
    const maybeOut = (err as { stdout?: unknown })?.stdout;
    if (typeof maybeOut === 'string' && maybeOut.trim().startsWith('{')) {
      stdout = maybeOut;
    } else {
      throw new Error(`Virtual browser failed: ${err instanceof Error ? err.message : String(err)}`);
    }
  }

  let parsed: {
    url?: string;
    http_status?: number;
    dump?: unknown;
    content?: unknown;
    error?: string | null;
  };
  try {
    parsed = JSON.parse(stdout.trim());
  } catch {
    const cleanRaw = stdout.trim().slice(0, maxBytes);
    if (cleanRaw) {
      return `HTTP 200 [lightpanda/${dumpMode}] (${safeUrl.hostname}):\n${cleanRaw}`;
    }
    throw new Error('Virtual browser returned empty or unparseable output.');
  }

  const finalUrl = parsed.url ? validatePublicUrl(String(parsed.url)) : safeUrl;
  const rawPayload =
    parsed.content !== undefined && parsed.content !== null
      ? parsed.content
      : parsed.dump !== dumpMode
        ? parsed.dump
        : '';
  const extracted = formatLightpandaContent(rawPayload, maxBytes);

  if (parsed.error && !extracted) {
    throw new Error(`Virtual browser error (${finalUrl.hostname}): ${parsed.error}`);
  }

  const statusCode = Number(parsed.http_status || 200);
  return `HTTP ${statusCode} [lightpanda/${dumpMode}] (${finalUrl.hostname}):\n${extracted || '(empty rendered page)'}`;
}
