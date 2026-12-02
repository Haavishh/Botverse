import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import {
  BACKUPS_ROOT,
  DATA_ROOT,
  KNOWLEDGE_ROOT,
  MODELS_ROOT,
  SKILLS_ROOT,
  WORKSPACES_ROOT,
  ensureDataDirectories,
} from './sandbox';

export type KnowledgeScope = 'all' | 'code' | 'general' | 'local';

export interface KnowledgeSearchHit {
  scope: 'code' | 'general' | 'local';
  id: number;
  category: string;
  title: string;
  content: string;
  tags: string;
}

export interface LocalSystemInfo {
  updated_at_utc: string;
  local_timezone: string;
  os: {
    platform: string;
    system: string;
    release: string;
    machine: string;
    node_version: string;
  };
  hardware: {
    hostname: string;
    cpu_count: number;
    total_ram_mb: number;
    available_ram_mb: number;
    workspace_disk_free_gb: number | null;
  };
  available_tools: Record<string, boolean>;
  tool_paths: Record<string, string>;
  botverse_folders: {
    data_root: string;
    workspaces_root: string;
    knowledge_dir: string;
    shared_dir: string;
    skills_dir: string;
    models_dir: string;
    backups_dir: string;
  };
}

const CODE_KNOWLEDGE_SEED = [
  {
    topic: 'database',
    language: 'python',
    tags: 'sqlite wal fts5 triggers busy_timeout python',
    title: 'Python SQLite WAL Mode and FTS5 Triggers',
    content:
      'Enable WAL mode and bounded lock waits on every SQLite connection with `PRAGMA journal_mode=WAL; PRAGMA synchronous=NORMAL; PRAGMA busy_timeout=5000;`. Keep FTS5 content-backed virtual tables synced via AFTER INSERT/UPDATE/DELETE triggers and quote user tokens cleanly before MATCH.',
  },
  {
    topic: 'database',
    language: 'typescript',
    tags: 'node sqlite databasesync prepared statements wal',
    title: 'Node 22 Built-in node:sqlite DatabaseSync',
    content:
      "Node 22 provides `DatabaseSync` in `node:sqlite` with zero native C++ build dependencies. Set `PRAGMA journal_mode = WAL; PRAGMA busy_timeout = 5000;` and always run parameterized prepared statements (`db.prepare(...).get/all/run(...)`).",
  },
  {
    topic: 'security',
    language: 'python,typescript',
    tags: 'sandbox path traversal resolve relative_to security',
    title: 'Sandboxed Workspace Path Traversal Guard',
    content:
      'Reject null bytes (`\\x00`), strip leading slashes so relative inputs stay relative, resolve canonical paths, and confirm `resolved === base` or `resolved` starts inside `base + sep` before reading or writing any workspace file.',
  },
  {
    topic: 'security',
    language: 'python,typescript',
    tags: 'ssrf url validation loopback private ip metadata',
    title: 'SSRF Protection for Outbound HTTP Fetches',
    content:
      'Allow only `http:` and `https:` schemes and block loopback (`127.0.0.0/8`, `::1`, `localhost`), link-local/cloud metadata (`169.254.0.0/16`), RFC1918 private networks (`10/8`, `172.16/12`, `192.168/16`), and unique-local IPv6.',
  },
  {
    topic: 'packaging',
    language: 'python',
    tags: 'windows exe subprocess create_no_window linux flatpak appimage',
    title: 'Cross-Platform Python Subprocesses (Windows & Linux)',
    content:
      "Pass explicit argument lists instead of `shell=True`. On Windows GUI builds, pass `creationflags=subprocess.CREATE_NO_WINDOW` and guard `sys.stdout`/`sys.stderr` for `--noconsole` executables.",
  },
  {
    topic: 'packaging',
    language: 'python',
    tags: 'pyinstaller windows exe certifi meipass edgechromium',
    title: 'PyInstaller Data & WebView2 Packaging',
    content:
      "Resolve bundled static assets via `getattr(sys, '_MEIPASS', base_dir)`. Collect `certifi` data and WebView2 hidden imports (`webview.platforms.edgechromium`, `webview.platforms.winforms`) for standalone Windows `.exe` builds.",
  },
  {
    topic: 'packaging',
    language: 'linux',
    tags: 'appimage flatpak xdg desktop portals webkitgtk',
    title: 'Linux AppImage & Flatpak Sandbox Rules',
    content:
      'Store persistent config/databases inside `XDG_CONFIG_HOME` rather than read-only AppDir bundles. Declare Flatpak `--share=network` and desktop portal permissions cleanly.',
  },
  {
    topic: 'architecture',
    language: 'typescript',
    tags: 'react vite express server tsx middleware port 3000',
    title: 'React + Express + Vite Full-Stack Dev Pattern',
    content:
      'Mount `vite.middlewares` inside one Express HTTP server on port 3000 (`tsx server.ts` in dev) so API endpoints and UI share one origin cleanly, and load Tailwind v4 via `@import "tailwindcss";`.',
  },
  {
    topic: 'security',
    language: 'python,typescript',
    tags: 'ast eval math security whitelist expression',
    title: 'Safe AST Math & Expression Evaluation',
    content:
      'Never run `eval()`/`Function()` on untrusted input. Parse arithmetic into a restricted AST permitting only numbers, arithmetic operators, and whitelisted pure math functions (`sqrt`, `round`, `abs`, `sin`, `cos`, `log`, `mean`, `median`).',
  },
  {
    topic: 'performance',
    language: 'python,typescript',
    tags: 'semaphore concurrency token guard context window memory 4gb',
    title: 'Bounded API Concurrency & Context Window Slicing',
    content:
      'Bound parallel outbound API calls (`Semaphore(2)` / <=2 bulk workers on 4GB systems) and slice conversation history to the last 12 turns plus rolling summary.',
  },
  {
    topic: 'routing',
    language: 'python,typescript',
    tags: 'gemini neon hydrogen failover 429 cooldown rate limit',
    title: 'Tiered Model Auto-Routing & Quota Cooldown Failover',
    content:
      'Classify requests in <1ms: Tier 0 trivial greetings/math -> `gemini-4-hydrogen` / local AST with `[]` tools; Tier 1 coding/worker -> `gemini-4-hydrogen` with pruned tools; Tier 2 Leader/deep reasoning -> `gemini-4-neon` (`gemini-4-carbon` fallback).',
  },
  {
    topic: 'testing',
    language: 'shell,python,typescript',
    tags: 'unittest node test tsc lint verify mocking http',
    title: 'Clean Git & Unit Test Verification Discipline',
    content:
      'Run Python `unittest`, TypeScript `tsc --noEmit`, and `node --test` after edits with mocked outbound HTTP calls so test suites remain deterministic and offline-safe.',
  },
];

