import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import {
  BACKUPS_ROOT,
  countWorkspaceDiskEntries,
  DATA_ROOT,
  ensureDataDirectories,
  ensureProjectWorkspace,
  moveProjectWorkspaceDir,
  normalizeDroppedFolderPath,
  permanentlyDeleteProjectDir,
  readProjectManifest,
  resolveDedicatedProjectFolder,
  sanitizeFolderName,
  writeProjectManifest,
  WORKSPACES_ROOT,
} from './sandbox';
import {
  clearProviderOverrideSecret,
  clearVaultCredential,
  ensureVaultFile,
  getVaultFilePath,
  getVaultOllamaBaseUrl,
  getVaultStatus,
  inferVaultFamily,
  maskSecretHint,
  resolveVaultFamilySecret,
  resolveVaultSecret,
  setProviderOverrideSecret,
  setVaultCredential,
} from './vault';
import crypto from 'node:crypto';
import { normalizePersonality } from '../src/lib/personalities';
import type {
  ActiveTask,
  ActiveTaskInboxNote,
  AgentConfigEfficiencyItem,
  AgentMetricRecord,
  AgentMetricsTrendPoint,
  AppSettings,
  Bot,
  BotToolId,
  ChatMessage,
  ChatThread,
  CrossBotTurnHandoff,
  MemoryDistributionSummary,
  MemoryItem,
  MemoryProjectDistributionItem,
  MessageTraceDetails,
  OnboardingAnswers,
  OnboardingSubmission,
  Project,
  ProjectAgentMetricsSummary,
  ProjectDeletionPreview,
  ProviderProfile,
  ScheduledJob,
  SearchHistoryEntry,
  TerminalBootSummary,
  TerminalHistoryEntry,
  ToolExecutionRecord,
  VaultEntryStatus,
  WebhookPlugin,
} from '../src/types/botverse';

export const DB_PATH = path.join(DATA_ROOT, 'memory.db');

let dbInstance: DatabaseSync | null = null;
let currentBootState: { id: number; bootUid: string; bootDate: string; startedAt: string } | null = null;

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

export function getDb(): DatabaseSync {
  if (dbInstance) return dbInstance;
  ensureDataDirectories();
  const db = new DatabaseSync(DB_PATH);
  db.exec('PRAGMA busy_timeout = 5000;');
  db.exec('PRAGMA journal_mode = WAL;');
  db.exec('PRAGMA foreign_keys = ON;');
  db.exec('PRAGMA synchronous = NORMAL;');

  // Relational schema aligned with Botverse blueprint
  db.exec(`
    CREATE TABLE IF NOT EXISTS projects (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      folder_name TEXT NOT NULL UNIQUE,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS keys (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      label TEXT NOT NULL,
      provider_type TEXT NOT NULL CHECK(provider_type IN ('gemini', 'openai_compat', 'local')),
      env_var_name TEXT NOT NULL DEFAULT '',
      api_key_secret TEXT NOT NULL DEFAULT '',
      base_url TEXT NOT NULL DEFAULT '',
      model_id TEXT NOT NULL,
      daily_cap INTEGER NOT NULL DEFAULT 250,
      max_tokens INTEGER NOT NULL DEFAULT 0,
      used_today INTEGER NOT NULL DEFAULT 0,
      last_reset_date TEXT NOT NULL DEFAULT '',
      cooldown_until INTEGER NOT NULL DEFAULT 0,
      is_free INTEGER NOT NULL DEFAULT 1,
      priority INTEGER NOT NULL DEFAULT 10,
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS bots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL DEFAULT 1 REFERENCES projects(id) ON DELETE CASCADE,
      name TEXT NOT NULL,
      description TEXT NOT NULL DEFAULT '',
      system_prompt TEXT NOT NULL DEFAULT '',
      personality TEXT NOT NULL DEFAULT 'neutral',
      provider_id INTEGER REFERENCES keys(id) ON DELETE SET NULL,
      tools_json TEXT NOT NULL DEFAULT '["files","memory","python_eval"]',
      accent_hue INTEGER NOT NULL DEFAULT 218,
      avatar_seed INTEGER NOT NULL DEFAULT 17,
      role_tier TEXT NOT NULL DEFAULT 'Specialist',
      team_label TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS chats (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bot_id INTEGER NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      title TEXT NOT NULL DEFAULT 'New Conversation',
      rolling_summary TEXT NOT NULL DEFAULT '',
      compacted_count INTEGER NOT NULL DEFAULT 0,
      updated_at TEXT NOT NULL DEFAULT (datetime('now')),
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      role TEXT NOT NULL CHECK(role IN ('user', 'assistant')),
      sender_bot_id INTEGER REFERENCES bots(id) ON DELETE SET NULL,
      sender_bot_name TEXT,
      content TEXT NOT NULL,
      tools_used_json TEXT NOT NULL DEFAULT '[]',
      attachments_json TEXT NOT NULL DEFAULT '[]',
      model_trace TEXT NOT NULL DEFAULT '',
      selected_tier TEXT NOT NULL DEFAULT '',
      active_tools_json TEXT NOT NULL DEFAULT '[]',
      routed_model TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS memories (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER REFERENCES projects(id) ON DELETE SET NULL,
      bot_id INTEGER REFERENCES bots(id) ON DELETE SET NULL,
      fact TEXT NOT NULL,
      category TEXT NOT NULL DEFAULT 'general',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE VIRTUAL TABLE IF NOT EXISTS memories_fts USING fts5(
      fact,
      category,
      content='memories',
      content_rowid='id'
    );

    CREATE TRIGGER IF NOT EXISTS memories_ai AFTER INSERT ON memories BEGIN
      INSERT INTO memories_fts(rowid, fact, category) VALUES (new.id, new.fact, new.category);
    END;

    CREATE TRIGGER IF NOT EXISTS memories_ad AFTER DELETE ON memories BEGIN
      INSERT INTO memories_fts(memories_fts, rowid, fact, category) VALUES ('delete', old.id, old.fact, old.category);
    END;

    CREATE TRIGGER IF NOT EXISTS memories_au AFTER UPDATE ON memories BEGIN
      INSERT INTO memories_fts(memories_fts, rowid, fact, category) VALUES ('delete', old.id, old.fact, old.category);
      INSERT INTO memories_fts(rowid, fact, category) VALUES (new.id, new.fact, new.category);
    END;

    CREATE TABLE IF NOT EXISTS jobs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bot_id INTEGER NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      title TEXT NOT NULL,
      prompt TEXT NOT NULL,
      schedule_type TEXT NOT NULL CHECK(schedule_type IN ('once', 'interval')) DEFAULT 'interval',
      interval_minutes INTEGER NOT NULL DEFAULT 60,
      next_run_at TEXT NOT NULL,
      last_run_at TEXT,
      last_output TEXT NOT NULL DEFAULT '',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS plugins (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      description TEXT NOT NULL DEFAULT '',
      webhook_url TEXT NOT NULL,
      method TEXT NOT NULL CHECK(method IN ('GET', 'POST')) DEFAULT 'POST',
      enabled INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS settings (
      key TEXT PRIMARY KEY,
      value TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS active_tasks (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      bot_id INTEGER NOT NULL REFERENCES bots(id) ON DELETE CASCADE,
      chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      goal TEXT NOT NULL,
      status TEXT NOT NULL CHECK(status IN ('running', 'done', 'stopped', 'error')) DEFAULT 'running',
      progress_note TEXT NOT NULL DEFAULT 'Starting...',
      control_signal TEXT NOT NULL CHECK(control_signal IN ('run', 'stop')) DEFAULT 'run',
      inbox_notes_json TEXT NOT NULL DEFAULT '[]',
      result TEXT NOT NULL DEFAULT '',
      model_trace TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_active_tasks_chat_status ON active_tasks(chat_id, status);

    CREATE TABLE IF NOT EXISTS app_boots (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      boot_uid TEXT NOT NULL UNIQUE,
      boot_date TEXT NOT NULL,
      started_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS terminal_history (
      id TEXT PRIMARY KEY,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      boot_id INTEGER NOT NULL REFERENCES app_boots(id) ON DELETE CASCADE,
      terminal_id INTEGER NOT NULL CHECK(terminal_id IN (1, 2, 3)),
      bot_name TEXT NOT NULL DEFAULT 'User',
      command TEXT NOT NULL,
      cwd TEXT NOT NULL DEFAULT '',
      output_excerpt TEXT NOT NULL DEFAULT '',
      error TEXT,
      queued_ms INTEGER NOT NULL DEFAULT 0,
      duration_ms INTEGER NOT NULL DEFAULT 0,
      finished_at TEXT NOT NULL DEFAULT (datetime('now')),
      day_key TEXT NOT NULL
    );

    CREATE INDEX IF NOT EXISTS idx_terminal_history_proj_boot ON terminal_history(project_id, boot_id, finished_at DESC);
    CREATE INDEX IF NOT EXISTS idx_terminal_history_day ON terminal_history(project_id, day_key);

    CREATE TABLE IF NOT EXISTS terminal_boot_summaries (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      boot_id INTEGER NOT NULL REFERENCES app_boots(id) ON DELETE CASCADE,
      summary_date TEXT NOT NULL,
      boot_started_at TEXT NOT NULL,
      command_count INTEGER NOT NULL DEFAULT 0,
      error_count INTEGER NOT NULL DEFAULT 0,
      bullets_json TEXT NOT NULL DEFAULT '[]',
      summary_markdown TEXT NOT NULL DEFAULT '',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      UNIQUE(project_id, boot_id, summary_date)
    );

    CREATE INDEX IF NOT EXISTS idx_term_boot_summaries_proj ON terminal_boot_summaries(project_id, summary_date DESC, id DESC);

    CREATE TABLE IF NOT EXISTS search_history (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER REFERENCES projects(id) ON DELETE CASCADE,
      scope TEXT NOT NULL DEFAULT 'memory',
      query TEXT NOT NULL,
      result_count INTEGER NOT NULL DEFAULT 0,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_search_history_created ON search_history(created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_search_history_scope ON search_history(scope, project_id, created_at DESC);

    CREATE TABLE IF NOT EXISTS agent_metrics (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      bot_id INTEGER REFERENCES bots(id) ON DELETE SET NULL,
      bot_name TEXT NOT NULL,
      provider_id INTEGER,
      provider_label TEXT NOT NULL DEFAULT '',
      model_id TEXT NOT NULL DEFAULT '',
      source TEXT NOT NULL DEFAULT 'chat',
      latency_ms INTEGER NOT NULL DEFAULT 0,
      prompt_tokens INTEGER NOT NULL DEFAULT 0,
      completion_tokens INTEGER NOT NULL DEFAULT 0,
      total_tokens INTEGER NOT NULL DEFAULT 0,
      tokens_estimated INTEGER NOT NULL DEFAULT 0,
      tools_count INTEGER NOT NULL DEFAULT 0,
      status TEXT NOT NULL DEFAULT 'ok',
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE INDEX IF NOT EXISTS idx_agent_metrics_proj_time ON agent_metrics(project_id, created_at DESC, id DESC);
    CREATE INDEX IF NOT EXISTS idx_agent_metrics_bot ON agent_metrics(bot_id, project_id);

    CREATE TABLE IF NOT EXISTS onboarding_submissions (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      recipient TEXT NOT NULL,
      answers_json TEXT NOT NULL,
      compiled_subject TEXT NOT NULL,
      compiled_text TEXT NOT NULL,
      compiled_markdown TEXT NOT NULL,
      delivery_status TEXT NOT NULL DEFAULT 'queued' CHECK(delivery_status IN ('queued', 'sent', 'failed')),
      delivery_transport TEXT NOT NULL DEFAULT '',
      delivery_error TEXT NOT NULL DEFAULT '',
      sent_at TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
    CREATE INDEX IF NOT EXISTS idx_onboarding_status ON onboarding_submissions(delivery_status, id DESC);
  `);

  // Safe migrations for pre-existing local SQLite databases
  const projectCols = db.prepare('PRAGMA table_info(projects)').all() as { name: string }[];
  if (!projectCols.some((c) => c.name === 'custom_path')) {
    db.exec("ALTER TABLE projects ADD COLUMN custom_path TEXT NOT NULL DEFAULT ''");
  }

  const keyCols = db.prepare('PRAGMA table_info(keys)').all() as { name: string }[];
  if (!keyCols.some((c) => c.name === 'api_key_secret')) {
    db.exec("ALTER TABLE keys ADD COLUMN api_key_secret TEXT NOT NULL DEFAULT ''");
  }
  if (!keyCols.some((c) => c.name === 'max_tokens')) {
    db.exec('ALTER TABLE keys ADD COLUMN max_tokens INTEGER NOT NULL DEFAULT 0');
  }

  const msgCols = db.prepare('PRAGMA table_info(messages)').all() as { name: string }[];
  if (!msgCols.some((c) => c.name === 'selected_tier')) {
    db.exec("ALTER TABLE messages ADD COLUMN selected_tier TEXT NOT NULL DEFAULT ''");
  }
  if (!msgCols.some((c) => c.name === 'active_tools_json')) {
    db.exec("ALTER TABLE messages ADD COLUMN active_tools_json TEXT NOT NULL DEFAULT '[]'");
  }
  if (!msgCols.some((c) => c.name === 'routed_model')) {
    db.exec("ALTER TABLE messages ADD COLUMN routed_model TEXT NOT NULL DEFAULT ''");
  }

  // Mark any stale running background tasks left from an abrupt exit/restart as stopped
  db.exec(
    "UPDATE active_tasks SET status = 'stopped', progress_note = 'Interrupted by restart', updated_at = datetime('now') WHERE status = 'running'",
  );

  seedInitialDefaults(db);
  migrateBotsTable(db);
  ensureVaultFile();
  migratePlaintextKeysToVault(db);
  dbInstance = db;
  ensureCurrentAppBoot(db);
  return db;
}

function migratePlaintextKeysToVault(db: DatabaseSync): void {
  const rows = db
    .prepare("SELECT id, label, provider_type, env_var_name, base_url, api_key_secret FROM keys WHERE TRIM(api_key_secret) != ''")
    .all() as {
      id: number;
      label: string;
      provider_type: string;
      env_var_name: string;
      base_url: string;
      api_key_secret: string;
    }[];
  if (rows.length === 0) return;

  for (const r of rows) {
    const secret = String(r.api_key_secret ?? '').trim();
    if (!secret) continue;
    setProviderOverrideSecret(Number(r.id), secret);
    const family = inferVaultFamily(r);
    if (family && family !== 'ollama' && !resolveVaultFamilySecret(family)) {
      try {
        setVaultCredential(family, { api_key: secret });
      } catch {
        // Ignore if validation fails on legacy row; override is still encrypted
      }
    }
  }
  db.exec("UPDATE keys SET api_key_secret = '' WHERE TRIM(api_key_secret) != ''");
}

function seedInitialDefaults(db: DatabaseSync): void {
  // Ensure at least one isolated default project workspace exists
  const projectCount = (db.prepare('SELECT COUNT(*) as c FROM projects').get() as { c: number }).c;
  let defaultProjectId = 1;
  if (projectCount === 0) {
    ensureProjectWorkspace('Default');
    const info = db
      .prepare('INSERT INTO projects (name, folder_name) VALUES (?, ?)')
      .run('Default', 'Default');
    defaultProjectId = Number(info.lastInsertRowid);
  } else {
    const first = db.prepare('SELECT id, folder_name FROM projects ORDER BY id ASC LIMIT 1').get() as {
      id: number;
      folder_name: string;
    };
    defaultProjectId = first.id;
    ensureProjectWorkspace(first.folder_name);
  }

  // Seed default server-managed Gemini provider routing profiles (ZERO starter bots — strictly blank-slate!)
  const keyCount = (db.prepare('SELECT COUNT(*) as c FROM keys').get() as { c: number }).c;
  if (keyCount === 0) {
    const today = todayUtc();
    const insertKey = db.prepare(`
      INSERT INTO keys (label, provider_type, env_var_name, base_url, model_id, daily_cap, used_today, last_reset_date, cooldown_until, is_free, priority, enabled)
      VALUES (?, ?, ?, ?, ?, ?, 0, ?, 0, ?, ?, ?)
    `);
    insertKey.run(
      'Gemini Hydrogen',
      'gemini',
      'GEMINI_API_KEY',
      'https://generativelanguage.googleapis.com',
      'gemini-4-hydrogen',
      250,
      today,
      1,
      1,
      1,
    );
    insertKey.run(
      'Gemini Flash-Lite',
      'gemini',
      'GEMINI_API_KEY',
      'https://generativelanguage.googleapis.com',
      'gemini-3.1-flash-lite',
      500,
      today,
      1,
      2,
      1,
    );
    insertKey.run(
      'Gemini Neon',
      'gemini',
      'GEMINI_API_KEY',
      'https://generativelanguage.googleapis.com',
      'gemini-4-neon',
      100,
      today,
      0,
      3,
      1,
    );
  }

  // Ensure OpenRouter model profiles exist
  const today = todayUtc();
  const openRouterProfiles: Array<[string, string, string, number]> = [
    ['OpenRouter Auto', 'OPENROUTER_API_KEY', 'openrouter/free', 4],
    ['Nemotron 3 Ultra 550B', 'OPENROUTER_API_KEY', 'nvidia/nemotron-3-ultra-550b-a55b:free', 5],
    ['Nemotron 3.5 Lightning', 'OPENROUTER_API_KEY_2', 'nvidia/nemotron-3.5-lightning:free', 6],
    ['Recursive Flint v1.0', 'OPENROUTER_API_KEY_3', 'recursive/flint-v1.0:free', 7],
  ];
  const existsStmt = db.prepare('SELECT id FROM keys WHERE model_id = ? LIMIT 1');
  const insertOrStmt = db.prepare(`
    INSERT INTO keys (label, provider_type, env_var_name, base_url, model_id, daily_cap, used_today, last_reset_date, cooldown_until, is_free, priority, enabled)
    VALUES (?, 'openai_compat', ?, 'https://openrouter.ai/api/v1', ?, 200, 0, ?, 0, 1, ?, 1)
  `);
  for (const [label, envVar, modelId, priority] of openRouterProfiles) {
    if (!existsStmt.get(modelId)) {
      insertOrStmt.run(label, envVar, modelId, today, priority);
    }
  }

  // Clean legacy tier/status suffixes on default seeded labels in existing local databases
  const labelCleanups: Array<[string, string]> = [
    ['Gemini Hydrogen (Free)', 'Gemini Hydrogen'],
    ['Gemini Flash Lite (Failover)', 'Gemini Flash-Lite'],
    ['Gemini Flash Lite (Subagent / Failover)', 'Gemini Flash-Lite'],
    ['Gemini Neon (Pro Tier)', 'Gemini Neon'],
    ['OpenRouter Free Router', 'OpenRouter Auto'],
    ['Nemotron 3 Ultra 550B (Free)', 'Nemotron 3 Ultra 550B'],
    ['Nemotron 3.5 Lightning (Free)', 'Nemotron 3.5 Lightning'],
    ['Recursive Flint v1.0 (Free)', 'Recursive Flint v1.0'],
  ];
  const renameStmt = db.prepare('UPDATE keys SET label = ? WHERE label = ?');
  for (const [oldLbl, newLbl] of labelCleanups) {
    renameStmt.run(newLbl, oldLbl);
  }

  // Seed default app settings
  const defaults: Record<string, string> = {
    theme: 'dark',
    workspace_bg: 'default',
    workspace_bg_color: '#121316',
    font_family: 'default',
    verbosity: 'concise',
    strict_free_only: 'false',
    active_project_id: String(defaultProjectId),
    user_email: '',
    max_output_tokens: '0',
    local_max_ram_mb: '4096',
    local_max_concurrent: '1',
    gpu_mode: 'auto',
    sound_effects: 'true',
    sound_volume: '55',
    local_fast_answer: 'true',
    first_launch_completed: 'false',
    first_launch_completed_at: '',
  };
  const upsertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(defaults)) {
    upsertSetting.run(k, v);
  }
}

const VALID_WORKSPACE_BGS = new Set(['default', 'midnight', 'emerald', 'warm', 'grid', 'custom']);
const VALID_FONT_FAMILIES = new Set(['default', 'inter', 'space', 'serif', 'mono', 'system']);

function sanitizeHexColor(raw: unknown, fallback = '#121316'): string {
  const s = String(raw ?? '').trim();
  return /^#[0-9a-fA-F]{6}$/.test(s) ? s.toLowerCase() : fallback;
}

