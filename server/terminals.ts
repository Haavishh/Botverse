import fs from 'node:fs';
import path from 'node:path';
import type {
  TerminalBootSummary,
  TerminalHistoryEntry,
  TerminalPoolSnapshot,
  TerminalQueueEntry,
  TerminalRunResult,
  TerminalSlotState,
} from '../src/types/botverse';
import {
  countTerminalHistory,
  getCurrentAppBoot,
  insertTerminalHistoryEntry,
  listTerminalBootSummaries,
  listTerminalHistory,
  pruneOldTerminalHistory,
  summarizePreviousBootHistory,
} from './db';
import {
  listWorkspaceFiles,
  readWorkspaceFile,
  resolveSandboxedPath,
} from './sandbox';

export const TERMINAL_SLOT_COUNT = 3;
const MAX_QUEUE_LENGTH = 64;
const MAX_HISTORY_ENTRIES = 40;
const MAX_SLEEP_SECONDS = 5;

interface InternalQueueJob {
  id: string;
  botName: string;
  command: string;
  workspaceDir: string;
  preferredTerminal: number | null;
  enqueuedAtMs: number;
  enqueuedAtIso: string;
  resolve: (result: TerminalRunResult) => void;
  reject: (err: Error) => void;
}

interface ProjectTerminalPool {
  projectId: number;
  slots: TerminalSlotState[];
  queue: InternalQueueJob[];
  history: TerminalHistoryEntry[];
  seq: number;
}

const pools = new Map<number, ProjectTerminalPool>();

function createInitialSlots(): TerminalSlotState[] {
  return ([1, 2, 3] as const).map((id) => ({
    id,
    name: `Terminal ${id}`,
    status: 'idle',
    cwd: '',
    activeBotName: null,
    activeCommand: null,
    startedAt: null,
    lastBotName: null,
    lastCommand: null,
    lastOutput: '',
    lastError: null,
    lastFinishedAt: null,
    lastDurationMs: 0,
    runCount: 0,
  }));
}

function getOrCreatePool(projectId: number): ProjectTerminalPool {
  const key = Number(projectId) || 0;
  let pool = pools.get(key);
  if (!pool) {
    pool = {
      projectId: key,
      slots: createInitialSlots(),
      queue: [],
      history: [],
      seq: 0,
    };
    pools.set(key, pool);
  }
  return pool;
}

function tokenizeCommand(raw: string): string[] {
  const tokens: string[] = [];
  let current = '';
  let quote: '"' | "'" | null = null;
  for (let i = 0; i < raw.length; i += 1) {
    const ch = raw[i];
    if (quote) {
      if (ch === quote) {
        quote = null;
      } else {
        current += ch;
      }
      continue;
    }
    if (ch === '"' || ch === "'") {
      quote = ch;
    } else if (/\s/.test(ch)) {
      if (current.length > 0) {
        tokens.push(current);
        current = '';
      }
    } else {
      current += ch;
    }
  }
  if (quote) {
    throw new Error('Unclosed quote in command.');
  }
  if (current.length > 0) {
    tokens.push(current);
  }
  return tokens;
}

function resolveTerminalRelativePath(workspaceDir: string, currentCwd: string, targetArg?: string): string {
  const raw = String(targetArg ?? '').trim();
  const baseCwd = currentCwd ? currentCwd.replace(/^\/+|\/+$/g, '') : '';
  const combined = !raw
    ? baseCwd
    : raw.startsWith('/')
      ? raw.replace(/^\/+/, '')
      : baseCwd
        ? `${baseCwd}/${raw}`
        : raw;
  const resolved = resolveSandboxedPath(workspaceDir, combined || '.');
  const root = path.resolve(workspaceDir);
  const rel = path.relative(root, resolved).split(path.sep).join('/');
  return rel === '.' ? '' : rel;
}

