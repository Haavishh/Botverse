import fs from 'node:fs';
import path from 'node:path';
import { DatabaseSync, backup } from 'node:sqlite';
import {
  BACKUPS_ROOT,
  DATA_ROOT,
  ensureDataDirectories,
  ensureProjectWorkspace,
  sanitizeFolderName,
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
import type {
  ActiveTask,
  ActiveTaskInboxNote,
  AppSettings,
  Bot,
  BotToolId,
  ChatMessage,
  ChatThread,
  MemoryItem,
  Project,
  ProviderProfile,
  ScheduledJob,
  ToolExecutionRecord,
  VaultEntryStatus,
  WebhookPlugin,
} from '../src/types/botverse';

export const DB_PATH = path.join(DATA_ROOT, 'memory.db');

let dbInstance: DatabaseSync | null = null;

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
  `);

  // Safe migrations for pre-existing local SQLite databases
  const keyCols = db.prepare('PRAGMA table_info(keys)').all() as { name: string }[];
  if (!keyCols.some((c) => c.name === 'api_key_secret')) {
    db.exec("ALTER TABLE keys ADD COLUMN api_key_secret TEXT NOT NULL DEFAULT ''");
  }
  if (!keyCols.some((c) => c.name === 'max_tokens')) {
    db.exec('ALTER TABLE keys ADD COLUMN max_tokens INTEGER NOT NULL DEFAULT 0');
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
    verbosity: 'concise',
    strict_free_only: 'false',
    active_project_id: String(defaultProjectId),
    user_email: '',
    max_output_tokens: '0',
    local_max_ram_mb: '4096',
    local_max_concurrent: '1',
  };
  const upsertSetting = db.prepare('INSERT OR IGNORE INTO settings (key, value) VALUES (?, ?)');
  for (const [k, v] of Object.entries(defaults)) {
    upsertSetting.run(k, v);
  }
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
  return {
    theme: map.get('theme') === 'light' ? 'light' : 'dark',
    verbosity: map.get('verbosity') === 'detailed' ? 'detailed' : 'concise',
    strict_free_only: map.get('strict_free_only') === 'true',
    active_project_id: activeProjRaw ? Number(activeProjRaw) : null,
    user_email: map.get('user_email') ?? '',
    max_output_tokens: maxOutputTokens,
    local_max_ram_mb: localMaxRamMb,
    local_max_concurrent: localMaxConcurrent,
  };
}

export function updateSettings(partial: Partial<AppSettings>): AppSettings {
  const db = getDb();
  const stmt = db.prepare('INSERT INTO settings (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value');
  if (partial.theme !== undefined) stmt.run('theme', partial.theme === 'light' ? 'light' : 'dark');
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
  return getSettings();
}

// --- Projects ---
export function listProjects(): Project[] {
  const db = getDb();
  const rows = db.prepare('SELECT id, name, folder_name, created_at FROM projects ORDER BY id ASC').all() as {
    id: number;
    name: string;
    folder_name: string;
    created_at: string;
  }[];
  return rows.map((r) => ({
    ...r,
    workspace_path: ensureProjectWorkspace(r.folder_name),
  }));
}

export function getProjectById(id: number): Project | null {
  const db = getDb();
  const row = db.prepare('SELECT id, name, folder_name, created_at FROM projects WHERE id = ?').get(id) as
    | { id: number; name: string; folder_name: string; created_at: string }
    | undefined;
  if (!row) return null;
  return { ...row, workspace_path: ensureProjectWorkspace(row.folder_name) };
}

export function createProject(name: string): Project {
  const trimmed = name.trim();
  if (!trimmed) throw new Error('Project name is required.');
  const folderName = sanitizeFolderName(trimmed);
  const workspacePath = ensureProjectWorkspace(folderName);
  const db = getDb();
  const info = db
    .prepare('INSERT INTO projects (name, folder_name) VALUES (?, ?)')
    .run(trimmed.slice(0, 64), folderName);
  const id = Number(info.lastInsertRowid);
  updateSettings({ active_project_id: id });
  return {
    id,
    name: trimmed.slice(0, 64),
    folder_name: folderName,
    workspace_path: workspacePath,
    created_at: new Date().toISOString(),
  };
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
  return getProjectById(id);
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
    provider_id: r.provider_id === null || r.provider_id === undefined ? null : Number(r.provider_id),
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
  provider_id?: number | null;
  tools?: BotToolId[];
  accent_hue?: number;
  avatar_seed?: number;
  role_tier?: string;
  team_label?: string;
}): Bot {
  const db = getDb();
  const name = input.name.trim().slice(0, 48);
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

  const info = db
    .prepare(
      `INSERT INTO bots (
        project_id, name, description, system_prompt,
        provider_id, tools_json, accent_hue, avatar_seed,
        role_tier, team_label
      )
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(
      projectId,
      name,
      (input.description ?? '').trim().slice(0, 180),
      (input.system_prompt ?? '').trim(),
      input.provider_id ?? null,
      JSON.stringify(tools),
      hue,
      seed,
      roleTier,
      teamLabel,
    );
  return listBots().find((b) => b.id === Number(info.lastInsertRowid))!;
}