// --- Settings ---
export function getSettings(): AppSettings {
  const db = getDb();
  const rows = db.prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[];
  const map = new Map(rows.map((r) => [r.key, r.value]));
  const activeProjRaw = map.get('active_project_id');
  const maxTokensRaw = Number(map.get('max_output_tokens') ?? 0);
  const maxOutputTokens = Number.isFinite(maxTokensRaw)
    ? Math.max(0, Math.min(32768, Math.floor(maxTokensRaw)))
    : 0;
  const localRamRaw = Number(map.get('local_max_ram_mb') ?? 4096);
  const localMaxRamMb = Number.isFinite(localRamRaw)
    ? Math.max(512, Math.min(65536, Math.floor(localRamRaw)))
    : 4096;
  const localConcRaw = Number(map.get('local_max_concurrent') ?? 1);
  const localMaxConcurrent = Number.isFinite(localConcRaw)
    ? Math.max(1, Math.min(8, Math.floor(localConcRaw)))
    : 1;
  const rawGpuMode = map.get('gpu_mode');
  const gpuMode: 'auto' | 'hardware' | 'software' =
    rawGpuMode === 'hardware' || rawGpuMode === 'software' ? rawGpuMode : 'auto';
  const soundVolumeRaw = Number(map.get('sound_volume') ?? 55);
  const soundVolume = Number.isFinite(soundVolumeRaw)
    ? Math.max(0, Math.min(100, Math.round(soundVolumeRaw)))
    : 55;
  const rawBg = String(map.get('workspace_bg') ?? 'default').trim().toLowerCase();
  const workspaceBg = (VALID_WORKSPACE_BGS.has(rawBg) ? rawBg : 'default') as NonNullable<AppSettings['workspace_bg']>;
  const rawFont = String(map.get('font_family') ?? 'default').trim().toLowerCase();
  const fontFamily = (VALID_FONT_FAMILIES.has(rawFont) ? rawFont : 'default') as NonNullable<AppSettings['font_family']>;
  return {
    theme: map.get('theme') === 'light' ? 'light' : 'dark',
    workspace_bg: workspaceBg,
    workspace_bg_color: sanitizeHexColor(map.get('workspace_bg_color'), '#121316'),
    font_family: fontFamily,
    verbosity: map.get('verbosity') === 'detailed' ? 'detailed' : 'concise',
    strict_free_only: map.get('strict_free_only') === 'true',
    active_project_id: activeProjRaw ? Number(activeProjRaw) : null,
    user_email: map.get('user_email') ?? '',
    max_output_tokens: maxOutputTokens,
    local_max_ram_mb: localMaxRamMb,
    local_max_concurrent: localMaxConcurrent,
    gpu_mode: gpuMode,
    sound_effects: map.get('sound_effects') !== 'false',
    sound_volume: soundVolume,
    local_fast_answer: map.get('local_fast_answer') !== 'false',
    first_launch_completed: map.get('first_launch_completed') === 'true',
    first_launch_completed_at: map.get('first_launch_completed_at') ?? '',
  };
}

export function updateSettings(partial: Partial<AppSettings>): AppSettings {
  const db = getDb();
  const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  if (partial.theme !== undefined) stmt.run('theme', partial.theme === 'light' ? 'light' : 'dark');
  if (partial.workspace_bg !== undefined) {
    const rawBg = String(partial.workspace_bg).trim().toLowerCase();
    stmt.run('workspace_bg', VALID_WORKSPACE_BGS.has(rawBg) ? rawBg : 'default');
  }
  if (partial.workspace_bg_color !== undefined) {
    stmt.run('workspace_bg_color', sanitizeHexColor(partial.workspace_bg_color, '#121316'));
  }
  if (partial.font_family !== undefined) {
    const rawFont = String(partial.font_family).trim().toLowerCase();
    stmt.run('font_family', VALID_FONT_FAMILIES.has(rawFont) ? rawFont : 'default');
  }
  if (partial.verbosity !== undefined) stmt.run('verbosity', partial.verbosity === 'detailed' ? 'detailed' : 'concise');
  if (partial.strict_free_only !== undefined) stmt.run('strict_free_only', String(Boolean(partial.strict_free_only)));
  if (partial.active_project_id !== undefined) {
    stmt.run('active_project_id', partial.active_project_id === null ? '' : String(partial.active_project_id));
  }
  if (partial.user_email !== undefined) stmt.run('user_email', String(partial.user_email).trim().slice(0, 160));
  if (partial.max_output_tokens !== undefined) {
    const clamped = Math.max(0, Math.min(32768, Math.floor(Number(partial.max_output_tokens) || 0)));
    stmt.run('max_output_tokens', String(clamped));
  }
  if (partial.local_max_ram_mb !== undefined) {
    const clamped = Math.max(512, Math.min(65536, Math.floor(Number(partial.local_max_ram_mb) || 4096)));
    stmt.run('local_max_ram_mb', String(clamped));
  }
  if (partial.local_max_concurrent !== undefined) {
    const clamped = Math.max(1, Math.min(8, Math.floor(Number(partial.local_max_concurrent) || 1)));
    stmt.run('local_max_concurrent', String(clamped));
  }
  if (partial.gpu_mode !== undefined) {
    const raw = String(partial.gpu_mode).trim().toLowerCase();
    const safeMode = raw === 'hardware' || raw === 'software' ? raw : 'auto';
    stmt.run('gpu_mode', safeMode);
  }
  if (partial.sound_effects !== undefined) {
    stmt.run('sound_effects', partial.sound_effects ? 'true' : 'false');
  }
  if (partial.sound_volume !== undefined) {
    const clampedVol = Math.max(0, Math.min(100, Math.round(Number(partial.sound_volume ?? 55))));
    stmt.run('sound_volume', String(Number.isFinite(clampedVol) ? clampedVol : 55));
  }
  if (partial.local_fast_answer !== undefined) {
    stmt.run('local_fast_answer', partial.local_fast_answer ? 'true' : 'false');
  }
  if (partial.first_launch_completed !== undefined) {
    stmt.run('first_launch_completed', partial.first_launch_completed ? 'true' : 'false');
  }
  if (partial.first_launch_completed_at !== undefined) {
    stmt.run('first_launch_completed_at', String(partial.first_launch_completed_at).trim().slice(0, 64));
  }
  return getSettings();
}

// --- Projects ---
interface RawProjectRow {
  id: number;
  name: string;
  folder_name: string;
  custom_path: string;
  created_at: string;
}

function hydrateProjectRow(r: RawProjectRow): Project {
  const customRaw = String(r.custom_path || '').trim();
  if (customRaw) {
    let resolved = customRaw;
    try {
      resolved = normalizeDroppedFolderPath(customRaw);
    } catch {
      resolved = path.resolve(customRaw);
    }
    const exists = fs.existsSync(resolved);
    if (exists && !readProjectManifest(resolved)) {
      try {
        writeProjectManifest(resolved, { projectId: r.id, name: r.name, folderName: r.folder_name });
      } catch {
        // Non-fatal if directory is read-only
      }
    }
    return {
      id: Number(r.id),
      name: String(r.name),
      folder_name: String(r.folder_name),
      workspace_path: resolved,
      custom_path: resolved,
      is_custom_location: true,
      folder_exists: exists,
      created_at: String(r.created_at),
    };
  }
  const wsPath = ensureProjectWorkspace(r.folder_name);
  if (!readProjectManifest(wsPath)) {
    try {
      writeProjectManifest(wsPath, { projectId: r.id, name: r.name, folderName: r.folder_name });
    } catch {
      // ignore
    }
  }
  return {
    id: Number(r.id),
    name: String(r.name),
    folder_name: String(r.folder_name),
    workspace_path: wsPath,
    custom_path: '',
    is_custom_location: false,
    folder_exists: fs.existsSync(wsPath),
    created_at: String(r.created_at),
  };
}

function assertUniqueProjectPath(db: DatabaseSync, targetPath: string, excludeProjectId?: number): void {
  const normTarget = path.resolve(targetPath).toLowerCase();
  const rows = db
    .prepare('SELECT id, name, folder_name, custom_path, created_at FROM projects ORDER BY id ASC')
    .all() as unknown as RawProjectRow[];
  const sep = path.sep;
  for (const r of rows) {
    if (excludeProjectId !== undefined && Number(r.id) === excludeProjectId) continue;
    const existingPath = r.custom_path
      ? path.resolve(r.custom_path)
      : path.resolve(WORKSPACES_ROOT, sanitizeFolderName(r.folder_name));
    const normExisting = existingPath.toLowerCase();
    if (
      normExisting === normTarget ||
      normTarget.startsWith(normExisting.replace(/[/\\]+$/, '') + sep) ||
      normExisting.startsWith(normTarget.replace(/[/\\]+$/, '') + sep)
    ) {
      throw new Error(
        `Folder "${targetPath}" overlaps with project "${r.name}". Each project must have its own separate folder.`,
      );
    }
  }
}

export function listProjects(): Project[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT id, name, folder_name, custom_path, created_at FROM projects ORDER BY id ASC')
    .all() as unknown as RawProjectRow[];
  return rows.map(hydrateProjectRow);
}

export function getProjectById(id: number): Project | null {
  const db = getDb();
  const row = db
    .prepare('SELECT id, name, folder_name, custom_path, created_at FROM projects WHERE id = ?')
    .get(id) as RawProjectRow | undefined;
  if (!row) return null;
  return hydrateProjectRow(row);
}

function allocateUniqueFolderName(db: DatabaseSync, baseName: string): string {
  const base = sanitizeFolderName(baseName);
  let candidate = base;
  let suffix = 2;
  while (
    db.prepare('SELECT id FROM projects WHERE lower(folder_name) = lower(?) LIMIT 1').get(candidate)
  ) {
    candidate = `${base.slice(0, 56)}_${suffix}`;
    suffix += 1;
  }
  return candidate;
}

export function createProject(name: string, customLocation?: string | null): Project {
  const trimmed = name.trim().slice(0, 64);
  if (!trimmed) throw new Error('Project name is required.');
  const db = getDb();

  const dupName = db
    .prepare('SELECT id FROM projects WHERE lower(name) = lower(?) LIMIT 1')
    .get(trimmed) as { id: number } | undefined;
  if (dupName) {
    throw new Error(`A project named "${trimmed}" already exists.`);
  }

  const folderName = allocateUniqueFolderName(db, trimmed);
  const customRaw = String(customLocation || '').trim();
  let workspacePath: string;
  let storedCustomPath = '';

  if (customRaw) {
    workspacePath = resolveDedicatedProjectFolder(folderName, customRaw, { mode: 'create' });
    assertUniqueProjectPath(db, workspacePath);
    fs.mkdirSync(workspacePath, { recursive: true });
    storedCustomPath = workspacePath;
  } else {
    workspacePath = ensureProjectWorkspace(folderName);
    assertUniqueProjectPath(db, workspacePath);
  }

  const info = db
    .prepare('INSERT INTO projects (name, folder_name, custom_path) VALUES (?, ?, ?)')
    .run(trimmed, folderName, storedCustomPath);
  const id = Number(info.lastInsertRowid);
  writeProjectManifest(workspacePath, { projectId: id, name: trimmed, folderName });
  updateSettings({ active_project_id: id });

  return getProjectById(id)!;
}

export function renameProject(id: number, name: string): Project | null {
  const trimmed = name.trim().slice(0, 64);
  if (!trimmed) throw new Error('Project name is required.');
  const existing = getProjectById(id);
  if (!existing) return null;
  const db = getDb();
  const dup = db
    .prepare('SELECT id FROM projects WHERE lower(name) = lower(?) AND id != ? LIMIT 1')
    .get(trimmed, id) as { id: number } | undefined;
  if (dup) {
    throw new Error(`A workspace named "${trimmed}" already exists.`);
  }
  db.prepare('UPDATE projects SET name = ? WHERE id = ?').run(trimmed, id);
  if (fs.existsSync(existing.workspace_path)) {
    try {
      writeProjectManifest(existing.workspace_path, {
        projectId: id,
        name: trimmed,
        folderName: existing.folder_name,
      });
    } catch {
      // ignore
    }
  }
  return getProjectById(id);
}

export function updateProjectLocation(
  id: number,
  targetLocation: string,
  mode: 'move' | 'relink' | 'reset' = 'move',
): Project {
  const existing = getProjectById(id);
  if (!existing) throw new Error('Project not found.');
  const db = getDb();

  let newPath: string;
  let nextCustomPath = '';

  if (mode === 'reset') {
    newPath = ensureProjectWorkspace(existing.folder_name);
    assertUniqueProjectPath(db, newPath, id);
    if (path.resolve(existing.workspace_path) !== path.resolve(newPath) && fs.existsSync(existing.workspace_path)) {
      moveProjectWorkspaceDir(existing.workspace_path, newPath);
    }
    nextCustomPath = '';
  } else if (mode === 'relink') {
    newPath = resolveDedicatedProjectFolder(existing.folder_name, targetLocation, {
      mode: 'relink',
      projectId: id,
    });
    assertUniqueProjectPath(db, newPath, id);
    nextCustomPath = newPath;
  } else {
    newPath = resolveDedicatedProjectFolder(existing.folder_name, targetLocation, {
      mode: 'move',
      projectId: id,
    });
    assertUniqueProjectPath(db, newPath, id);
    moveProjectWorkspaceDir(existing.workspace_path, newPath);
    nextCustomPath = newPath;
  }

  db.prepare('UPDATE projects SET custom_path = ? WHERE id = ?').run(nextCustomPath, id);
  writeProjectManifest(newPath, {
    projectId: id,
    name: existing.name,
    folderName: existing.folder_name,
  });
  return getProjectById(id)!;
}

export function getProjectDeletionPreview(id: number): ProjectDeletionPreview | null {
  const project = getProjectById(id);
  if (!project) return null;
  const db = getDb();

  const botCount = Number(
    (db.prepare('SELECT COUNT(*) as c FROM bots WHERE project_id = ?').get(id) as { c: number }).c,
  );
  const messageCount = Number(
    (
      db
        .prepare('SELECT COUNT(*) as c FROM messages WHERE chat_id IN (SELECT id FROM chats WHERE project_id = ?)')
        .get(id) as { c: number }
    ).c,
  );
  const memoryCount = Number(
    (db.prepare('SELECT COUNT(*) as c FROM memories WHERE project_id = ?').get(id) as { c: number }).c,
  );
  const terminalHistoryCount = Number(
    (db.prepare('SELECT COUNT(*) as c FROM terminal_history WHERE project_id = ?').get(id) as { c: number }).c,
  );
  const terminalSummaryCount = Number(
    (db.prepare('SELECT COUNT(*) as c FROM terminal_boot_summaries WHERE project_id = ?').get(id) as { c: number }).c,
  );
  const searchHistoryCount = Number(
    (db.prepare('SELECT COUNT(*) as c FROM search_history WHERE project_id = ?').get(id) as { c: number }).c,
  );
  const cronJobCount = Number(
    (db.prepare('SELECT COUNT(*) as c FROM jobs WHERE project_id = ?').get(id) as { c: number }).c,
  );
  const activeTaskCount = Number(
    (db.prepare('SELECT COUNT(*) as c FROM active_tasks WHERE project_id = ?').get(id) as { c: number }).c,
  );
  const disk = countWorkspaceDiskEntries(project.workspace_path);

  return {
    projectId: project.id,
    name: project.name,
    folderName: project.folder_name,
    workspacePath: project.workspace_path,
    isCustomLocation: Boolean(project.is_custom_location),
    folderExists: disk.exists,
    botCount,
    messageCount,
    memoryCount,
    terminalHistoryCount,
    terminalSummaryCount,
    searchHistoryCount,
    cronJobCount,
    activeTaskCount,
    diskFileCount: disk.fileCount,
    diskFolderCount: disk.folderCount,
  };
}

export function deleteProjectPermanently(
  id: number,
  options: { confirmPermanent?: boolean; confirmName?: string } = {},
): {
  deletedProjectId: number;
  deletedName: string;
  deletedFolderPath: string;
  folderDeleted: boolean;
  erasedCounts: {
    bots: number;
    messages: number;
    memories: number;
    terminalHistory: number;
    terminalSummaries: number;
    searchHistory: number;
    jobs: number;
    tasks: number;
  };
  nextActiveProjectId: number;
  projects: Project[];
} {
  if (!options.confirmPermanent) {
    throw new Error('Permanent deletion requires explicit confirmation.');
  }
  const project = getProjectById(id);
  if (!project) {
    throw new Error('Project not found.');
  }
  const confirmName = String(options.confirmName || '').trim();
  if (confirmName && confirmName.toLowerCase() !== project.name.toLowerCase()) {
    throw new Error(`Confirmation name did not match "${project.name}".`);
  }

  const db = getDb();
  const preview = getProjectDeletionPreview(id)!;

  db.exec('BEGIN IMMEDIATE');
  try {
    // 1. Delete all memories belonging to this project OR its bots (memories has ON DELETE SET NULL, so explicit delete is mandatory for zero traces!)
    db.prepare(
      'DELETE FROM memories WHERE project_id = ? OR bot_id IN (SELECT id FROM bots WHERE project_id = ?)',
    ).run(id, id);

    // 2. Delete all messages, chats, active tasks, scheduled jobs, terminal history, launch summaries, search history, and bots
    db.prepare(
      'DELETE FROM messages WHERE chat_id IN (SELECT id FROM chats WHERE project_id = ?) OR sender_bot_id IN (SELECT id FROM bots WHERE project_id = ?)',
    ).run(id, id);
    db.prepare('DELETE FROM active_tasks WHERE project_id = ?').run(id);
    db.prepare('DELETE FROM jobs WHERE project_id = ?').run(id);
    db.prepare('DELETE FROM terminal_history WHERE project_id = ?').run(id);
    db.prepare('DELETE FROM terminal_boot_summaries WHERE project_id = ?').run(id);
    db.prepare('DELETE FROM search_history WHERE project_id = ?').run(id);
    db.prepare('DELETE FROM agent_metrics WHERE project_id = ?').run(id);
    db.prepare('DELETE FROM team_work_runs WHERE project_id = ?').run(id);
    db.prepare('DELETE FROM project_governance WHERE project_id = ?').run(id);
    db.prepare('DELETE FROM chats WHERE project_id = ?').run(id);
    db.prepare('DELETE FROM bots WHERE project_id = ?').run(id);
    db.prepare('DELETE FROM projects WHERE id = ?').run(id);
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore rollback errors
    }
    throw err;
  }

  // Permanently delete the entire project folder on disk
  const diskRes = permanentlyDeleteProjectDir(project.workspace_path, id);

  // Ensure at least one clean workspace exists if the user deleted their only remaining project
  let remaining = listProjects();
  if (remaining.length === 0) {
    const freshName = project.name.toLowerCase() === 'default' ? 'Default' : 'Default';
    const freshFolder = allocateUniqueFolderName(db, freshName);
    const freshPath = ensureProjectWorkspace(freshFolder);
    const info = db
      .prepare("INSERT INTO projects (name, folder_name, custom_path) VALUES (?, ?, '')")
      .run(freshName, freshFolder);
    const newId = Number(info.lastInsertRowid);
    writeProjectManifest(freshPath, { projectId: newId, name: freshName, folderName: freshFolder });
    remaining = listProjects();
  }

  const nextActiveProjectId = remaining[0].id;
  const currentSettings = getSettings();
  if (currentSettings.active_project_id === id || !remaining.some((p) => p.id === currentSettings.active_project_id)) {
    updateSettings({ active_project_id: nextActiveProjectId });
  }

  return {
    deletedProjectId: id,
    deletedName: project.name,
    deletedFolderPath: diskRes.path,
    folderDeleted: diskRes.deleted,
    erasedCounts: {
      bots: preview.botCount,
      messages: preview.messageCount,
      memories: preview.memoryCount,
      terminalHistory: preview.terminalHistoryCount,
      terminalSummaries: preview.terminalSummaryCount,
      searchHistory: preview.searchHistoryCount,
      jobs: preview.cronJobCount,
      tasks: preview.activeTaskCount,
    },
    nextActiveProjectId: getSettings().active_project_id ?? nextActiveProjectId,
    projects: remaining,
  };
}

// --- Providers (keys table) ---
function resetStaleDailyCounts(db: DatabaseSync): void {
  const today = todayUtc();
  db.prepare('UPDATE keys SET used_today = 0, last_reset_date = ? WHERE last_reset_date != ?').run(today, today);
}

export function getProviderSecret(providerId: number): string {
  const db = getDb();
  const row = db
    .prepare('SELECT id, label, provider_type, env_var_name, base_url FROM keys WHERE id = ?')
    .get(providerId) as
    | { id: number; label: string; provider_type: string; env_var_name: string; base_url: string }
    | undefined;
  if (!row) return '';
  return resolveVaultSecret(row);
}