function delayMs(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Executes strictly allowlisted sandboxed commands without spawning any shell.
 * Supports: pwd, cd, ls, tree, cat, head, tail, wc, grep, find, mkdir, echo, sleep.
 */
async function executeAllowlistedTerminalCommand(
  workspaceDir: string,
  slot: TerminalSlotState,
  commandStr: string,
): Promise<string> {
  const trimmed = String(commandStr ?? '').trim();
  if (!trimmed) {
    throw new Error('Empty terminal command.');
  }
  if (/[;&|`$<>]/.test(trimmed)) {
    throw new Error(
      'Shell chaining/redirection operators (;, &, |, `, $, <, >) are blocked. Run one allowlisted command per call.',
    );
  }

  const parts = tokenizeCommand(trimmed);
  if (parts.length === 0) {
    throw new Error('Empty terminal command.');
  }

  const cmd = parts[0].toLowerCase();
  const args = parts.slice(1);

  if (cmd === 'sleep') {
    const rawSec = Number(args[0] ?? '1');
    if (!Number.isFinite(rawSec) || rawSec <= 0) {
      throw new Error('Usage: sleep <seconds> (0.05 to 5)');
    }
    const clamped = Math.min(MAX_SLEEP_SECONDS, Math.max(0.05, rawSec));
    await delayMs(Math.round(clamped * 1000));
    return `Slept ${clamped.toFixed(2)}s on ${slot.name}.`;
  }

  // Yield a macrotask tick so concurrent commands genuinely interleave across the 3 terminal slots.
  await delayMs(10);

  if (cmd === 'pwd') {
    const abs = resolveSandboxedPath(workspaceDir, slot.cwd || '.');
    return abs;
  }

  if (cmd === 'cd') {
    const nextRel = resolveTerminalRelativePath(workspaceDir, slot.cwd, args[0] ?? '/');
    const abs = resolveSandboxedPath(workspaceDir, nextRel || '.');
    if (!fs.existsSync(abs) || !fs.statSync(abs).isDirectory()) {
      throw new Error(`Directory not found: ${args[0] ?? '.'}`);
    }
    slot.cwd = nextRel;
    return `Changed ${slot.name} directory to /${slot.cwd}`;
  }

  if (cmd === 'echo') {
    return args.join(' ');
  }

  if (cmd === 'mkdir') {
    if (!args[0]) throw new Error('Usage: mkdir <relative-folder-path>');
    const rel = resolveTerminalRelativePath(workspaceDir, slot.cwd, args[0]);
    if (!rel) throw new Error('Invalid folder path.');
    const abs = resolveSandboxedPath(workspaceDir, rel);
    fs.mkdirSync(abs, { recursive: true });
    return `Created directory ${rel}/`;
  }

  if (cmd === 'ls') {
    const rel = resolveTerminalRelativePath(workspaceDir, slot.cwd, args[0]);
    const items = listWorkspaceFiles(workspaceDir, rel);
    if (items.length === 0) return '(empty directory)';
    return items
      .map((i) => `${i.isDirectory ? '[dir] ' : '      '}${i.relativePath} (${i.size} B)`)
      .join('\n');
  }

  if (cmd === 'cat') {
    if (!args[0]) throw new Error('Usage: cat <relative-file-path>');
    const rel = resolveTerminalRelativePath(workspaceDir, slot.cwd, args[0]);
    return readWorkspaceFile(workspaceDir, rel, 16384);
  }

  if (cmd === 'head' || cmd === 'tail') {
    if (!args[0]) throw new Error(`Usage: ${cmd} <relative-file-path>`);
    const rel = resolveTerminalRelativePath(workspaceDir, slot.cwd, args[0]);
    const lines = readWorkspaceFile(workspaceDir, rel, 65536).split(/\r?\n/);
    return (cmd === 'head' ? lines.slice(0, 20) : lines.slice(-20)).join('\n');
  }

  if (cmd === 'wc') {
    if (!args[0]) throw new Error('Usage: wc <relative-file-path>');
    const rel = resolveTerminalRelativePath(workspaceDir, slot.cwd, args[0]);
    const text = readWorkspaceFile(workspaceDir, rel, 131072);
    const lines = text ? text.split(/\r?\n/).length : 0;
    const words = text.trim() ? text.trim().split(/\s+/).length : 0;
    const bytes = Buffer.byteLength(text, 'utf8');
    return `${lines} lines, ${words} words, ${bytes} bytes (${rel})`;
  }

  if (cmd === 'grep') {
    if (!args[0]) throw new Error('Usage: grep <search-text> [relative-file-path]');
    const needle = args[0].toLowerCase();
    const targets = args[1]
      ? [resolveTerminalRelativePath(workspaceDir, slot.cwd, args[1])]
      : listWorkspaceFiles(workspaceDir, slot.cwd)
          .filter((e) => !e.isDirectory)
          .map((e) => e.relativePath);
    const matches: string[] = [];
    for (const rel of targets.slice(0, 30)) {
      try {
        const content = readWorkspaceFile(workspaceDir, rel, 65536);
        const lines = content.split(/\r?\n/);
        lines.forEach((line, idx) => {
          if (line.toLowerCase().includes(needle)) {
            matches.push(`${rel}:${idx + 1}: ${line.trim()}`);
          }
        });
      } catch {
        // skip unreadable/binary files
      }
    }
    return matches.length > 0 ? matches.slice(0, 50).join('\n') : `No matches found for "${args[0]}".`;
  }

  if (cmd === 'find') {
    const needle = (args[0] ?? '').toLowerCase();
    const found: string[] = [];
    const walk = (sub: string, depth: number) => {
      if (depth > 4 || found.length >= 100) return;
      for (const item of listWorkspaceFiles(workspaceDir, sub)) {
        if (!needle || item.relativePath.toLowerCase().includes(needle)) {
          found.push(item.isDirectory ? `${item.relativePath}/` : item.relativePath);
        }
        if (item.isDirectory) walk(item.relativePath, depth + 1);
      }
    };
    walk(slot.cwd, 0);
    return found.length > 0 ? found.join('\n') : 'No matching workspace paths found.';
  }

  if (cmd === 'tree') {
    const out: string[] = [];
    const walk = (sub: string, depth: number) => {
      if (depth > 3 || out.length >= 80) return;
      for (const item of listWorkspaceFiles(workspaceDir, sub)) {
        const prefix = `${'  '.repeat(depth)}${item.isDirectory ? '+ ' : '- '}`;
        out.push(`${prefix}${item.name}`);
        if (item.isDirectory) walk(item.relativePath, depth + 1);
      }
    };
    walk(slot.cwd, 0);
    return out.length > 0 ? out.join('\n') : '(empty workspace)';
  }

  throw new Error(
    `Command "${cmd}" is not permitted in the sandboxed terminal. Allowed: pwd, cd, ls, tree, find, cat, head, tail, wc, grep, mkdir, echo, sleep.`,
  );
}

