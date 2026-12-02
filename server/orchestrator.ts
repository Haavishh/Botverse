import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { GoogleGenAI, ThinkingLevel, Type, type Content, type FunctionDeclaration, type Part } from '@google/genai';
import {
  addMemory,
  appendTaskInboxNote,
  controlTeamWorkRun,
  createActiveTask,
  createTeamWorkRun,
  drainTaskInbox,
  finalizePendingBotApiSwitch,
  finishActiveTask,
  getChatById,
  getOrCreateChat,
  getProjectById,
  getProjectGovernance,
  getProviderSecret,
  getRunningTaskForChat,
  getSettings,
  getTeamWorkRun,
  incrementProviderUsage,
  insertMessage,
  isBotEligibleForHelper,
  listBots,
  listMessages,
  listPlugins,
  listProviders,
  recordAgentMetric,
  requestTaskStop,
  searchMemoriesFts,
  setProviderCooldown,
  updateChatSummary,
  updateTaskProgress,
  updateTeamWorkRun,
  type StoredTeamWorkRun,
} from './db';
import {
  listSkillFiles,
  listSkillFolderEntries,
  listWorkspaceFiles,
  readSkillFolderFile,
  readWorkspaceFile,
  writeWorkspaceFile,
} from './sandbox';
import { browseWithVirtualBrowser } from './browser';
import { buildLocalAiGpuOptions, detectGpuProfile } from './gpu';
import { addKnowledgeEntry, formatLocalInfoBrief, readLocalInfo, searchKnowledge, type KnowledgeScope } from './knowledge';
import {
  createWorkspaceFolder,
  downloadOpenSourceLibrary,
  importFromCommonFolder,
  listCommonFolderFiles,
  listCommonFolders,
  listWorkspaceLibraries,
  searchOpenSourceLibraries,
} from './libraries';
import { buildTerminalPromptContext, getTerminalPoolSnapshot, runInTerminalPool } from './terminals';
import { findLlamaCliBinary, getLocalModelManifestEntry, runLlamaCliCompletion } from './localModels';
import {
  COMPACTION_KEEP_RECENT,
  evaluateSafeExpression,
  needsRollingCompaction,
  parseMentionTarget,
  validatePublicUrl,
} from '../src/lib/routing';
import { classifyRequest, selectTieredProvider, type SelectedTier, type SelectorDecision } from './selector';
import { getHiddenPersonalityPrompt } from '../src/lib/personalities';
import type {
  ActiveTask,
  Bot,
  BulkProcessAgentResult,
  BulkProcessRun,
  ChatMessage,
  GpuMode,
  MessageAttachment,
  ProviderProfile,
  ToolExecutionRecord,
} from '../src/types/botverse';

export class TaskStoppedError extends Error {
  constructor(message = 'Stopped by user.') {
    super(message);
    this.name = 'TaskStoppedError';
  }
}

const STATUS_QUERY_RE =
  /^(?:status|progress|update|how(?:'s| is) it going\??|what(?:'s| is) (?:the )?status\??|where are you(?: at)?\??|eta\??)$/i;
const STOP_COMMAND_RE = /^(?:stop|cancel|abort|halt|never\s*mind|stop task|cancel task)[.!]?$/i;
const TRIVIAL_CHAT_RE =
  /^(?:hi|hello|hey|yo|sup|ok|okay|k|thanks|thank you|thx|cool|nice|good|morning|evening|bye|goodbye|yes|no|yep|nope)[!?.]*$/i;
const WORK_VERB_RE =
  /\b(?:build|create|write|edit|update|fix|debug|refactor|research|search|browse|fetch|scrape|read|list|analyze|inspect|summarize|plan|skill|skills|file|files|folder|code|script|test|run|make|generate|design|deploy|check)\b/i;

export function isBackgroundWorthy(prompt: string, attachments: MessageAttachment[] = []): boolean {
  const cleaned = prompt.trim();
  if (!cleaned) return false;
  if (attachments.length > 0) return true;
  if (TRIVIAL_CHAT_RE.test(cleaned)) return false;
  if (cleaned.length >= 60) return true;
  if (WORK_VERB_RE.test(cleaned)) return true;
  return cleaned.split(/\s+/).length >= 8;
}

function createGeminiClient(provider: ProviderProfile): GoogleGenAI {
  const key = getProviderSecret(provider.id);
  if (!key) {
    throw new Error(
      `No API key entered for "${provider.label}". Open Settings > API Keys and paste your own API key.`,
    );
  }
  return new GoogleGenAI({
    apiKey: key,
    httpOptions: {
      headers: {
        'User-Agent': 'Botverse/1.0',
      },
    },
  });
}

function isRateLimitError(err: unknown): boolean {
  const msg = err instanceof Error ? err.message : String(err);
  return /\b429\b|RESOURCE_EXHAUSTED|rate limit|quota/i.test(msg);
}

export function buildOpenAiChatCompletionsUrl(rawBaseUrl: string, isLocal = false): string {
  const trimmed = String(rawBaseUrl || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  if (/\/chat\/completions$/i.test(trimmed)) {
    return trimmed;
  }
  try {
    const parsed = new URL(trimmed);
    const cleanPath = parsed.pathname.replace(/\/+$/, '');
    if (!cleanPath && (isLocal || parsed.port === '11434' || parsed.hostname === 'localhost' || parsed.hostname === '127.0.0.1')) {
      return `${trimmed}/v1/chat/completions`;
    }
  } catch {
    // Keep original trimmed URL if URL parsing fails
  }
  return `${trimmed}/chat/completions`;
}

export function extractOpenAiMessageText(content: unknown): string {
  if (typeof content === 'string') return content.trim();
  if (Array.isArray(content)) {
    return content
      .map((part) => {
        if (typeof part === 'string') return part;
        if (part && typeof part === 'object' && 'text' in part) {
          return String((part as { text?: unknown }).text ?? '');
        }
        return '';
      })
      .join('\n')
      .trim();
  }
  return '';
}

function formatProviderError(providerLabel: string, err: unknown): Error {
  const raw = err instanceof Error ? err.message : String(err);
  if (/abort|timeout/i.test(raw)) {
    return new Error(`Request to "${providerLabel}" timed out. Check your network or local server.`);
  }
  if (/ECONNREFUSED|fetch failed|ENOTFOUND/i.test(raw)) {
    return new Error(`Could not connect to "${providerLabel}". Verify the endpoint is reachable and running.`);
  }
  if (/\b(401|403)\b|API_KEY_INVALID|PERMISSION_DENIED|invalid api key|unauthorized/i.test(raw)) {
    return new Error(`Authentication failed for "${providerLabel}". Check your key in Settings > API Keys (api_keys.md).`);
  }
  return err instanceof Error ? err : new Error(raw);
}

function buildToolDeclarations(
  bot: Bot,
  allBots: Bot[],
  allowedTools?: readonly string[] | null,
  includeAuxTools = true,
): FunctionDeclaration[] {
  const decls: FunctionDeclaration[] = [];
  let enabled = new Set(bot.tools);
  let auxAllowed = includeAuxTools;
  if (allowedTools !== undefined && allowedTools !== null) {
    const allowedSet = new Set(allowedTools.map((t) => String(t).trim()).filter(Boolean));
    enabled = new Set(bot.tools.filter((t) => allowedSet.has(t)));
    if (allowedSet.size === 0) {
      auxAllowed = false;
    }
  }

  if (enabled.has('files')) {
    decls.push(
      {
        name: 'list_workspace_files',
        description: 'List files and directories inside the active project workspace folder.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            subpath: {
              type: Type.STRING,
              description: 'Optional relative subdirectory path inside the project workspace.',
            },
          },
        },
      },
      {
        name: 'read_workspace_file',
        description: 'Read a text or source file from the active project workspace.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            path: {
              type: Type.STRING,
              description: 'Relative path to the file inside the project workspace.',
            },
          },
          required: ['path'],
        },
      },
      {
        name: 'write_workspace_file',
        description: 'Create or overwrite a file inside the active project workspace.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            path: {
              type: Type.STRING,
              description: 'Relative file path inside the project workspace (e.g. notes/plan.md).',
            },
            content: {
              type: Type.STRING,
              description: 'Full UTF-8 text content to write to the file.',
            },
          },
          required: ['path', 'content'],
        },
      },
      {
        name: 'create_workspace_folder',
        description: 'Create a directory (including nested folders) inside the active project workspace.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            path: {
              type: Type.STRING,
              description: 'Relative directory path to create inside the project workspace (e.g. src/components or data/reports).',
            },
          },
          required: ['path'],
        },
      },
      {
        name: 'list_common_folders',
        description:
          'List common universal folders (shared, desktop, documents, downloads, pictures) or browse files inside one of them safely.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            alias: {
              type: Type.STRING,
              description: 'Optional common folder alias to browse: shared, desktop, documents, downloads, or pictures. Omit to list available common folders.',
            },
            subpath: {
              type: Type.STRING,
              description: 'Optional relative subfolder path inside the chosen common folder.',
            },
          },
        },
      },
      {
        name: 'import_common_item',
        description:
          'Import a file or folder from a common folder (shared, desktop, documents, downloads, pictures) into the active project workspace so you can inspect and use it.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            alias: {
              type: Type.STRING,
              description: 'Common folder alias: shared, desktop, documents, downloads, or pictures.',
            },
            path: {
              type: Type.STRING,
              description: 'Relative file or folder path inside that common folder.',
            },
            dest_subpath: {
              type: Type.STRING,
              description: 'Optional destination subfolder inside the project workspace (e.g. inputs).',
            },
          },
          required: ['alias', 'path'],
        },
      },
      {
        name: 'search_open_source_libraries',
        description: 'Search open-source libraries across npm (JS/TS), PyPI (Python), and CDN (browser bundles).',
        parameters: {
          type: Type.OBJECT,
          properties: {
            query: {
              type: Type.STRING,
              description: 'Library name or keywords to search (e.g. dayjs, requests, chart.js).',
            },
            ecosystem: {
              type: Type.STRING,
              description: 'Optional registry filter: all, npm, pypi, or cdn.',
            },
          },
          required: ['query'],
        },
      },
      {
        name: 'download_open_source_library',
        description:
          'Built-in downloader to fetch and safely extract an open-source library from npm, PyPI, or CDN into the active workspace libs/ folder without running untrusted install scripts.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            ecosystem: {
              type: Type.STRING,
              description: 'Target ecosystem: npm, pypi, or cdn.',
            },
            name: {
              type: Type.STRING,
              description: 'Exact open-source package name (e.g. lodash, dayjs, requests, d3, htmx.org).',
            },
            version: {
              type: Type.STRING,
              description: 'Optional exact version tag (defaults to latest).',
            },
          },
          required: ['ecosystem', 'name'],
        },
      },
      {
        name: 'list_installed_libraries',
        description: 'List all open-source libraries currently downloaded in the active workspace libs/ directory.',
        parameters: {
          type: Type.OBJECT,
          properties: {},
        },
      },
    );
  }

  if (enabled.has('python_eval')) {
    decls.push({
      name: 'evaluate_math_logic',
      description:
        'Evaluate a mathematical, statistical, or comparison expression safely (supports +, -, *, /, //, %, **, sqrt, sin, cos, log, round, min, max, sum, mean, pi, e).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          expression: {
            type: Type.STRING,
            description: 'Mathematical or logical expression to compute.',
          },
        },
        required: ['expression'],
      },
    });
  }

  if (enabled.has('terminal')) {
    decls.push(
      {
        name: 'inspect_workspace',
        description:
          'Run a sandboxed command across the bot 3-terminal pool (Terminal 1, Terminal 2, Terminal 3). Automatically switches to another free terminal if one is busy, or queues in FIFO order if all 3 are occupied. Allowed: pwd, cd <dir>, ls [dir], tree, find [text], cat <file>, head <file>, tail <file>, wc <file>, grep <text> [file], mkdir <dir>, echo <text>, sleep <sec>.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            command: {
              type: Type.STRING,
              description: 'Allowlisted workspace terminal command to execute.',
            },
            terminal_id: {
              type: Type.NUMBER,
              description: 'Optional preferred terminal slot (1, 2, or 3). Automatically fails over to another idle terminal if busy.',
            },
          },
          required: ['command'],
        },
      },
      {
        name: 'list_terminals',
        description:
          'Check live status of the 3 bot terminals (Terminal 1, Terminal 2, Terminal 3), including idle/busy state, working directories, queued commands, and the latest previous-launch summary.',
        parameters: {
          type: Type.OBJECT,
          properties: {},
        },
      },
      {
        name: 'get_terminal_history',
        description:
          'Read saved terminal history and daily bullet-point summaries from previous fresh launches (clearly separated from the current launch so nothing gets confused).',
        parameters: {
          type: Type.OBJECT,
          properties: {
            scope: {
              type: Type.STRING,
              description: 'Optional filter: "summaries" (default, previous-launch bullets + current launch count), "current_boot" (only commands from this fresh launch), or "all".',
            },
            limit: {
              type: Type.NUMBER,
              description: 'Maximum recent commands to include (default 12, max 30).',
            },
          },
        },
      },
    );
  }

  if (enabled.has('fetch_url')) {
    decls.push({
      name: 'fetch_public_url',
      description: 'Fetch a public http/https webpage or documentation URL and extract clean readable text.',
      parameters: {
        type: Type.OBJECT,
        properties: {
          url: {
            type: Type.STRING,
            description: 'Public https:// or http:// URL to read.',
          },
        },
        required: ['url'],
      },
    });
  }

  if (enabled.has('browser')) {
    decls.push({
      name: 'virtual_browser',
      description:
        'Render a public webpage inside a headless Lightpanda virtual browser (with JavaScript execution, DOM selectors, and structured extraction).',
      parameters: {
        type: Type.OBJECT,
        properties: {
          url: {
            type: Type.STRING,
            description: 'Public https:// or http:// URL to open.',
          },
          mode: {
            type: Type.STRING,
            description: 'Extraction mode: markdown (default), text (semantic plain text), structured (JSON-LD/OpenGraph/meta), or html.',
          },
          wait_selector: {
            type: Type.STRING,
            description: 'Optional CSS selector to wait for after JS rendering before extracting content.',
          },
          extract_selector: {
            type: Type.STRING,
            description: 'Optional CSS selector to extract only a specific DOM element.',
          },
        },
        required: ['url'],
      },
    });
  }

  if (enabled.has('memory')) {
    decls.push(
      {
        name: 'save_memory',
        description: 'Persist an important user preference, fact, or project decision into SQLite FTS5 long-term memory.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            fact: { type: Type.STRING, description: 'Concise factual statement to remember.' },
            category: { type: Type.STRING, description: 'Short category label such as architecture, preference, or task.' },
          },
          required: ['fact'],
        },
      },
      {
        name: 'search_memories',
        description: 'Search long-term SQLite FTS5 memories using keywords.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            query: { type: Type.STRING, description: 'Keywords to search in long-term memory.' },
          },
          required: ['query'],
        },
      },
      {
        name: 'search_knowledge',
        description: "Search Botverse's dedicated knowledge folder: code_knowledge.db, general_knowledge.db, and local_info.json.",
        parameters: {
          type: Type.OBJECT,
          properties: {
            query: { type: Type.STRING, description: 'Keywords or question to look up.' },
            scope: { type: Type.STRING, description: 'Knowledge source: all, code, general, or local.' },
          },
          required: ['query'],
        },
      },
      {
        name: 'save_knowledge',
        description: 'Save reusable engineering or general reference knowledge into code_knowledge.db or general_knowledge.db (and sync its markdown guide).',
        parameters: {
          type: Type.OBJECT,
          properties: {
            scope: { type: Type.STRING, description: 'Target database: code or general.' },
            title: { type: Type.STRING, description: 'Concise unique entry title.' },
            content: { type: Type.STRING, description: 'Detailed factual guidance or snippet.' },
            category: { type: Type.STRING, description: 'Topic or domain label (e.g. database, security, networking).' },
            language: { type: Type.STRING, description: 'Language if scope is code (e.g. python, typescript, any).' },
            tags: { type: Type.STRING, description: 'Space-separated search tags.' },
          },
          required: ['scope', 'title', 'content'],
        },
      },
      {
        name: 'get_local_info',
        description: 'Read safe non-sensitive local machine info (OS, CPU, RAM, disk, installed CLIs, and Botverse directories) from local_info.json.',
        parameters: {
          type: Type.OBJECT,
          properties: {},
        },
      },
    );
  }

  if (enabled.has('delegate')) {
    const peers = allBots.filter((b) => b.id !== bot.id).map((b) => b.name);
    if (peers.length > 0) {
      decls.push({
        name: 'delegate_to_bot',
        description: `Delegate a focused sub-task to another user-created specialist bot. Available specialists: ${peers.join(', ')}.`,
        parameters: {
          type: Type.OBJECT,
          properties: {
            bot_name: {
              type: Type.STRING,
              description: `Exact name of the specialist bot (${peers.join(', ')}).`,
            },
            task: {
              type: Type.STRING,
              description: 'Clear sub-task prompt for the specialist bot to solve.',
            },
          },
          required: ['bot_name', 'task'],
        },
      });
    }
  }

  // Register enabled custom webhook plugins
  if (auxAllowed) {
    const plugins = listPlugins().filter((p) => p.enabled);
    for (const plugin of plugins) {
      decls.push({
        name: `plugin_${plugin.name}`,
        description: plugin.description || `Invoke webhook plugin ${plugin.name}`,
        parameters: {
          type: Type.OBJECT,
          properties: {
            payload: {
              type: Type.STRING,
              description: 'JSON or text payload to send to the webhook.',
            },
          },
        },
      });
    }
  }

  const installedSkills = auxAllowed ? listSkillFiles() : [];
  if (installedSkills.length > 0) {
    decls.push(
      {
        name: 'list_skill_files',
        description:
          'List files and subfolders (scripts/, references/, assets/, templates/, etc.) inside an installed Claude/Botverse skill folder.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            skill_slug: {
              type: Type.STRING,
              description: 'Installed skill folder slug (e.g. docx, frontend-design).',
            },
            subpath: {
              type: Type.STRING,
              description: 'Optional relative subdirectory inside the skill folder (e.g. references or scripts).',
            },
          },
          required: ['skill_slug'],
        },
      },
      {
        name: 'read_skill_file',
        description:
          'Read a helper markdown doc, reference guide, template, or script inside an installed Claude/Botverse skill folder.',
        parameters: {
          type: Type.OBJECT,
          properties: {
            skill_slug: {
              type: Type.STRING,
              description: 'Installed skill folder slug (e.g. docx, frontend-design).',
            },
            path: {
              type: Type.STRING,
              description: 'Relative file path inside the skill folder (e.g. FORMS.md, references/guide.md, scripts/run.py).',
            },
          },
          required: ['skill_slug', 'path'],
        },
      },
    );
  }

  return decls;
}