export function updateBot(
  id: number,
  input: Partial<{
    project_id: number;
    name: string;
    description: string;
    system_prompt: string;
    provider_id: number | null;
    tools: BotToolId[];
    accent_hue: number;
    avatar_seed: number;
    role_tier: string;
    team_label: string;
  }>,
): Bot | null {
  const db = getDb();
  const existing = listBots().find((b) => b.id === id);
  if (!existing) return null;

  const nextName = input.name !== undefined ? input.name.trim().slice(0, 48) : existing.name;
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

  const nextRoleTier = input.role_tier !== undefined ? normalizeRoleTier(input.role_tier) : existing.role_tier;
  const nextTeamLabel =
    input.team_label !== undefined ? String(input.team_label ?? '').trim().slice(0, 32) : existing.team_label;

  db.prepare(
    `UPDATE bots
     SET project_id = ?, name = ?, description = ?, system_prompt = ?,
         provider_id = ?, tools_json = ?, accent_hue = ?, avatar_seed = ?,
         role_tier = ?, team_label = ?
     WHERE id = ?`,
  ).run(
    targetProjectId,
    nextName,
    input.description !== undefined ? input.description.trim().slice(0, 180) : existing.description,
    input.system_prompt !== undefined ? input.system_prompt.trim() : existing.system_prompt,
    input.provider_id !== undefined ? input.provider_id : existing.provider_id,
    JSON.stringify(input.tools !== undefined ? input.tools : existing.tools),
    input.accent_hue !== undefined ? Number(input.accent_hue) : existing.accent_hue,
    input.avatar_seed !== undefined && Number.isFinite(input.avatar_seed)
      ? Math.max(0, Math.floor(Number(input.avatar_seed)))
      : existing.avatar_seed,
    nextRoleTier,
    nextTeamLabel,
    id,
  );
  return listBots().find((b) => b.id === id) ?? null;
}

export function deleteBot(id: number): void {
  const db = getDb();
  db.prepare('DELETE FROM bots WHERE id = ?').run(id);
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
    compacted_count: Number(r.compacted_count ?? 0),
    updated_at: String(r.updated_at),
    created_at: String(r.created_at),
  };
}

export function listMessages(chatId: number): ChatMessage[] {
  const db = getDb();
  const rows = db
    .prepare('SELECT * FROM messages WHERE chat_id = ? ORDER BY id ASC')
    .all(chatId) as Record<string, unknown>[];
  return rows.map((r) => ({
    id: Number(r.id),
    chat_id: Number(r.chat_id),
    role: r.role === 'user' ? 'user' : 'assistant',
    sender_bot_id: r.sender_bot_id === null || r.sender_bot_id === undefined ? null : Number(r.sender_bot_id),
    sender_bot_name: r.sender_bot_name ? String(r.sender_bot_name) : null,
    content: String(r.content),
    tools_used: JSON.parse(String(r.tools_used_json ?? '[]')) as ToolExecutionRecord[],
    attachments: JSON.parse(String(r.attachments_json ?? '[]')) as { name: string; mimeType: string; size: number }[],
    model_trace: String(r.model_trace ?? ''),
    created_at: String(r.created_at),
  }));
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
}): ChatMessage {
  const db = getDb();
  const info = db
    .prepare(
      `INSERT INTO messages (chat_id, role, sender_bot_id, sender_bot_name, content, tools_used_json, attachments_json, model_trace)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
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
  return {
    id: Number(inserted.id),
    chat_id: Number(inserted.chat_id),
    role: inserted.role === 'user' ? 'user' : 'assistant',
    sender_bot_id: inserted.sender_bot_id ? Number(inserted.sender_bot_id) : null,
    sender_bot_name: inserted.sender_bot_name ? String(inserted.sender_bot_name) : null,
    content: String(inserted.content),
    tools_used: JSON.parse(String(inserted.tools_used_json ?? '[]')),
    attachments: JSON.parse(String(inserted.attachments_json ?? '[]')),
    model_trace: String(inserted.model_trace ?? ''),
    created_at: String(inserted.created_at),
  };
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

export function listMemories(limit = 50): MemoryItem[] {
  const db = getDb();
  const rows = db.prepare('SELECT * FROM memories ORDER BY id DESC LIMIT ?').all(limit) as Record<string, unknown>[];
  return rows.map(mapMemory);
}

export function countMemories(): number {
  const db = getDb();
  return (db.prepare('SELECT COUNT(*) as c FROM memories').get() as { c: number }).c;
}

export function searchMemoriesFts(query: string, limit = 8): MemoryItem[] {
  const db = getDb();
  const tokens = query
    .trim()
    .split(/\s+/)
    .map((t) => t.replace(/[^a-zA-Z0-9_-]/g, ''))
    .filter((t) => t.length >= 2)
    .slice(0, 8);
  if (tokens.length === 0) {
    return listMemories(limit);
  }
  const ftsQuery = tokens.map((t) => `"${t}"*`).join(' OR ');
  try {
    const rows = db
      .prepare(
        `SELECT m.* FROM memories_fts f
         JOIN memories m ON m.id = f.rowid
         WHERE memories_fts MATCH ?
         ORDER BY bm25(memories_fts) ASC
         LIMIT ?`,
      )
      .all(ftsQuery, limit) as Record<string, unknown>[];
    return rows.map(mapMemory);
  } catch {
    return listMemories(limit);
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