export function getTerminalPoolSnapshot(projectId: number): TerminalPoolSnapshot {
  const pool = getOrCreatePool(projectId);
  const busyCount = pool.slots.filter((s) => s.status === 'busy').length;
  const boot = getCurrentAppBoot();
  const queueEntries: TerminalQueueEntry[] = pool.queue.map((job, idx) => ({
    id: job.id,
    position: idx + 1,
    botName: job.botName,
    command: job.command,
    preferredTerminal: job.preferredTerminal,
    enqueuedAt: job.enqueuedAtIso,
  }));

  let savedHistory: TerminalHistoryEntry[] = [];
  let savedHistoryCount = 0;
  let bootSummaries: TerminalBootSummary[] = [];
  try {
    savedHistory = listTerminalHistory(pool.projectId, { limit: MAX_HISTORY_ENTRIES });
    savedHistoryCount = countTerminalHistory(pool.projectId, false);
    bootSummaries = listTerminalBootSummaries(pool.projectId, 14);
  } catch {
    savedHistory = pool.history.slice(0, MAX_HISTORY_ENTRIES).map((h) => ({ ...h }));
    savedHistoryCount = savedHistory.length;
    bootSummaries = [];
  }

  return {
    projectId: pool.projectId,
    slotCount: TERMINAL_SLOT_COUNT,
    busyCount,
    idleCount: TERMINAL_SLOT_COUNT - busyCount,
    queueLength: queueEntries.length,
    currentBootId: boot.id,
    currentBootStartedAt: boot.startedAt,
    savedHistoryCount,
    slots: pool.slots.map((s) => ({ ...s })),
    queue: queueEntries,
    history: savedHistory,
    bootSummaries,
  };
}

function pickAvailableSlot(pool: ProjectTerminalPool, preferredTerminal: number | null): TerminalSlotState | null {
  if (preferredTerminal && preferredTerminal >= 1 && preferredTerminal <= TERMINAL_SLOT_COUNT) {
    const preferred = pool.slots[preferredTerminal - 1];
    if (preferred && preferred.status === 'idle') {
      return preferred;
    }
  }
  return pool.slots.find((s) => s.status === 'idle') ?? null;
}