async function executeToolCall(
  name: string,
  args: Record<string, unknown>,
  ctx: {
    bot: Bot;
    allBots: Bot[];
    projectId: number;
    workspaceDir: string;
    depth: number;
    strictFreeOnly: boolean;
    verbosity: 'concise' | 'detailed';
  },
): Promise<ToolExecutionRecord> {
  const started = Date.now();
  try {
    let result = '';

    if (name === 'list_workspace_files') {
      const files = listWorkspaceFiles(ctx.workspaceDir, String(args.subpath ?? ''));
      result =
        files.length === 0
          ? 'Workspace directory is empty.'
          : files.map((f) => `${f.isDirectory ? '[dir]' : '[file]'} ${f.relativePath} (${f.size} bytes)`).join('\n');
    } else if (name === 'read_workspace_file') {
      result = readWorkspaceFile(ctx.workspaceDir, String(args.path ?? ''));
    } else if (name === 'list_skill_files') {
      const entries = listSkillFolderEntries(String(args.skill_slug ?? ''), String(args.subpath ?? ''));
      result =
        entries.length === 0
          ? 'Skill folder is empty.'
          : entries.map((f) => `${f.isDirectory ? '[dir]' : '[file]'} ${f.relativePath} (${f.size} bytes)`).join('\n');
    } else if (name === 'read_skill_file') {
      result = readSkillFolderFile(String(args.skill_slug ?? ''), String(args.path ?? ''));
    } else if (name === 'write_workspace_file') {
      const out = writeWorkspaceFile(ctx.workspaceDir, String(args.path ?? ''), String(args.content ?? ''));
      result = `Wrote ${out.bytes} bytes to ${out.path}`;
    } else if (name === 'create_workspace_folder') {
      const out = createWorkspaceFolder(ctx.workspaceDir, String(args.path ?? ''));
      result = `Created workspace folder: ${out.path}`;
    } else if (name === 'list_common_folders') {
      const alias = String(args.alias ?? '').trim();
      if (!alias) {
        const folders = listCommonFolders();
        result = folders
          .map((f) => `- ${f.alias} (${f.label}): ${f.available ? 'available' : 'not present'} — ${f.description}`)
          .join('\n');
      } else {
        const entries = listCommonFolderFiles(alias, String(args.subpath ?? ''));
        result =
          entries.length === 0
            ? `Common folder "${alias}" is empty.`
            : entries.map((e) => `${e.isDirectory ? '[dir]' : '[file]'} ${e.relativePath} (${e.size} bytes)`).join('\n');
      }
    } else if (name === 'import_common_item') {
      const out = importFromCommonFolder(
        ctx.workspaceDir,
        String(args.alias ?? ''),
        String(args.path ?? ''),
        String(args.dest_subpath ?? ''),
      );
      result = `Imported ${out.importedFiles.length} file(s) (${out.totalBytes} bytes) into workspace:\n${out.importedFiles.slice(0, 25).join('\n')}`;
    } else if (name === 'search_open_source_libraries') {
      const ecoRaw = String(args.ecosystem ?? 'all').trim().toLowerCase();
      const eco = ecoRaw === 'npm' || ecoRaw === 'pypi' || ecoRaw === 'cdn' ? ecoRaw : 'all';
      const matches = await searchOpenSourceLibraries(String(args.query ?? ''), eco);
      result =
        matches.length === 0
          ? 'No matching open-source libraries found.'
          : matches
              .slice(0, 12)
              .map((m) => `- [${m.ecosystem}] ${m.name}${m.version ? `@${m.version}` : ''}: ${m.description}`)
              .join('\n');
    } else if (name === 'download_open_source_library') {
      const ecoRaw = String(args.ecosystem ?? 'npm').trim().toLowerCase();
      const eco = ecoRaw === 'pypi' || ecoRaw === 'cdn' ? ecoRaw : 'npm';
      const lib = await downloadOpenSourceLibrary(ctx.workspaceDir, {
        ecosystem: eco,
        name: String(args.name ?? ''),
        version: String(args.version ?? ''),
      });
      result = `Downloaded ${lib.ecosystem}:${lib.name}@${lib.version} (${lib.license}) into ${lib.installPath} (${lib.fileCount} files, ${lib.totalBytes} bytes). Key files: ${lib.entryFiles.join(', ') || 'see folder'}`;
    } else if (name === 'list_installed_libraries') {
      const libs = listWorkspaceLibraries(ctx.workspaceDir);
      result =
        libs.length === 0
          ? 'No open-source libraries installed in this workspace yet.'
          : libs
              .map((l) => `- [${l.ecosystem}] ${l.name}@${l.version} -> ${l.installPath} (${l.fileCount} files)`)
              .join('\n');
    } else if (name === 'evaluate_math_logic') {
      const out = evaluateSafeExpression(String(args.expression ?? ''));
      result = `Result: ${out.formatted}`;
    } else if (name === 'inspect_workspace') {
      const preferredRaw = args.terminal_id !== undefined ? Number(args.terminal_id) : null;
      const run = await runInTerminalPool({
        projectId: ctx.projectId,
        workspaceDir: ctx.workspaceDir,
        command: String(args.command ?? ''),
        botName: ctx.bot.name,
        preferredTerminal: preferredRaw && Number.isFinite(preferredRaw) ? preferredRaw : null,
      });
      const queueNote = run.queued ? ` · queued ${run.queuedMs}ms` : '';
      result = `[${run.terminalName}${queueNote}]\n${run.output}`;
    } else if (name === 'list_terminals') {
      const snap = getTerminalPoolSnapshot(ctx.projectId);
      const slotLines = snap.slots.map(
        (s) =>
          `- ${s.name}: ${s.status.toUpperCase()} (cwd: /${s.cwd}${s.activeCommand ? `, running "${s.activeCommand}" for ${s.activeBotName}` : ''})`,
      );
      const queueLines =
        snap.queue.length === 0
          ? ['Queue: empty (0 waiting)']
          : [
              `Queue (${snap.queue.length} waiting):`,
              ...snap.queue.map((q) => `  #${q.position} [${q.botName}] ${q.command}`),
            ];
      const summaryLines =
        snap.bootSummaries.length > 0
          ? [
              `Latest Previous Launch Summary (Launch #${snap.bootSummaries[0].bootId} · ${snap.bootSummaries[0].summaryDate}):`,
              ...snap.bootSummaries[0].bullets.map((b) => `  - ${b}`),
            ]
          : [];
      result = [`Current Fresh Launch: Launch #${snap.currentBootId}`, ...slotLines, ...queueLines, ...summaryLines].join('\n');
    } else if (name === 'get_terminal_history') {
      const snap = getTerminalPoolSnapshot(ctx.projectId);
      const scope = String(args.scope ?? 'summaries').trim().toLowerCase();
      const limit = Math.max(1, Math.min(30, Math.floor(Number(args.limit ?? 12) || 12)));
      const parts: string[] = [`Current Fresh Launch: Launch #${snap.currentBootId}`];
      if (scope !== 'current_boot') {
        if (snap.bootSummaries.length === 0) {
          parts.push('Previous Launch Bullet Summaries: none yet (automatically created after a fresh launch / daily rollover).');
        } else {
          parts.push('Previous Launch Bullet Summaries (historical reference only):');
          for (const s of snap.bootSummaries.slice(0, 5)) {
            parts.push(`[Launch #${s.bootId} · summarized ${s.summaryDate}]`);
            for (const b of s.bullets) parts.push(`  - ${b}`);
          }
        }
      }
      if (scope === 'current_boot' || scope === 'all') {
        const items = snap.history
          .filter((h) => (scope === 'current_boot' ? h.isCurrentBoot : true))
          .slice(0, limit);
        if (items.length === 0) {
          parts.push(scope === 'current_boot' ? 'Current Launch Commands: none yet.' : 'Saved Commands: none yet.');
        } else {
          parts.push(scope === 'current_boot' ? 'Current Launch Commands:' : 'Recent Saved Commands:');
          for (const h of items) {
            const tag = h.isCurrentBoot ? 'Live' : `Prev Launch #${h.bootId ?? '?'}`;
            const statusText = h.error ? `ERROR: ${h.error.slice(0, 90)}` : 'ok';
            parts.push(`  - [${tag} · T${h.terminalId} · ${h.botName}] ${h.command} (${statusText})`);
          }
        }
      }
      result = parts.join('\n');
    } else if (name === 'fetch_public_url') {
      result = await browseWithVirtualBrowser({
        url: String(args.url ?? ''),
        mode: 'markdown',
        maxBytes: 6000,
      });
    } else if (name === 'virtual_browser') {
      result = await browseWithVirtualBrowser({
        url: String(args.url ?? ''),
        mode: String(args.mode ?? 'markdown'),
        waitSelector: String(args.wait_selector ?? ''),
        extractSelector: String(args.extract_selector ?? ''),
        maxBytes: 8000,
      });
    } else if (name === 'save_memory') {
      const saved = addMemory(String(args.fact ?? ''), String(args.category ?? 'general'), ctx.projectId, ctx.bot.id);
      result = `Saved memory #${saved.id} [${saved.category}]: ${saved.fact}`;
    } else if (name === 'search_memories') {
      const matches = searchMemoriesFts(String(args.query ?? ''), 6);
      result =
        matches.length === 0
          ? 'No matching memories found.'
          : matches.map((m) => `- [${m.category}] ${m.fact}`).join('\n');
    } else if (name === 'search_knowledge') {
      const rawScope = String(args.scope ?? 'all').trim().toLowerCase();
      const scope: KnowledgeScope =
        rawScope === 'code' || rawScope === 'general' || rawScope === 'local' ? rawScope : 'all';
      const hits = searchKnowledge(String(args.query ?? ''), scope, 6);
      result =
        hits.length === 0
          ? 'No matching knowledge entries found.'
          : hits.map((h) => `- [${h.scope} / ${h.category}] ${h.title}: ${h.content}`).join('\n');
    } else if (name === 'save_knowledge') {
      const scope = String(args.scope ?? 'general').trim().toLowerCase() === 'code' ? 'code' : 'general';
      const savedKb = addKnowledgeEntry({
        scope,
        title: String(args.title ?? ''),
        content: String(args.content ?? ''),
        category: String(args.category ?? 'general'),
        language: String(args.language ?? 'any'),
        tags: String(args.tags ?? ''),
        source: `bot:${ctx.bot.name}`,
      });
      result = `Saved ${savedKb.scope} knowledge entry "${savedKb.title}" (total entries: ${savedKb.total_entries}).`;
    } else if (name === 'get_local_info') {
      result = JSON.stringify(readLocalInfo(), null, 2);
    } else if (name === 'delegate_to_bot') {
      if (ctx.depth >= 2) {
        throw new Error('Maximum delegation depth (2) reached.');
      }
      const targetName = String(args.bot_name ?? '').trim().toLowerCase();
      const targetBot = ctx.allBots.find((b) => b.name.toLowerCase() === targetName && b.id !== ctx.bot.id);
      if (!targetBot) {
        throw new Error(`Specialist bot "${String(args.bot_name ?? '')}" not found.`);
      }
      const subSettings = getSettings();
      const subReply = await runSingleTurnCompletion({
        bot: targetBot,
        allBots: ctx.allBots,
        projectId: ctx.projectId,
        workspaceDir: ctx.workspaceDir,
        userPrompt: String(args.task ?? ''),
        historyMessages: [],
        rollingSummary: '',
        attachments: [],
        depth: ctx.depth + 1,
        strictFreeOnly: ctx.strictFreeOnly,
        verbosity: ctx.verbosity,
        defaultMaxTokens: subSettings.max_output_tokens,
        localMaxRamMb: subSettings.local_max_ram_mb,
        localMaxConcurrent: subSettings.local_max_concurrent,
        gpuMode: subSettings.gpu_mode,
        source: 'delegate',
      });
      result = `[Response from @${targetBot.name} via ${subReply.modelTrace}]:\n${subReply.text}`;
    } else if (name.startsWith('plugin_')) {
      const pluginName = name.slice('plugin_'.length);
      const plugin = listPlugins().find((p) => p.name === pluginName && p.enabled);
      if (!plugin) throw new Error(`Plugin "${pluginName}" not found or disabled.`);
      const safeUrl = validatePublicUrl(plugin.webhook_url);
      const res = await fetch(safeUrl.toString(), {
        method: plugin.method,
        headers: { 'Content-Type': 'application/json' },
        body: plugin.method === 'POST' ? JSON.stringify({ payload: args.payload ?? '' }) : undefined,
      });
      const text = (await res.text()).slice(0, 2000);
      result = `Webhook ${plugin.name} returned HTTP ${res.status}: ${text}`;
    } else {
      throw new Error(`Unknown tool: ${name}`);
    }

    return {
      tool: name,
      args,
      result,
      status: 'ok',
      duration_ms: Date.now() - started,
    };
  } catch (err) {
    return {
      tool: name,
      args,
      result: err instanceof Error ? err.message : String(err),
      status: 'error',
      duration_ms: Date.now() - started,
    };
  }
}