const GENERAL_KNOWLEDGE_SEED = [
  {
    domain: 'networking',
    tags: 'http 200 400 401 403 404 429 500 503 backoff retry',
    title: 'HTTP Status Codes & Rate-Limit Recovery',
    content:
      '2xx succeeds; 400 malformed input; 401/403 auth failure; 404 not found; 429 rate limited (trigger cooldown backoff and provider failover); 500/502/503/504 transient upstream failures.',
  },
  {
    domain: 'data',
    tags: 'iso8601 utc timestamp datetime sorting timezone',
    title: 'ISO-8601 UTC Timestamps & Cross-Timezone Ordering',
    content:
      "Store timestamps in UTC ISO-8601 (`YYYY-MM-DDTHH:MM:SSZ` or SQLite `datetime('now')`) so sorting stays consistent across regions, formatting into local time only in the UI.",
  },
  {
    domain: 'data',
    tags: 'json yaml csv markdown utf8 newline crlf lf',
    title: 'Data Serialization Standards (JSON, YAML, CSV, Markdown)',
    content:
      'Use UTF-8 without BOM and LF (`\\n`) line endings in cross-platform repos. Use valid strict JSON for config/APIs and RFC 4180 CSV quoting for spreadsheets.',
  },
  {
    domain: 'systems',
    tags: 'chmod shebang crlf lf permissions posix windows',
    title: 'File Permissions, Executable Bits & Line Endings',
    content:
      'Linux scripts require `chmod +x` and LF line endings (`#!/usr/bin/env bash`); CRLF breaks POSIX shebangs. Join paths using OS-agnostic `path.join` / `pathlib`.',
  },
  {
    domain: 'networking',
    tags: 'dns localhost 127.0.0.1 0.0.0.0 tls ssl certifi',
    title: 'DNS, Localhost Bindings & TLS CA Trust',
    content:
      '`127.0.0.1` (`localhost`) restricts access to the local machine, ideal for local Ollama engines and desktop bridges. Keep TLS verification enabled everywhere.',
  },
  {
    domain: 'systems',
    tags: 'ram memory cpu threads concurrency quantization gguf',
    title: 'Hardware Resource Budgeting (4GB-8GB RAM Machines)',
    content:
      'Keep concurrency at 1-2 workers on 4GB RAM systems, prune unused tool schemas, and cap local `num_ctx` cleanly when running local GGUF models.',
  },
  {
    domain: 'reasoning',
    tags: 'debugging reproduce trace isolate fix verify',
    title: 'Systematic Root-Cause Debugging Method',
    content:
      'Reproduce cleanly, inspect exact source lines/logs, isolate whether the fault is schema/state/concurrency/environment, patch minimally, and run tests to verify.',
  },
  {
    domain: 'workflow',
    tags: 'leader specialist delegation clarity concise evidence',
    title: 'Team Delegation & Verification Standards',
    content:
      'Split multi-file goals into scoped tasks with explicit acceptance criteria, verify from actual workspace files/test outputs before reporting, and avoid emojis.',
  },
];