function syncVaultRoutes(db: DatabaseSync): void {
  const groqKey = resolveVaultFamilySecret('groq');
  if (groqKey) {
    const existingGroq = db
      .prepare("SELECT id FROM keys WHERE LOWER(base_url) LIKE '%api.groq.com%' OR env_var_name = 'GROQ_API_KEY' LIMIT 1")
      .get() as { id?: number } | undefined;
    if (!existingGroq) {
      db.prepare(
        `INSERT INTO keys (label, provider_type, env_var_name, api_key_secret, base_url, model_id, daily_cap, max_tokens, used_today, last_reset_date, cooldown_until, is_free, priority, enabled)
         VALUES ('Groq Llama 3.3', 'openai_compat', 'GROQ_API_KEY', '', 'https://api.groq.com/openai/v1', 'llama-3.3-70b-versatile', 300, 0, 0, ?, 0, 1, 8, 1)`,
      ).run(todayUtc());
    }
  }

  const ollamaUrl = getVaultOllamaBaseUrl();
  if (ollamaUrl) {
    const existingLocal = db
      .prepare("SELECT id, base_url FROM keys WHERE provider_type = 'local' ORDER BY id ASC LIMIT 1")
      .get() as { id?: number; base_url?: string } | undefined;
    if (existingLocal?.id) {
      if (existingLocal.base_url !== ollamaUrl) {
        db.prepare('UPDATE keys SET base_url = ?, enabled = 1 WHERE id = ?').run(ollamaUrl, existingLocal.id);
      }
    } else {
      db.prepare(
        `INSERT INTO keys (label, provider_type, env_var_name, api_key_secret, base_url, model_id, daily_cap, max_tokens, used_today, last_reset_date, cooldown_until, is_free, priority, enabled)
         VALUES ('Ollama Local', 'local', '', '', ?, 'llama3.2:3b', 10000, 0, 0, ?, 0, 1, 9, 1)`,
      ).run(ollamaUrl, todayUtc());
    }
  }
}

export function getLocalVaultPath(): string {
  getDb();
  return getVaultFilePath();
}

export function getLocalVaultStatus(): VaultEntryStatus[] {
  getDb();
  return getVaultStatus();
}

export function saveLocalVaultCredential(
  provider: string,
  payload: { api_key?: string; base_url?: string },
): { vault: VaultEntryStatus[]; vaultPath: string; providers: ProviderProfile[] } {
  const db = getDb();
  const vault = setVaultCredential(provider, payload);
  syncVaultRoutes(db);
  return { vault, vaultPath: getVaultFilePath(), providers: listProviders() };
}

export function clearLocalVaultCredential(
  provider: string,
): { vault: VaultEntryStatus[]; vaultPath: string; providers: ProviderProfile[] } {
  const db = getDb();
  const slug = provider.trim().toLowerCase();
  const prevOllamaUrl = slug === 'ollama' ? getVaultOllamaBaseUrl() : '';
  const vault = clearVaultCredential(slug);

  if (slug === 'ollama' && prevOllamaUrl) {
    db.prepare("UPDATE keys SET base_url = '' WHERE provider_type = 'local' AND base_url = ?").run(prevOllamaUrl);
  }

  return { vault, vaultPath: getVaultFilePath(), providers: listProviders() };
}

export function listProviders(): ProviderProfile[] {
  const db = getDb();
  resetStaleDailyCounts(db);
  syncVaultRoutes(db);
  const rows = db.prepare('SELECT * FROM keys ORDER BY priority ASC, id ASC').all() as Record<string, unknown>[];
  const ollamaUrl = getVaultOllamaBaseUrl();
  return rows.map((r) => {
    const id = Number(r.id);
    const envName = String(r.env_var_name ?? '');
    const providerType = String(r.provider_type) as ProviderProfile['provider_type'];
    const rawBaseUrl = String(r.base_url ?? '');
    const effectiveBaseUrl = providerType === 'local' && !rawBaseUrl && ollamaUrl ? ollamaUrl : rawBaseUrl;
    const secret = resolveVaultSecret({
      id,
      label: String(r.label),
      provider_type: providerType,
      env_var_name: envName,
      base_url: effectiveBaseUrl,
    });
    const configured = providerType === 'local' ? Boolean(effectiveBaseUrl) : Boolean(secret);
    return {
      id,
      label: String(r.label),
      provider_type: providerType,
      env_var_name: envName,
      base_url: effectiveBaseUrl,
      model_id: String(r.model_id),
      daily_cap: Number(r.daily_cap ?? 250),
      max_tokens: Number(r.max_tokens ?? 0),
      used_today: Number(r.used_today ?? 0),
      last_reset_date: String(r.last_reset_date ?? todayUtc()),
      cooldown_until: Number(r.cooldown_until ?? 0),
      is_free: Boolean(r.is_free),
      priority: Number(r.priority ?? 10),
      enabled: Boolean(r.enabled),
      configured_on_server: configured,
      key_hint: maskSecretHint(secret),
      created_at: String(r.created_at),
    };
  });
}

export function createProvider(input: {
  label: string;
  provider_type: 'gemini' | 'openai_compat' | 'local';
  env_var_name?: string;
  api_key?: string;
  base_url?: string;
  model_id: string;
  daily_cap?: number;
  max_tokens?: number;
  is_free?: boolean;
  priority?: number;
}): ProviderProfile {
  const db = getDb();
  const label = input.label.trim();
  const modelId = input.model_id.trim();
  if (!label || !modelId) throw new Error('Connection label and model ID are required.');
  const envVar = (input.env_var_name ?? '').trim().replace(/[^A-Z0-9_]/g, '');
  const apiKey = String(input.api_key ?? '').trim();
  const maxTokens = Math.max(0, Math.floor(Number(input.max_tokens ?? 0)) || 0);
  const info = db
    .prepare(
      `INSERT INTO keys (label, provider_type, env_var_name, api_key_secret, base_url, model_id, daily_cap, max_tokens, used_today, last_reset_date, cooldown_until, is_free, priority, enabled)
       VALUES (?, ?, ?, '', ?, ?, ?, ?, 0, ?, 0, ?, ?, 1)`,
    )
    .run(
      label.slice(0, 80),
      input.provider_type,
      envVar,
      (input.base_url ?? '').trim(),
      modelId.slice(0, 120),
      Math.max(1, Number(input.daily_cap ?? 250)),
      maxTokens,
      todayUtc(),
      input.is_free === false ? 0 : 1,
      Number(input.priority ?? 10),
    );
  const newId = Number(info.lastInsertRowid);
  if (apiKey) {
    setProviderOverrideSecret(newId, apiKey);
  }
  const all = listProviders();
  return all.find((p) => p.id === newId)!;
}

export function updateProvider(
  id: number,
  updates: Partial<{
    label: string;
    base_url: string;
    model_id: string;
    daily_cap: number;
    max_tokens: number;
    is_free: boolean;
    priority: number;
    enabled: boolean;
    cooldown_until: number;
    api_key: string;
  }>,
): ProviderProfile | null {
  const db = getDb();
  const existing = listProviders().find((p) => p.id === id);
  if (!existing) return null;
  if (updates.api_key !== undefined) {
    setProviderOverrideSecret(id, String(updates.api_key).trim());
  }
  const nextMaxTokens =
    updates.max_tokens !== undefined
      ? Math.max(0, Math.floor(Number(updates.max_tokens)) || 0)
      : Number(existing.max_tokens ?? 0);
  db.prepare(
    `UPDATE keys SET label = ?, base_url = ?, model_id = ?, daily_cap = ?, max_tokens = ?, is_free = ?, priority = ?, enabled = ?, cooldown_until = ?, api_key_secret = '' WHERE id = ?`,
  ).run(
    updates.label !== undefined ? updates.label.trim().slice(0, 80) : existing.label,
    updates.base_url !== undefined ? updates.base_url.trim() : existing.base_url,
    updates.model_id !== undefined ? updates.model_id.trim().slice(0, 120) : existing.model_id,
    updates.daily_cap !== undefined ? Math.max(1, Number(updates.daily_cap)) : existing.daily_cap,
    nextMaxTokens,
    updates.is_free !== undefined ? (updates.is_free ? 1 : 0) : existing.is_free ? 1 : 0,
    updates.priority !== undefined ? Number(updates.priority) : existing.priority,
    updates.enabled !== undefined ? (updates.enabled ? 1 : 0) : existing.enabled ? 1 : 0,
    updates.cooldown_until !== undefined ? Number(updates.cooldown_until) : existing.cooldown_until,
    id,
  );
  return listProviders().find((p) => p.id === id) ?? null;
}

export function deleteProvider(id: number): void {
  const db = getDb();
  clearProviderOverrideSecret(id);
  db.prepare('DELETE FROM keys WHERE id = ?').run(id);
}

export function incrementProviderUsage(id: number): void {
  const db = getDb();
  resetStaleDailyCounts(db);
  db.prepare('UPDATE keys SET used_today = used_today + 1 WHERE id = ?').run(id);
}

export function setProviderCooldown(id: number, durationMs = 60_000): void {
  const db = getDb();
  db.prepare('UPDATE keys SET cooldown_until = ? WHERE id = ?').run(Date.now() + durationMs, id);
}

function resolveDefaultProjectId(db: DatabaseSync): number {
  const activeSetting = db.prepare("SELECT value FROM settings WHERE key = 'active_project_id'").get() as
    | { value: string }
    | undefined;
  if (activeSetting && /^\d+$/.test(activeSetting.value)) {
    const pid = Number(activeSetting.value);
    const exists = db.prepare('SELECT id FROM projects WHERE id = ?').get(pid) as { id: number } | undefined;
    if (exists) return pid;
  }
  const first = db.prepare('SELECT id FROM projects ORDER BY id ASC LIMIT 1').get() as { id: number } | undefined;
  return first ? Number(first.id) : 1;
}

export const PROVIDER_MODEL_PRESETS: Record<string, { label: string; model_id: string }[]> = {
  gemini: [
    { label: 'Gemini Hydrogen', model_id: 'gemini-4-hydrogen' },
    { label: 'Gemini Flash-Lite', model_id: 'gemini-3.1-flash-lite' },
    { label: 'Gemini Neon', model_id: 'gemini-4-neon' },
    { label: 'Gemini 2.5 Flash', model_id: 'gemini-2.5-flash' },
    { label: 'Gemini 2.5 Pro', model_id: 'gemini-2.5-pro' },
  ],
  openrouter: [
    { label: 'OpenRouter Auto (Free Router)', model_id: 'openrouter/free' },
    { label: 'Nemotron 3 Ultra 550B', model_id: 'nvidia/nemotron-3-ultra-550b-a55b:free' },
    { label: 'Nemotron 3.5 Lightning', model_id: 'nvidia/nemotron-3.5-lightning:free' },
    { label: 'Recursive Flint v1.0', model_id: 'recursive/flint-v1.0:free' },
    { label: 'Qwen3 235B A22B (Free)', model_id: 'qwen/qwen3-235b-a22b:free' },
    { label: 'DeepSeek R1 (Free)', model_id: 'deepseek/deepseek-r1:free' },
    { label: 'Llama 3.3 70B Instruct (Free)', model_id: 'meta-llama/llama-3.3-70b-instruct:free' },
  ],
  groq: [
    { label: 'Llama 3.3 70B Versatile', model_id: 'llama-3.3-70b-versatile' },
    { label: 'Llama 3.1 8B Instant', model_id: 'llama-3.1-8b-instant' },
    { label: 'Qwen 2.5 Coder 32B', model_id: 'qwen-2.5-coder-32b' },
    { label: 'DeepSeek R1 Distill Llama 70B', model_id: 'deepseek-r1-distill-llama-70b' },
  ],
  openai_compat: [
    { label: 'GPT-4o Mini', model_id: 'gpt-4o-mini' },
    { label: 'GPT-4.1 Mini', model_id: 'gpt-4.1-mini' },
    { label: 'Claude 3.7 Sonnet', model_id: 'claude-3-7-sonnet-latest' },
  ],
  local: [
    { label: 'Llama 3.2 3B (Ollama)', model_id: 'llama3.2:3b' },
    { label: 'Qwen 2.5 Coder 7B (Ollama)', model_id: 'qwen2.5-coder:7b' },
    { label: 'DeepSeek R1 7B (Ollama)', model_id: 'deepseek-r1:7b' },
    { label: 'Gemma 3 4B (Ollama)', model_id: 'gemma3:4b' },
    { label: 'Local GGUF / llama-server', model_id: 'local-model' },
  ],
};

export function getModelPresets(): Record<string, { label: string; model_id: string }[]> {
  return JSON.parse(JSON.stringify(PROVIDER_MODEL_PRESETS));
}

function migrateBotsTable(db: DatabaseSync): void {
  const cols = new Set(
    (db.prepare('PRAGMA table_info(bots)').all() as { name: string }[]).map((c) => c.name),
  );
  const meta = db
    .prepare("SELECT sql FROM sqlite_master WHERE type = 'table' AND name = 'bots'")
    .get() as { sql?: string } | undefined;
  const tableSql = String(meta?.sql ?? '');
  const hasLegacyGlobalUnique = /\bname\s+TEXT\s+NOT\s+NULL\s+UNIQUE\b/i.test(tableSql);

  if (!cols.has('project_id') || !cols.has('role_tier') || !cols.has('team_label') || hasLegacyGlobalUnique) {
    const defaultPid = resolveDefaultProjectId(db);
    const projExpr = cols.has('project_id') ? 'COALESCE(project_id, ?)' : '?';
    const roleExpr = cols.has('role_tier') ? "COALESCE(NULLIF(role_tier, ''), 'Specialist')" : "'Specialist'";
    const teamExpr = cols.has('team_label') ? "COALESCE(team_label, '')" : "''";

    db.exec('PRAGMA foreign_keys = OFF;');
    try {
      db.exec(`
        CREATE TABLE bots_migrated (
          id INTEGER PRIMARY KEY AUTOINCREMENT,
          project_id INTEGER NOT NULL DEFAULT 1 REFERENCES projects(id) ON DELETE CASCADE,
          name TEXT NOT NULL,
          description TEXT NOT NULL DEFAULT '',
          system_prompt TEXT NOT NULL DEFAULT '',
          provider_id INTEGER REFERENCES keys(id) ON DELETE SET NULL,
          model_override TEXT NOT NULL DEFAULT '',
          pending_provider_id INTEGER REFERENCES keys(id) ON DELETE SET NULL,
          pending_model_override TEXT,
          has_pending_switch INTEGER NOT NULL DEFAULT 0,
          tools_json TEXT NOT NULL DEFAULT '["files","memory","python_eval"]',
          accent_hue INTEGER NOT NULL DEFAULT 218,
          avatar_seed INTEGER NOT NULL DEFAULT 17,
          role_tier TEXT NOT NULL DEFAULT 'Specialist',
          team_label TEXT NOT NULL DEFAULT '',
          created_at TEXT NOT NULL DEFAULT (datetime('now'))
        );
      `);
      db.prepare(
        `INSERT INTO bots_migrated (
          id, project_id, name, description, system_prompt,
          provider_id, tools_json, accent_hue, avatar_seed,
          role_tier, team_label, created_at
        )
        SELECT
          id, ${projExpr}, name, description, system_prompt,
          provider_id, tools_json, accent_hue, avatar_seed,
          ${roleExpr}, ${teamExpr}, created_at
        FROM bots`,
      ).run(defaultPid);
      db.exec('DROP TABLE bots;');
      db.exec('ALTER TABLE bots_migrated RENAME TO bots;');
    } finally {
      db.exec('PRAGMA foreign_keys = ON;');
    }
  }

  const botColsAfter = new Set(
    (db.prepare('PRAGMA table_info(bots)').all() as { name: string }[]).map((c) => c.name),
  );
  if (!botColsAfter.has('model_override')) {
    db.exec("ALTER TABLE bots ADD COLUMN model_override TEXT NOT NULL DEFAULT ''");
  }
  if (!botColsAfter.has('pending_provider_id')) {
    db.exec('ALTER TABLE bots ADD COLUMN pending_provider_id INTEGER REFERENCES keys(id) ON DELETE SET NULL');
  }
  if (!botColsAfter.has('pending_model_override')) {
    db.exec('ALTER TABLE bots ADD COLUMN pending_model_override TEXT');
  }
  if (!botColsAfter.has('has_pending_switch')) {
    db.exec('ALTER TABLE bots ADD COLUMN has_pending_switch INTEGER NOT NULL DEFAULT 0');
  }
  if (!botColsAfter.has('personality')) {
    db.exec("ALTER TABLE bots ADD COLUMN personality TEXT NOT NULL DEFAULT 'neutral'");
  }

  const chatCols = new Set(
    (db.prepare('PRAGMA table_info(chats)').all() as { name: string }[]).map((c) => c.name),
  );
  if (!chatCols.has('handover_summary')) {
    db.exec("ALTER TABLE chats ADD COLUMN handover_summary TEXT NOT NULL DEFAULT ''");
  }
  if (!chatCols.has('last_handover_at')) {
    db.exec('ALTER TABLE chats ADD COLUMN last_handover_at TEXT');
  }

  db.exec(`
    CREATE TABLE IF NOT EXISTS project_governance (
      project_id INTEGER PRIMARY KEY REFERENCES projects(id) ON DELETE CASCADE,
      leader_bot_id INTEGER REFERENCES bots(id) ON DELETE SET NULL,
      governance_mode TEXT NOT NULL DEFAULT 'leader_controlled',
      designated_bot_id INTEGER REFERENCES bots(id) ON DELETE SET NULL,
      leader_rules TEXT NOT NULL DEFAULT '1. Follow the Project Leader plan before modifying files.\n2. Keep responses technical, concise, and verified.\n3. Report findings clearly to the team.',
      strict_leader_gate INTEGER NOT NULL DEFAULT 1,
      helper_bot_id INTEGER REFERENCES bots(id) ON DELETE SET NULL,
      helper_scope_mode TEXT NOT NULL DEFAULT 'entire_project',
      helper_range_bot_ids_json TEXT NOT NULL DEFAULT '[]',
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );

    CREATE TABLE IF NOT EXISTS team_work_runs (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      project_id INTEGER NOT NULL REFERENCES projects(id) ON DELETE CASCADE,
      chat_id INTEGER NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
      goal TEXT NOT NULL,
      status TEXT NOT NULL DEFAULT 'running',
      control_signal TEXT NOT NULL DEFAULT 'run',
      current_turn INTEGER NOT NULL DEFAULT 0,
      max_turns INTEGER NOT NULL DEFAULT 6,
      active_speaker_bot_id INTEGER REFERENCES bots(id) ON DELETE SET NULL,
      turns_json TEXT NOT NULL DEFAULT '[]',
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    );
  `);

  db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_bots_project_name_ci ON bots(project_id, LOWER(name));');
}

function normalizeRoleTier(raw: unknown): string {
  const val = String(raw ?? '').trim().slice(0, 24);
  if (!val) return 'Specialist';
  const canonical: Record<string, string> = {
    leader: 'Leader',
    subleader: 'Subleader',
    teammate: 'Teammate',
    specialist: 'Specialist',
    custom: 'Custom',
  };
  return canonical[val.toLowerCase()] ?? val;
}

// --- Bots ---
export function listBots(projectId?: number): Bot[] {
  const db = getDb();
  const rows = (
    projectId !== undefined
      ? db
          .prepare(
            `SELECT b.*,
              (SELECT m.content FROM messages m JOIN chats c ON c.id = m.chat_id WHERE c.bot_id = b.id ORDER BY m.id DESC LIMIT 1) AS last_message_preview,
              (SELECT c.updated_at FROM chats c WHERE c.bot_id = b.id ORDER BY c.updated_at DESC LIMIT 1) AS last_active_at
             FROM bots b WHERE b.project_id = ? ORDER BY b.id ASC`,
          )
          .all(projectId)
      : db
          .prepare(
            `SELECT b.*,
              (SELECT m.content FROM messages m JOIN chats c ON c.id = m.chat_id WHERE c.bot_id = b.id ORDER BY m.id DESC LIMIT 1) AS last_message_preview,
              (SELECT c.updated_at FROM chats c WHERE c.bot_id = b.id ORDER BY c.updated_at DESC LIMIT 1) AS last_active_at
             FROM bots b ORDER BY b.id ASC`,
          )
          .all()
  ) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: Number(r.id),
    project_id: Number(r.project_id ?? 1),
    name: String(r.name),
    description: String(r.description ?? ''),
    system_prompt: String(r.system_prompt ?? ''),
    personality: normalizePersonality(r.personality),
    provider_id: r.provider_id === null || r.provider_id === undefined ? null : Number(r.provider_id),
    model_override: String(r.model_override ?? ''),
    pending_provider_id:
      r.pending_provider_id === null || r.pending_provider_id === undefined ? null : Number(r.pending_provider_id),
    pending_model_override:
      r.pending_model_override === null || r.pending_model_override === undefined
        ? null
        : String(r.pending_model_override),
    has_pending_switch: Boolean(r.has_pending_switch),
    tools: JSON.parse(String(r.tools_json ?? '[]')) as BotToolId[],
    accent_hue: Number(r.accent_hue ?? 218),
    avatar_seed: Number(r.avatar_seed ?? 17),
    role_tier: String(r.role_tier || 'Specialist'),
    team_label: String(r.team_label ?? ''),
    last_message_preview: r.last_message_preview ? String(r.last_message_preview).slice(0, 90) : '',
    last_active_at: r.last_active_at ? String(r.last_active_at) : null,
    created_at: String(r.created_at),
  }));
}