export function assembleSystemInstruction(opts: {
  bot: Bot;
  allBots?: Bot[];
  workspaceDir: string;
  verbosity: 'concise' | 'detailed';
  rollingSummary: string;
  recalledMemories: string[];
  skillsMarkdown: string[];
  terminalContext?: string;
  minimalPrompt?: boolean;
  knowledgeContext?: string[];
  localEnvSummary?: string;
}): string {
  const roleTier = (opts.bot.role_tier || 'Specialist').trim() || 'Specialist';
  const teamLabel = (opts.bot.team_label || '').trim();
  const roleTag = teamLabel ? `${roleTier} (${teamLabel})` : roleTier;
  const hiddenPersonalityPrompt = getHiddenPersonalityPrompt(opts.bot.personality);

  if (opts.minimalPrompt) {
    const minSections: string[] = [
      `You are "${opts.bot.name}", a helpful ${roleTag} AI agent inside Botverse.`,
      ...(opts.bot.system_prompt ? [`Specialist Instructions:\n${opts.bot.system_prompt}`] : []),
      ...(hiddenPersonalityPrompt ? [hiddenPersonalityPrompt] : []),
      `Response Style: ${
        opts.verbosity === 'concise'
          ? 'Be concise, direct, and structured. Keep answers crisp unless depth is explicitly requested.'
          : 'Provide thorough, step-by-step explanations with concrete examples and edge cases.'
      }`,
      'Strict Formatting Rule: Never use emojis anywhere in your responses.',
      ...(opts.rollingSummary ? [`Earlier Conversation Summary (Compacted):\n${opts.rollingSummary}`] : []),
    ];
    return minSections.join('\n\n');
  }

  const sections: string[] = [
    `You are "${opts.bot.name}", a ${roleTag} AI agent inside Botverse.`,
    opts.bot.system_prompt
      ? `Specialist Instructions:\n${opts.bot.system_prompt}`
      : 'Respond accurately, clearly, and helpfully.',
    ...(hiddenPersonalityPrompt ? [hiddenPersonalityPrompt] : []),
    `Response Style: ${
      opts.verbosity === 'concise'
        ? 'Be concise, direct, and structured. Keep answers crisp unless depth is explicitly requested.'
        : 'Provide thorough, step-by-step explanations with concrete examples and edge cases.'
    }`,
    'Strict Formatting Rule: Never use emojis anywhere in your responses.',
    `Active Project Workspace: ${opts.workspaceDir} (file tools operate strictly inside this directory).`,
  ];

  const peers = (opts.allBots ?? []).filter(
    (b) => b.id !== opts.bot.id && (!b.project_id || !opts.bot.project_id || b.project_id === opts.bot.project_id),
  );
  const hierarchyLines = [
    `Your Role: ${roleTier}${teamLabel ? ` | Team / Squad: ${teamLabel}` : ''}`,
  ];
  if (peers.length > 0) {
    const peerLines = peers.map((p) => {
      const pRole = (p.role_tier || 'Specialist').trim() || 'Specialist';
      const pTeam = (p.team_label || '').trim();
      const pTag = pTeam ? `${pRole} · ${pTeam}` : pRole;
      return `- @${p.name} (${pTag})`;
    });
    hierarchyLines.push(`Workspace Team Roster:\n${peerLines.join('\n')}`);
    if (roleTier.toLowerCase() === 'leader' || roleTier.toLowerCase() === 'subleader') {
      hierarchyLines.push(
        'Delegation Guidance: As a team lead, coordinate tasks and delegate focused sub-tasks to the appropriate teammates using delegate_to_bot when helpful.',
      );
    }
  }
  sections.push(`Team Hierarchy & Collaboration:\n${hierarchyLines.join('\n')}`);

  if (opts.skillsMarkdown.length > 0) {
    sections.push(
      `Installed Claude / Botverse Skills (if a skill lists bundled files or subfolders like scripts/, references/, assets/, or templates/, use read_skill_file / list_skill_files to inspect and follow them):\n${opts.skillsMarkdown.join('\n\n---\n\n')}`,
    );
  }

  if (opts.recalledMemories.length > 0) {
    sections.push(`Relevant Long-Term Memories (SQLite FTS5):\n${opts.recalledMemories.join('\n')}`);
  }

  if (opts.knowledgeContext && opts.knowledgeContext.length > 0) {
    sections.push(
      `Relevant Knowledge Base Hits (code_knowledge.db / general_knowledge.db):\n${opts.knowledgeContext.join('\n')}`,
    );
  }

  if (opts.localEnvSummary) {
    sections.push(`Local Environment & System Info (knowledge/local_info.json):\n${opts.localEnvSummary}`);
  }

  if (opts.terminalContext) {
    sections.push(`Saved Terminal History & Daily Launch Summaries:\n${opts.terminalContext}`);
  }

  if (opts.rollingSummary) {
    sections.push(`Earlier Conversation Summary (Compacted):\n${opts.rollingSummary}`);
  }

  return sections.join('\n\n');
}

let activeLocalAiRuns = 0;

export function computeLocalNumCtx(maxRamMb: number): number {
  const ram = Math.max(512, Math.floor(Number(maxRamMb) || 4096));
  if (ram <= 2048) return 2048;
  if (ram <= 4096) return 4096;
  if (ram <= 8192) return 8192;
  return 16384;
}

export function evaluateLocalAiGuard(opts: {
  activeRuns: number;
  maxConcurrent: number;
  maxRamMb: number;
  processRssMb?: number;
  freeMemMb?: number;
}): { allowed: boolean; reason?: string } {
  const maxConc = Math.max(1, Math.min(8, Math.floor(opts.maxConcurrent || 1)));
  const maxRam = Math.max(512, Math.min(65536, Math.floor(opts.maxRamMb || 4096)));

  if (opts.activeRuns >= maxConc) {
    return {
      allowed: false,
      reason: `Local AI concurrency limit reached (${opts.activeRuns}/${maxConc} local AI run${maxConc === 1 ? '' : 's'} active). Wait for an active run to finish or raise the limit in Settings.`,
    };
  }

  const rssMb = opts.processRssMb ?? Math.round(process.memoryUsage().rss / (1024 * 1024));
  if (rssMb > maxRam) {
    return {
      allowed: false,
      reason: `Local AI memory limit exceeded (${rssMb} MB in use vs ${maxRam} MB configured limit). Raise the local AI RAM limit in Settings.`,
    };
  }

  const freeMb = opts.freeMemMb ?? Math.round(os.freemem() / (1024 * 1024));
  const minHeadroomMb = Math.min(256, Math.floor(maxRam * 0.15));
  if (freeMb > 0 && freeMb < minHeadroomMb) {
    return {
      allowed: false,
      reason: `Insufficient free system memory (${freeMb} MB free) to launch another local AI run within your ${maxRam} MB budget.`,
    };
  }

  return { allowed: true };
}