function dispatchJobToSlot(pool: ProjectTerminalPool, slot: TerminalSlotState, job: InternalQueueJob, wasQueued: boolean): void {
  const startedMs = Date.now();
  const queuedMs = Math.max(0, startedMs - job.enqueuedAtMs);

  slot.status = 'busy';
  slot.activeBotName = job.botName;
  slot.activeCommand = job.command;
  slot.startedAt = new Date(startedMs).toISOString();

  void (async () => {
    let output = '';
    let errMsg: string | null = null;
    try {
      output = await executeAllowlistedTerminalCommand(job.workspaceDir, slot, job.command);
    } catch (err) {
      errMsg = err instanceof Error ? err.message : 'Terminal command failed.';
    } finally {
      const finishedMs = Date.now();
      const durationMs = Math.max(0, finishedMs - startedMs);
      const finishedIso = new Date(finishedMs).toISOString();

      slot.status = 'idle';
      slot.activeBotName = null;
      slot.activeCommand = null;
      slot.startedAt = null;
      slot.lastBotName = job.botName;
      slot.lastCommand = job.command;
      slot.lastOutput = errMsg ? `Error: ${errMsg}` : output;
      slot.lastError = errMsg;
      slot.lastFinishedAt = finishedIso;
      slot.lastDurationMs = durationMs;
      slot.runCount += 1;

      const currentBoot = getCurrentAppBoot();
      const entry: TerminalHistoryEntry = {
        id: job.id,
        terminalId: slot.id,
        bootId: currentBoot.id,
        isCurrentBoot: true,
        dayKey: finishedIso.slice(0, 10),
        cwd: slot.cwd,
        botName: job.botName,
        command: job.command,
        output: errMsg ? '' : output.slice(0, 2000),
        error: errMsg,
        queuedMs,
        durationMs,
        finishedAt: finishedIso,
      };
      pool.history.unshift(entry);
      if (pool.history.length > MAX_HISTORY_ENTRIES) {
        pool.history.length = MAX_HISTORY_ENTRIES;
      }
      try {
        insertTerminalHistoryEntry({
          id: entry.id,
          projectId: pool.projectId,
          terminalId: slot.id,
          botName: job.botName,
          command: job.command,
          cwd: slot.cwd,
          output: entry.output,
          error: errMsg,
          queuedMs,
          durationMs,
          finishedAt: finishedIso,
          bootId: currentBoot.id,
        });
      } catch {
        // Keep terminal execution resilient if project_id is synthetic/ephemeral in unit tests
      }

      // Immediately drain next queued command in strict FIFO order onto this newly freed terminal!
      if (pool.queue.length > 0) {
        const nextJob = pool.queue.shift()!;
        dispatchJobToSlot(pool, slot, nextJob, true);
      }

      if (errMsg) {
        job.reject(new Error(`[${slot.name}] ${errMsg}`));
      } else {
        job.resolve({
          terminalId: slot.id,
          terminalName: slot.name,
          command: job.command,
          output,
          cwd: slot.cwd,
          queued: wasQueued,
          queuedMs,
          durationMs,
          snapshot: getTerminalPoolSnapshot(pool.projectId),
        });
      }
    }
  })();
}

/**
 * Runs a command on the project's 3-terminal pool:
 * - Uses an idle terminal immediately (honoring preferredTerminal if idle, otherwise failing over to another free terminal).
 * - If all 3 terminals are busy, queues the command in strict FIFO order until a terminal becomes free.
 */