function connectKb(dbPath: string): DatabaseSync {
  fs.mkdirSync(path.dirname(dbPath), { recursive: true });
  const db = new DatabaseSync(dbPath);
  db.exec('PRAGMA journal_mode = WAL; PRAGMA synchronous = NORMAL; PRAGMA busy_timeout = 5000;');
  return db;
}

function ftsQuery(raw: string): string {
  const matches = String(raw || '').match(/[A-Za-z0-9_.-]{2,}/g) ?? [];
  const seen: string[] = [];
  for (const tok of matches.slice(0, 8)) {
    const clean = tok.replace(/"/g, '');
    if (clean && !seen.some((s) => s.toLowerCase() === clean.toLowerCase())) {
      seen.push(clean);
    }
  }
  return seen.map((t) => `"${t}"`).join(' OR ');
}

function findExecutableOnPath(cmd: string): string | null {
  try {
    const locator = process.platform === 'win32' ? 'where' : 'which';
    const out = execFileSync(locator, [cmd], { encoding: 'utf8', timeout: 1500, stdio: ['ignore', 'pipe', 'ignore'] }).trim();
    const first = out.split(/\r?\n/)[0]?.trim();
    return first || null;
  } catch {
    return null;
  }
}

export function collectLocalInfo(): LocalSystemInfo {
  const totalRamMb = Math.round(os.totalmem() / (1024 * 1024));
  const availRamMb = Math.round(os.freemem() / (1024 * 1024));

  let diskFreeGb: number | null = null;
  try {
    if (typeof fs.statfsSync === 'function') {
      const st = fs.statfsSync(WORKSPACES_ROOT);
      diskFreeGb = Number(((Number(st.bavail) * Number(st.bsize)) / 1024 ** 3).toFixed(2));
    }
  } catch {
    diskFreeGb = null;
  }

  const toolNames = ['git', 'python3', 'node', 'npm', 'ollama', 'flatpak', 'docker', 'lightpanda'];
  const available_tools: Record<string, boolean> = {};
  const tool_paths: Record<string, string> = {};
  for (const name of toolNames) {
    const found = findExecutableOnPath(name);
    available_tools[name] = Boolean(found);
    if (found) tool_paths[name] = found;
  }

  const tz = Intl.DateTimeFormat().resolvedOptions().timeZone || 'Local';
  return {
    updated_at_utc: new Date().toISOString(),
    local_timezone: tz,
    os: {
      platform: process.platform,
      system: os.type(),
      release: os.release(),
      machine: os.arch(),
      node_version: process.version,
    },
    hardware: {
      hostname: os.hostname(),
      cpu_count: os.cpus().length || 1,
      total_ram_mb: totalRamMb,
      available_ram_mb: availRamMb,
      workspace_disk_free_gb: diskFreeGb,
    },
    available_tools,
    tool_paths,
    botverse_folders: {
      data_root: DATA_ROOT,
      workspaces_root: WORKSPACES_ROOT,
      knowledge_dir: KNOWLEDGE_ROOT,
      shared_dir: path.join(DATA_ROOT, 'shared'),
      skills_dir: SKILLS_ROOT,
      models_dir: MODELS_ROOT,
      backups_dir: BACKUPS_ROOT,
    },
  };
}

function renderLocalInfoMarkdown(info: LocalSystemInfo): string {
  const installed = Object.entries(info.available_tools)
    .filter(([, ok]) => ok)
    .map(([k]) => k);
  const missing = Object.entries(info.available_tools)
    .filter(([, ok]) => !ok)
    .map(([k]) => k);
  return [
    '# Local Environment & System Info',
    '',
    `- **Updated (UTC):** ${info.updated_at_utc}`,
    `- **Timezone:** ${info.local_timezone}`,
    `- **OS:** ${info.os.system} ${info.os.release} (${info.os.platform} / ${info.os.machine})`,
    `- **Node:** ${info.os.node_version}`,
    `- **Hostname:** ${info.hardware.hostname}`,
    `- **CPU Cores:** ${info.hardware.cpu_count}`,
    `- **RAM (MB):** ${info.hardware.available_ram_mb} available / ${info.hardware.total_ram_mb} total`,
    `- **Workspace Disk Free (GB):** ${info.hardware.workspace_disk_free_gb ?? 'unknown'}`,
    '',
    '## Detected Local Tools',
    `- **Available:** ${installed.join(', ') || 'none detected'}`,
    `- **Not on PATH:** ${missing.join(', ') || 'none'}`,
    '',
    '## Botverse Local Directories',
    ...Object.entries(info.botverse_folders).map(([k, v]) => `- **${k}:** \`${v}\``),
    '',
    '_Note: Sensitive credentials and API keys are never stored in this file._',
    '',
  ].join('\n');
}

function renderCodeMarkdown(rows: Array<{ title: string; topic: string; language: string; tags: string; content: string }>): string {
  const lines = [
    '# Botverse Code Knowledge Database (`code_knowledge.db`)',
    '',
    'Offline-first SQLite FTS5 reference indexed for coding, security, packaging, and architecture tasks.',
    '',
  ];
  for (const r of rows) {
    lines.push(`## ${r.title}`, `- **Topic:** ${r.topic} | **Language:** ${r.language} | **Tags:** ${r.tags}`, '', r.content, '');
  }
  return lines.join('\n');
}

function renderGeneralMarkdown(rows: Array<{ title: string; domain: string; tags: string; content: string }>): string {
  const lines = [
    '# Botverse General Knowledge Database (`general_knowledge.db`)',
    '',
    'Offline-first SQLite FTS5 reference indexed for networking, data formats, systems hygiene, and reasoning.',
    '',
  ];
  for (const r of rows) {
    lines.push(`## ${r.title}`, `- **Domain:** ${r.domain} | **Tags:** ${r.tags}`, '', r.content, '');
  }
  return lines.join('\n');
}

function initCodeDb(dbPath: string): Array<{ id: number; topic: string; language: string; tags: string; title: string; content: string }> {
  const db = connectKb(dbPath);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS code_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        topic TEXT NOT NULL DEFAULT 'general',
        language TEXT NOT NULL DEFAULT 'any',
        tags TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL UNIQUE,
        content TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'builtin',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS code_entries_fts USING fts5(
        title, topic, language, tags, content,
        content='code_entries', content_rowid='id', tokenize='porter unicode61'
      );

      CREATE TRIGGER IF NOT EXISTS code_entries_ai AFTER INSERT ON code_entries BEGIN
        INSERT INTO code_entries_fts(rowid, title, topic, language, tags, content)
        VALUES (new.id, new.title, new.topic, new.language, new.tags, new.content);
      END;

      CREATE TRIGGER IF NOT EXISTS code_entries_ad AFTER DELETE ON code_entries BEGIN
        INSERT INTO code_entries_fts(code_entries_fts, rowid, title, topic, language, tags, content)
        VALUES ('delete', old.id, old.title, old.topic, old.language, old.tags, old.content);
      END;

      CREATE TRIGGER IF NOT EXISTS code_entries_au AFTER UPDATE ON code_entries BEGIN
        INSERT INTO code_entries_fts(code_entries_fts, rowid, title, topic, language, tags, content)
        VALUES ('delete', old.id, old.title, old.topic, old.language, old.tags, old.content);
        INSERT INTO code_entries_fts(rowid, title, topic, language, tags, content)
        VALUES (new.id, new.title, new.topic, new.language, new.tags, new.content);
      END;
    `);
    const cnt = (db.prepare('SELECT COUNT(*) AS cnt FROM code_entries').get() as { cnt: number }).cnt;
    if (cnt === 0) {
      const ins = db.prepare(
        "INSERT OR IGNORE INTO code_entries (topic, language, tags, title, content, source) VALUES (?, ?, ?, ?, ?, 'builtin')",
      );
      for (const item of CODE_KNOWLEDGE_SEED) {
        ins.run(item.topic, item.language, item.tags, item.title, item.content);
      }
    }
    return db
      .prepare('SELECT id, topic, language, tags, title, content FROM code_entries ORDER BY id ASC')
      .all() as Array<{ id: number; topic: string; language: string; tags: string; title: string; content: string }>;
  } finally {
    db.close();
  }
}

function initGeneralDb(dbPath: string): Array<{ id: number; domain: string; tags: string; title: string; content: string }> {
  const db = connectKb(dbPath);
  try {
    db.exec(`
      CREATE TABLE IF NOT EXISTS general_entries (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        domain TEXT NOT NULL DEFAULT 'general',
        tags TEXT NOT NULL DEFAULT '',
        title TEXT NOT NULL UNIQUE,
        content TEXT NOT NULL,
        source TEXT NOT NULL DEFAULT 'builtin',
        updated_at TEXT NOT NULL DEFAULT (datetime('now'))
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS general_entries_fts USING fts5(
        title, domain, tags, content,
        content='general_entries', content_rowid='id', tokenize='porter unicode61'
      );

      CREATE TRIGGER IF NOT EXISTS general_entries_ai AFTER INSERT ON general_entries BEGIN
        INSERT INTO general_entries_fts(rowid, title, domain, tags, content)
        VALUES (new.id, new.title, new.domain, new.tags, new.content);
      END;

      CREATE TRIGGER IF NOT EXISTS general_entries_ad AFTER DELETE ON general_entries BEGIN
        INSERT INTO general_entries_fts(general_entries_fts, rowid, title, domain, tags, content)
        VALUES ('delete', old.id, old.title, old.domain, old.tags, old.content);
      END;

      CREATE TRIGGER IF NOT EXISTS general_entries_au AFTER UPDATE ON general_entries BEGIN
        INSERT INTO general_entries_fts(general_entries_fts, rowid, title, domain, tags, content)
        VALUES ('delete', old.id, old.title, old.domain, old.tags, old.content);
        INSERT INTO general_entries_fts(rowid, title, domain, tags, content)
        VALUES (new.id, new.title, new.domain, new.tags, new.content);
      END;
    `);
    const cnt = (db.prepare('SELECT COUNT(*) AS cnt FROM general_entries').get() as { cnt: number }).cnt;
    if (cnt === 0) {
      const ins = db.prepare(
        "INSERT OR IGNORE INTO general_entries (domain, tags, title, content, source) VALUES (?, ?, ?, ?, 'builtin')",
      );
      for (const item of GENERAL_KNOWLEDGE_SEED) {
        ins.run(item.domain, item.tags, item.title, item.content);
      }
    }
    return db
      .prepare('SELECT id, domain, tags, title, content FROM general_entries ORDER BY id ASC')
      .all() as Array<{ id: number; domain: string; tags: string; title: string; content: string }>;
  } finally {
    db.close();
  }
}

export function ensureKnowledgeBases(refreshLocalInfo = true): {
  knowledge_dir: string;
  code_db_path: string;
  general_db_path: string;
  local_info_path: string;
  code_entries_count: number;
  general_entries_count: number;
  local_info: LocalSystemInfo;
} {
  ensureDataDirectories();
  fs.mkdirSync(KNOWLEDGE_ROOT, { recursive: true });
  const codeDbPath = path.join(KNOWLEDGE_ROOT, 'code_knowledge.db');
  const generalDbPath = path.join(KNOWLEDGE_ROOT, 'general_knowledge.db');
  const localJsonPath = path.join(KNOWLEDGE_ROOT, 'local_info.json');
  const localMdPath = path.join(KNOWLEDGE_ROOT, 'local_info.md');
  const codeMdPath = path.join(KNOWLEDGE_ROOT, 'code_knowledge.md');
  const generalMdPath = path.join(KNOWLEDGE_ROOT, 'general_knowledge.md');
  const readmePath = path.join(KNOWLEDGE_ROOT, 'README.md');

  const codeRows = initCodeDb(codeDbPath);
  const generalRows = initGeneralDb(generalDbPath);

  if (!fs.existsSync(codeMdPath)) {
    fs.writeFileSync(codeMdPath, renderCodeMarkdown(codeRows), 'utf8');
  }
  if (!fs.existsSync(generalMdPath)) {
    fs.writeFileSync(generalMdPath, renderGeneralMarkdown(generalRows), 'utf8');
  }

  let localInfo: LocalSystemInfo;
  if (refreshLocalInfo || !fs.existsSync(localJsonPath)) {
    localInfo = collectLocalInfo();
    fs.writeFileSync(localJsonPath, JSON.stringify(localInfo, null, 2) + '\n', 'utf8');
    fs.writeFileSync(localMdPath, renderLocalInfoMarkdown(localInfo), 'utf8');
  } else {
    localInfo = readLocalInfo();
  }

  if (!fs.existsSync(readmePath)) {
    fs.writeFileSync(
      readmePath,
      [
        '# Botverse Knowledge Folder',
        '',
        'Shared offline knowledge databases and local environment metadata accessible to all bots:',
        '- `code_knowledge.db` (+ `code_knowledge.md`): SQLite FTS5 coding, security, architecture, and packaging database.',
        '- `general_knowledge.db` (+ `general_knowledge.md`): SQLite FTS5 general technical, networking, and systems database.',
        '- `local_info.json` (+ `local_info.md`): Safe local OS, CPU/RAM, disk, toolchains, and Botverse directories.',
        '',
      ].join('\n'),
      'utf8',
    );
  }

  return {
    knowledge_dir: KNOWLEDGE_ROOT,
    code_db_path: codeDbPath,
    general_db_path: generalDbPath,
    local_info_path: localJsonPath,
    code_entries_count: codeRows.length,
    general_entries_count: generalRows.length,
    local_info: localInfo,
  };
}

export function readLocalInfo(): LocalSystemInfo {
  const localJsonPath = path.join(KNOWLEDGE_ROOT, 'local_info.json');
  if (!fs.existsSync(localJsonPath)) {
    return ensureKnowledgeBases(true).local_info;
  }
  try {
    return JSON.parse(fs.readFileSync(localJsonPath, 'utf8')) as LocalSystemInfo;
  } catch {
    const info = collectLocalInfo();
    fs.writeFileSync(localJsonPath, JSON.stringify(info, null, 2) + '\n', 'utf8');
    return info;
  }
}

export function addKnowledgeEntry(opts: {
  scope: 'code' | 'general';
  title: string;
  content: string;
  category?: string;
  language?: string;
  tags?: string;
  source?: string;
}): { scope: 'code' | 'general'; title: string; total_entries: number } {
  ensureKnowledgeBases(false);
  const cleanTitle = String(opts.title || '').trim().slice(0, 200);
  const cleanContent = String(opts.content || '').trim().slice(0, 8000);
  if (!cleanTitle || !cleanContent) {
    throw new Error('Both title and content are required.');
  }

  if (opts.scope === 'code') {
    const db = connectKb(path.join(KNOWLEDGE_ROOT, 'code_knowledge.db'));
    try {
      db.prepare(
        `
        INSERT INTO code_entries (topic, language, tags, title, content, source, updated_at)
        VALUES (?, ?, ?, ?, ?, ?, datetime('now'))
        ON CONFLICT(title) DO UPDATE SET
          topic=excluded.topic, language=excluded.language, tags=excluded.tags,
          content=excluded.content, source=excluded.source, updated_at=datetime('now')
      `,
      ).run(
        String(opts.category || 'general').trim() || 'general',
        String(opts.language || 'any').trim() || 'any',
        String(opts.tags || '').trim(),
        cleanTitle,
        cleanContent,
        String(opts.source || 'bot'),
      );
      const rows = db
        .prepare('SELECT id, topic, language, tags, title, content FROM code_entries ORDER BY id ASC')
        .all() as Array<{ id: number; topic: string; language: string; tags: string; title: string; content: string }>;
      fs.writeFileSync(path.join(KNOWLEDGE_ROOT, 'code_knowledge.md'), renderCodeMarkdown(rows), 'utf8');
      return { scope: 'code', title: cleanTitle, total_entries: rows.length };
    } finally {
      db.close();
    }
  }

  const db = connectKb(path.join(KNOWLEDGE_ROOT, 'general_knowledge.db'));
  try {
    db.prepare(
      `
      INSERT INTO general_entries (domain, tags, title, content, source, updated_at)
      VALUES (?, ?, ?, ?, ?, datetime('now'))
      ON CONFLICT(title) DO UPDATE SET
        domain=excluded.domain, tags=excluded.tags,
        content=excluded.content, source=excluded.source, updated_at=datetime('now')
    `,
    ).run(
      String(opts.category || 'general').trim() || 'general',
      String(opts.tags || '').trim(),
      cleanTitle,
      cleanContent,
      String(opts.source || 'bot'),
    );
    const rows = db
      .prepare('SELECT id, domain, tags, title, content FROM general_entries ORDER BY id ASC')
      .all() as Array<{ id: number; domain: string; tags: string; title: string; content: string }>;
    fs.writeFileSync(path.join(KNOWLEDGE_ROOT, 'general_knowledge.md'), renderGeneralMarkdown(rows), 'utf8');
    return { scope: 'general', title: cleanTitle, total_entries: rows.length };
  } finally {
    db.close();
  }
}

export function searchKnowledge(query: string, scope: KnowledgeScope = 'all', limit = 8): KnowledgeSearchHit[] {
  ensureKnowledgeBases(false);
  const cleanScope: KnowledgeScope = ['all', 'code', 'general', 'local'].includes(scope) ? scope : 'all';
  const maxItems = Math.max(1, Math.min(30, Math.floor(limit || 8)));
  const fts = ftsQuery(query);
  const trimmedQ = String(query || '').trim();
  const out: KnowledgeSearchHit[] = [];

  if (cleanScope === 'all' || cleanScope === 'code') {
    const db = connectKb(path.join(KNOWLEDGE_ROOT, 'code_knowledge.db'));
    try {
      let rows: Array<{ id: number; topic: string; language: string; tags: string; title: string; content: string }> = [];
      if (fts) {
        try {
          rows = db
            .prepare(
              `
              SELECT c.id, c.topic, c.language, c.tags, c.title, c.content
              FROM code_entries_fts f
              JOIN code_entries c ON c.id = f.rowid
              WHERE code_entries_fts MATCH ?
              ORDER BY bm25(code_entries_fts) ASC
              LIMIT ?
            `,
            )
            .all(fts, maxItems) as typeof rows;
        } catch {
          rows = [];
        }
      } else if (!trimmedQ) {
        rows = db
          .prepare('SELECT id, topic, language, tags, title, content FROM code_entries ORDER BY id ASC LIMIT ?')
          .all(maxItems) as typeof rows;
      }
      if (rows.length === 0 && trimmedQ) {
        const likeQ = `%${trimmedQ}%`;
        rows = db
          .prepare(
            `
            SELECT id, topic, language, tags, title, content FROM code_entries
            WHERE title LIKE ? OR content LIKE ? OR tags LIKE ? OR topic LIKE ? OR language LIKE ?
            LIMIT ?
          `,
          )
          .all(likeQ, likeQ, likeQ, likeQ, likeQ, maxItems) as typeof rows;
      }
      for (const r of rows) {
        out.push({
          scope: 'code',
          id: r.id,
          category: `${r.topic} (${r.language})`,
          title: r.title,
          content: r.content,
          tags: r.tags,
        });
      }
    } finally {
      db.close();
    }
  }

  if (cleanScope === 'all' || cleanScope === 'general') {
    const db = connectKb(path.join(KNOWLEDGE_ROOT, 'general_knowledge.db'));
    try {
      let rows: Array<{ id: number; domain: string; tags: string; title: string; content: string }> = [];
      if (fts) {
        try {
          rows = db
            .prepare(
              `
              SELECT g.id, g.domain, g.tags, g.title, g.content
              FROM general_entries_fts f
              JOIN general_entries g ON g.id = f.rowid
              WHERE general_entries_fts MATCH ?
              ORDER BY bm25(general_entries_fts) ASC
              LIMIT ?
            `,
            )
            .all(fts, maxItems) as typeof rows;
        } catch {
          rows = [];
        }
      } else if (!trimmedQ) {
        rows = db
          .prepare('SELECT id, domain, tags, title, content FROM general_entries ORDER BY id ASC LIMIT ?')
          .all(maxItems) as typeof rows;
      }
      if (rows.length === 0 && trimmedQ) {
        const likeQ = `%${trimmedQ}%`;
        rows = db
          .prepare(
            `
            SELECT id, domain, tags, title, content FROM general_entries
            WHERE title LIKE ? OR content LIKE ? OR tags LIKE ? OR domain LIKE ?
            LIMIT ?
          `,
          )
          .all(likeQ, likeQ, likeQ, likeQ, maxItems) as typeof rows;
      }
      for (const r of rows) {
        out.push({
          scope: 'general',
          id: r.id,
          category: r.domain,
          title: r.title,
          content: r.content,
          tags: r.tags,
        });
      }
    } finally {
      db.close();
    }
  }

  if (cleanScope === 'all' || cleanScope === 'local') {
    const localMatch =
      cleanScope === 'local' ||
      !trimmedQ ||
      /\b(?:local|system|os|linux|windows|ram|memory|cpu|disk|folder|path|timezone|python|node|git|ollama|environment|hardware)\b/i.test(
        trimmedQ,
      );
    if (localMatch) {
      const info = readLocalInfo();
      const avail = Object.entries(info.available_tools)
        .filter(([, ok]) => ok)
        .map(([k]) => k);
      out.push({
        scope: 'local',
        id: 0,
        category: 'local_info',
        title: 'Local System, Toolchains & Botverse Folders',
        content: `OS: ${info.os.system} ${info.os.release} (${info.os.machine}), Node ${info.os.node_version}; CPU: ${info.hardware.cpu_count} cores, RAM: ${info.hardware.available_ram_mb}/${info.hardware.total_ram_mb} MB, Workspace Disk Free: ${info.hardware.workspace_disk_free_gb ?? '?'} GB; Tools on PATH: ${avail.join(', ') || 'none'}; Knowledge dir: ${info.botverse_folders.knowledge_dir}`,
        tags: 'os hardware ram cpu tools folders',
      });
    }
  }

  return out.slice(0, maxItems);
}

export function formatLocalInfoBrief(): string {
  const info = readLocalInfo();
  const avail = Object.entries(info.available_tools)
    .filter(([, ok]) => ok)
    .map(([k]) => k);
  return `OS: ${info.os.system} ${info.os.release} (${info.os.machine}) | Node ${info.os.node_version} | CPU: ${info.hardware.cpu_count} cores | RAM: ${info.hardware.available_ram_mb}/${info.hardware.total_ram_mb} MB | Disk Free: ${info.hardware.workspace_disk_free_gb ?? '?'} GB | Installed CLIs: ${avail.join(', ') || 'none'} | Knowledge Folder: ${info.botverse_folders.knowledge_dir}`;
}