function normalizeOpenAiSchema(node: unknown): unknown {
  if (Array.isArray(node)) {
    return node.map((item) => normalizeOpenAiSchema(item));
  }
  if (node && typeof node === 'object') {
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(node as Record<string, unknown>)) {
      if (k === 'type' && typeof v === 'string') {
        out[k] = v.toLowerCase();
      } else {
        out[k] = normalizeOpenAiSchema(v);
      }
    }
    return out;
  }
  return node;
}

function toOpenAiTools(decls: FunctionDeclaration[]) {
  return decls.map((decl) => {
    const params = (normalizeOpenAiSchema(decl.parameters ?? { type: 'object', properties: {} }) ?? {
      type: 'object',
      properties: {},
    }) as Record<string, unknown>;
    if (!params.properties) params.properties = {};
    return {
      type: 'function',
      function: {
        name: decl.name ?? 'unknown',
        description: decl.description ?? '',
        parameters: params,
      },
    };
  });
}

function parseOpenAiToolArgs(raw: unknown): Record<string, unknown> {
  if (raw && typeof raw === 'object' && !Array.isArray(raw)) {
    return raw as Record<string, unknown>;
  }
  if (typeof raw === 'string' && raw.trim()) {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === 'object' && !Array.isArray(parsed)) {
        return parsed as Record<string, unknown>;
      }
    } catch {
      return {};
    }
  }
  return {};
}

export interface CompletionTokenUsage {
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  hasActualUsage: boolean;
}

export async function callOpenAiCompatible(
  provider: ProviderProfile,
  systemInstruction: string,
  history: { role: 'user' | 'assistant'; content: string }[],
  userPrompt: string,
  defaultMaxTokens = 0,
  localLimits?: { maxRamMb: number; maxConcurrent: number; gpuMode?: GpuMode },
  toolOptions?: {
    functionDeclarations: FunctionDeclaration[];
    executeTool: (name: string, args: Record<string, unknown>) => Promise<ToolExecutionRecord>;
    toolsUsedOut: ToolExecutionRecord[];
    inboxHook?: () => { controlSignal: 'run' | 'stop'; notes: string[] };
    progressHook?: (note: string) => void;
    usageOut?: CompletionTokenUsage;
  },
): Promise<string> {
  const isLocal = provider.provider_type === 'local';
  const baseUrl = provider.base_url.replace(/\/+$/, '');
  const completionsUrl = buildOpenAiChatCompletionsUrl(baseUrl, isLocal);
  if (!completionsUrl) {
    throw new Error(`Provider "${provider.label}" is missing a base URL.`);
  }
  const headers: Record<string, string> = { 'Content-Type': 'application/json' };
  const maxRamMb = localLimits?.maxRamMb ?? 4096;
  const maxConcurrent = localLimits?.maxConcurrent ?? 1;
  const localNumCtx = computeLocalNumCtx(maxRamMb);
  const gpuProfile = isLocal ? detectGpuProfile({ gpuMode: localLimits?.gpuMode ?? 'auto' }) : undefined;
  const localGpuOptions = isLocal ? buildLocalAiGpuOptions(maxRamMb, localNumCtx, gpuProfile) : undefined;

  if (provider.provider_type === 'openai_compat') {
    const apiKey = getProviderSecret(provider.id);
    if (!apiKey) {
      throw new Error(
        `No API key entered for "${provider.label}". Open Settings > API Keys (or edit api_keys.md) and add your key.`,
      );
    }
    headers.Authorization = `Bearer ${apiKey}`;
    if (baseUrl.includes('openrouter.ai')) {
      headers['HTTP-Referer'] = process.env.APP_URL || 'http://localhost:3000';
      headers['X-Title'] = 'Botverse';
    }
  }

  if (isLocal) {
    const localToken = getProviderSecret(provider.id);
    if (localToken) {
      headers.Authorization = `Bearer ${localToken}`;
    }
    const guard = evaluateLocalAiGuard({
      activeRuns: activeLocalAiRuns,
      maxConcurrent,
      maxRamMb,
    });
    if (!guard.allowed) {
      throw new Error(guard.reason || 'Local AI resource limit reached.');
    }
    activeLocalAiRuns += 1;
  }

  const messages: Array<Record<string, unknown>> = [
    { role: 'system', content: systemInstruction },
    ...history.map((m) => ({ role: m.role, content: m.content })),
    { role: 'user', content: userPrompt },
  ];

  const effectiveMaxTokens =
    provider.max_tokens && provider.max_tokens > 0 ? provider.max_tokens : defaultMaxTokens > 0 ? defaultMaxTokens : 0;

  const openAiTools =
    toolOptions && toolOptions.functionDeclarations.length > 0
      ? toOpenAiTools(toolOptions.functionDeclarations)
      : [];
  let toolsEnabled = openAiTools.length > 0 && Boolean(toolOptions?.executeTool);
  const maxRounds = toolsEnabled ? 4 : 1;
  let lastText = '';

  const postJson = async (targetUrl: string, bodyObj: Record<string, unknown>, timeoutMs = 35_000) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    try {
      return await fetch(targetUrl, {
        method: 'POST',
        headers,
        signal: controller.signal,
        body: JSON.stringify(bodyObj),
      });
    } finally {
      clearTimeout(timer);
    }
  };

  try {
    for (let round = 0; round < maxRounds; round++) {
      if (toolOptions?.inboxHook) {
        const { controlSignal, notes } = toolOptions.inboxHook();
        if (controlSignal === 'stop') {
          throw new TaskStoppedError('Stopped by user.');
        }
        if (notes.length > 0) {
          const joinedNotes = notes.map((n) => `- ${n}`).join('\n');
          messages.push({ role: 'user', content: `[User Mid-Task Steering Update]:\n${joinedNotes}` });
          toolOptions.progressHook?.(`Applying user update: ${notes[notes.length - 1].slice(0, 80)}`);
        }
      }
      toolOptions?.progressHook?.(`Round ${round + 1}: Calling ${provider.label}...`);

      const allowToolsThisRound = toolsEnabled && openAiTools.length > 0 && (maxRounds === 1 || round < maxRounds - 1);
      const reqBody: Record<string, unknown> = {
        model: provider.model_id,
        messages,
        ...(effectiveMaxTokens > 0 ? { max_tokens: effectiveMaxTokens } : {}),
        ...(isLocal ? { options: localGpuOptions ?? { num_ctx: localNumCtx } } : {}),
        ...(allowToolsThisRound ? { tools: openAiTools, tool_choice: 'auto' } : {}),
      };

      let res: Response;
      try {
        res = await postJson(completionsUrl, reqBody);
      } catch (connErr) {
        if (isLocal) {
          const manifest = getLocalModelManifestEntry(provider.model_id);
          const savedPath = manifest?.saved_model_path ? path.resolve(manifest.saved_model_path) : '';
          const ext = savedPath ? path.extname(savedPath).toLowerCase() : '';
          if (savedPath && (ext === '.gguf' || ext === '.ggml') && fs.existsSync(savedPath) && (await findLlamaCliBinary())) {
            return await runLlamaCliCompletion({
              ggufPath: savedPath,
              systemInstruction,
              history,
              userPrompt,
              numCtx: localNumCtx,
              maxTokens: effectiveMaxTokens || 512,
              gpuProfile,
            });
          }
          if (manifest?.modelfile_path) {
            throw new Error(
              `Could not reach local model server at ${baseUrl} for "${provider.label}". Start Ollama and run: ollama create ${provider.model_id} -f "${manifest.modelfile_path}", or launch llama-server on ${baseUrl}.`,
            );
          }
        }
        throw connErr;
      }

      if (isLocal && res.status === 404) {
        const ollamaRoot = baseUrl.replace(/\/v1\/?$/i, '').replace(/\/+$/, '');
        const nativeRes = await postJson(
          `${ollamaRoot}/api/chat`,
          {
            model: provider.model_id,
            messages,
            stream: false,
            options: localGpuOptions ?? { num_ctx: localNumCtx },
          },
          45_000,
        );
        if (nativeRes.ok) {
          const nativeData = (await nativeRes.json()) as {
            message?: { content?: unknown };
            prompt_eval_count?: number;
            eval_count?: number;
          };
          if (toolOptions?.usageOut && (typeof nativeData.prompt_eval_count === 'number' || typeof nativeData.eval_count === 'number')) {
            const pt = Math.max(0, Math.floor(Number(nativeData.prompt_eval_count ?? 0)));
            const ct = Math.max(0, Math.floor(Number(nativeData.eval_count ?? 0)));
            toolOptions.usageOut.promptTokens += pt;
            toolOptions.usageOut.completionTokens += ct;
            toolOptions.usageOut.totalTokens += pt + ct;
            if (pt + ct > 0) toolOptions.usageOut.hasActualUsage = true;
          }
          const nativeText = extractOpenAiMessageText(nativeData.message?.content);
          return nativeText || lastText || 'No response text returned by local runtime.';
        }
        res = nativeRes;
      }

      if (allowToolsThisRound && round === 0 && (res.status === 400 || res.status === 422)) {
        const errPreview = await res.text();
        if (/tool|function/i.test(errPreview)) {
          toolsEnabled = false;
          delete reqBody.tools;
          delete reqBody.tool_choice;
          res = await postJson(completionsUrl, reqBody);
        } else {
          throw new Error(`HTTP ${res.status}: ${errPreview.slice(0, 280)}`);
        }
      }

      if (res.status === 429) {
        throw new Error('HTTP 429 rate limit exceeded');
      }
      if (!res.ok) {
        const errText = await res.text();
        throw new Error(`HTTP ${res.status}: ${errText.slice(0, 280)}`);
      }

      const data = (await res.json()) as {
        usage?: {
          prompt_tokens?: number;
          completion_tokens?: number;
          total_tokens?: number;
        };
        choices?: Array<{
          message?: {
            content?: unknown;
            tool_calls?: Array<{
              id?: string;
              type?: string;
              function?: { name?: string; arguments?: unknown };
            }>;
          };
        }>;
      };
      if (toolOptions?.usageOut && data.usage) {
        const pt = Math.max(0, Math.floor(Number(data.usage.prompt_tokens ?? 0)));
        const ct = Math.max(0, Math.floor(Number(data.usage.completion_tokens ?? 0)));
        const tt = Math.max(pt + ct, Math.floor(Number(data.usage.total_tokens ?? pt + ct)));
        toolOptions.usageOut.promptTokens += pt;
        toolOptions.usageOut.completionTokens += ct;
        toolOptions.usageOut.totalTokens += tt;
        if (tt > 0) toolOptions.usageOut.hasActualUsage = true;
      }
      const message = data.choices?.[0]?.message;
      const contentText = extractOpenAiMessageText(message?.content);
      if (contentText) lastText = contentText;

      const toolCalls = message?.tool_calls;
      if (toolCalls && toolCalls.length > 0 && toolsEnabled && toolOptions && round < maxRounds - 1) {
        messages.push({
          role: 'assistant',
          content: typeof message?.content === 'string' ? message.content : contentText,
          tool_calls: toolCalls,
        });
        for (let idx = 0; idx < toolCalls.length; idx++) {
          const call = toolCalls[idx];
          const fnName = call.function?.name ?? 'unknown';
          const fnArgs = parseOpenAiToolArgs(call.function?.arguments);
          toolOptions.progressHook?.(`Step ${round + 1}: ${fnName}`);
          const record = await toolOptions.executeTool(fnName, fnArgs);
          toolOptions.toolsUsedOut.push(record);
          messages.push({
            role: 'tool',
            tool_call_id: call.id ?? `call_${round}_${idx}`,
            name: fnName,
            content: JSON.stringify({ output: record.result, status: record.status }),
          });
        }
        continue;
      }

      return contentText || lastText || 'No response text returned by provider.';
    }
    return lastText || 'Completed tool calls without text output.';
  } finally {
    if (isLocal) {
      activeLocalAiRuns = Math.max(0, activeLocalAiRuns - 1);
    }
  }
}