export function createBot(input: {
  project_id?: number;
  name: string;
  description?: string;
  system_prompt?: string;
  personality?: string;
  provider_id?: number | null;
  model_override?: string;
  tools?: BotToolId[];
  accent_hue?: number;
  avatar_seed?: number;
  role_tier?: string;
  team_label?: string;
}): Bot {
  const db = getDb();
  const name = input.name.trim().replace(/\s+/g, ' ').slice(0, 48);
  if (!name) throw new Error('Agent name is required.');

  let projectId =
    input.project_id !== undefined && Number.isFinite(Number(input.project_id))
      ? Number(input.project_id)
      : resolveDefaultProjectId(db);
  const projExists = db.prepare('SELECT id FROM projects WHERE id = ?').get(projectId) as { id: number } | undefined;
  if (!projExists) {
    projectId = resolveDefaultProjectId(db);
  }

  const dup = db
    .prepare('SELECT id FROM bots WHERE project_id = ? AND LOWER(name) = LOWER(?)')
    .get(projectId, name) as { id: number } | undefined;
  if (dup) {
    throw new Error(`A bot named "${name}" already exists in this workspace.`);
  }

  const seed = Number.isFinite(input.avatar_seed)
    ? Math.max(0, Math.floor(Number(input.avatar_seed)))
    : Math.floor(Math.random() * 8);
  const hue = Number.isFinite(input.accent_hue) ? Number(input.accent_hue) : 150;
  const tools = Array.isArray(input.tools)
    ? input.tools
    : (['files', 'memory', 'python_eval', 'terminal', 'web_search', 'fetch_url', 'browser', 'delegate'] as BotToolId[]);
  const roleTier = normalizeRoleTier(input.role_tier);
  const teamLabel = String(input.team_label ?? '').trim().slice(0, 32);
  const rawOverride = String(input.model_override ?? '').trim().slice(0, 120);
  const modelOverride = ['auto', 'auto (smart tiered)', 'smart', 'auto-route'].includes(rawOverride.toLowerCase())
    ? ''
    : rawOverride;
  const personality = normalizePersonality(input.personality);

  const info = db
    .prepare(
      `INSERT INTO bots (
        project_id, name, description, system_prompt, personality,
        provider_id, model_override, tools_json, accent_hue, avatar_seed,
        role_tier, team_label
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      projectId,
      name,
      (input.description ?? '').trim().slice(0, 180),
      (input.system_prompt ?? '').trim(),
      personality,
      input.provider_id ?? null,
      modelOverride,
      JSON.stringify(tools),
      hue,
      seed,
      roleTier,
      teamLabel,
    );
  return listBots().find((b) => b.id === Number(info.lastInsertRowid))!;
}

export function hasRunningTaskForBot(botId: number): boolean {
  const db = getDb();
  const row = db
    .prepare("SELECT id FROM active_tasks WHERE bot_id = ? AND status = 'running' LIMIT 1")
    .get(botId) as { id: number } | undefined;
  return Boolean(row);
}

function describeRoute(providerId: number | null | undefined, modelOverride?: string | null): string {
  const cleanMod = String(modelOverride ?? '').trim();
  if (providerId === null || providerId === undefined) {
    return cleanMod ? `Auto-Route (${cleanMod})` : 'Auto-Route';
  }
  const prov = listProviders().find((p) => p.id === Number(providerId));
  if (!prov) return cleanMod ? `Route #${providerId} (${cleanMod})` : `Route #${providerId}`;
  const effMod = cleanMod || prov.model_id;
  return `${prov.label} (${effMod})`;
}

export function buildHandoverSummary(
  chatId: number,
  fromProviderLabel: string,
  toProviderLabel: string,
): string {
  const chat = getChatById(chatId);
  const msgs = listMessages(chatId);
  if (msgs.length === 0) return '';

  const userMsgs = msgs.filter((m) => m.role === 'user');
  const assistantMsgs = msgs.filter((m) => m.role === 'assistant');
  const firstGoal = userMsgs[0] ? userMsgs[0].content.trim().replace(/\s+/g, ' ').slice(0, 220) : 'None';
  const latestReq =
    userMsgs.length > 0 ? userMsgs[userMsgs.length - 1].content.trim().replace(/\s+/g, ' ').slice(0, 240) : 'None';

  const toolsTouched: string[] = [];
  const filesTouched: string[] = [];
  for (const m of msgs) {
    for (const t of m.tools_used || []) {
      if (t.tool && !toolsTouched.includes(t.tool)) toolsTouched.push(t.tool);
      const p = String((t.args as Record<string, unknown>)?.path ?? (t.args as Record<string, unknown>)?.filename ?? '').trim();
      if (p && !filesTouched.includes(p)) filesTouched.push(p);
    }
  }

  const recentDigest = msgs
    .slice(-6)
    .map((m) => {
      const speaker = m.role === 'user' ? 'User' : m.sender_bot_name || 'Agent';
      const snippet = m.content.trim().replace(/\s+/g, ' ').slice(0, 180);
      return `  * ${speaker}: ${snippet}`;
    })
    .join('\n');

  const lines = [
    `[API Handover Summary: ${fromProviderLabel} -> ${toProviderLabel}]`,
    `- Primary Goal: ${firstGoal}`,
    `- Latest User Request: ${latestReq}`,
    `- Turns Completed: ${userMsgs.length} user / ${assistantMsgs.length} agent messages`,
  ];
  if (toolsTouched.length > 0) {
    lines.push(`- Tools Executed: ${toolsTouched.join(', ')}`);
  }
  if (filesTouched.length > 0) {
    lines.push(`- Workspace Files Touched: ${filesTouched.join(', ')}`);
  }
  if (chat?.rolling_summary) {
    lines.push(`- Prior Compacted Context: ${chat.rolling_summary.slice(0, 240)}`);
  }
  lines.push('- Recent Communication Log:', recentDigest);
  return lines.join('\n');
}

export function updateBot(
  id: number,
  input: Partial<{
    project_id: number;
    name: string;
    description: string;
    system_prompt: string;
    personality: string;
    provider_id: number | null;
    model_override: string;
    has_pending_switch: boolean;
    defer_if_busy: boolean;
    simulate_busy: boolean;
    chat_id: number | null;
    tools: BotToolId[];
    accent_hue: number;
    avatar_seed: number;
    role_tier: string;
    team_label: string;
  }>,
): (Bot & Record<string, unknown>) | null {
  const db = getDb();
  const existing = listBots().find((b) => b.id === id);
  if (!existing) return null;

  const nextName = input.name !== undefined ? input.name.trim().replace(/\s+/g, ' ').slice(0, 48) : existing.name;
  if (!nextName) throw new Error('Agent name is required.');
  const targetProjectId =
    input.project_id !== undefined && Number.isFinite(Number(input.project_id))
      ? Number(input.project_id)
      : existing.project_id;

  const dup = db
    .prepare('SELECT id FROM bots WHERE project_id = ? AND LOWER(name) = LOWER(?) AND id != ?')
    .get(targetProjectId, nextName, id) as { id: number } | undefined;
  if (dup) {
    throw new Error(`A bot named "${nextName}" already exists in this workspace.`);
  }

  if (input.has_pending_switch === false) {
    db.prepare(
      'UPDATE bots SET pending_provider_id = NULL, pending_model_override = NULL, has_pending_switch = 0 WHERE id = ?',
    ).run(id);
    const cleared = listBots().find((b) => b.id === id)!;
    return { ...cleared, bot: cleared, switch_status: 'cancelled', bots: listBots() };
  }

  const nextRoleTier = input.role_tier !== undefined ? normalizeRoleTier(input.role_tier) : existing.role_tier;
  const nextTeamLabel =
    input.team_label !== undefined ? String(input.team_label ?? '').trim().slice(0, 32) : existing.team_label;
  const nextPersonality =
    input.personality !== undefined
      ? normalizePersonality(input.personality)
      : normalizePersonality(existing.personality);

  const reqProv = input.provider_id !== undefined ? input.provider_id : existing.provider_id;
  const rawReqModel =
    input.model_override !== undefined
      ? String(input.model_override ?? '').trim().slice(0, 120)
      : String(existing.model_override ?? '');
  const reqModel = ['auto', 'auto (smart tiered)', 'smart', 'auto-route'].includes(rawReqModel.toLowerCase())
    ? ''
    : rawReqModel;

  const apiChanging = reqProv !== existing.provider_id || reqModel !== String(existing.model_override ?? '');
  const isBusy = Boolean(input.simulate_busy) || (input.defer_if_busy !== false && hasRunningTaskForBot(id));

  let nextProv = existing.provider_id;
  let nextModel = String(existing.model_override ?? '');
  let pendingProv = existing.pending_provider_id ?? null;
  let pendingModel = existing.pending_model_override ?? null;
  let hasPending = existing.has_pending_switch ? 1 : 0;
  let switchStatus: 'unchanged' | 'applied' | 'queued' = 'unchanged';
  let handoverSummary = '';
  let handoverMessage: ChatMessage | null = null;

  if (apiChanging) {
    if (isBusy) {
      pendingProv = reqProv;
      pendingModel = reqModel;
      hasPending = 1;
      switchStatus = 'queued';
    } else {
      const fromLabel = describeRoute(existing.provider_id, existing.model_override);
      const toLabel = describeRoute(reqProv, reqModel);
      nextProv = reqProv;
      nextModel = reqModel;
      pendingProv = null;
      pendingModel = null;
      hasPending = 0;
      switchStatus = 'applied';

      const targetChatId =
        input.chat_id ||
        ((
          db
            .prepare('SELECT id FROM chats WHERE bot_id = ? AND project_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1')
            .get(id, targetProjectId) as { id?: number } | undefined
        )?.id ?? null);
      if (targetChatId) {
        handoverSummary = buildHandoverSummary(Number(targetChatId), fromLabel, toLabel);
        if (handoverSummary) {
          const prevChat = getChatById(Number(targetChatId));
          const mergedRolling = prevChat?.rolling_summary
            ? `${prevChat.rolling_summary}\n\n${handoverSummary}`.slice(-3800)
            : handoverSummary.slice(-3800);
          db.prepare(
            "UPDATE chats SET handover_summary = ?, rolling_summary = ?, last_handover_at = datetime('now'), updated_at = datetime('now') WHERE id = ?",
          ).run(handoverSummary, mergedRolling, Number(targetChatId));
          handoverMessage = insertMessage({
            chat_id: Number(targetChatId),
            role: 'assistant',
            sender_bot_id: id,
            sender_bot_name: nextName,
            content: handoverSummary,
            model_trace: `API Handover · ${toLabel}`,
          });
        }
      }
    }
  }

  db.prepare(
    `UPDATE bots
     SET project_id = ?, name = ?, description = ?, system_prompt = ?, personality = ?,
         provider_id = ?, model_override = ?, pending_provider_id = ?, pending_model_override = ?, has_pending_switch = ?,
         tools_json = ?, accent_hue = ?, avatar_seed = ?,
         role_tier = ?, team_label = ?
     WHERE id = ?`,
  ).run(
    targetProjectId,
    nextName,
    input.description !== undefined ? input.description.trim().slice(0, 180) : existing.description,
    input.system_prompt !== undefined ? input.system_prompt.trim() : existing.system_prompt,
    nextPersonality,
    nextProv,
    nextModel,
    pendingProv,
    pendingModel,
    hasPending,
    JSON.stringify(input.tools !== undefined ? input.tools : existing.tools),
    input.accent_hue !== undefined ? Number(input.accent_hue) : existing.accent_hue,
    input.avatar_seed !== undefined && Number.isFinite(input.avatar_seed)
      ? Math.max(0, Math.floor(Number(input.avatar_seed)))
      : existing.avatar_seed,
    nextRoleTier,
    nextTeamLabel,
    id,
  );
  const updated = listBots().find((b) => b.id === id)!;
  return {
    ...updated,
    bot: updated,
    bots: listBots(),
    switch_status: switchStatus,
    handover_summary: handoverSummary,
    handover_message: handoverMessage,
  };
}

export function finalizePendingBotApiSwitch(
  botId: number,
  chatId?: number | null,
): { applied: boolean; bot: Bot | null; handover_summary: string; handover_message: ChatMessage | null } {
  const db = getDb();
  const bot = listBots().find((b) => b.id === botId) ?? null;
  if (!bot || !bot.has_pending_switch) {
    return { applied: false, bot, handover_summary: '', handover_message: null };
  }
  const fromLabel = describeRoute(bot.provider_id, bot.model_override);
  const nextProv = bot.pending_provider_id ?? null;
  const nextModel = String(bot.pending_model_override ?? '').trim();
  const toLabel = describeRoute(nextProv, nextModel);

  db.prepare(
    `UPDATE bots
     SET provider_id = ?, model_override = ?,
         pending_provider_id = NULL, pending_model_override = NULL, has_pending_switch = 0
     WHERE id = ?`,
  ).run(nextProv, nextModel, botId);

  let handoverSummary = '';
  let handoverMessage: ChatMessage | null = null;
  if (chatId) {
    handoverSummary = buildHandoverSummary(chatId, fromLabel, toLabel);
    if (handoverSummary) {
      const prevChat = getChatById(chatId);
      const mergedRolling = prevChat?.rolling_summary
        ? `${prevChat.rolling_summary}\n\n${handoverSummary}`.slice(-3800)
        : handoverSummary.slice(-3800);
      db.prepare(
        "UPDATE chats SET handover_summary = ?, rolling_summary = ?, last_handover_at = datetime('now'), updated_at = datetime('now') WHERE id = ?",
      ).run(handoverSummary, mergedRolling, chatId);
      handoverMessage = insertMessage({
        chat_id: chatId,
        role: 'assistant',
        sender_bot_id: botId,
        sender_bot_name: bot.name,
        content: handoverSummary,
        model_trace: `Deferred Mid-Task Handover · ${toLabel}`,
      });
    }
  }
  return {
    applied: true,
    bot: listBots().find((b) => b.id === botId) ?? null,
    handover_summary: handoverSummary,
    handover_message: handoverMessage,
  };
}

export function deleteBot(id: number): {
  deletedBotId: number;
  erasedMessages: number;
  erasedMemories: number;
} {
  const db = getDb();
  const erasedMessages = Number(
    (
      db
        .prepare('SELECT COUNT(*) as c FROM messages WHERE chat_id IN (SELECT id FROM chats WHERE bot_id = ?) OR sender_bot_id = ?')
        .get(id, id) as { c: number }
    ).c,
  );
  const erasedMemories = Number(
    (db.prepare('SELECT COUNT(*) as c FROM memories WHERE bot_id = ?').get(id) as { c: number }).c,
  );
  db.exec('BEGIN IMMEDIATE');
  try {
    db.prepare('DELETE FROM memories WHERE bot_id = ?').run(id);
    db.prepare('DELETE FROM agent_metrics WHERE bot_id = ?').run(id);
    db.prepare('DELETE FROM messages WHERE chat_id IN (SELECT id FROM chats WHERE bot_id = ?) OR sender_bot_id = ?').run(id, id);
    db.prepare('DELETE FROM active_tasks WHERE bot_id = ?').run(id);
    db.prepare('DELETE FROM jobs WHERE bot_id = ?').run(id);
    db.prepare('DELETE FROM chats WHERE bot_id = ?').run(id);
    db.prepare('DELETE FROM bots WHERE id = ?').run(id);
    db.exec('COMMIT');
  } catch (err) {
    try {
      db.exec('ROLLBACK');
    } catch {
      // ignore
    }
    throw err;
  }
  return { deletedBotId: id, erasedMessages, erasedMemories };
}

// --- Chats & Messages ---
export function getOrCreateChat(botId: number, projectId: number, forceNew = false): ChatThread {
  const db = getDb();
  if (!forceNew) {
    const existing = db
      .prepare('SELECT * FROM chats WHERE bot_id = ? AND project_id = ? ORDER BY updated_at DESC, id DESC LIMIT 1')
      .get(botId, projectId) as Record<string, unknown> | undefined;
    if (existing) {
      return mapChat(existing);
    }
  }
  const info = db
    .prepare('INSERT INTO chats (bot_id, project_id, title) VALUES (?, ?, ?)')
    .run(botId, projectId, 'New Conversation');
  const created = db.prepare('SELECT * FROM chats WHERE id = ?').get(Number(info.lastInsertRowid)) as Record<
    string,
    unknown
  >;
  return mapChat(created);
}

export function listChatsForBot(botId: number, projectId: number): ChatThread[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM chats WHERE bot_id = ? AND project_id = ? ORDER BY updated_at DESC, id DESC LIMIT 30')
    .all(botId, projectId) as Record<string, unknown>[];
  return rows.map(mapChat);
}

export function getChatById(chatId: number): ChatThread | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM chats WHERE id = ?').get(chatId) as Record<string, unknown> | undefined;
  return row ? mapChat(row) : null;
}

function mapChat(r: Record<string, unknown>): ChatThread {
  return {
    id: Number(r.id),
    bot_id: Number(r.bot_id),
    project_id: Number(r.project_id),
    title: String(r.title),
    rolling_summary: String(r.rolling_summary ?? ''),
    handover_summary: String(r.handover_summary ?? ''),
    last_handover_at: r.last_handover_at ? String(r.last_handover_at) : null,
    compacted_count: Number(r.compacted_count ?? 0),
    updated_at: String(r.updated_at),
    created_at: String(r.created_at),
  };
}

function mapMessageRow(r: Record<string, unknown>): ChatMessage {
  let activeTools: string[] = [];
  try {
    const parsed = JSON.parse(String(r.active_tools_json ?? '[]'));
    if (Array.isArray(parsed)) {
      activeTools = parsed.map((t) => String(t)).filter(Boolean);
    }
  } catch {
    activeTools = [];
  }
  const tierRaw = String(r.selected_tier ?? '');
  const selectedTier: ChatMessage['selected_tier'] =
    tierRaw === 'trivial' || tierRaw === 'standard' || tierRaw === 'deep' ? tierRaw : '';
  return {
    id: Number(r.id),
    chat_id: Number(r.chat_id),
    role: r.role === 'user' ? 'user' : 'assistant',
    sender_bot_id: r.sender_bot_id === null || r.sender_bot_id === undefined ? null : Number(r.sender_bot_id),
    sender_bot_name: r.sender_bot_name ? String(r.sender_bot_name) : null,
    content: String(r.content),
    tools_used: JSON.parse(String(r.tools_used_json ?? '[]')) as ToolExecutionRecord[],
    attachments: JSON.parse(String(r.attachments_json ?? '[]')) as { name: string; mimeType: string; size: number }[],
    model_trace: String(r.model_trace ?? ''),
    selected_tier: selectedTier,
    active_tools: activeTools,
    routed_model: String(r.routed_model ?? ''),
    created_at: String(r.created_at),
  };
}

export function listMessages(chatId: number): ChatMessage[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM messages WHERE chat_id = ? ORDER BY id ASC')
    .all(chatId) as Record<string, unknown>[];
  return rows.map(mapMessageRow);
}

function parseServerDelegationResult(rawResult: string): { replyText: string; modelTrace: string } {
  const text = String(rawResult ?? '').trim();
  const match = text.match(/^\[Response from @[^\]]+?\s+via\s+([^\]]+)\]:\s*\n?([\s\S]*)$/i);
  if (match) {
    return {
      modelTrace: match[1].trim(),
      replyText: match[2].trim(),
    };
  }
  return {
    modelTrace: '',
    replyText: text,
  };
}

export function serializeTranscriptMessages(
  messages: ChatMessage[],
  activeBotId?: number | null,
): ChatMessage[] {
  const db = getDb();
  const botRoles = new Map<number, string>();
  try {
    const botRows = db.prepare('SELECT id, role_tier FROM bots').all() as { id: number; role_tier: string }[];
    for (const r of botRows) {
      botRoles.set(Number(r.id), String(r.role_tier || 'Specialist'));
    }
  } catch {
    // non-fatal
  }

  return messages.map((m) => {
    const isTeamTurn =
      m.role === 'assistant' &&
      (/^team\s*work\b/i.test(m.model_trace || '') ||
        (activeBotId != null && m.sender_bot_id !== null && m.sender_bot_id !== activeBotId));

    const deferredTools: ToolExecutionRecord[] = (m.tools_used || []).map((t) => {
      if (t.tool === 'delegate_to_bot') {
        return {
          tool: t.tool,
          args: { bot_name: String(t.args?.bot_name ?? '') },
          result: '',
          status: t.status,
          duration_ms: t.duration_ms,
          deferred: true,
        };
      }
      if (isTeamTurn) {
        return {
          tool: t.tool,
          args: {},
          result: '',
          status: t.status,
          duration_ms: t.duration_ms,
          deferred: true,
        };
      }
      return t;
    });

    if (!isTeamTurn) {
      return {
        ...m,
        tools_used: deferredTools,
      };
    }

    const turnMatch = (m.model_trace || '').match(/Turn\s+(\d+)\/(\d+)/i);
    const helperMatch = (m.model_trace || '').match(/Helper:\s*([^·]+)/i);
    const firstDelegate = (m.tools_used || []).find((t) => t.tool === 'delegate_to_bot');

    return {
      ...m,
      content: '',
      content_deferred: true,
      team_turn_summary: {
        turn: turnMatch ? Number(turnMatch[1]) : undefined,
        max_turns: turnMatch ? Number(turnMatch[2]) : undefined,
        role_tier: m.sender_bot_id ? botRoles.get(m.sender_bot_id) ?? 'Specialist' : 'Specialist',
        delegated_to_bot_name: firstDelegate ? String(firstDelegate.args?.bot_name ?? '').trim() || null : null,
        helper_bot_name: helperMatch ? helperMatch[1].trim() : null,
      },
      tools_used: deferredTools,
    };
  });
}

