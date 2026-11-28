import os from 'node:os';
import { GoogleGenAI, ThinkingLevel, Type, type Content, type FunctionDeclaration, type Part } from '@google/genai';
import {
  addMemory,
  appendTaskInboxNote,
  createActiveTask,
  drainTaskInbox,
  finishActiveTask,
  getChatById,
  getProjectById,
  getProviderSecret,
  getRunningTaskForChat,
  getSettings,
  incrementProviderUsage,
  insertMessage,
  listBots,
  listMessages,
  listPlugins,
  listProviders,
  requestTaskStop,
  searchMemoriesFts,
  setProviderCooldown,
  updateChatSummary,
  updateTaskProgress,
} from './db';
import {
  listSkillFiles,
  listSkillFolderEntries,
  listWorkspaceFiles,
  readSkillFolderFile,
  readWorkspaceFile,
  runSandboxedInspectCommand,
  writeWorkspaceFile,
} from './sandbox';
import { browseWithVirtualBrowser } from './browser';
import {
  COMPACTION_KEEP_RECENT,
  evaluateSafeExpression,
  needsRollingCompaction,
  parseMentionTarget,
  selectEligibleProvider,
  validatePublicUrl,
} from '../src/lib/routing';
import type {
  ActiveTask,
  Bot,
  ChatMessage,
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
        'User-Agent': 'aistudio-build',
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

function buildToolDeclarations(bot: Bot, allBots: Bot[]): FunctionDeclaration[] {
  const decls: FunctionDeclaration[] = [];
  const enabled = new Set(bot.tools);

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
    decls.push({
      name: 'inspect_workspace',
      description:
        'Run a read-only workspace inspection command inside the project folder. Allowed commands: pwd, ls [dir], tree, cat <file>, wc <file>, grep <text> [file].',
      parameters: {
        type: Type.OBJECT,
        properties: {
          command: {
            type: Type.STRING,
            description: 'Read-only inspection command to execute.',
          },
        },
        required: ['command'],
      },
    });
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

  const installedSkills = listSkillFiles();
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
    } else if (name === 'evaluate_math_logic') {
      const out = evaluateSafeExpression(String(args.expression ?? ''));
      result = `Result: ${out.formatted}`;
    } else if (name === 'inspect_workspace') {
      result = runSandboxedInspectCommand(ctx.workspaceDir, String(args.command ?? ''));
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
    } else if (name === 'delegate_to_bot') {
      if (ctx.depth >= 2) {
        throw new Error('Maximum delegation depth (2) reached.');
      }
      const targetName = String(args.bot_name ?? '').trim().toLowerCase();
      const targetBot = ctx.allBots.find((b) => b.name.toLowerCase() === targetName && b.id !== ctx.bot.id);
      if (!targetBot) {
        throw new Error(`Specialist bot "${String(args.bot_name ?? '')}" not found.`);
      }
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

function assembleSystemInstruction(opts: {
  bot: Bot;
  allBots?: Bot[];
  workspaceDir: string;
  verbosity: 'concise' | 'detailed';
  rollingSummary: string;
  recalledMemories: string[];
  skillsMarkdown: string[];
}): string {
  const roleTier = (opts.bot.role_tier || 'Specialist').trim() || 'Specialist';
  const teamLabel = (opts.bot.team_label || '').trim();
  const roleTag = teamLabel ? `${roleTier} (${teamLabel})` : roleTier;

  const sections: string[] = [
    `You are "${opts.bot.name}", a ${roleTag} AI agent inside Botverse.`,
    opts.bot.system_prompt
      ? `Specialist Instructions:\n${opts.bot.system_prompt}`
      : 'Respond accurately, clearly, and helpfully.',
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

export async function callOpenAiCompatible(
  provider: ProviderProfile,
  systemInstruction: string,
  history: { role: 'user' | 'assistant'; content: string }[],
  userPrompt: string,
  defaultMaxTokens = 0,
  localLimits?: { maxRamMb: number; maxConcurrent: number },
  toolOptions?: {
    functionDeclarations: FunctionDeclaration[];
    executeTool: (name: string, args: Record<string, unknown>) => Promise<ToolExecutionRecord>;
    toolsUsedOut: ToolExecutionRecord[];
    inboxHook?: () => { controlSignal: 'run' | 'stop'; notes: string[] };
    progressHook?: (note: string) => void;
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

  const postChat = async (bodyObj: Record<string, unknown>) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 35_000);
    try {
      return await fetch(completionsUrl, {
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
        ...(isLocal ? { options: { num_ctx: computeLocalNumCtx(maxRamMb) } } : {}),
        ...(allowToolsThisRound ? { tools: openAiTools, tool_choice: 'auto' } : {}),
      };

      let res = await postChat(reqBody);

      if (allowToolsThisRound && round === 0 && (res.status === 400 || res.status === 422)) {
        const errPreview = await res.text();
        if (/tool|function/i.test(errPreview)) {
          toolsEnabled = false;
          delete reqBody.tools;
          delete reqBody.tool_choice;
          res = await postChat(reqBody);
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
  taskId?: number;
}): Promise<{ text: string; toolsUsed: ToolExecutionRecord[]; modelTrace: string; provider: ProviderProfile }> {
  const skills = listSkillFiles();
  const skillsMarkdown = skills.map((s) => {
    const header = s.description ? `[Skill: ${s.title} (${s.filename}) — ${s.description}]` : `[Skill: ${s.title} (${s.filename})]`;
    const fileList = Array.isArray(s.files) && s.files.length > 0
      ? `\nBundled folder files (slug="${s.filename}"): ${s.files.slice(0, 60).join(', ')}`
      : '';
    return `${header}${fileList}\n${s.content.slice(0, 6000)}`;
  });
  const memories = searchMemoriesFts(opts.userPrompt, 5);
  const recalledMemories = memories.map((m) => `- [${m.category}] ${m.fact}`);

  const systemInstruction = assembleSystemInstruction({
    bot: opts.bot,
    allBots: opts.allBots,
    workspaceDir: opts.workspaceDir,
    verbosity: opts.verbosity,
    rollingSummary: opts.rollingSummary,
    recalledMemories,
    skillsMarkdown,
  });

  const attemptedIds = new Set<number>();
  let lastError: Error | null = null;
  const startedAt = Date.now();

  // Failover loop across eligible provider profiles (handles 429 cooldowns & daily caps)
  for (let attempt = 0; attempt < 4; attempt++) {
    if (opts.taskId !== undefined) {
      const drained = drainTaskInbox(opts.taskId);
      if (drained.controlSignal === 'stop') {
        throw new TaskStoppedError('Stopped by user.');
      }
    }
    const providers = listProviders();
    const selection = selectEligibleProvider(
      providers,
      opts.bot.provider_id,
      opts.strictFreeOnly,
      Date.now(),
      attemptedIds,
      opts.depth > 0,
    );

    if (!selection.provider) {
      throw lastError ?? new Error(selection.reason);
    }

    const provider = selection.provider;
    attemptedIds.add(provider.id);

    try {
      const toolsUsed: ToolExecutionRecord[] = [];
      let finalText = '';

      if (provider.provider_type === 'gemini') {
        const ai = createGeminiClient(provider);
        const functionDeclarations = buildToolDeclarations(opts.bot, opts.allBots);
        const hasSearch = opts.bot.tools.includes('web_search');

        const tools: Array<{ functionDeclarations?: FunctionDeclaration[]; googleSearch?: Record<string, never> }> = [];
        if (hasSearch) tools.push({ googleSearch: {} });
        if (functionDeclarations.length > 0) tools.push({ functionDeclarations });

        const recentHistory = opts.historyMessages.slice(-COMPACTION_KEEP_RECENT);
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
        const recentHistory = opts.historyMessages.slice(-COMPACTION_KEEP_RECENT).map((m) => ({
          role: m.role,
          content: m.content,
        }));
        const openAiFnDecls = buildToolDeclarations(opts.bot, opts.allBots);
        finalText = await callOpenAiCompatible(
          provider,
          systemInstruction,
          recentHistory,
          combinedPrompt,
          opts.defaultMaxTokens ?? 0,
          {
            maxRamMb: opts.localMaxRamMb ?? 4096,
            maxConcurrent: opts.localMaxConcurrent ?? 1,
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
          },
        );
      }

      incrementProviderUsage(provider.id);
      const elapsed = Date.now() - startedAt;
      const failoverTag = selection.failoverApplied ? ' · Failover' : '';
      const modelTrace = `${provider.label} (${provider.model_id})${failoverTag} · ${elapsed}ms`;
      return { text: finalText, toolsUsed, modelTrace, provider };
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
  const routedBot = mention.targetBot ?? activeBot;
  const effectivePrompt = mention.targetBot ? mention.cleanedPrompt : opts.prompt;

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
          rollingSummary: chat.rolling_summary,
          attachments,
          depth: 0,
          strictFreeOnly: settings.strict_free_only,
          verbosity: settings.verbosity,
          defaultMaxTokens: settings.max_output_tokens,
          localMaxRamMb: settings.local_max_ram_mb,
          localMaxConcurrent: settings.local_max_concurrent,
          taskId: task.id,
        });
        finishActiveTask(task.id, 'done', completion.text, completion.modelTrace);
        insertMessage({
          chat_id: chat.id,
          role: 'assistant',
          sender_bot_id: routedBot.id,
          sender_bot_name: routedBot.name,
          content: completion.text,
          tools_used: completion.toolsUsed,
          model_trace: completion.modelTrace,
        });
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
    rollingSummary: chat.rolling_summary,
    attachments,
    depth: 0,
    strictFreeOnly: settings.strict_free_only,
    verbosity: settings.verbosity,
    defaultMaxTokens: settings.max_output_tokens,
    localMaxRamMb: settings.local_max_ram_mb,
    localMaxConcurrent: settings.local_max_concurrent,
  });

  const assistantMessage = insertMessage({
    chat_id: chat.id,
    role: 'assistant',
    sender_bot_id: routedBot.id,
    sender_bot_name: routedBot.name,
    content: completion.text,
    tools_used: completion.toolsUsed,
    model_trace: completion.modelTrace,
  });

  // Trigger rolling compaction asynchronously if threshold (>14 messages) crossed
  void maybeCompactConversation(chat.id, completion.provider);

  return { userMessage, assistantMessage, routedBot, activeTask: null, background: false };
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
  });
  return result.text;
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
      { maxRamMb: settings.local_max_ram_mb, maxConcurrent: settings.local_max_concurrent },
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