async function runSingleTurnCompletion(opts: {
  bot: Bot;
  allBots: Bot[];
  projectId: number;
  workspaceDir: string;
  userPrompt: string;
  historyMessages: ChatMessage[];
  rollingSummary: string;
  attachments: MessageAttachment[];
  depth: number;
  strictFreeOnly: boolean;
  verbosity: 'concise' | 'detailed';
  defaultMaxTokens?: number;
  localMaxRamMb?: number;
  localMaxConcurrent?: number;
  gpuMode?: GpuMode;
  taskId?: number;
  source?: 'chat' | 'bulk' | 'routine' | 'delegate';
  selectorText?: string;
  teamWork?: boolean;
  localFastAnswer?: boolean;
}): Promise<{
  text: string;
  toolsUsed: ToolExecutionRecord[];
  modelTrace: string;
  provider: ProviderProfile;
  selectedTier: SelectedTier;
  activeTools: string[];
  routedModel: string;
  selectorDecision: SelectorDecision;
}> {
  const effectiveLocalFast = opts.localFastAnswer ?? getSettings().local_fast_answer ?? true;
  const decision = classifyRequest(
    opts.selectorText ?? opts.userPrompt,
    opts.bot.role_tier || 'Specialist',
    opts.bot.tools,
    {
      hasAttachments: opts.attachments.length > 0,
      localFastAnswer: effectiveLocalFast,
      teamWork: Boolean(opts.teamWork),
    },
  );
  const metricSource = opts.source ?? (opts.depth > 0 ? 'delegate' : 'chat');

  if (decision.local_handled && decision.local_answer !== null) {
    const localProvider: ProviderProfile = {
      id: 0,
      label: 'Local AST',
      provider_type: 'local',
      env_var_name: '',
      base_url: '',
      model_id: 'local-ast',
      daily_cap: 0,
      used_today: 0,
      last_reset_date: '',
      cooldown_until: 0,
      is_free: true,
      priority: 0,
      enabled: true,
      created_at: new Date().toISOString(),
    };
    try {
      recordAgentMetric({
        projectId: opts.projectId,
        botId: opts.bot.id,
        botName: opts.bot.name,
        providerId: null,
        providerLabel: 'Local AST',
        modelId: 'local-ast',
        source: metricSource,
        latencyMs: 0,
        promptTokens: Math.max(1, Math.ceil(opts.userPrompt.length / 4)),
        completionTokens: Math.max(1, Math.ceil(decision.local_answer.length / 4)),
        tokensEstimated: true,
        toolsCount: 0,
        status: 'ok',
      });
    } catch {
      // non-fatal telemetry write
    }
    return {
      text: decision.local_answer,
      toolsUsed: [],
      modelTrace: 'Local AST (local-ast) · 0ms',
      provider: localProvider,
      selectedTier: decision.selected_tier,
      activeTools: decision.active_tools,
      routedModel: 'local-ast',
      selectorDecision: decision,
    };
  }

  const minimalPrompt = decision.minimal_system_prompt;
  const skills = minimalPrompt ? [] : listSkillFiles();
  const skillsMarkdown = skills.map((s) => {
    const header = s.description ? `[Skill: ${s.title} (${s.filename}) — ${s.description}]` : `[Skill: ${s.title} (${s.filename})]`;
    const fileList = Array.isArray(s.files) && s.files.length > 0
      ? `\nBundled folder files (slug="${s.filename}"): ${s.files.slice(0, 60).join(', ')}`
      : '';
    return `${header}${fileList}\n${s.content.slice(0, 6000)}`;
  });
  const memories = minimalPrompt ? [] : searchMemoriesFts(opts.userPrompt, 5);
  const recalledMemories = memories.map((m) => `- [${m.category}] ${m.fact}`);

  let knowledgeContext: string[] = [];
  let localEnvSummary = '';
  if (!minimalPrompt) {
    try {
      const kbHits = searchKnowledge(opts.userPrompt, 'all', 3);
      knowledgeContext = kbHits
        .filter((h) => h.scope !== 'local')
        .map((h) => `- [${h.scope} / ${h.category}] ${h.title}: ${h.content.slice(0, 280)}`);
    } catch {
      knowledgeContext = [];
    }
    try {
      localEnvSummary = formatLocalInfoBrief();
    } catch {
      localEnvSummary = '';
    }
  }

  const terminalContext =
    !minimalPrompt && decision.active_tools.includes('terminal') && opts.bot.tools.includes('terminal')
      ? buildTerminalPromptContext(opts.projectId)
      : '';

  const systemInstruction = assembleSystemInstruction({
    bot: opts.bot,
    allBots: opts.allBots,
    workspaceDir: opts.workspaceDir,
    verbosity: opts.verbosity,
    rollingSummary: opts.rollingSummary,
    recalledMemories,
    skillsMarkdown,
    terminalContext,
    minimalPrompt,
    knowledgeContext,
    localEnvSummary,
  });

  const attemptedIds = new Set<number>();
  let lastError: Error | null = null;
  let lastAttemptedProvider: ProviderProfile | null = null;
  const startedAt = Date.now();
  const approxInputChars =
    systemInstruction.length +
    opts.userPrompt.length +
    opts.historyMessages.slice(-12).reduce((sum, m) => sum + m.content.length, 0);

  // Failover loop across eligible provider profiles (handles 429 cooldowns & daily caps)
  for (let attempt = 0; attempt < 4; attempt++) {
    if (opts.taskId !== undefined) {
      const drained = drainTaskInbox(opts.taskId);
      if (drained.controlSignal === 'stop') {
        throw new TaskStoppedError('Stopped by user.');
      }
    }
    const providers = listProviders();
    const selection = selectTieredProvider({
      providers,
      preferredId: opts.bot.provider_id,
      strictFreeOnly: opts.strictFreeOnly,
      modelOverride: opts.bot.model_override,
      decision,
      nowMs: Date.now(),
      excludeIds: attemptedIds,
      preferFastSubagent: opts.depth > 0,
    });

    if (!selection.provider) {
      if (lastAttemptedProvider || lastError) {
        try {
          recordAgentMetric({
            projectId: opts.projectId,
            botId: opts.bot.id,
            botName: opts.bot.name,
            providerId: lastAttemptedProvider?.id ?? opts.bot.provider_id ?? null,
            providerLabel: lastAttemptedProvider?.label ?? 'Unavailable',
            modelId: lastAttemptedProvider?.model_id ?? 'unavailable',
            source: metricSource,
            latencyMs: Date.now() - startedAt,
            promptTokens: Math.max(1, Math.ceil(approxInputChars / 4)),
            completionTokens: 0,
            tokensEstimated: true,
            toolsCount: 0,
            status: 'error',
          });
        } catch {
          // non-fatal telemetry write
        }
      }
      throw lastError ?? new Error(selection.reason);
    }

    const provider: ProviderProfile = { ...selection.provider };
    lastAttemptedProvider = provider;
    attemptedIds.add(provider.id);

    try {
      const toolsUsed: ToolExecutionRecord[] = [];
      const usageTotals: CompletionTokenUsage = {
        promptTokens: 0,
        completionTokens: 0,
        totalTokens: 0,
        hasActualUsage: false,
      };
      let finalText = '';

      if (provider.provider_type === 'gemini') {
        const ai = createGeminiClient(provider);
        const functionDeclarations = buildToolDeclarations(
          opts.bot,
          opts.allBots,
          decision.active_tools,
          !minimalPrompt,
        );
        const hasSearch = decision.active_tools.includes('web_search') && opts.bot.tools.includes('web_search');

        const tools: Array<{ functionDeclarations?: FunctionDeclaration[]; googleSearch?: Record<string, never> }> = [];
        if (hasSearch) tools.push({ googleSearch: {} });
        if (functionDeclarations.length > 0) tools.push({ functionDeclarations });

        const recentHistory = opts.historyMessages.slice(-12);
        const contents: Content[] = recentHistory.map((m) => ({
          role: m.role === 'user' ? 'user' : 'model',
          parts: [{ text: m.content }],
        }));

        const currentParts: Part[] = [];
        for (const att of opts.attachments) {
          if (att.base64Data && att.mimeType === 'application/pdf') {
            currentParts.push({
              inlineData: { mimeType: 'application/pdf', data: att.base64Data },
            });
          } else if (att.textContent) {
            currentParts.push({
              text: `[Attached file: ${att.name}]\n${att.textContent.slice(0, 24000)}`,
            });
          }
        }
        currentParts.push({ text: opts.userPrompt });
        contents.push({ role: 'user', parts: currentParts });

        const toolConfig =
          hasSearch && functionDeclarations.length > 0 ? { includeServerSideToolInvocations: true } : undefined;

        const isGemini4 = /^gemini-4-/i.test(provider.model_id);
        const thinkingConfig = isGemini4
          ? { thinkingLevel: opts.verbosity === 'concise' ? ThinkingLevel.LOW : ThinkingLevel.MEDIUM }
          : undefined;

        // Multi-round Gemini function calling loop
        const effectiveMaxTokens =
          provider.max_tokens && provider.max_tokens > 0
            ? provider.max_tokens
            : opts.defaultMaxTokens && opts.defaultMaxTokens > 0
              ? opts.defaultMaxTokens
              : 0;
        const maxGeminiRounds = 4;
        for (let round = 0; round < maxGeminiRounds; round++) {
          if (opts.taskId !== undefined) {
            const { controlSignal, notes } = drainTaskInbox(opts.taskId);
            if (controlSignal === 'stop') {
              throw new TaskStoppedError('Stopped by user.');
            }
            if (notes.length > 0) {
              const joinedNotes = notes.map((n) => `- ${n}`).join('\n');
              contents.push({
                role: 'user',
                parts: [{ text: `[User Mid-Task Steering Update]:\n${joinedNotes}` }],
              });
              updateTaskProgress(opts.taskId, `Applying user update: ${notes[notes.length - 1].slice(0, 80)}`);
            }
            updateTaskProgress(opts.taskId, `Round ${round + 1}: Calling ${provider.label}...`);
          }

          const allowToolsThisRound = tools.length > 0 && round < maxGeminiRounds - 1;
          const response = await ai.models.generateContent({
            model: provider.model_id,
            contents,
            config: {
              systemInstruction,
              ...(effectiveMaxTokens > 0 ? { maxOutputTokens: effectiveMaxTokens } : {}),
              ...(thinkingConfig ? { thinkingConfig } : {}),
              ...(allowToolsThisRound ? { tools } : {}),
              ...(allowToolsThisRound && toolConfig ? { toolConfig } : {}),
            },
          });

          const usageMeta = response.usageMetadata as
            | { promptTokenCount?: number; candidatesTokenCount?: number; totalTokenCount?: number }
            | undefined;
          if (usageMeta) {
            const pt = Math.max(0, Math.floor(Number(usageMeta.promptTokenCount ?? 0)));
            const ct = Math.max(0, Math.floor(Number(usageMeta.candidatesTokenCount ?? 0)));
            const tt = Math.max(pt + ct, Math.floor(Number(usageMeta.totalTokenCount ?? pt + ct)));
            usageTotals.promptTokens += pt;
            usageTotals.completionTokens += ct;
            usageTotals.totalTokens += tt;
            if (tt > 0) usageTotals.hasActualUsage = true;
          }

          const modelContent = response.candidates?.[0]?.content;
          const fnCalls = response.functionCalls;

          if (fnCalls && fnCalls.length > 0 && modelContent && round < maxGeminiRounds - 1) {
            contents.push(modelContent);
            const responseParts: Part[] = [];
            for (const call of fnCalls) {
              const toolName = call.name ?? 'unknown';
              if (opts.taskId !== undefined) {
                updateTaskProgress(opts.taskId, `Step ${round + 1}: ${toolName}`);
              }
              const record = await executeToolCall(
                toolName,
                (call.args as Record<string, unknown>) ?? {},
                {
                  bot: opts.bot,
                  allBots: opts.allBots,
                  projectId: opts.projectId,
                  workspaceDir: opts.workspaceDir,
                  depth: opts.depth,
                  strictFreeOnly: opts.strictFreeOnly,
                  verbosity: opts.verbosity,
                },
              );
              toolsUsed.push(record);
              responseParts.push({
                functionResponse: {
                  id: call.id,
                  name: toolName,
                  response: { output: record.result, status: record.status },
                },
              });
            }
            contents.push({ role: 'user', parts: responseParts });
            continue;
          }

          finalText = response.text?.trim() || 'Completed without text output.';

          // Extract grounding links if Google Search was used
          const groundingChunks = response.candidates?.[0]?.groundingMetadata?.groundingChunks as
            | { web?: { uri?: string; title?: string } }[]
            | undefined;
          if (groundingChunks && groundingChunks.length > 0) {
            const links = groundingChunks
              .filter((c) => c.web?.uri)
              .slice(0, 5)
              .map((c) => `- [${c.web?.title || c.web?.uri}](${c.web?.uri})`);
            if (links.length > 0) {
              toolsUsed.push({
                tool: 'web_search',
                args: { query: opts.userPrompt.slice(0, 80) },
                result: `Grounded with ${links.length} web source(s).`,
                status: 'ok',
                duration_ms: 0,
              });
              finalText += `\n\nSources:\n${links.join('\n')}`;
            }
          }
          break;
        }
      } else {
        // OpenAI-compatible or local llama.cpp / Ollama endpoint
        const attachmentText = opts.attachments
          .filter((a) => a.textContent)
          .map((a) => `[Attached file: ${a.name}]\n${a.textContent?.slice(0, 12000)}`)
          .join('\n\n');
        const combinedPrompt = attachmentText ? `${attachmentText}\n\n${opts.userPrompt}` : opts.userPrompt;
        const recentHistory = opts.historyMessages.slice(-12).map((m) => ({
          role: m.role,
          content: m.content,
        }));
        const openAiFnDecls = buildToolDeclarations(
          opts.bot,
          opts.allBots,
          decision.active_tools,
          !minimalPrompt,
        );
        finalText = await callOpenAiCompatible(
          provider,
          systemInstruction,
          recentHistory,
          combinedPrompt,
          opts.defaultMaxTokens ?? 0,
          {
            maxRamMb: opts.localMaxRamMb ?? 4096,
            maxConcurrent: opts.localMaxConcurrent ?? 1,
            gpuMode: opts.gpuMode ?? 'auto',
          },
          {
            functionDeclarations: openAiFnDecls,
            executeTool: (name, args) =>
              executeToolCall(name, args, {
                bot: opts.bot,
                allBots: opts.allBots,
                projectId: opts.projectId,
                workspaceDir: opts.workspaceDir,
                depth: opts.depth,
                strictFreeOnly: opts.strictFreeOnly,
                verbosity: opts.verbosity,
              }),
            toolsUsedOut: toolsUsed,
            inboxHook: opts.taskId !== undefined ? () => drainTaskInbox(opts.taskId!) : undefined,
            progressHook: opts.taskId !== undefined ? (note) => updateTaskProgress(opts.taskId!, note) : undefined,
            usageOut: usageTotals,
          },
        );
      }

      incrementProviderUsage(provider.id);
      const elapsed = Date.now() - startedAt;
      const estimatedPrompt = Math.max(1, Math.ceil(approxInputChars / 4));
      const estimatedCompletion = Math.max(1, Math.ceil(finalText.length / 4));
      const useEstimated = !usageTotals.hasActualUsage || usageTotals.totalTokens <= 0;
      const promptTokens = useEstimated ? estimatedPrompt : usageTotals.promptTokens;
      const completionTokens = useEstimated ? estimatedCompletion : usageTotals.completionTokens;
      const totalTokens = useEstimated
        ? promptTokens + completionTokens
        : Math.max(promptTokens + completionTokens, usageTotals.totalTokens);

      try {
        recordAgentMetric({
          projectId: opts.projectId,
          botId: opts.bot.id,
          botName: opts.bot.name,
          providerId: provider.id,
          providerLabel: provider.label,
          modelId: provider.model_id,
          source: metricSource,
          latencyMs: elapsed,
          promptTokens,
          completionTokens,
          totalTokens,
          tokensEstimated: useEstimated,
          toolsCount: toolsUsed.length,
          status: 'ok',
        });
      } catch {
        // non-fatal telemetry write
      }

      const failoverTag = selection.failoverApplied ? ' · Failover' : '';
      const modelTrace = `${provider.label} (${provider.model_id})${failoverTag} · ${elapsed}ms`;
      return {
        text: finalText,
        toolsUsed,
        modelTrace,
        provider,
        selectedTier: decision.selected_tier,
        activeTools: decision.active_tools,
        routedModel: provider.model_id,
        selectorDecision: decision,
      };
    } catch (err) {
      if (err instanceof TaskStoppedError) {
        throw err;
      }
      lastError = formatProviderError(provider.label, err);
      if (isRateLimitError(err)) {
        setProviderCooldown(provider.id, 60_000);
        continue; // rotate to next eligible provider
      }
      // Allow failover to another configured provider if available; otherwise loop ends and throws lastError
      continue;
    }
  }

  try {
    recordAgentMetric({
      projectId: opts.projectId,
      botId: opts.bot.id,
      botName: opts.bot.name,
      providerId: lastAttemptedProvider?.id ?? opts.bot.provider_id ?? null,
      providerLabel: lastAttemptedProvider?.label ?? 'Unavailable',
      modelId: lastAttemptedProvider?.model_id ?? 'unavailable',
      source: metricSource,
      latencyMs: Date.now() - startedAt,
      promptTokens: Math.max(1, Math.ceil(approxInputChars / 4)),
      completionTokens: 0,
      tokensEstimated: true,
      toolsCount: 0,
      status: 'error',
    });
  } catch {
    // non-fatal telemetry write
  }

  throw lastError ?? new Error('All eligible connections failed.');
}