export function getMessageTraceDetails(
  messageId: number,
  peerBotName?: string | null,
): MessageTraceDetails | null {
  const db = getDb();
  const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(messageId)) as
    | Record<string, unknown>
    | undefined;
  if (!row) return null;

  const message: ChatMessage = {
    ...mapMessageRow(row),
    content_deferred: false,
  };

  // Look up matching Team Work run context if this message belongs to a cross-bot team session
  let teamWorkContext: MessageTraceDetails['teamWorkContext'] = null;
  const runRows = db
    .prepare('SELECT * FROM team_work_runs WHERE chat_id = ? ORDER BY id DESC')
    .all(message.chat_id) as Record<string, unknown>[];

  for (const rawRun of runRows) {
    const mapped = mapTeamWorkRunRow(rawRun);
    const turns = Array.isArray(mapped.turns) ? mapped.turns : [];
    const idx = turns.findIndex((t) => Number(t.message_id ?? 0) === message.id);
    if (idx >= 0) {
      const curr = turns[idx];
      const mapHandoff = (entry: Record<string, unknown> | undefined): CrossBotTurnHandoff | null => {
        if (!entry) return null;
        return {
          turn: Number(entry.turn ?? 0),
          max_turns: Number(entry.max_turns ?? mapped.max_turns),
          speaker_bot_id: Number(entry.speaker_bot_id ?? 0),
          speaker_bot_name: String(entry.speaker_bot_name ?? 'Agent'),
          role_tier: String(entry.role_tier ?? 'Specialist'),
          delegated_to_bot_name: entry.delegated_to_bot_name ? String(entry.delegated_to_bot_name) : null,
          helper_bot_name: entry.helper_bot_name ? String(entry.helper_bot_name) : null,
          created_at: String(entry.created_at ?? ''),
        };
      };
      teamWorkContext = {
        runId: mapped.id,
        goal: mapped.goal,
        status: mapped.status,
        turn: Number(curr.turn ?? idx + 1),
        maxTurns: Number(curr.max_turns ?? mapped.max_turns),
        roleTier: String(curr.role_tier ?? 'Specialist'),
        delegatedToBotName: curr.delegated_to_bot_name ? String(curr.delegated_to_bot_name) : null,
        helperBotId: curr.helper_bot_id != null ? Number(curr.helper_bot_id) : null,
        helperBotName: curr.helper_bot_name ? String(curr.helper_bot_name) : null,
        previousTurn: idx > 0 ? mapHandoff(turns[idx - 1]) : null,
        nextTurn: idx + 1 < turns.length ? mapHandoff(turns[idx + 1]) : null,
      };
      break;
    }
  }

  const normalizedPeer = String(peerBotName ?? '').trim().toLowerCase();
  const sourceMessages = normalizedPeer ? listMessages(message.chat_id) : [message];
  const peerExchanges: MessageTraceDetails['peerExchanges'] = [];

  for (const m of sourceMessages) {
    if (m.role !== 'assistant') continue;
    if (normalizedPeer) {
      const sameSender =
        (message.sender_bot_id != null && m.sender_bot_id === message.sender_bot_id) ||
        (message.sender_bot_name &&
          m.sender_bot_name &&
          message.sender_bot_name.toLowerCase() === m.sender_bot_name.toLowerCase());
      if (!sameSender) continue;
    }

    for (const tool of m.tools_used || []) {
      if (tool.tool !== 'delegate_to_bot') continue;
      const targetName = String(tool.args?.bot_name ?? '').trim();
      if (!targetName) continue;
      if (normalizedPeer && targetName.toLowerCase() !== normalizedPeer) continue;
      const parsed = parseServerDelegationResult(tool.result);
      peerExchanges.push({
        messageId: m.id,
        createdAt: m.created_at,
        senderBotId: m.sender_bot_id,
        senderBotName: m.sender_bot_name || message.sender_bot_name || 'Agent',
        peerBotName: targetName,
        taskText: String(tool.args?.task ?? '').trim(),
        replyText: parsed.replyText,
        peerModelTrace: parsed.modelTrace,
        status: tool.status,
        durationMs: tool.duration_ms,
      });
    }
  }

  return {
    message,
    teamWorkContext,
    peerExchanges,
  };
}

export function insertMessage(input: {
  chat_id: number;
  role: 'user' | 'assistant';
  sender_bot_id?: number | null;
  sender_bot_name?: string | null;
  content: string;
  tools_used?: ToolExecutionRecord[];
  attachments?: { name: string; mimeType: string; size: number }[];
  model_trace?: string;
  selected_tier?: 'trivial' | 'standard' | 'deep' | '';
  active_tools?: string[];
  routed_model?: string;
}): ChatMessage {
  const db = getDb();
  const cleanTier =
    input.selected_tier === 'trivial' || input.selected_tier === 'standard' || input.selected_tier === 'deep'
      ? input.selected_tier
      : '';
  const cleanActiveTools = Array.isArray(input.active_tools)
    ? input.active_tools.map((t) => String(t).trim()).filter(Boolean)
    : [];
  const cleanRoutedModel = String(input.routed_model ?? '').trim();
  const info = db
    .prepare(
      `INSERT INTO messages (
         chat_id, role, sender_bot_id, sender_bot_name, content,
         tools_used_json, attachments_json, model_trace,
         selected_tier, active_tools_json, routed_model
       ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      input.chat_id,
      input.role,
      input.sender_bot_id ?? null,
      input.sender_bot_name ?? null,
      input.content,
      JSON.stringify(input.tools_used ?? []),
      JSON.stringify(input.attachments ?? []),
      input.model_trace ?? '',
      cleanTier,
      JSON.stringify(cleanActiveTools),
      cleanRoutedModel,
    );
  db.prepare(`UPDATE chats SET updated_at = datetime('now') WHERE id = ?`).run(input.chat_id);
  if (input.role === 'user') {
    const count = (db.prepare('SELECT COUNT(*) as c FROM messages WHERE chat_id = ?').get(input.chat_id) as { c: number })
      .c;
    if (count === 1) {
      const title = input.content.trim().replace(/\s+/g, ' ').slice(0, 48) || 'Conversation';
      db.prepare('UPDATE chats SET title = ? WHERE id = ?').run(title, input.chat_id);
    }
  }
  const inserted = db.prepare('SELECT * FROM messages WHERE id = ?').get(Number(info.lastInsertRowid)) as Record<
    string,
    unknown
  >;
  return mapMessageRow(inserted);
}

export function updateChatSummary(chatId: number, summary: string, compactedCount: number): void {
  const db = getDb();
  db.prepare('UPDATE chats SET rolling_summary = ?, compacted_count = ? WHERE id = ?').run(
    summary,
    compactedCount,
    chatId,
  );
}

// --- Long-Term Semantic Memory (SQLite FTS5) ---
export function addMemory(fact: string, category = 'general', projectId: number | null = null, botId: number | null = null): MemoryItem {
  const db = getDb();
  const cleanFact = fact.trim();
  if (!cleanFact) throw new Error('Memory fact cannot be empty.');
  const cleanCategory = category.trim().slice(0, 40) || 'general';
  const info = db
    .prepare('INSERT INTO memories (project_id, bot_id, fact, category) VALUES (?, ?, ?, ?)')
    .run(projectId, botId, cleanFact.slice(0, 1200), cleanCategory);
  const row = db.prepare('SELECT * FROM memories WHERE id = ?').get(Number(info.lastInsertRowid)) as Record<
    string,
    unknown
  >;
  return mapMemory(row);
}

export function listMemories(limit = 50, projectId?: number | null): MemoryItem[] {
  const db = getDb();
  const baseSql = `SELECT m.*, COALESCE(p.name, 'Global (Unassigned)') AS project_name, COALESCE(p.folder_name, '(global)') AS folder_name
     FROM memories m
     LEFT JOIN projects p ON p.id = m.project_id`;
  if (projectId === 0) {
    const rows = db
      .prepare(`${baseSql} WHERE m.project_id IS NULL ORDER BY m.id DESC LIMIT ?`)
      .all(limit) as Record<string, unknown>[];
    return rows.map(mapMemory);
  }
  if (typeof projectId === 'number' && projectId > 0) {
    const rows = db
      .prepare(`${baseSql} WHERE m.project_id = ? ORDER BY m.id DESC LIMIT ?`)
      .all(projectId, limit) as Record<string, unknown>[];
    return rows.map(mapMemory);
  }
  const rows = db.prepare(`${baseSql} ORDER BY m.id DESC LIMIT ?`).all(limit) as Record<string, unknown>[];
  return rows.map(mapMemory);
}

export function countMemories(): number {
  const db = getDb();
  return (db.prepare('SELECT COUNT(*) as c FROM memories').get() as { c: number }).c;
}

export function getMemoryFtsDistribution(): MemoryDistributionSummary {
  const db = getDb();
  const projects = listProjects();
  const indexedRows = db
    .prepare(
      `SELECT
         m.project_id AS project_id,
         COUNT(m.id) AS entry_count,
         COALESCE(SUM(LENGTH(m.fact)), 0) AS indexed_chars,
         COUNT(DISTINCT m.category) AS category_count
       FROM memories_fts f
       JOIN memories m ON m.id = f.rowid
       GROUP BY m.project_id`,
    )
    .all() as Array<{
    project_id: number | null;
    entry_count: number;
    indexed_chars: number;
    category_count: number;
  }>;

  const statsByProject = new Map<number | null, { entry_count: number; indexed_chars: number; category_count: number }>();
  let totalIndexed = 0;
  for (const row of indexedRows) {
    const pid = row.project_id !== null && row.project_id !== undefined ? Number(row.project_id) : null;
    const count = Number(row.entry_count ?? 0);
    totalIndexed += count;
    const prev = statsByProject.get(pid);
    if (prev) {
      prev.entry_count += count;
      prev.indexed_chars += Number(row.indexed_chars ?? 0);
      prev.category_count += Number(row.category_count ?? 0);
    } else {
      statsByProject.set(pid, {
        entry_count: count,
        indexed_chars: Number(row.indexed_chars ?? 0),
        category_count: Number(row.category_count ?? 0),
      });
    }
  }

  const buckets: MemoryProjectDistributionItem[] = [];
  const seenProjectIds = new Set<number>();
  for (const proj of projects) {
    seenProjectIds.add(proj.id);
    const stat = statsByProject.get(proj.id) ?? { entry_count: 0, indexed_chars: 0, category_count: 0 };
    buckets.push({
      project_id: proj.id,
      project_name: proj.name,
      folder_name: proj.folder_name,
      entry_count: stat.entry_count,
      indexed_chars: stat.indexed_chars,
      category_count: stat.category_count,
      share_pct: totalIndexed > 0 ? Math.round((stat.entry_count / totalIndexed) * 1000) / 10 : 0,
    });
  }

  let globalCount = 0;
  let globalChars = 0;
  let globalCats = 0;
  for (const [pid, stat] of statsByProject.entries()) {
    if (pid === null || !seenProjectIds.has(pid)) {
      globalCount += stat.entry_count;
      globalChars += stat.indexed_chars;
      globalCats += stat.category_count;
    }
  }
  if (globalCount > 0) {
    buckets.push({
      project_id: null,
      project_name: 'Global (Unassigned)',
      folder_name: '(global)',
      entry_count: globalCount,
      indexed_chars: globalChars,
      category_count: globalCats,
      share_pct: totalIndexed > 0 ? Math.round((globalCount / totalIndexed) * 1000) / 10 : 0,
    });
  }

  buckets.sort((a, b) => b.entry_count - a.entry_count || a.folder_name.localeCompare(b.folder_name));

  return {
    total_indexed: totalIndexed,
    folder_count: buckets.length,
    buckets,
  };
}

export function searchMemoriesFts(query: string, limit = 8, projectId?: number | null): MemoryItem[] {
  const db = getDb();
  const tokens = query
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/[^a-zA-Z0-9_-]/g, ''))
    .filter((t) => t.length >= 2)
    .slice(0, 8);
  if (tokens.length === 0) {
    return listMemories(limit, projectId);
  }
  const ftsQuery = tokens.map((t) => `"${t}"*`).join(' OR ');
  try {
    const baseFtsSql = `SELECT m.*, COALESCE(p.name, 'Global (Unassigned)') AS project_name, COALESCE(p.folder_name, '(global)') AS folder_name
       FROM memories_fts f
       JOIN memories m ON m.id = f.rowid
       LEFT JOIN projects p ON p.id = m.project_id`;
    if (projectId === 0) {
      const rows = db
        .prepare(`${baseFtsSql} WHERE memories_fts MATCH ? AND m.project_id IS NULL ORDER BY bm25(memories_fts) ASC LIMIT ?`)
        .all(ftsQuery, limit) as Record<string, unknown>[];
      return rows.map(mapMemory);
    }
    if (typeof projectId === 'number' && projectId > 0) {
      const rows = db
        .prepare(`${baseFtsSql} WHERE memories_fts MATCH ? AND m.project_id = ? ORDER BY bm25(memories_fts) ASC LIMIT ?`)
        .all(ftsQuery, projectId, limit) as Record<string, unknown>[];
      return rows.map(mapMemory);
    }
    const rows = db
      .prepare(`${baseFtsSql} WHERE memories_fts MATCH ? ORDER BY bm25(memories_fts) ASC LIMIT ?`)
      .all(ftsQuery, limit) as Record<string, unknown>[];
    return rows.map(mapMemory);
  } catch {
    return listMemories(limit, projectId);
  }
}

export function deleteMemory(id: number): void {
  const db = getDb();
  db.prepare('DELETE FROM memories WHERE id = ?').run(id);
}

function mapMemory(r: Record<string, unknown>): MemoryItem {
  return {
    id: Number(r.id),
    project_id: r.project_id ? Number(r.project_id) : null,
    project_name: r.project_name ? String(r.project_name) : undefined,
    folder_name: r.folder_name ? String(r.folder_name) : undefined,
    bot_id: r.bot_id ? Number(r.bot_id) : null,
    fact: String(r.fact),
    category: String(r.category ?? 'general'),
    created_at: String(r.created_at),
  };
}

// --- Jobs (Routines) ---
export function listJobs(): ScheduledJob[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT j.*, b.name AS bot_name FROM jobs j
       LEFT JOIN bots b ON b.id = j.bot_id
       ORDER BY j.id DESC`,
    )
    .all() as Record<string, unknown>[];
  return rows.map((r) => ({
    id: Number(r.id),
    bot_id: Number(r.bot_id),
    bot_name: r.bot_name ? String(r.bot_name) : 'Agent',
    project_id: Number(r.project_id),
    title: String(r.title),
    prompt: String(r.prompt),
    schedule_type: r.schedule_type === 'once' ? 'once' : 'interval',
    interval_minutes: Number(r.interval_minutes ?? 60),
    next_run_at: String(r.next_run_at),
    last_run_at: r.last_run_at ? String(r.last_run_at) : null,
    last_output: String(r.last_output ?? ''),
    enabled: Boolean(r.enabled),
    created_at: String(r.created_at),
  }));
}

export function createJob(input: {
  bot_id: number;
  project_id: number;
  title: string;
  prompt: string;
  schedule_type: 'once' | 'interval';
  interval_minutes?: number;
}): ScheduledJob {
  const db = getDb();
  const title = input.title.trim();
  const prompt = input.prompt.trim();
  if (!title || !prompt) throw new Error('Routine title and prompt are required.');
  const interval = Math.max(5, Number(input.interval_minutes ?? 60));
  const nextRun = new Date(Date.now() + interval * 60_000).toISOString();
  const info = db
    .prepare(
      `INSERT INTO jobs (bot_id, project_id, title, prompt, schedule_type, interval_minutes, next_run_at, enabled)
       VALUES (?, ?, ?, ?, ?, ?, ?, 1)`,
    )
    .run(input.bot_id, input.project_id, title.slice(0, 80), prompt, input.schedule_type, interval, nextRun);
  return listJobs().find((j) => j.id === Number(info.lastInsertRowid))!;
}

export function updateJobRun(id: number, output: string, nextRunAt: string, disableAfter = false): void {
  const db = getDb();
  db.prepare(
    `UPDATE jobs SET last_run_at = datetime('now'), last_output = ?, next_run_at = ?, enabled = CASE WHEN ? = 1 THEN 0 ELSE enabled END WHERE id = ?`,
  ).run(output.slice(0, 2000), nextRunAt, disableAfter ? 1 : 0, id);
}

export function toggleJob(id: number, enabled: boolean): void {
  const db = getDb();
  db.prepare('UPDATE jobs SET enabled = ? WHERE id = ?').run(enabled ? 1 : 0, id);
}

export function deleteJob(id: number): void {
  const db = getDb();
  db.prepare('DELETE FROM jobs WHERE id = ?').run(id);
}

// --- Webhook Plugins ---
export function listPlugins(): WebhookPlugin[] {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM plugins ORDER BY id ASC').all() as Record<string, unknown>[];
  return rows.map((r) => ({
    id: Number(r.id),
    name: String(r.name),
    description: String(r.description ?? ''),
    webhook_url: String(r.webhook_url),
    method: r.method === 'GET' ? 'GET' : 'POST',
    enabled: Boolean(r.enabled),
    created_at: String(r.created_at),
  }));
}

export function createPlugin(input: {
  name: string;
  description?: string;
  webhook_url: string;
  method?: 'GET' | 'POST';
}): WebhookPlugin {
  const db = getDb();
  const name = input.name.trim().replace(/[^a-zA-Z0-9_-]/g, '_');
  if (!name) throw new Error('Plugin name is required.');
  const info = db
    .prepare('INSERT INTO plugins (name, description, webhook_url, method, enabled) VALUES (?, ?, ?, ?, 1)')
    .run(name.slice(0, 48), (input.description ?? '').trim().slice(0, 180), input.webhook_url.trim(), input.method === 'GET' ? 'GET' : 'POST');
  return listPlugins().find((p) => p.id === Number(info.lastInsertRowid))!;
}

export function deletePlugin(id: number): void {
  const db = getDb();
  db.prepare('DELETE FROM plugins WHERE id = ?').run(id);
}

// --- Background Active Tasks & Mid-Task Steering Inbox ---
function mapActiveTask(r: Record<string, unknown>): ActiveTask {
  let inboxNotes: ActiveTaskInboxNote[] = [];
  try {
    const parsed = JSON.parse(String(r.inbox_notes_json ?? '[]'));
    if (Array.isArray(parsed)) {
      inboxNotes = parsed.filter(
        (n): n is ActiveTaskInboxNote => Boolean(n) && typeof n === 'object' && typeof n.text === 'string',
      );
    }
  } catch {
    inboxNotes = [];
  }
  const statusRaw = String(r.status ?? 'running');
  const status: ActiveTask['status'] =
    statusRaw === 'done' || statusRaw === 'stopped' || statusRaw === 'error' ? statusRaw : 'running';
  return {
    id: Number(r.id),
    bot_id: Number(r.bot_id),
    bot_name: r.bot_name ? String(r.bot_name) : undefined,
    chat_id: Number(r.chat_id),
    project_id: Number(r.project_id),
    goal: String(r.goal ?? ''),
    status,
    progress_note: String(r.progress_note ?? ''),
    control_signal: r.control_signal === 'stop' ? 'stop' : 'run',
    inbox_notes: inboxNotes,
    result: String(r.result ?? ''),
    model_trace: String(r.model_trace ?? ''),
    created_at: String(r.created_at ?? ''),
    updated_at: String(r.updated_at ?? ''),
  };
}

export function createActiveTask(botId: number, chatId: number, projectId: number, goal: string): ActiveTask {
  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO active_tasks (bot_id, chat_id, project_id, goal, status, progress_note, control_signal, inbox_notes_json)
       VALUES (?, ?, ?, ?, 'running', 'Queued...', 'run', '[]')`,
    )
    .run(botId, chatId, projectId, goal.trim().slice(0, 1000));
  return getActiveTask(Number(info.lastInsertRowid))!;
}

export function getActiveTask(taskId: number): ActiveTask | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT t.*, b.name AS bot_name FROM active_tasks t
       LEFT JOIN bots b ON b.id = t.bot_id
       WHERE t.id = ?`,
    )
    .get(taskId) as Record<string, unknown> | undefined;
  return row ? mapActiveTask(row) : null;
}

export function getRunningTaskForChat(chatId: number): ActiveTask | null {
  const db = getDb();
  const row = db
    .prepare(
      `SELECT t.*, b.name AS bot_name FROM active_tasks t
       LEFT JOIN bots b ON b.id = t.bot_id
       WHERE t.chat_id = ? AND t.status = 'running'
       ORDER BY t.id DESC LIMIT 1`,
    )
    .get(chatId) as Record<string, unknown> | undefined;
  return row ? mapActiveTask(row) : null;
}