export function runInTerminalPool(opts: {
  projectId: number;
  workspaceDir: string;
  command: string;
  botName?: string;
  preferredTerminal?: number | null;
}): Promise<TerminalRunResult> {
  const pool = getOrCreatePool(opts.projectId);
  const command = String(opts.command ?? '').trim();
  if (!command) {
    return Promise.reject(new Error('Terminal command cannot be empty.'));
  }

  const preferredRaw = opts.preferredTerminal != null ? Number(opts.preferredTerminal) : null;
  const preferredTerminal =
    preferredRaw && Number.isInteger(preferredRaw) && preferredRaw >= 1 && preferredRaw <= TERMINAL_SLOT_COUNT
      ? preferredRaw
      : null;

  const botName = String(opts.botName || 'User').trim() || 'User';

  return new Promise<TerminalRunResult>((resolve, reject) => {
    const freeSlot = pickAvailableSlot(pool, preferredTerminal);
    if (!freeSlot && pool.queue.length >= MAX_QUEUE_LENGTH) {
      reject(new Error(`Terminal queue is full (${MAX_QUEUE_LENGTH} commands waiting). Try again shortly.`));
      return;
    }

    pool.seq += 1;
    const now = Date.now();
    const job: InternalQueueJob = {
      id: `term_${pool.projectId}_${now}_${pool.seq}`,
      botName,
      command,
      workspaceDir: opts.workspaceDir,
      preferredTerminal,
      enqueuedAtMs: now,
      enqueuedAtIso: new Date(now).toISOString(),
      resolve,
      reject,
    };

    if (freeSlot) {
      dispatchJobToSlot(pool, freeSlot, job, false);
    } else {
      pool.queue.push(job);
    }
  });
}

export function resetTerminalPool(projectId: number): TerminalPoolSnapshot {
  const pool = getOrCreatePool(projectId);
  for (const slot of pool.slots) {
    if (slot.status === 'idle') {
      slot.cwd = '';
      slot.lastOutput = '';
      slot.lastError = null;
      slot.lastCommand = null;
      slot.lastBotName = null;
    }
  }
  pool.history = [];
  return getTerminalPoolSnapshot(projectId);
}

export function purgeTerminalPool(projectId: number): void {
  const pid = Number(projectId) || 0;
  const pool = pools.get(pid);
  if (pool) {
    for (const queued of pool.queue.splice(0, pool.queue.length)) {
      try {
        queued.reject(new Error('Project was permanently deleted.'));
      } catch {
        // ignore
      }
    }
    pool.history = [];
    pools.delete(pid);
  }
}

export function pruneProjectTerminalHistory(
  projectId: number,
  options: {
    olderThanDays?: number | null;
    previousBootsOnly?: boolean;
    includeSummaries?: boolean;
    clearAll?: boolean;
  } = {},
): { deletedHistory: number; deletedSummaries: number; snapshot: TerminalPoolSnapshot } {
  const res = pruneOldTerminalHistory(projectId, options);
  const pool = pools.get(Number(projectId) || 0);
  if (pool && options.clearAll) {
    pool.history = [];
  }
  return {
    deletedHistory: res.deletedHistory,
    deletedSummaries: res.deletedSummaries,
    snapshot: getTerminalPoolSnapshot(projectId),
  };
}

export function summarizeProjectTerminalHistory(
  projectId: number,
  summaryDate?: string,
): { createdCount: number; skipped: number; created: TerminalBootSummary[]; snapshot: TerminalPoolSnapshot } {
  const res = summarizePreviousBootHistory({ projectId, summaryDate });
  return {
    createdCount: res.created.length,
    skipped: res.skipped,
    created: res.created,
    snapshot: getTerminalPoolSnapshot(projectId),
  };
}

/**
 * Builds a concise, anti-confusion context block separating the current fresh launch
 * from previous-launch bullet summaries so API models never mistake old terminal logs for live state.
 */
export function buildTerminalPromptContext(projectId: number): string {
  try {
    const boot = getCurrentAppBoot();
    const summaries = listTerminalBootSummaries(projectId, 3);
    const currentRunCount = countTerminalHistory(projectId, true);
    if (summaries.length === 0 && currentRunCount === 0) return '';

    const lines: string[] = [
      `Current Fresh Launch: Launch #${boot.id} (started ${boot.startedAt.slice(0, 16).replace('T', ' ')} UTC) — ${currentRunCount} terminal command(s) run since this fresh launch.`,
    ];
    if (summaries.length > 0) {
      lines.push(
        'Previous Launch Bullet Summaries (historical reference ONLY — do NOT treat as current live terminal output or cwd):',
      );
      for (const s of summaries) {
        lines.push(`[Launch #${s.bootId} · summarized ${s.summaryDate}]`);
        for (const bullet of s.bullets.slice(0, 5)) {
          lines.push(`- ${bullet}`);
        }
      }
    }
    return lines.join('\n').slice(0, 1400);
  } catch {
    return '';
  }
}