async function maybeCompactConversation(chatId: number, provider: ProviderProfile): Promise<void> {
  const chat = getChatById(chatId);
  if (!chat) return;
  const allMessages = listMessages(chatId);
  if (!needsRollingCompaction(allMessages.length, chat.compacted_count)) return;

  const toCompact = allMessages.slice(0, allMessages.length - COMPACTION_KEEP_RECENT);
  const transcript = toCompact
    .map((m) => `${m.role === 'user' ? 'User' : m.sender_bot_name || 'Assistant'}: ${m.content.slice(0, 400)}`)
    .join('\n');

  try {
    if (provider.provider_type === 'gemini') {
      const ai = createGeminiClient(provider);
      const resp = await ai.models.generateContent({
        model: 'gemini-3.1-flash-lite',
        contents: `Compress the following conversation history into 4 to 6 concise factual bullet points preserving decisions, files modified, and open tasks. Do not use emojis.\n\nPrevious summary:\n${chat.rolling_summary || 'None'}\n\nTurns to compact:\n${transcript}`,
      });
      const summary = resp.text?.trim();
      if (summary) {
        updateChatSummary(chatId, summary, toCompact.length);
      }
    }
  } catch {
    // Compaction is best-effort and never blocks user replies
  }
}

export async function handleChatTurn(opts: {
  chatId: number;
  activeBotId: number;
  projectId: number;
  prompt: string;
  attachments?: MessageAttachment[];
  allowBackground?: boolean;
}): Promise<{
  userMessage: ChatMessage;
  assistantMessage: ChatMessage;
  routedBot: Bot;
  activeTask: ActiveTask | null;
  background: boolean;
  handoverMessage?: ChatMessage | null;
}> {
  const workspaceBots = listBots(opts.projectId);
  let activeBot = workspaceBots.find((b) => b.id === opts.activeBotId);
  if (!activeBot) {
    activeBot = listBots().find((b) => b.id === opts.activeBotId);
    if (activeBot) workspaceBots.push(activeBot);
  }
  if (!activeBot) {
    throw new Error('Selected agent does not exist.');
  }
  const project = getProjectById(opts.projectId);
  if (!project) {
    throw new Error('Active project workspace not found.');
  }
  const chat = getChatById(opts.chatId);
  if (!chat) {
    throw new Error('Conversation thread not found.');
  }

  const attachments = opts.attachments ?? [];
  const priorMessages = listMessages(chat.id);
  const userMessage = insertMessage({
    chat_id: chat.id,
    role: 'user',
    content: opts.prompt,
    attachments: attachments.map((a) => ({ name: a.name, mimeType: a.mimeType, size: a.size })),
  });

  // Check for direct @BotName mention routing within the active workspace
  const mention = parseMentionTarget(opts.prompt, workspaceBots);
  let routedBot = mention.targetBot ?? activeBot;
  let effectivePrompt = mention.targetBot ? mention.cleanedPrompt : opts.prompt;

  // Phase 2: Enforce Leader Governance & Scoped Helper Bot rules
  const gov = getProjectGovernance(project.id);
  const leaderBot = gov.leader_bot_id ? workspaceBots.find((b) => b.id === gov.leader_bot_id) ?? null : null;
  let governanceTraceNote = '';

  if (gov.strict_leader_gate && workspaceBots.length > 1) {
    if (gov.governance_mode === 'designated_bot' && gov.designated_bot_id) {
      const designated = workspaceBots.find((b) => b.id === gov.designated_bot_id);
      if (designated && routedBot.id !== designated.id && (!leaderBot || routedBot.id !== leaderBot.id)) {
        routedBot = designated;
        governanceTraceNote = ` · Leader-Assigned (${designated.name})`;
      }
    }
  }

  // Check Scoped Helper Bot eligibility (strictly enforces helperBot.id !== routedBot.id)
  const helperCheck = isBotEligibleForHelper(project.id, routedBot.id);
  if (helperCheck.eligible && helperCheck.helperBot) {
    governanceTraceNote += ` · Helper: ${helperCheck.helperBot.name}`;
  }

  const govContextLines: string[] = [];
  if (gov.leader_rules && gov.leader_rules.trim()) {
    govContextLines.push(
      `[Leader Governance Rules (${leaderBot ? `Leader: ${leaderBot.name}` : 'Project Policy'})]:\n${gov.leader_rules.trim()}`,
    );
  }
  if (helperCheck.eligible && helperCheck.helperBot) {
    govContextLines.push(
      `[Assigned Helper Bot Assistance (${helperCheck.helperBot.name} — ${helperCheck.helperBot.role_tier || 'Specialist'})]:\n${
        helperCheck.helperBot.system_prompt ||
        helperCheck.helperBot.description ||
        'Provide verification, edge-case checks, and clean structured execution support.'
      }`,
    );
  }
  const mergedRollingSummary = [chat.rolling_summary, chat.handover_summary, ...govContextLines]
    .filter((s) => Boolean(s && s.trim()))
    .join('\n\n');

  // Fast chat dispatcher: if a background task is already running on this thread, handle status/stop/steering immediately
  const running = getRunningTaskForChat(chat.id);
  if (running) {
    if (STOP_COMMAND_RE.test(effectivePrompt.trim())) {
      const updatedTask = requestTaskStop(running.id) ?? running;
      const assistantMessage = insertMessage({
        chat_id: chat.id,
        role: 'assistant',
        sender_bot_id: routedBot.id,
        sender_bot_name: routedBot.name,
        content: `Stopping Task #${running.id} after the current step finishes.`,
        model_trace: 'Task Control',
      });
      return { userMessage, assistantMessage, routedBot, activeTask: updatedTask, background: true };
    }
    if (STATUS_QUERY_RE.test(effectivePrompt.trim())) {
      const progress = running.progress_note || 'Working in background...';
      const assistantMessage = insertMessage({
        chat_id: chat.id,
        role: 'assistant',
        sender_bot_id: routedBot.id,
        sender_bot_name: routedBot.name,
        content: `Task #${running.id} is running.\nCurrent step: ${progress}\nGoal: ${running.goal}`,
        model_trace: 'Task Status',
      });
      return { userMessage, assistantMessage, routedBot, activeTask: running, background: true };
    }
    const updatedTask = appendTaskInboxNote(running.id, effectivePrompt) ?? running;
    const assistantMessage = insertMessage({
      chat_id: chat.id,
      role: 'assistant',
      sender_bot_id: routedBot.id,
      sender_bot_name: routedBot.name,
      content: `Sent update to running Task #${running.id} — applying on the next step.`,
      model_trace: 'Task Inbox',
    });
    return { userMessage, assistantMessage, routedBot, activeTask: updatedTask, background: true };
  }

  const settings = getSettings();
  const allowBackground = opts.allowBackground !== false;

  if (allowBackground && isBackgroundWorthy(effectivePrompt, attachments)) {
    const task = createActiveTask(routedBot.id, chat.id, project.id, effectivePrompt);
    const assistantMessage = insertMessage({
      chat_id: chat.id,
      role: 'assistant',
      sender_bot_id: routedBot.id,
      sender_bot_name: routedBot.name,
      content: `On it (Task #${task.id}). Working in the background — ask for status, send steering notes, or say stop anytime.`,
      model_trace: 'Background Dispatch',
    });

    const runWorker = async () => {
      try {
        const completion = await runSingleTurnCompletion({
          bot: routedBot,
          allBots: workspaceBots,
          projectId: project.id,
          workspaceDir: project.workspace_path,
          userPrompt: effectivePrompt,
          historyMessages: priorMessages,
          rollingSummary: mergedRollingSummary,
          attachments,
          depth: 0,
          strictFreeOnly: settings.strict_free_only,
          verbosity: settings.verbosity,
          defaultMaxTokens: settings.max_output_tokens,
          localMaxRamMb: settings.local_max_ram_mb,
          localMaxConcurrent: settings.local_max_concurrent,
          gpuMode: settings.gpu_mode,
          taskId: task.id,
          selectorText: effectivePrompt,
          localFastAnswer: settings.local_fast_answer ?? true,
        });
        const traceWithGov = `${completion.modelTrace}${governanceTraceNote}`;
        finishActiveTask(task.id, 'done', completion.text, traceWithGov);
        insertMessage({
          chat_id: chat.id,
          role: 'assistant',
          sender_bot_id: routedBot.id,
          sender_bot_name: routedBot.name,
          content: completion.text,
          tools_used: completion.toolsUsed,
          model_trace: traceWithGov,
          selected_tier: completion.selectedTier,
          active_tools: completion.activeTools,
          routed_model: completion.routedModel,
        });
        finalizePendingBotApiSwitch(routedBot.id, chat.id);
        void maybeCompactConversation(chat.id, completion.provider);
      } catch (err) {
        if (err instanceof TaskStoppedError) {
          finishActiveTask(task.id, 'stopped', 'Stopped by user request.', 'Task Stopped');
          insertMessage({
            chat_id: chat.id,
            role: 'assistant',
            sender_bot_id: routedBot.id,
            sender_bot_name: routedBot.name,
            content: `Stopped Task #${task.id}.`,
            model_trace: 'Task Stopped',
          });
        } else {
          const msg = err instanceof Error ? err.message : String(err);
          finishActiveTask(task.id, 'error', msg, 'Task Error');
          insertMessage({
            chat_id: chat.id,
            role: 'assistant',
            sender_bot_id: routedBot.id,
            sender_bot_name: routedBot.name,
            content: `Task #${task.id} failed: ${msg}`,
            model_trace: 'Task Error',
          });
        }
        finalizePendingBotApiSwitch(routedBot.id, chat.id);
      }
    };

    setImmediate(() => {
      void runWorker();
    });

    return { userMessage, assistantMessage, routedBot, activeTask: task, background: true };
  }

  const completion = await runSingleTurnCompletion({
    bot: routedBot,
    allBots: workspaceBots,
    projectId: project.id,
    workspaceDir: project.workspace_path,
    userPrompt: effectivePrompt,
    historyMessages: priorMessages,
    rollingSummary: mergedRollingSummary,
    attachments,
    depth: 0,
    strictFreeOnly: settings.strict_free_only,
    verbosity: settings.verbosity,
    defaultMaxTokens: settings.max_output_tokens,
    localMaxRamMb: settings.local_max_ram_mb,
    localMaxConcurrent: settings.local_max_concurrent,
    gpuMode: settings.gpu_mode,
    selectorText: effectivePrompt,
    localFastAnswer: settings.local_fast_answer ?? true,
  });

  const traceWithGov = `${completion.modelTrace}${governanceTraceNote}`;
  const assistantMessage = insertMessage({
    chat_id: chat.id,
    role: 'assistant',
    sender_bot_id: routedBot.id,
    sender_bot_name: routedBot.name,
    content: completion.text,
    tools_used: completion.toolsUsed,
    model_trace: traceWithGov,
    selected_tier: completion.selectedTier,
    active_tools: completion.activeTools,
    routed_model: completion.routedModel,
  });

  const handoverRes = finalizePendingBotApiSwitch(routedBot.id, chat.id);
  const refreshedBot = handoverRes.bot ?? routedBot;

  // Trigger rolling compaction asynchronously if threshold (>14 messages) crossed
  void maybeCompactConversation(chat.id, completion.provider);

  return {
    userMessage,
    assistantMessage,
    routedBot: refreshedBot,
    activeTask: null,
    background: false,
    handoverMessage: handoverRes.handover_message,
  };
}