export function listActiveTasks(chatId: number, limit = 10): ActiveTask[] {
  const db = getDb();
  const rows = db
    .prepare(
      `SELECT t.*, b.name AS bot_name FROM active_tasks t
       LEFT JOIN bots b ON b.id = t.bot_id
       WHERE t.chat_id = ?
       ORDER BY t.id DESC LIMIT ?`,
    )
    .all(chatId, limit) as Record<string, unknown>[];
  return rows.map(mapActiveTask);
}

export function updateTaskProgress(taskId: number, progressNote: string): void {
  const db = getDb();
  db.prepare(
    `UPDATE active_tasks SET progress_note = ?, updated_at = datetime('now') WHERE id = ? AND status = 'running'`,
  ).run(String(progressNote).slice(0, 240), taskId);
}

export function appendTaskInboxNote(taskId: number, noteText: string): ActiveTask | null {
  const db = getDb();
  const row = db
    .prepare('SELECT inbox_notes_json FROM active_tasks WHERE id = ?')
    .get(taskId) as { inbox_notes_json?: string } | undefined;
  if (!row) return null;
  let notes: ActiveTaskInboxNote[] = [];
  try {
    const parsed = JSON.parse(String(row.inbox_notes_json ?? '[]'));
    if (Array.isArray(parsed)) notes = parsed;
  } catch {
    notes = [];
  }
  notes.push({
    text: noteText.trim().slice(0, 2000),
    at: new Date().toISOString(),
  });
  db.prepare(`UPDATE active_tasks SET inbox_notes_json = ?, updated_at = datetime('now') WHERE id = ?`).run(
    JSON.stringify(notes),
    taskId,
  );
  return getActiveTask(taskId);
}

export function drainTaskInbox(taskId: number): { controlSignal: 'run' | 'stop'; notes: string[] } {
  const db = getDb();
  const row = db
    .prepare('SELECT control_signal, inbox_notes_json FROM active_tasks WHERE id = ?')
    .get(taskId) as { control_signal?: string; inbox_notes_json?: string } | undefined;
  if (!row) return { controlSignal: 'stop', notes: [] };
  const controlSignal: 'run' | 'stop' = row.control_signal === 'stop' ? 'stop' : 'run';
  let notes: string[] = [];
  try {
    const parsed = JSON.parse(String(row.inbox_notes_json ?? '[]'));
    if (Array.isArray(parsed)) {
      notes = parsed
        .map((n) => (n && typeof n === 'object' ? String((n as { text?: unknown }).text ?? '').trim() : String(n ?? '').trim()))
        .filter(Boolean);
    }
  } catch {
    notes = [];
  }
  if (notes.length > 0) {
    db.prepare(`UPDATE active_tasks SET inbox_notes_json = '[]', updated_at = datetime('now') WHERE id = ?`).run(taskId);
  }
  return { controlSignal, notes };
}

export function requestTaskStop(taskId: number): ActiveTask | null {
  const db = getDb();
  db.prepare(
    `UPDATE active_tasks
     SET control_signal = 'stop', progress_note = 'Stopping after current step...', updated_at = datetime('now')
     WHERE id = ? AND status = 'running'`,
  ).run(taskId);
  return getActiveTask(taskId);
}

export function finishActiveTask(
  taskId: number,
  status: 'done' | 'stopped' | 'error',
  resultText: string,
  modelTrace = '',
): ActiveTask | null {
  const db = getDb();
  const progressMap: Record<'done' | 'stopped' | 'error', string> = {
    done: 'Completed',
    stopped: 'Stopped by user',
    error: 'Failed',
  };
  db.prepare(
    `UPDATE active_tasks
     SET status = ?, result = ?, model_trace = ?, progress_note = ?, updated_at = datetime('now')
     WHERE id = ?`,
  ).run(status, String(resultText).slice(0, 12000), String(modelTrace).slice(0, 240), progressMap[status], taskId);
  return getActiveTask(taskId);
}

// --- App Launch Tracking, Saved Terminal History & Daily Previous-Launch Bullet Summaries ---
function ensureCurrentAppBoot(db: DatabaseSync): { id: number; bootUid: string; bootDate: string; startedAt: string } {
  if (currentBootState) return currentBootState;
  const startedAt = new Date().toISOString();
  const bootDate = startedAt.slice(0, 10);
  const bootUid = `launch_${Date.now()}_${crypto.randomBytes(3).toString('hex')}`;
  const info = db
    .prepare('INSERT INTO app_boots (boot_uid, boot_date, started_at) VALUES (?, ?, ?)')
    .run(bootUid, bootDate, startedAt);
  currentBootState = {
    id: Number(info.lastInsertRowid),
    bootUid,
    bootDate,
    startedAt,
  };
  return currentBootState;
}

export function getCurrentAppBoot(): { id: number; bootUid: string; bootDate: string; startedAt: string } {
  const db = getDb();
  return ensureCurrentAppBoot(db);
}

/**
 * Starts a fresh launch record (used on explicit fresh-launch transitions and automated tests).
 */
export function startFreshAppBoot(startedAtIso?: string): {
  id: number;
  bootUid: string;
  bootDate: string;
  startedAt: string;
} {
  const db = getDb();
  const startedAt = startedAtIso ? new Date(startedAtIso).toISOString() : new Date().toISOString();
  const bootDate = startedAt.slice(0, 10);
  const bootUid = `launch_${Date.now()}_${crypto.randomBytes(4).toString('hex')}`;
  const info = db
    .prepare('INSERT INTO app_boots (boot_uid, boot_date, started_at) VALUES (?, ?, ?)')
    .run(bootUid, bootDate, startedAt);
  currentBootState = {
    id: Number(info.lastInsertRowid),
    bootUid,
    bootDate,
    startedAt,
  };
  return currentBootState;
}