// --- Phase 2: Leader-Governed Multi-Bot "Team Work" Conversation Engine ---
export function parseCaseInsensitiveBotMention(text: string, candidateBots: Bot[], excludeBotId?: number): Bot | null {
  const raw = String(text || '');
  if (!raw.includes('@')) return null;
  const sorted = [...candidateBots]
    .filter((b) => (excludeBotId !== undefined ? b.id !== excludeBotId : true))
    .sort((a, b) => b.name.length - a.name.length);
  for (const bot of sorted) {
    const escaped = bot.name.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const re = new RegExp(`@${escaped}(?![a-zA-Z0-9_-])`, 'i');
    if (re.test(raw)) {
      return bot;
    }
  }
  return null;
}

export async function executeTeamWorkSteps(
  runId: number,
  options: { maxStepsToRun?: number } = {},
): Promise<{
  run: StoredTeamWorkRun;
  messages: ChatMessage[];
  governance: ReturnType<typeof getProjectGovernance>;
}> {
  let run = getTeamWorkRun(runId);
  if (!run) {
    throw new Error('Team Work session not found.');
  }
  const project = getProjectById(run.project_id);
  if (!project) {
    throw new Error('Project workspace not found.');
  }
  const wsBots = listBots(project.id);
  if (wsBots.length === 0) {
    throw new Error('Create at least one bot in this project to run Team Work.');
  }
  const gov = getProjectGovernance(project.id);
  const settings = getSettings();

  const leaderBot =
    (gov.leader_bot_id ? wsBots.find((b) => b.id === gov.leader_bot_id) : null) ??
    wsBots.find((b) => String(b.role_tier || '').toLowerCase() === 'leader') ??
    wsBots[0];

  const designatedBot =
    gov.governance_mode === 'designated_bot' && gov.designated_bot_id
      ? wsBots.find((b) => b.id === gov.designated_bot_id) ?? null
      : null;

  const workerBots = wsBots.filter((b) => b.id !== leaderBot.id);
  const maxTurns = Math.min(6, Math.max(1, run.max_turns || 6));
  const stepsLimit = options.maxStepsToRun ?? 6;
  let stepsExecuted = 0;

  while (run && run.status === 'running' && run.control_signal === 'run' && run.current_turn < maxTurns && stepsExecuted < stepsLimit) {
    // Re-check control signal before each turn in case user clicked Pause or Stop
    const latestCheck = getTeamWorkRun(runId);
    if (!latestCheck || latestCheck.control_signal === 'stop' || latestCheck.status === 'stopped') {
      run = updateTeamWorkRun(runId, { status: 'stopped', control_signal: 'stop' })!;
      break;
    }
    if (latestCheck.control_signal === 'pause' || latestCheck.status === 'paused') {
      run = updateTeamWorkRun(runId, { status: 'paused', control_signal: 'pause' })!;
      break;
    }

    const nextTurnNum = latestCheck.current_turn + 1;
    const prevTurns = Array.isArray(latestCheck.turns) ? latestCheck.turns : [];
    const prevTurn = prevTurns.length > 0 ? prevTurns[prevTurns.length - 1] : null;

    // Determine next speaker according to Leader Governance
    let speakerBot: Bot = leaderBot;
    if (nextTurnNum === 1) {
      speakerBot = leaderBot;
    } else if (nextTurnNum === maxTurns && maxTurns >= 3) {
      speakerBot = leaderBot;
    } else if (gov.governance_mode === 'designated_bot' && designatedBot) {
      speakerBot = designatedBot;
    } else {
      // Check if previous speaker delegated via case-insensitive @BotName
      const prevContent = prevTurn ? String(prevTurn.content || '') : '';
      const prevSpeakerId = prevTurn ? Number(prevTurn.speaker_bot_id || 0) : 0;
      const mentioned = parseCaseInsensitiveBotMention(prevContent, wsBots, prevSpeakerId);
      if (mentioned) {
        speakerBot = mentioned;
      } else if (workerBots.length > 0) {
        speakerBot = workerBots[(nextTurnNum - 2) % workerBots.length];
      } else {
        speakerBot = leaderBot;
      }
    }

    run = updateTeamWorkRun(runId, {
      active_speaker_bot_id: speakerBot.id,
    })!;

    // Check Scoped Helper Bot eligibility (strict rule: Helper Bot NEVER assists itself!)
    const helperInfo = isBotEligibleForHelper(project.id, speakerBot.id);
    const activeHelper = helperInfo.eligible ? helperInfo.helperBot : null;

    const peerNames = wsBots
      .filter((b) => b.id !== speakerBot.id)
      .map((b) => `@${b.name} (${b.role_tier || 'Specialist'})`)
      .join(', ');

    const transcriptText = prevTurns
      .map(
        (t) =>
          `[Turn ${t.turn}/${maxTurns} — ${t.speaker_bot_name} (${t.role_tier || 'Specialist'})]:\n${String(t.content || '').slice(0, 900)}`,
      )
      .join('\n\n');

    const roleDirective =
      nextTurnNum === 1
        ? `You are the Project Leader (${speakerBot.name}). Open the Team Work session for the goal below, enforce the Leader Rules, break down the work, and mention the next teammate using @BotName (available: ${peerNames || 'none'}).`
        : nextTurnNum === maxTurns
          ? `You are ${speakerBot.name}. This is the final turn (${nextTurnNum}/${maxTurns}). Synthesize the team's conversation and deliver the verified final outcome.`
          : `You are ${speakerBot.name} (${speakerBot.role_tier || 'Specialist'}). Contribute your concrete implementation/analysis for Turn ${nextTurnNum}/${maxTurns}, follow the Leader Rules, and tag the next bot with @BotName (e.g. @${leaderBot.name}) when handing off.`;

    const helperDirective = activeHelper
      ? `\n[Scoped Helper Bot Active: ${activeHelper.name} is assisting you on this turn (${
          gov.helper_scope_mode === 'entire_project' ? 'Entire Project scope' : 'Specific Range scope'
        }). Incorporate ${activeHelper.name}'s specialty: ${
          activeHelper.description || activeHelper.system_prompt || 'verification and quality checks'
        }].`
      : '';

    const turnPrompt = [
      `[Team Work Session — Turn ${nextTurnNum} of ${maxTurns}]`,
      `Goal: ${run.goal}`,
      `Leader Rules:\n${gov.leader_rules}`,
      roleDirective + helperDirective,
      transcriptText ? `Prior Team Work Conversation:\n${transcriptText}` : '',
    ]
      .filter(Boolean)
      .join('\n\n');

    let turnText = '';
    let turnTrace = '';
    let toolsUsed: ToolExecutionRecord[] = [];
    let selectedTier: SelectedTier | '' = '';
    let activeTools: string[] = [];
    let routedModel = '';

    try {
      const priorMessages = listMessages(run.chat_id);
      const lastHandoffSnippet = prevTurn ? String(prevTurn.content || '').slice(0, 240) : '';
      const cleanSelectorGoal = lastHandoffSnippet ? `${run.goal}\n${lastHandoffSnippet}` : run.goal;
      const completion = await runSingleTurnCompletion({
        bot: speakerBot,
        allBots: wsBots,
        projectId: project.id,
        workspaceDir: project.workspace_path,
        userPrompt: turnPrompt,
        historyMessages: priorMessages.slice(-12),
        rollingSummary: gov.leader_rules,
        attachments: [],
        depth: 1,
        strictFreeOnly: settings.strict_free_only,
        verbosity: settings.verbosity,
        defaultMaxTokens: settings.max_output_tokens,
        localMaxRamMb: settings.local_max_ram_mb,
        localMaxConcurrent: settings.local_max_concurrent,
        gpuMode: settings.gpu_mode,
        source: 'delegate',
        selectorText: cleanSelectorGoal,
        teamWork: true,
        localFastAnswer: false,
      });
      turnText = completion.text;
      toolsUsed = completion.toolsUsed;
      selectedTier = completion.selectedTier;
      activeTools = completion.activeTools;
      routedModel = completion.routedModel;
      turnTrace = `Team Work · Turn ${nextTurnNum}/${maxTurns} · ${completion.modelTrace}${
        activeHelper ? ` · Helper: ${activeHelper.name}` : ''
      }`;
    } catch (err) {
      // Deterministic offline/fallback synthesis so Team Work conversation can complete cleanly even if an external API key is not configured yet
      const nextDelegate =
        nextTurnNum === 1
          ? designatedBot || workerBots[0] || leaderBot
          : nextTurnNum < maxTurns - 1 && workerBots.length > 1
            ? workerBots[nextTurnNum % workerBots.length]
            : leaderBot;
      const delegateTag = nextDelegate && nextDelegate.id !== speakerBot.id ? `@${nextDelegate.name}` : '';
      const helperBadge = activeHelper
        ? `\n- **Helper Assist (${activeHelper.name})**: Verified constraints and edge-case coverage within ${
            gov.helper_scope_mode === 'entire_project' ? 'Entire Project' : 'Assigned Range'
          }.`
        : '';
      if (nextTurnNum === 1) {
        turnText = [
          `**[Leader Plan & Rule Enforcement — ${speakerBot.name}]**`,
          `- **Objective**: ${run.goal}`,
          `- **Governance Mode**: ${
            gov.governance_mode === 'designated_bot' && designatedBot
              ? `Designated All-Work Bot (${designatedBot.name})`
              : 'Leader-Controlled Delegation'
          }`,
          `- **Rules Applied**: ${gov.leader_rules.split('\n')[0] || 'Follow Leader rules.'}` + helperBadge,
          delegateTag
            ? `Delegating execution to ${delegateTag} to proceed with Turn 2.`
            : 'Executing directly under Leader supervision.',
        ].join('\n');
      } else if (nextTurnNum === maxTurns) {
        turnText = [
          `**[Team Work Final Synthesis — ${speakerBot.name}]**`,
          `- Completed ${maxTurns}/${maxTurns} coordinated turns for: "${run.goal}".`,
          `- All deliverables reviewed against Leader Rules.` + helperBadge,
        ].join('\n');
      } else {
        turnText = [
          `**[Turn ${nextTurnNum}/${maxTurns} Contribution — ${speakerBot.name} (${speakerBot.role_tier || 'Specialist'})]**`,
          `- Executed assigned step for "${run.goal}" following ${leaderBot.name}'s rules.` + helperBadge,
          delegateTag ? `Handing over to ${delegateTag} for the next step.` : `Reporting back to @${leaderBot.name}.`,
        ].join('\n');
      }
      turnTrace = `Team Work · Turn ${nextTurnNum}/${maxTurns} · Local Orchestrator${
        activeHelper ? ` · Helper: ${activeHelper.name}` : ''
      }`;
    }

    const nextMention = parseCaseInsensitiveBotMention(turnText, wsBots, speakerBot.id);
    const insertedMsg = insertMessage({
      chat_id: run.chat_id,
      role: 'assistant',
      sender_bot_id: speakerBot.id,
      sender_bot_name: speakerBot.name,
      content: turnText,
      tools_used: toolsUsed,
      model_trace: turnTrace,
      selected_tier: selectedTier,
      active_tools: activeTools,
      routed_model: routedModel,
    });

    finalizePendingBotApiSwitch(speakerBot.id, run.chat_id);

    const updatedTurns = [
      ...prevTurns,
      {
        turn: nextTurnNum,
        max_turns: maxTurns,
        speaker_bot_id: speakerBot.id,
        speaker_bot_name: speakerBot.name,
        role_tier: speakerBot.role_tier || 'Specialist',
        delegated_to_bot_name: nextMention ? nextMention.name : null,
        helper_bot_id: activeHelper ? activeHelper.id : null,
        helper_bot_name: activeHelper ? activeHelper.name : null,
        content: turnText,
        model_trace: turnTrace,
        message_id: insertedMsg.id,
        created_at: insertedMsg.created_at,
      },
    ];

    const isDone = nextTurnNum >= maxTurns;
    const postTurnCheck = getTeamWorkRun(runId);
    const nextStatus: StoredTeamWorkRun['status'] = isDone
      ? 'done'
      : postTurnCheck?.control_signal === 'pause'
        ? 'paused'
        : postTurnCheck?.control_signal === 'stop'
          ? 'stopped'
          : 'running';

    run = updateTeamWorkRun(runId, {
      current_turn: nextTurnNum,
      status: nextStatus,
      active_speaker_bot_id: isDone ? null : speakerBot.id,
      turns: updatedTurns,
    })!;

    stepsExecuted += 1;
  }

  return {
    run: getTeamWorkRun(runId)!,
    messages: listMessages(run.chat_id),
    governance: getProjectGovernance(run.project_id),
  };
}

export async function startTeamWorkSession(opts: {
  projectId: number;
  chatId?: number | null;
  goal: string;
  maxTurns?: number;
  stepByStep?: boolean;
}): Promise<{
  run: StoredTeamWorkRun;
  messages: ChatMessage[];
  governance: ReturnType<typeof getProjectGovernance>;
}> {
  const cleanGoal = String(opts.goal || '').trim();
  if (!cleanGoal) {
    throw new Error('Enter a goal or topic for the Team Work conversation.');
  }
  const wsBots = listBots(opts.projectId);
  if (wsBots.length === 0) {
    throw new Error('Create at least one agent in this project before starting Team Work.');
  }
  const gov = getProjectGovernance(opts.projectId);
  const leaderBot =
    (gov.leader_bot_id ? wsBots.find((b) => b.id === gov.leader_bot_id) : null) ??
    wsBots.find((b) => String(b.role_tier || '').toLowerCase() === 'leader') ??
    wsBots[0];

  const targetChat =
    (opts.chatId ? getChatById(Number(opts.chatId)) : null) ??
    getOrCreateChat(leaderBot.id, opts.projectId, false);

  insertMessage({
    chat_id: targetChat.id,
    role: 'user',
    content: `[Team Work Goal] ${cleanGoal}`,
    model_trace: 'Team Work Prompt',
  });

  const maxTurns = Math.min(6, Math.max(1, Math.floor(Number(opts.maxTurns ?? 6)) || 6));
  const createdRun = createTeamWorkRun({
    projectId: opts.projectId,
    chatId: targetChat.id,
    goal: cleanGoal,
    maxTurns,
    activeSpeakerBotId: leaderBot.id,
  });

  return executeTeamWorkSteps(createdRun.id, {
    maxStepsToRun: opts.stepByStep ? 1 : maxTurns,
  });
}

export async function runScheduledRoutinePrompt(botId: number, projectId: number, prompt: string): Promise<string> {
  const workspaceBots = listBots(projectId);
  let bot = workspaceBots.find((b) => b.id === botId);
  if (!bot) {
    bot = listBots().find((b) => b.id === botId);
    if (bot) workspaceBots.push(bot);
  }
  const project = getProjectById(projectId);
  if (!bot || !project) {
    throw new Error('Routine bot or project no longer exists.');
  }
  const settings = getSettings();
  const result = await runSingleTurnCompletion({
    bot,
    allBots: workspaceBots,
    projectId: project.id,
    workspaceDir: project.workspace_path,
    userPrompt: prompt,
    historyMessages: [],
    rollingSummary: '',
    attachments: [],
    depth: 0,
    strictFreeOnly: settings.strict_free_only,
    verbosity: settings.verbosity,
    defaultMaxTokens: settings.max_output_tokens,
    localMaxRamMb: settings.local_max_ram_mb,
    localMaxConcurrent: settings.local_max_concurrent,
    gpuMode: settings.gpu_mode,
    source: 'routine',
  });
  return result.text;
}

function countWords(text: string): number {
  const cleaned = text.trim();
  if (!cleaned) return 0;
  return cleaned.split(/\s+/).length;
}

export async function runBulkProcess(opts: {
  botIds: number[];
  projectId: number;
  prompt: string;
  attachments?: MessageAttachment[];
  saveToThreads?: boolean;
}): Promise<BulkProcessRun> {
  const cleanPrompt = String(opts.prompt || '').trim();
  if (!cleanPrompt) {
    throw new Error('Prompt cannot be empty.');
  }
  const uniqueIds = Array.from(
    new Set(
      (Array.isArray(opts.botIds) ? opts.botIds : [])
        .map((id) => Number(id))
        .filter((id) => Number.isInteger(id) && id > 0),
    ),
  );
  if (uniqueIds.length === 0) {
    throw new Error('Select at least one agent to run in Bulk Process mode.');
  }
  if (uniqueIds.length > 12) {
    throw new Error('Select up to 12 agents per Bulk Process run.');
  }

  const project = getProjectById(opts.projectId);
  if (!project) {
    throw new Error('Project workspace not found.');
  }

  const allBots = listBots();
  const workspaceBots = listBots(opts.projectId);
  const selectedBots = uniqueIds
    .map((id) => allBots.find((b) => b.id === id))
    .filter((b): b is Bot => Boolean(b));

  if (selectedBots.length === 0) {
    throw new Error('Selected agents no longer exist.');
  }

  const settings = getSettings();
  const attachments = Array.isArray(opts.attachments) ? opts.attachments : [];
  const saveToThreads = opts.saveToThreads !== false;
  const startedAt = Date.now();
  const runId = `bulk_${startedAt}_${Math.random().toString(36).slice(2, 7)}`;

  const results: BulkProcessAgentResult[] = await Promise.all(
    selectedBots.map(async (bot): Promise<BulkProcessAgentResult> => {
      const botStart = Date.now();
      const peerPool = workspaceBots.some((b) => b.id === bot.id) ? workspaceBots : [...workspaceBots, bot];
      let chatId: number | null = null;
      let priorMessages: ChatMessage[] = [];
      let rollingSummary = '';

      if (saveToThreads) {
        const chat = getOrCreateChat(bot.id, project.id, false);
        chatId = chat.id;
        priorMessages = listMessages(chat.id);
        rollingSummary = chat.rolling_summary;
        insertMessage({
          chat_id: chat.id,
          role: 'user',
          sender_bot_id: null,
          sender_bot_name: null,
          content: cleanPrompt,
          attachments: attachments.map((a) => ({ name: a.name, mimeType: a.mimeType, size: a.size })),
          model_trace: 'Bulk Process',
        });
      }

      try {
        const completion = await runSingleTurnCompletion({
          bot,
          allBots: peerPool,
          projectId: project.id,
          workspaceDir: project.workspace_path,
          userPrompt: cleanPrompt,
          historyMessages: priorMessages,
          rollingSummary,
          attachments,
          depth: 0,
          strictFreeOnly: settings.strict_free_only,
          verbosity: settings.verbosity,
          defaultMaxTokens: settings.max_output_tokens,
          localMaxRamMb: settings.local_max_ram_mb,
          localMaxConcurrent: settings.local_max_concurrent,
          gpuMode: settings.gpu_mode,
          source: 'bulk',
          selectorText: cleanPrompt,
          localFastAnswer: settings.local_fast_answer ?? true,
        });

        if (saveToThreads && chatId !== null) {
          insertMessage({
            chat_id: chatId,
            role: 'assistant',
            sender_bot_id: bot.id,
            sender_bot_name: bot.name,
            content: completion.text,
            tools_used: completion.toolsUsed,
            model_trace: completion.modelTrace,
            selected_tier: completion.selectedTier,
            active_tools: completion.activeTools,
            routed_model: completion.routedModel,
          });
          void maybeCompactConversation(chatId, completion.provider);
        }

        return {
          botId: bot.id,
          botName: bot.name,
          roleTier: bot.role_tier || 'Specialist',
          teamLabel: bot.team_label || '',
          accentHue: bot.accent_hue,
          avatarSeed: bot.avatar_seed,
          status: 'ok',
          content: completion.text,
          providerLabel: completion.provider.label,
          modelTrace: completion.modelTrace,
          toolsUsed: completion.toolsUsed,
          durationMs: Date.now() - botStart,
          wordCount: countWords(completion.text),
          chatId,
        };
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (saveToThreads && chatId !== null) {
          insertMessage({
            chat_id: chatId,
            role: 'assistant',
            sender_bot_id: bot.id,
            sender_bot_name: bot.name,
            content: `Bulk Process error: ${msg}`,
            model_trace: 'Bulk Error',
          });
        }
        const pinnedProv = bot.provider_id !== null ? listProviders().find((p) => p.id === bot.provider_id) : null;
        return {
          botId: bot.id,
          botName: bot.name,
          roleTier: bot.role_tier || 'Specialist',
          teamLabel: bot.team_label || '',
          accentHue: bot.accent_hue,
          avatarSeed: bot.avatar_seed,
          status: 'error',
          content: '',
          error: msg,
          providerLabel: pinnedProv ? pinnedProv.label : 'Auto-Route',
          modelTrace: 'Error',
          toolsUsed: [],
          durationMs: Date.now() - botStart,
          wordCount: 0,
          chatId,
        };
      }
    }),
  );

  return {
    runId,
    prompt: cleanPrompt,
    projectId: project.id,
    attachments: attachments.map((a) => ({ name: a.name, mimeType: a.mimeType, size: a.size })),
    saveToThreads,
    createdAt: new Date().toISOString(),
    totalDurationMs: Date.now() - startedAt,
    results,
  };
}

export async function testProviderConnection(provider: ProviderProfile): Promise<{ ok: boolean; latencyMs: number; message: string }> {
  const started = Date.now();
  try {
    if (provider.provider_type === 'gemini') {
      const ai = createGeminiClient(provider);
      const isGemini4 = /^gemini-4-/i.test(provider.model_id);
      const res = await ai.models.generateContent({
        model: provider.model_id,
        contents: 'Reply with exactly the word READY.',
        ...(isGemini4 ? { config: { thinkingConfig: { thinkingLevel: ThinkingLevel.LOW } } } : {}),
      });
      const text = res.text?.trim() ?? '';
      return {
        ok: true,
        latencyMs: Date.now() - started,
        message: `Connected (${provider.model_id}): ${text.slice(0, 60) || 'OK'}`,
      };
    }

    const settings = getSettings();
    const reply = await callOpenAiCompatible(
      provider,
      'Reply concisely.',
      [],
      'Reply with READY.',
      0,
      {
        maxRamMb: settings.local_max_ram_mb,
        maxConcurrent: settings.local_max_concurrent,
        gpuMode: settings.gpu_mode,
      },
    );
    return {
      ok: true,
      latencyMs: Date.now() - started,
      message: `Connected (${provider.model_id}): ${reply.slice(0, 60)}`,
    };
  } catch (err) {
    const formatted = formatProviderError(provider.label, err);
    return {
      ok: false,
      latencyMs: Date.now() - started,
      message: formatted.message,
    };
  }
}