export function insertTerminalHistoryEntry(input: {
  id: string;
  projectId: number;
  terminalId: 1 | 2 | 3;
  botName: string;
  command: string;
  cwd: string;
  output: string;
  error: string | null;
  queuedMs: number;
  durationMs: number;
  finishedAt: string;
  bootId?: number;
}): void {
  const db = getDb();
  const boot = getCurrentAppBoot();
  const effectiveBootId = input.bootId ?? boot.id;
  const finishedAt = input.finishedAt || new Date().toISOString();
  const dayKey = finishedAt.slice(0, 10);
  const cleanOutput = String(input.output ?? '').replace(/\u0000/g, '').slice(0, 2000);
  const cleanError = input.error ? String(input.error).replace(/\u0000/g, '').slice(0, 600) : null;

  db.prepare(
    `INSERT OR REPLACE INTO terminal_history (
      id, project_id, boot_id, terminal_id, bot_name, command, cwd,
      output_excerpt, error, queued_ms, duration_ms, finished_at, day_key
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
  ).run(
    String(input.id).slice(0, 96),
    Number(input.projectId),
    Number(effectiveBootId),
    input.terminalId,
    String(input.botName || 'User').trim().slice(0, 64) || 'User',
    String(input.command || '').trim().slice(0, 600),
    String(input.cwd || '').slice(0, 260),
    cleanOutput,
    cleanError,
    Math.max(0, Math.floor(Number(input.queuedMs) || 0)),
    Math.max(0, Math.floor(Number(input.durationMs) || 0)),
    finishedAt,
    dayKey,
  );
}

export function listTerminalHistory(
  projectId: number,
  opts?: { limit?: number; currentBootOnly?: boolean; bootId?: number },
): TerminalHistoryEntry[] {
  const db = getDb();
  const boot = getCurrentAppBoot();
  const limit = Math.max(1, Math.min(200, Math.floor(Number(opts?.limit ?? 40))));
  let rows: Record<string, unknown>[];
  if (opts?.bootId !== undefined) {
    rows = db
      .prepare(
        `SELECT * FROM terminal_history
         WHERE project_id = ? AND boot_id = ?
         ORDER BY finished_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(Number(projectId), Number(opts.bootId), limit) as Record<string, unknown>[];
  } else if (opts?.currentBootOnly) {
    rows = db
      .prepare(
        `SELECT * FROM terminal_history
         WHERE project_id = ? AND boot_id = ?
         ORDER BY finished_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(Number(projectId), boot.id, limit) as Record<string, unknown>[];
  } else {
    rows = db
      .prepare(
        `SELECT * FROM terminal_history
         WHERE project_id = ?
         ORDER BY finished_at DESC, rowid DESC
         LIMIT ?`,
      )
      .all(Number(projectId), limit) as Record<string, unknown>[];
  }

  return rows.map((r) => {
    const rawTerm = Number(r.terminal_id ?? 1);
    const terminalId = (rawTerm === 2 ? 2 : rawTerm === 3 ? 3 : 1) as 1 | 2 | 3;
    const rowBootId = Number(r.boot_id ?? 0);
    return {
      id: String(r.id),
      terminalId,
      bootId: rowBootId,
      isCurrentBoot: rowBootId === boot.id,
      dayKey: String(r.day_key ?? ''),
      cwd: String(r.cwd ?? ''),
      botName: String(r.bot_name ?? 'User'),
      command: String(r.command ?? ''),
      output: String(r.output_excerpt ?? ''),
      error: r.error ? String(r.error) : null,
      queuedMs: Number(r.queued_ms ?? 0),
      durationMs: Number(r.duration_ms ?? 0),
      finishedAt: String(r.finished_at ?? ''),
    };
  });
}

export function countTerminalHistory(projectId: number, currentBootOnly = false): number {
  const db = getDb();
  if (currentBootOnly) {
    const boot = getCurrentAppBoot();
    const row = db
      .prepare('SELECT COUNT(*) AS c FROM terminal_history WHERE project_id = ? AND boot_id = ?')
      .get(Number(projectId), boot.id) as { c?: number } | undefined;
    return Number(row?.c ?? 0);
  }
  const row = db
    .prepare('SELECT COUNT(*) AS c FROM terminal_history WHERE project_id = ?')
    .get(Number(projectId)) as { c?: number } | undefined;
  return Number(row?.c ?? 0);
}

function mapTerminalBootSummary(r: Record<string, unknown>): TerminalBootSummary {
  let bullets: string[] = [];
  try {
    const parsed = JSON.parse(String(r.bullets_json ?? '[]'));
    if (Array.isArray(parsed)) {
      bullets = parsed.map((b) => String(b)).filter(Boolean);
    }
  } catch {
    bullets = [];
  }
  return {
    id: Number(r.id),
    projectId: Number(r.project_id),
    bootId: Number(r.boot_id),
    summaryDate: String(r.summary_date ?? ''),
    bootStartedAt: String(r.boot_started_at ?? ''),
    commandCount: Number(r.command_count ?? 0),
    errorCount: Number(r.error_count ?? 0),
    bullets,
    summaryMarkdown: String(r.summary_markdown ?? ''),
    createdAt: String(r.created_at ?? ''),
  };
}

export function listTerminalBootSummaries(projectId: number, limit = 14): TerminalBootSummary[] {
  const db = getDb();
  const safeLimit = Math.max(1, Math.min(60, Math.floor(Number(limit) || 14)));
  const rows = db
    .prepare(
      `SELECT * FROM terminal_boot_summaries
       WHERE project_id = ?
       ORDER BY summary_date DESC, boot_id DESC, id DESC
       LIMIT ?`,
    )
    .all(Number(projectId), safeLimit) as Record<string, unknown>[];
  return rows.map(mapTerminalBootSummary);
}

function buildBootSummaryBullets(
  bootId: number,
  bootStartedAt: string,
  entries: Array<{
    terminal_id: number;
    bot_name: string;
    command: string;
    cwd: string;
    output_excerpt: string;
    error: string | null;
  }>,
): { bullets: string[]; summaryMarkdown: string; errorCount: number } {
  const total = entries.length;
  const errors = entries.filter((e) => Boolean(e.error));
  const okCount = total - errors.length;

  const terminalsUsed = Array.from(new Set(entries.map((e) => `T${e.terminal_id}`))).sort();
  const botsUsed = Array.from(new Set(entries.map((e) => (e.bot_name || 'User').trim()).filter(Boolean))).slice(0, 6);
  const stamp = bootStartedAt.slice(0, 16).replace('T', ' ');

  const bullets: string[] = [
    `Launch #${bootId} (${stamp} UTC): ${total} command${total === 1 ? '' : 's'} across ${terminalsUsed.join(', ')} (${okCount} ok${errors.length > 0 ? `, ${errors.length} failed` : ''}) by ${botsUsed.join(', ')}.`,
  ];

  // Grouped command frequency
  const cmdCounts = new Map<string, number>();
  const touchedPaths = new Set<string>();
  const highlights: string[] = [];

  for (const e of entries) {
    const cleanCmd = String(e.command || '').replace(/\s+/g, ' ').trim();
    if (cleanCmd) {
      cmdCounts.set(cleanCmd, (cmdCounts.get(cleanCmd) ?? 0) + 1);
      const parts = cleanCmd.split(' ');
      const verb = (parts[0] || '').toLowerCase();
      if (['cd', 'mkdir', 'cat', 'head', 'tail', 'wc', 'ls'].includes(verb) && parts[1]) {
        touchedPaths.add(parts[1].slice(0, 64));
      }
      if (verb === 'grep' && parts[2]) {
        touchedPaths.add(parts[2].slice(0, 64));
      }
    }
    if (e.cwd) {
      touchedPaths.add(`/${e.cwd.replace(/^\/+/, '')}`);
    }
    if (!e.error && e.output_excerpt && highlights.length < 3) {
      const firstLine = e.output_excerpt
        .split(/\r?\n/)
        .map((l) => l.trim())
        .find((l) => l.length > 0 && !l.startsWith('Slept '));
      if (firstLine) {
        const snippet = firstLine.length > 105 ? `${firstLine.slice(0, 102)}...` : firstLine;
        const entryLine = `\`${cleanCmd.slice(0, 40)}\` -> ${snippet}`;
        if (!highlights.includes(entryLine)) {
          highlights.push(entryLine);
        }
      }
    }
  }

  const topCommands = Array.from(cmdCounts.entries())
    .sort((a, b) => b[1] - a[1])
    .slice(0, 5)
    .map(([cmd, count]) => (count > 1 ? `${cmd} (${count}x)` : cmd));
  if (topCommands.length > 0) {
    bullets.push(`Commands executed: ${topCommands.join('; ')}.`);
  }

  const pathList = Array.from(touchedPaths).slice(0, 6);
  if (pathList.length > 0) {
    bullets.push(`Workspace paths touched: ${pathList.join(', ')}.`);
  }

  if (highlights.length > 0) {
    bullets.push(`Key outputs: ${highlights.slice(0, 2).join(' | ')}.`);
  }

  if (errors.length > 0) {
    const uniqueErrs = Array.from(
      new Set(
        errors.map((e) => {
          const msg = String(e.error || '').replace(/\s+/g, ' ').trim();
          return `${e.command.slice(0, 36)} (${msg.slice(0, 90)})`;
        }),
      ),
    ).slice(0, 2);
    bullets.push(`Errors encountered: ${uniqueErrs.join('; ')}.`);
  }

  const summaryMarkdown = [
    `Previous Launch #${bootId} Terminal Summary (${stamp} UTC):`,
    ...bullets.map((b) => `- ${b}`),
  ].join('\n');

  return { bullets, summaryMarkdown, errorCount: errors.length };
}

/**
 * Summarizes unsummarized previous app launch(es) into concise bullet points and stores them
 * in terminal_boot_summaries + FTS5 memories so APIs never confuse prior launch logs with live state.
 */
export function summarizePreviousBootHistory(opts?: {
  projectId?: number;
  summaryDate?: string;
}): { created: TerminalBootSummary[]; skipped: number } {
  const db = getDb();
  const currentBoot = getCurrentAppBoot();
  const summaryDate = (opts?.summaryDate || todayUtc()).slice(0, 10);

  const projectIds: number[] =
    opts?.projectId !== undefined
      ? [Number(opts.projectId)]
      : (db.prepare('SELECT id FROM projects ORDER BY id ASC').all() as { id: number }[]).map((r) => Number(r.id));

  const created: TerminalBootSummary[] = [];
  let skipped = 0;

  for (const pid of projectIds) {
    // Find distinct previous launches (boot_id < currentBoot.id) that have terminal history for this project
    const prevBoots = db
      .prepare(
        `SELECT DISTINCT h.boot_id, COALESCE(b.started_at, MIN(h.finished_at)) AS boot_started_at
         FROM terminal_history h
         LEFT JOIN app_boots b ON b.id = h.boot_id
         WHERE h.project_id = ? AND h.boot_id < ?
         GROUP BY h.boot_id
         ORDER BY h.boot_id DESC
         LIMIT 7`,
      )
      .all(pid, currentBoot.id) as Array<{ boot_id: number; boot_started_at: string }>;

    for (const pb of prevBoots) {
      const prevBootId = Number(pb.boot_id);
      const alreadyExists = db
        .prepare('SELECT id FROM terminal_boot_summaries WHERE project_id = ? AND boot_id = ? LIMIT 1')
        .get(pid, prevBootId) as { id?: number } | undefined;
      if (alreadyExists) {
        skipped += 1;
        continue;
      }

      const entries = db
        .prepare(
          `SELECT terminal_id, bot_name, command, cwd, output_excerpt, error
           FROM terminal_history
           WHERE project_id = ? AND boot_id = ?
           ORDER BY finished_at ASC, rowid ASC`,
        )
        .all(pid, prevBootId) as Array<{
          terminal_id: number;
          bot_name: string;
          command: string;
          cwd: string;
          output_excerpt: string;
          error: string | null;
        }>;
      if (entries.length === 0) continue;

      const bootStartedAt = String(pb.boot_started_at || new Date().toISOString());
      const built = buildBootSummaryBullets(prevBootId, bootStartedAt, entries);

      const info = db
        .prepare(
          `INSERT OR IGNORE INTO terminal_boot_summaries (
            project_id, boot_id, summary_date, boot_started_at,
            command_count, error_count, bullets_json, summary_markdown
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
        )
        .run(
          pid,
          prevBootId,
          summaryDate,
          bootStartedAt,
          entries.length,
          built.errorCount,
          JSON.stringify(built.bullets),
          built.summaryMarkdown,
        );

      if (Number(info.changes ?? 0) > 0) {
        const row = db
          .prepare('SELECT * FROM terminal_boot_summaries WHERE id = ?')
          .get(Number(info.lastInsertRowid)) as Record<string, unknown> | undefined;
        if (row) {
          created.push(mapTerminalBootSummary(row));
        }
        // Mirror once into FTS5 semantic memory so bots searching memory also get crisp bullet points
        const memPrefix = `[Previous Launch #${prevBootId} Terminal Summary · ${summaryDate}]`;
        const memExists = db
          .prepare("SELECT id FROM memories WHERE project_id = ? AND category = 'terminal_launch_summary' AND fact LIKE ? LIMIT 1")
          .get(pid, `${memPrefix}%`) as { id?: number } | undefined;
        if (!memExists) {
          const memFact = `${memPrefix}\n${built.bullets.map((b) => `- ${b}`).join('\n')}`.slice(0, 1180);
          db.prepare('INSERT INTO memories (project_id, bot_id, fact, category) VALUES (?, NULL, ?, ?)').run(
            pid,
            memFact,
            'terminal_launch_summary',
          );
        }
      }
    }
  }

  return { created, skipped };
}

/**
 * Runs once on every fresh app launch and automatically once per UTC calendar day
 * to summarize previous app launch terminal history into bullet points.
 */
export function runDailyTerminalSummarySweep(summaryDate?: string): {
  ran: boolean;
  summaryDate: string;
  createdCount: number;
} {
  const db = getDb();
  const targetDate = (summaryDate || todayUtc()).slice(0, 10);
  const res = summarizePreviousBootHistory({ summaryDate: targetDate });
  db.prepare(
    `INSERT INTO settings (key, value) VALUES ('last_terminal_summary_date', ?)
     ON CONFLICT(key) DO UPDATE SET value = excluded.value`,
  ).run(targetDate);
  return {
    ran: true,
    summaryDate: targetDate,
    createdCount: res.created.length,
  };
}

export function pruneOldTerminalHistory(
  projectId: number,
  options: {
    olderThanDays?: number | null;
    previousBootsOnly?: boolean;
    includeSummaries?: boolean;
    clearAll?: boolean;
  } = {},
): { deletedHistory: number; deletedSummaries: number } {
  const db = getDb();
  const currentBoot = ensureCurrentAppBoot(db);
  let deletedHistory = 0;
  let deletedSummaries = 0;

  if (options.clearAll) {
    const res = db.prepare('DELETE FROM terminal_history WHERE project_id = ?').run(projectId);
    deletedHistory = Number(res.changes ?? 0);
    if (options.includeSummaries) {
      const sRes = db.prepare('DELETE FROM terminal_boot_summaries WHERE project_id = ?').run(projectId);
      deletedSummaries = Number(sRes.changes ?? 0);
      db.prepare("DELETE FROM memories WHERE project_id = ? AND category = 'terminal_launch_summary'").run(projectId);
    }
    return { deletedHistory, deletedSummaries };
  }

  if (options.previousBootsOnly) {
    const res = db
      .prepare('DELETE FROM terminal_history WHERE project_id = ? AND boot_id < ?')
      .run(projectId, currentBoot.id);
    deletedHistory = Number(res.changes ?? 0);
    if (options.includeSummaries) {
      const sRes = db
        .prepare('DELETE FROM terminal_boot_summaries WHERE project_id = ? AND boot_id < ?')
        .run(projectId, currentBoot.id);
      deletedSummaries = Number(sRes.changes ?? 0);
    }
    return { deletedHistory, deletedSummaries };
  }

  const days = Math.max(0, Number(options.olderThanDays ?? 7));
  const cutoffIso = new Date(Date.now() - days * 86_400_000).toISOString();
  const res = db
    .prepare('DELETE FROM terminal_history WHERE project_id = ? AND finished_at < ?')
    .run(projectId, cutoffIso);
  deletedHistory = Number(res.changes ?? 0);
  if (options.includeSummaries) {
    const cutoffDay = cutoffIso.slice(0, 10);
    const sRes = db
      .prepare('DELETE FROM terminal_boot_summaries WHERE project_id = ? AND summary_date < ?')
      .run(projectId, cutoffDay);
    deletedSummaries = Number(sRes.changes ?? 0);
  }
  return { deletedHistory, deletedSummaries };
}

// --- Search History (Record, List, Delete Old) ---
function mapSearchHistoryRow(row: Record<string, unknown>): SearchHistoryEntry {
  return {
    id: Number(row.id),
    project_id: row.project_id === null || row.project_id === undefined ? null : Number(row.project_id),
    scope: String(row.scope || 'memory'),
    query: String(row.query || ''),
    result_count: Number(row.result_count ?? 0),
    created_at: String(row.created_at || ''),
  };
}

export function recordSearchHistory(
  scope: string,
  query: string,
  options: { projectId?: number | null; resultCount?: number; createdAt?: string } = {},
): SearchHistoryEntry | null {
  const cleanQuery = String(query || '').trim().slice(0, 240);
  if (!cleanQuery) return null;
  const cleanScope = String(scope || 'memory').trim().toLowerCase().slice(0, 32) || 'memory';
  const db = getDb();
  const pid =
    options.projectId !== undefined && options.projectId !== null && Number.isFinite(Number(options.projectId)) && Number(options.projectId) > 0
      ? Number(options.projectId)
      : null;
  const createdAt = options.createdAt ? String(options.createdAt) : new Date().toISOString();

  // Deduplicate immediate consecutive identical search within same scope/project
  const latest = db
    .prepare(
      `SELECT id, query, scope, project_id FROM search_history
       WHERE scope = ? AND COALESCE(project_id, 0) = COALESCE(?, 0)
       ORDER BY id DESC LIMIT 1`,
    )
    .get(cleanScope, pid) as { id: number; query: string } | undefined;

  if (latest && latest.query.toLowerCase() === cleanQuery.toLowerCase() && !options.createdAt) {
    db.prepare('UPDATE search_history SET result_count = ?, created_at = ? WHERE id = ?').run(
      Math.max(0, Math.floor(Number(options.resultCount ?? 0))),
      createdAt,
      latest.id,
    );
    const updated = db.prepare('SELECT * FROM search_history WHERE id = ?').get(latest.id) as Record<string, unknown>;
    return mapSearchHistoryRow(updated);
  }

  const info = db
    .prepare('INSERT INTO search_history (project_id, scope, query, result_count, created_at) VALUES (?, ?, ?, ?, ?)')
    .run(pid, cleanScope, cleanQuery, Math.max(0, Math.floor(Number(options.resultCount ?? 0))), createdAt);
  const row = db
    .prepare('SELECT * FROM search_history WHERE id = ?')
    .get(Number(info.lastInsertRowid)) as Record<string, unknown>;
  return mapSearchHistoryRow(row);
}

export function listSearchHistory(options: {
  scope?: string | null;
  projectId?: number | null;
  limit?: number;
} = {}): SearchHistoryEntry[] {
  const db = getDb();
  const limit = Math.max(1, Math.min(200, Math.floor(Number(options.limit ?? 60))));
  const clauses: string[] = [];
  const params: (string | number)[] = [];
  if (options.scope && options.scope !== 'all') {
    clauses.push('scope = ?');
    params.push(String(options.scope).trim().toLowerCase());
  }
  if (options.projectId !== undefined && options.projectId !== null && Number(options.projectId) > 0) {
    clauses.push('project_id = ?');
    params.push(Number(options.projectId));
  }
  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const rows = db
    .prepare(`SELECT * FROM search_history ${where} ORDER BY created_at DESC, id DESC LIMIT ?`)
    .all(...params, limit) as Record<string, unknown>[];
  return rows.map(mapSearchHistoryRow);
}

export function deleteSearchHistoryEntry(id: number): boolean {
  const db = getDb();
  const res = db.prepare('DELETE FROM search_history WHERE id = ?').run(id);
  return Number(res.changes ?? 0) > 0;
}

export function pruneOldSearchHistory(options: {
  olderThanDays?: number | null;
  scope?: string | null;
  projectId?: number | null;
  clearAll?: boolean;
} = {}): { deletedCount: number; remainingCount: number } {
  const db = getDb();
  const clauses: string[] = [];
  const params: (string | number)[] = [];

  if (options.scope && options.scope !== 'all') {
    clauses.push('scope = ?');
    params.push(String(options.scope).trim().toLowerCase());
  }
  if (options.projectId !== undefined && options.projectId !== null && Number(options.projectId) > 0) {
    clauses.push('project_id = ?');
    params.push(Number(options.projectId));
  }
  if (!options.clearAll) {
    const days = Math.max(0, Number(options.olderThanDays ?? 7));
    const cutoffIso = new Date(Date.now() - days * 86_400_000).toISOString();
    clauses.push('created_at < ?');
    params.push(cutoffIso);
  }

  const where = clauses.length > 0 ? `WHERE ${clauses.join(' AND ')}` : '';
  const res = db.prepare(`DELETE FROM search_history ${where}`).run(...params);
  const remaining = Number((db.prepare('SELECT COUNT(*) as c FROM search_history').get() as { c: number }).c);
  return {
    deletedCount: Number(res.changes ?? 0),
    remainingCount: remaining,
  };
}

// --- Agent Telemetry & Efficiency Metrics ---
export function recordAgentMetric(input: {
  projectId: number;
  botId?: number | null;
  botName: string;
  providerId?: number | null;
  providerLabel?: string;
  modelId?: string;
  source?: 'chat' | 'bulk' | 'routine' | 'delegate';
  latencyMs: number;
  promptTokens?: number;
  completionTokens?: number;
  totalTokens?: number;
  tokensEstimated?: boolean;
  toolsCount?: number;
  status?: 'ok' | 'error';
  createdAt?: string;
}): AgentMetricRecord {
  const db = getDb();
  const promptTokens = Math.max(0, Math.floor(Number(input.promptTokens ?? 0)));
  const completionTokens = Math.max(0, Math.floor(Number(input.completionTokens ?? 0)));
  const computedTotal = Math.max(
    promptTokens + completionTokens,
    Math.floor(Number(input.totalTokens ?? promptTokens + completionTokens)),
  );
  const latencyMs = Math.max(0, Math.floor(Number(input.latencyMs ?? 0)));
  const toolsCount = Math.max(0, Math.floor(Number(input.toolsCount ?? 0)));
  const status: 'ok' | 'error' = input.status === 'error' ? 'error' : 'ok';
  const source: 'chat' | 'bulk' | 'routine' | 'delegate' =
    input.source === 'bulk' || input.source === 'routine' || input.source === 'delegate' ? input.source : 'chat';
  const createdAt = input.createdAt && input.createdAt.trim() ? input.createdAt.trim() : new Date().toISOString();

  const info = db
    .prepare(
      `INSERT INTO agent_metrics (
        project_id, bot_id, bot_name, provider_id, provider_label, model_id,
        source, latency_ms, prompt_tokens, completion_tokens, total_tokens,
        tokens_estimated, tools_count, status, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      Number(input.projectId),
      input.botId ?? null,
      String(input.botName || 'Agent').trim().slice(0, 80),
      input.providerId ?? null,
      String(input.providerLabel || '').trim().slice(0, 120),
      String(input.modelId || '').trim().slice(0, 120),
      source,
      latencyMs,
      promptTokens,
      completionTokens,
      computedTotal,
      input.tokensEstimated ? 1 : 0,
      toolsCount,
      status,
      createdAt,
    );

  const row = db
    .prepare('SELECT * FROM agent_metrics WHERE id = ?')
    .get(Number(info.lastInsertRowid)) as Record<string, unknown>;
  return {
    id: Number(row.id),
    project_id: Number(row.project_id),
    bot_id: row.bot_id !== null && row.bot_id !== undefined ? Number(row.bot_id) : null,
    bot_name: String(row.bot_name),
    provider_id: row.provider_id !== null && row.provider_id !== undefined ? Number(row.provider_id) : null,
    provider_label: String(row.provider_label ?? ''),
    model_id: String(row.model_id ?? ''),
    source: (String(row.source) as 'chat' | 'bulk' | 'routine' | 'delegate') || 'chat',
    latency_ms: Number(row.latency_ms ?? 0),
    prompt_tokens: Number(row.prompt_tokens ?? 0),
    completion_tokens: Number(row.completion_tokens ?? 0),
    total_tokens: Number(row.total_tokens ?? 0),
    tokens_estimated: Boolean(row.tokens_estimated),
    tools_count: Number(row.tools_count ?? 0),
    status: row.status === 'error' ? 'error' : 'ok',
    created_at: String(row.created_at),
  };
}

export function getProjectAgentMetrics(
  projectId: number,
  options: { days?: number | null; botId?: number | null } = {},
): ProjectAgentMetricsSummary {
  const db = getDb();
  const project = getProjectById(projectId);
  const projectName = project ? project.name : `Project #${projectId}`;
  const days =
    options.days !== undefined && options.days !== null && Number.isFinite(Number(options.days)) && Number(options.days) > 0
      ? Math.max(1, Math.min(365, Math.floor(Number(options.days))))
      : null;

  const clauses = ['project_id = ?'];
  const params: (string | number)[] = [Number(projectId)];
  if (days !== null) {
    const cutoffIso = new Date(Date.now() - days * 86_400_000).toISOString();
    clauses.push('created_at >= ?');
    params.push(cutoffIso);
  }
  if (options.botId !== undefined && options.botId !== null && Number.isFinite(Number(options.botId)) && Number(options.botId) > 0) {
    clauses.push('bot_id = ?');
    params.push(Number(options.botId));
  }

  const rows = db
    .prepare(`SELECT * FROM agent_metrics WHERE ${clauses.join(' AND ')} ORDER BY created_at ASC, id ASC LIMIT 500`)
    .all(...params) as Record<string, unknown>[];

  const trends: AgentMetricsTrendPoint[] = rows.map((r, idx) => {
    const createdAt = String(r.created_at ?? '');
    const hhmm = createdAt.length >= 16 ? createdAt.slice(5, 16).replace('T', ' ') : `#${idx + 1}`;
    return {
      id: Number(r.id),
      createdAt,
      label: hhmm,
      botId: r.bot_id !== null && r.bot_id !== undefined ? Number(r.bot_id) : null,
      botName: String(r.bot_name ?? 'Agent'),
      providerLabel: String(r.provider_label ?? ''),
      modelId: String(r.model_id ?? ''),
      source: (String(r.source) as 'chat' | 'bulk' | 'routine' | 'delegate') || 'chat',
      latencyMs: Number(r.latency_ms ?? 0),
      promptTokens: Number(r.prompt_tokens ?? 0),
      completionTokens: Number(r.completion_tokens ?? 0),
      totalTokens: Number(r.total_tokens ?? 0),
      tokensEstimated: Boolean(r.tokens_estimated),
      toolsCount: Number(r.tools_count ?? 0),
      status: r.status === 'error' ? 'error' : 'ok',
    };
  });

  const totalRuns = trends.length;
  const okItems = trends.filter((t) => t.status === 'ok');
  const errorCount = totalRuns - okItems.length;
  const sortedLatencies = trends.map((t) => t.latencyMs).sort((a, b) => a - b);
  const totalLatencyAll = trends.reduce((acc, t) => acc + t.latencyMs, 0);
  const totalPromptTokens = trends.reduce((acc, t) => acc + t.promptTokens, 0);
  const totalCompletionTokens = trends.reduce((acc, t) => acc + t.completionTokens, 0);
  const totalTokens = trends.reduce((acc, t) => acc + t.totalTokens, 0);
  const avgLatencyMs = totalRuns > 0 ? Math.round(totalLatencyAll / totalRuns) : 0;
  const p95Idx = totalRuns > 0 ? Math.min(totalRuns - 1, Math.floor(totalRuns * 0.95)) : 0;
  const p95LatencyMs = totalRuns > 0 ? sortedLatencies[p95Idx] : 0;
  const okLatencySec = okItems.reduce((acc, t) => acc + Math.max(1, t.latencyMs), 0) / 1000;
  const okCompletionTokens = okItems.reduce((acc, t) => acc + t.completionTokens, 0);
  const tokensPerSec =
    okItems.length > 0 && okLatencySec > 0 ? Math.round(((okCompletionTokens || totalTokens) / okLatencySec) * 10) / 10 : 0;

  // Group by agent configuration (bot + model)
  const grouped = new Map<string, AgentMetricsTrendPoint[]>();
  for (const pt of trends) {
    const key = `${pt.botId ?? 'unlinked'}::${pt.botName}::${pt.modelId || pt.providerLabel || 'default'}`;
    const arr = grouped.get(key) ?? [];
    arr.push(pt);
    grouped.set(key, arr);
  }

  const byBotRaw: AgentConfigEfficiencyItem[] = [];
  for (const [configKey, items] of grouped.entries()) {
    const runs = items.length;
    const okList = items.filter((i) => i.status === 'ok');
    const errs = runs - okList.length;
    const sumLat = items.reduce((a, b) => a + b.latencyMs, 0);
    const minLat = items.reduce((a, b) => Math.min(a, b.latencyMs), items[0].latencyMs);
    const maxLat = items.reduce((a, b) => Math.max(a, b.latencyMs), 0);
    const sumPrompt = items.reduce((a, b) => a + b.promptTokens, 0);
    const sumComp = items.reduce((a, b) => a + b.completionTokens, 0);
    const sumTot = items.reduce((a, b) => a + b.totalTokens, 0);
    const sumTools = items.reduce((a, b) => a + b.toolsCount, 0);
    const avgLat = Math.round(sumLat / runs);
    const avgPrompt = Math.round(sumPrompt / runs);
    const avgComp = Math.round(sumComp / runs);
    const avgTot = Math.round(sumTot / runs);
    const okSec = okList.reduce((a, b) => a + Math.max(1, b.latencyMs), 0) / 1000;
    const okOutTok = okList.reduce((a, b) => a + b.completionTokens, 0);
    const tps = okList.length > 0 && okSec > 0 ? Math.round(((okOutTok || sumTot) / okSec) * 10) / 10 : 0;
    const msPer100 = sumTot > 0 ? Math.round((sumLat / (sumTot / 100)) * 10) / 10 : avgLat;
    // Lower composite cost = higher efficiencyScore (rewards reliability, low latency, and lean tokens/sec)
    const errRate = errs / runs;
    const efficiencyScore =
      okList.length === 0
        ? 0
        : Math.round((1000 / Math.max(1, avgLat * 0.45 + avgTot * 0.55)) * (1 - errRate * 0.65) * 1000) / 10;

    byBotRaw.push({
      configKey,
      botId: items[0].botId,
      botName: items[0].botName,
      providerLabel: items[0].providerLabel,
      modelId: items[0].modelId,
      runs,
      okRuns: okList.length,
      errorCount: errs,
      avgLatencyMs: avgLat,
      minLatencyMs: minLat,
      maxLatencyMs: maxLat,
      avgPromptTokens: avgPrompt,
      avgCompletionTokens: avgComp,
      avgTotalTokens: avgTot,
      totalTokens: sumTot,
      tokensPerSec: tps,
      msPer100Tokens: msPer100,
      toolsCount: sumTools,
      efficiencyScore,
      isMostEfficient: false,
    });
  }

  byBotRaw.sort((a, b) => {
    if (b.efficiencyScore !== a.efficiencyScore) return b.efficiencyScore - a.efficiencyScore;
    if (a.avgLatencyMs !== b.avgLatencyMs) return a.avgLatencyMs - b.avgLatencyMs;
    return a.avgTotalTokens - b.avgTotalTokens;
  });

  if (byBotRaw.length > 0 && byBotRaw[0].okRuns > 0) {
    byBotRaw[0].isMostEfficient = true;
  }

  const top = byBotRaw.find((b) => b.isMostEfficient) ?? null;

  return {
    projectId: Number(projectId),
    projectName,
    days,
    summary: {
      totalRuns,
      okRuns: okItems.length,
      errorCount,
      errorRatePct: totalRuns > 0 ? Math.round((errorCount / totalRuns) * 1000) / 10 : 0,
      avgLatencyMs,
      p95LatencyMs,
      totalPromptTokens,
      totalCompletionTokens,
      totalTokens,
      avgTokensPerRun: totalRuns > 0 ? Math.round(totalTokens / totalRuns) : 0,
      tokensPerSec,
      mostEfficientBot: top
        ? {
            botName: top.botName,
            modelId: top.modelId,
            providerLabel: top.providerLabel,
            avgLatencyMs: top.avgLatencyMs,
            avgTotalTokens: top.avgTotalTokens,
            tokensPerSec: top.tokensPerSec,
          }
        : null,
    },
    byBot: byBotRaw,
    trends,
  };
}

// --- Native SQLite Backup ---
export async function createDatabaseBackup(): Promise<{ filename: string; bytes: number; createdAt: string }> {
  const db = getDb();
  ensureDataDirectories();
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const filename = `botverse-backup-${stamp}.db`;
  const destPath = path.join(BACKUPS_ROOT, filename);
  await backup(db, destPath);
  const stat = fs.statSync(destPath);
  return {
    filename,
    bytes: stat.size,
    createdAt: new Date().toISOString(),
  };
}

// --- Phase 2: Project Leader Governance, Scoped Helper Bot & Team Work Runs ---
export interface ProjectGovernanceState {
  project_id: number;
  leader_bot_id: number | null;
  governance_mode: 'leader_controlled' | 'designated_bot' | 'collaborative';
  designated_bot_id: number | null;
  leader_rules: string;
  strict_leader_gate: boolean;
  helper_bot_id: number | null;
  helper_scope_mode: 'entire_project' | 'specific_range';
  helper_range_bot_ids: number[];
  updated_at: string;
}

export function getProjectGovernance(projectId: number): ProjectGovernanceState {
  const db = getDb();
  const pid = Number(projectId);
  const wsBots = listBots(pid);
  const botIds = new Set(wsBots.map((b) => b.id));
  const defaultLeader =
    wsBots.find((b) => String(b.role_tier || '').toLowerCase() === 'leader') ??
    wsBots.find((b) => String(b.role_tier || '').toLowerCase() === 'subleader') ??
    wsBots[0] ??
    null;

  const row = db
    .prepare('SELECT * FROM project_governance WHERE project_id = ?')
    .get(pid) as Record<string, unknown> | undefined;

  if (!row) {
    return {
      project_id: pid,
      leader_bot_id: defaultLeader ? defaultLeader.id : null,
      governance_mode: 'leader_controlled',
      designated_bot_id: null,
      leader_rules:
        '1. Follow the Project Leader plan before taking action.\n2. Keep responses technical, concise, and verified.\n3. Report findings clearly to the team.',
      strict_leader_gate: true,
      helper_bot_id: null,
      helper_scope_mode: 'entire_project',
      helper_range_bot_ids: [],
      updated_at: new Date().toISOString(),
    };
  }

  const rawLeader = row.leader_bot_id != null ? Number(row.leader_bot_id) : null;
  const leaderBotId = rawLeader && botIds.has(rawLeader) ? rawLeader : defaultLeader ? defaultLeader.id : null;
  const rawDesig = row.designated_bot_id != null ? Number(row.designated_bot_id) : null;
  const designatedBotId = rawDesig && botIds.has(rawDesig) ? rawDesig : null;
  const rawHelper = row.helper_bot_id != null ? Number(row.helper_bot_id) : null;
  const helperBotId = rawHelper && botIds.has(rawHelper) ? rawHelper : null;

  let rangeIds: number[] = [];
  try {
    const parsed = JSON.parse(String(row.helper_range_bot_ids_json || '[]'));
    if (Array.isArray(parsed)) {
      rangeIds = parsed
        .map((x) => Number(x))
        .filter((id) => Number.isFinite(id) && botIds.has(id) && id !== helperBotId);
    }
  } catch {
    rangeIds = [];
  }

  const rawMode = String(row.governance_mode || 'leader_controlled');
  const governanceMode: 'leader_controlled' | 'designated_bot' | 'collaborative' =
    rawMode === 'designated_bot' || rawMode === 'collaborative' ? rawMode : 'leader_controlled';
  const rawScope = String(row.helper_scope_mode || 'entire_project');
  const helperScopeMode: 'entire_project' | 'specific_range' =
    rawScope === 'specific_range' ? 'specific_range' : 'entire_project';

  return {
    project_id: pid,
    leader_bot_id: leaderBotId,
    governance_mode: governanceMode,
    designated_bot_id: designatedBotId,
    leader_rules: String(
      row.leader_rules ??
        '1. Follow the Project Leader plan before taking action.\n2. Keep responses technical, concise, and verified.',
    ),
    strict_leader_gate: Boolean(row.strict_leader_gate ?? 1),
    helper_bot_id: helperBotId,
    helper_scope_mode: helperScopeMode,
    helper_range_bot_ids: rangeIds,
    updated_at: String(row.updated_at || new Date().toISOString()),
  };
}

export function updateProjectGovernance(
  projectId: number,
  partial: Partial<{
    leader_bot_id: number | null;
    governance_mode: 'leader_controlled' | 'designated_bot' | 'collaborative';
    designated_bot_id: number | null;
    leader_rules: string;
    strict_leader_gate: boolean;
    helper_bot_id: number | null;
    helper_scope_mode: 'entire_project' | 'specific_range';
    helper_range_bot_ids: number[];
  }>,
): ProjectGovernanceState {
  const db = getDb();
  const pid = Number(projectId);
  const current = getProjectGovernance(pid);
  const wsBots = listBots(pid);
  const botIds = new Set(wsBots.map((b) => b.id));

  const nextLeader =
    partial.leader_bot_id !== undefined
      ? partial.leader_bot_id && botIds.has(Number(partial.leader_bot_id))
        ? Number(partial.leader_bot_id)
        : null
      : current.leader_bot_id;

  const nextMode: 'leader_controlled' | 'designated_bot' | 'collaborative' =
    partial.governance_mode === 'designated_bot' ||
    partial.governance_mode === 'collaborative' ||
    partial.governance_mode === 'leader_controlled'
      ? partial.governance_mode
      : current.governance_mode;

  const nextDesignated =
    partial.designated_bot_id !== undefined
      ? partial.designated_bot_id && botIds.has(Number(partial.designated_bot_id))
        ? Number(partial.designated_bot_id)
        : null
      : current.designated_bot_id;

  const nextRules =
    partial.leader_rules !== undefined ? String(partial.leader_rules || '').trim().slice(0, 2000) : current.leader_rules;

  const nextStrict =
    partial.strict_leader_gate !== undefined ? Boolean(partial.strict_leader_gate) : current.strict_leader_gate;

  const nextHelper =
    partial.helper_bot_id !== undefined
      ? partial.helper_bot_id && botIds.has(Number(partial.helper_bot_id))
        ? Number(partial.helper_bot_id)
        : null
      : current.helper_bot_id;

  const nextScope: 'entire_project' | 'specific_range' =
    partial.helper_scope_mode === 'specific_range' || partial.helper_scope_mode === 'entire_project'
      ? partial.helper_scope_mode
      : current.helper_scope_mode;

  // Hard rule: Helper Bot cannot assist itself; always strip nextHelper from range list
  const rawRange =
    partial.helper_range_bot_ids !== undefined ? partial.helper_range_bot_ids : current.helper_range_bot_ids;
  const nextRange = Array.from(
    new Set(
      (Array.isArray(rawRange) ? rawRange : [])
        .map((id) => Number(id))
        .filter((id) => Number.isFinite(id) && botIds.has(id) && id !== nextHelper),
    ),
  );

  db.prepare(
    `INSERT INTO project_governance (
       project_id, leader_bot_id, governance_mode, designated_bot_id,
       leader_rules, strict_leader_gate, helper_bot_id, helper_scope_mode,
       helper_range_bot_ids_json, updated_at
     ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, datetime('now'))
     ON CONFLICT(project_id) DO UPDATE SET
       leader_bot_id = excluded.leader_bot_id,
       governance_mode = excluded.governance_mode,
       designated_bot_id = excluded.designated_bot_id,
       leader_rules = excluded.leader_rules,
       strict_leader_gate = excluded.strict_leader_gate,
       helper_bot_id = excluded.helper_bot_id,
       helper_scope_mode = excluded.helper_scope_mode,
       helper_range_bot_ids_json = excluded.helper_range_bot_ids_json,
       updated_at = datetime('now')`,
  ).run(
    pid,
    nextLeader,
    nextMode,
    nextDesignated,
    nextRules,
    nextStrict ? 1 : 0,
    nextHelper,
    nextScope,
    JSON.stringify(nextRange),
  );

  return getProjectGovernance(pid);
}

export function isBotEligibleForHelper(projectId: number, targetBotId: number): {
  eligible: boolean;
  helperBot: Bot | null;
  reason: string;
} {
  const gov = getProjectGovernance(projectId);
  if (!gov.helper_bot_id) {
    return { eligible: false, helperBot: null, reason: 'No Helper Bot assigned.' };
  }
  // Hard constraint: Helper Bot can never assist itself
  if (Number(gov.helper_bot_id) === Number(targetBotId)) {
    return { eligible: false, helperBot: null, reason: 'Helper Bot cannot assist itself.' };
  }
  const wsBots = listBots(projectId);
  const helperBot = wsBots.find((b) => b.id === Number(gov.helper_bot_id)) ?? null;
  if (!helperBot) {
    return { eligible: false, helperBot: null, reason: 'Assigned Helper Bot not found.' };
  }
  if (gov.helper_scope_mode === 'entire_project') {
    return { eligible: true, helperBot, reason: 'Helper Bot covers the entire project.' };
  }
  if (gov.helper_range_bot_ids.includes(Number(targetBotId))) {
    return { eligible: true, helperBot, reason: 'Target bot is within the Helper Bot assigned range.' };
  }
  return { eligible: false, helperBot, reason: 'Target bot is outside the Helper Bot specific range.' };
}

export interface StoredTeamWorkRun {
  id: number;
  project_id: number;
  chat_id: number;
  goal: string;
  status: 'running' | 'paused' | 'done' | 'stopped' | 'error';
  control_signal: 'run' | 'pause' | 'stop';
  current_turn: number;
  max_turns: number;
  active_speaker_bot_id: number | null;
  turns: Record<string, unknown>[];
  created_at: string;
  updated_at: string;
}

function mapTeamWorkRunRow(row: Record<string, unknown>): StoredTeamWorkRun {
  let turns: Record<string, unknown>[] = [];
  try {
    const parsed = JSON.parse(String(row.turns_json || '[]'));
    if (Array.isArray(parsed)) turns = parsed;
  } catch {
    turns = [];
  }
  const rawStatus = String(row.status || 'running');
  const status: StoredTeamWorkRun['status'] =
    rawStatus === 'paused' || rawStatus === 'done' || rawStatus === 'stopped' || rawStatus === 'error'
      ? rawStatus
      : 'running';
  const rawSig = String(row.control_signal || 'run');
  const controlSignal: StoredTeamWorkRun['control_signal'] =
    rawSig === 'pause' || rawSig === 'stop' ? rawSig : 'run';
  return {
    id: Number(row.id),
    project_id: Number(row.project_id),
    chat_id: Number(row.chat_id),
    goal: String(row.goal || ''),
    status,
    control_signal: controlSignal,
    current_turn: Number(row.current_turn ?? 0),
    max_turns: Math.min(6, Math.max(1, Number(row.max_turns ?? 6))),
    active_speaker_bot_id:
      row.active_speaker_bot_id != null ? Number(row.active_speaker_bot_id) : null,
    turns,
    created_at: String(row.created_at || ''),
    updated_at: String(row.updated_at || ''),
  };
}

export function createTeamWorkRun(input: {
  projectId: number;
  chatId: number;
  goal: string;
  maxTurns?: number;
  activeSpeakerBotId?: number | null;
}): StoredTeamWorkRun {
  const db = getDb();
  const maxTurns = Math.min(6, Math.max(1, Math.floor(Number(input.maxTurns ?? 6)) || 6));
  const info = db
    .prepare(
      `INSERT INTO team_work_runs (
         project_id, chat_id, goal, status, control_signal, current_turn, max_turns, active_speaker_bot_id, turns_json
       ) VALUES (?, ?, ?, 'running', 'run', 0, ?, ?, '[]')`,
    )
    .run(
      Number(input.projectId),
      Number(input.chatId),
      String(input.goal || '').trim(),
      maxTurns,
      input.activeSpeakerBotId ?? null,
    );
  return getTeamWorkRun(Number(info.lastInsertRowid))!;
}

export function getTeamWorkRun(runId: number): StoredTeamWorkRun | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM team_work_runs WHERE id = ?')
    .get(Number(runId)) as Record<string, unknown> | undefined;
  return row ? mapTeamWorkRunRow(row) : null;
}

export function getLatestProjectTeamWorkRun(projectId: number): StoredTeamWorkRun | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM team_work_runs WHERE project_id = ? ORDER BY id DESC LIMIT 1')
    .get(Number(projectId)) as Record<string, unknown> | undefined;
  return row ? mapTeamWorkRunRow(row) : null;
}

export function updateTeamWorkRun(
  runId: number,
  updates: Partial<{
    status: StoredTeamWorkRun['status'];
    control_signal: StoredTeamWorkRun['control_signal'];
    current_turn: number;
    active_speaker_bot_id: number | null;
    turns: Record<string, unknown>[];
  }>,
): StoredTeamWorkRun | null {
  const db = getDb();
  const existing = getTeamWorkRun(runId);
  if (!existing) return null;
  const nextStatus = updates.status ?? existing.status;
  const nextSignal = updates.control_signal ?? existing.control_signal;
  const nextTurn = updates.current_turn !== undefined ? Number(updates.current_turn) : existing.current_turn;
  const nextSpeaker =
    updates.active_speaker_bot_id !== undefined ? updates.active_speaker_bot_id : existing.active_speaker_bot_id;
  const nextTurns = updates.turns !== undefined ? updates.turns : existing.turns;

  db.prepare(
    `UPDATE team_work_runs
     SET status = ?, control_signal = ?, current_turn = ?, active_speaker_bot_id = ?, turns_json = ?, updated_at = datetime('now')
     WHERE id = ?`,
  ).run(nextStatus, nextSignal, nextTurn, nextSpeaker, JSON.stringify(nextTurns), Number(runId));
  return getTeamWorkRun(runId);
}

export function controlTeamWorkRun(
  runId: number,
  action: 'pause' | 'resume' | 'stop',
): StoredTeamWorkRun | null {
  const existing = getTeamWorkRun(runId);
  if (!existing) return null;
  if (action === 'pause') {
    return updateTeamWorkRun(runId, {
      control_signal: 'pause',
      status: existing.status === 'running' ? 'paused' : existing.status,
    });
  }
  if (action === 'resume') {
    return updateTeamWorkRun(runId, {
      control_signal: 'run',
      status: existing.status === 'paused' ? 'running' : existing.status,
    });
  }
  return updateTeamWorkRun(runId, {
    control_signal: 'stop',
    status: 'stopped',
  });
}

// --- Phase 3: Global Search Across Chats, Workspace Files & Long-Term Memories ---
export function globalSearchWorkspace(
  query: string,
  projectId?: number | null,
): {
  query: string;
  chats: {
    message_id: number;
    chat_id: number;
    chat_title: string;
    bot_id: number;
    bot_name: string;
    project_id: number;
    role: string;
    snippet: string;
    created_at: string;
  }[];
  messages: {
    message_id: number;
    chat_id: number;
    chat_title: string;
    bot_id: number;
    bot_name: string;
    project_id: number;
    role: string;
    snippet: string;
    created_at: string;
  }[];
  files: {
    project_id: number;
    project_name: string;
    path: string;
    relative_path: string;
    snippet: string;
    size: number;
  }[];
  memories: MemoryItem[];
  total: number;
} {
  const db = getDb();
  const q = String(query || '').trim();
  if (!q) {
    return { query: '', chats: [], messages: [], files: [], memories: [], total: 0 };
  }
  const qLower = q.toLowerCase();
  const pid = projectId && Number.isFinite(Number(projectId)) && Number(projectId) > 0 ? Number(projectId) : null;

  // 1. Search chat messages
  const likeParam = `%${q}%`;
  const msgRows = (
    pid
      ? db
          .prepare(
            `SELECT m.id AS message_id, m.chat_id, m.role, m.content, m.created_at,
                    c.title AS chat_title, c.bot_id, c.project_id,
                    COALESCE(m.sender_bot_name, b.name) AS bot_name
             FROM messages m
             JOIN chats c ON c.id = m.chat_id
             JOIN bots b ON b.id = c.bot_id
             WHERE c.project_id = ? AND (LOWER(m.content) LIKE LOWER(?) OR LOWER(c.title) LIKE LOWER(?))
             ORDER BY m.id DESC LIMIT 20`,
          )
          .all(pid, likeParam, likeParam)
      : db
          .prepare(
            `SELECT m.id AS message_id, m.chat_id, m.role, m.content, m.created_at,
                    c.title AS chat_title, c.bot_id, c.project_id,
                    COALESCE(m.sender_bot_name, b.name) AS bot_name
             FROM messages m
             JOIN chats c ON c.id = m.chat_id
             JOIN bots b ON b.id = c.bot_id
             WHERE LOWER(m.content) LIKE LOWER(?) OR LOWER(c.title) LIKE LOWER(?)
             ORDER BY m.id DESC LIMIT 20`,
          )
          .all(likeParam, likeParam)
  ) as Record<string, unknown>[];

  const chats = msgRows.map((r) => {
    const raw = String(r.content || '').replace(/\s+/g, ' ');
    const idx = raw.toLowerCase().indexOf(qLower);
    const start = idx > 40 ? idx - 40 : 0;
    const snippet = (start > 0 ? '...' : '') + raw.slice(start, start + 160);
    return {
      message_id: Number(r.message_id),
      chat_id: Number(r.chat_id),
      chat_title: String(r.chat_title || 'Conversation'),
      bot_id: Number(r.bot_id),
      bot_name: String(r.bot_name || 'Agent'),
      project_id: Number(r.project_id),
      role: String(r.role || 'assistant'),
      snippet,
      created_at: String(r.created_at || ''),
    };
  });

  // 2. Search workspace files
  const targetProjects = pid
    ? listProjects().filter((p) => p.id === pid)
    : listProjects();
  const files: {
    project_id: number;
    project_name: string;
    path: string;
    relative_path: string;
    snippet: string;
    size: number;
  }[] = [];

  for (const proj of targetProjects) {
    const wsRoot = proj.workspace_path;
    if (!wsRoot || !fs.existsSync(wsRoot)) continue;
    const walk = (dir: string, relPrefix: string, depth: number) => {
      if (depth > 3 || files.length >= 20) return;
      let entries: fs.Dirent[] = [];
      try {
        entries = fs.readdirSync(dir, { withFileTypes: true });
      } catch {
        return;
      }
      for (const ent of entries) {
        if (files.length >= 20) break;
        if (ent.name.startsWith('.') || ent.name === 'node_modules' || ent.name === '__pycache__') continue;
        const full = path.join(dir, ent.name);
        const rel = relPrefix ? `${relPrefix}/${ent.name}` : ent.name;
        if (ent.isDirectory()) {
          walk(full, rel, depth + 1);
        } else if (ent.isFile()) {
          let stat: fs.Stats;
          try {
            stat = fs.statSync(full);
          } catch {
            continue;
          }
          const nameMatches = rel.toLowerCase().includes(qLower);
          let snippet = '';
          let contentMatches = false;
          if (stat.size <= 128 * 1024) {
            try {
              const txt = fs.readFileSync(full, 'utf8');
              const pos = txt.toLowerCase().indexOf(qLower);
              if (pos !== -1) {
                contentMatches = true;
                const s = Math.max(0, pos - 35);
                snippet = txt.slice(s, s + 140).replace(/\s+/g, ' ');
              } else if (nameMatches) {
                snippet = txt.slice(0, 120).replace(/\s+/g, ' ');
              }
            } catch {
              // binary file
            }
          }
          if (nameMatches || contentMatches) {
            files.push({
              project_id: proj.id,
              project_name: proj.name,
              path: rel,
              relative_path: rel,
              snippet: snippet || `File (${stat.size} bytes)`,
              size: stat.size,
            });
          }
        }
      }
    };
    walk(wsRoot, '', 0);
  }

  // 3. Search FTS5 memories
  const memories = searchMemoriesFts(q, 20, pid ?? undefined);

  return {
    query: q,
    chats,
    messages: chats,
    files,
    memories,
    total: chats.length + files.length + memories.length,
  };
}

export type StoredOnboardingSubmission = OnboardingSubmission;

interface OnboardingRow {
  id: number;
  recipient: string;
  answers_json: string;
  compiled_subject: string;
  compiled_text: string;
  compiled_markdown: string;
  delivery_status: 'queued' | 'sent' | 'failed';
  delivery_transport: string;
  delivery_error: string;
  sent_at: string | null;
  created_at: string;
}

function hydrateOnboardingRow(row: OnboardingRow): StoredOnboardingSubmission {
  let parsed: OnboardingAnswers = { primaryGoal: 'General Coding' };
  try {
    parsed = JSON.parse(row.answers_json || '{}') as OnboardingAnswers;
  } catch {
    parsed = { primaryGoal: 'General Coding' };
  }
  return {
    id: Number(row.id),
    recipient: String(row.recipient),
    answers: parsed,
    compiled_subject: String(row.compiled_subject),
    compiled_text: String(row.compiled_text),
    compiled_markdown: String(row.compiled_markdown),
    delivery_status: row.delivery_status,
    delivery_transport: String(row.delivery_transport || ''),
    delivery_error: String(row.delivery_error || ''),
    sent_at: row.sent_at ?? null,
    created_at: String(row.created_at),
  };
}

export function createOnboardingSubmission(input: {
  recipient: string;
  answers: OnboardingAnswers;
  compiled_subject: string;
  compiled_text: string;
  compiled_markdown: string;
}): StoredOnboardingSubmission {
  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO onboarding_submissions (recipient, answers_json, compiled_subject, compiled_text, compiled_markdown, delivery_status)
       VALUES (?, ?, ?, ?, ?, 'queued')`,
    )
    .run(
      input.recipient,
      JSON.stringify(input.answers),
      input.compiled_subject,
      input.compiled_text,
      input.compiled_markdown,
    );
  const row = db
    .prepare('SELECT * FROM onboarding_submissions WHERE id = ?')
    .get(Number(info.lastInsertRowid)) as unknown as OnboardingRow;
  return hydrateOnboardingRow(row);
}

export function updateOnboardingDelivery(
  id: number,
  patch: {
    delivery_status: 'queued' | 'sent' | 'failed';
    delivery_transport?: string;
    delivery_error?: string;
  },
): StoredOnboardingSubmission | null {
  const db = getDb();
  db.prepare(
    `UPDATE onboarding_submissions
     SET delivery_status = ?,
         delivery_transport = ?,
         delivery_error = ?,
         sent_at = CASE WHEN ? = 'sent' THEN datetime('now') ELSE sent_at END
     WHERE id = ?`,
  ).run(
    patch.delivery_status,
    String(patch.delivery_transport ?? '').slice(0, 64),
    String(patch.delivery_error ?? '').slice(0, 500),
    patch.delivery_status,
    id,
  );
  const row = db
    .prepare('SELECT * FROM onboarding_submissions WHERE id = ?')
    .get(id) as unknown as OnboardingRow | undefined;
  return row ? hydrateOnboardingRow(row) : null;
}

export function getOnboardingSubmission(id: number): StoredOnboardingSubmission | null {
  const db = getDb();
  const row = db
    .prepare('SELECT * FROM onboarding_submissions WHERE id = ?')
    .get(id) as unknown as OnboardingRow | undefined;
  return row ? hydrateOnboardingRow(row) : null;
}

export function listOnboardingSubmissions(limit = 20): StoredOnboardingSubmission[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM onboarding_submissions ORDER BY id DESC LIMIT ?')
    .all(Math.max(1, Math.min(100, Math.floor(limit)))) as unknown as OnboardingRow[];
  return rows.map(hydrateOnboardingRow);
}

export function listQueuedOnboardingSubmissions(limit = 10): StoredOnboardingSubmission[] {
  const db = getDb();
  const rows = db
    .prepare("SELECT * FROM onboarding_submissions WHERE delivery_status = 'queued' ORDER BY id ASC LIMIT ?")
    .all(Math.max(1, Math.min(50, Math.floor(limit)))) as unknown as OnboardingRow[];
  return rows.map(hydrateOnboardingRow);
}


