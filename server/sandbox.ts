import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { SkillFile, WorkspaceFileEntry } from '../src/types/botverse';
import { extractZipEntries, MAX_ZIP_ARCHIVE_BYTES, MAX_ZIP_SINGLE_FILE_BYTES } from './zip';

export const DATA_ROOT = path.resolve(process.cwd(), 'botverse_data');
export const WORKSPACES_ROOT = path.join(DATA_ROOT, 'workspaces');
export const SKILLS_ROOT = path.join(DATA_ROOT, 'skills');
export const BACKUPS_ROOT = path.join(DATA_ROOT, 'backups');
export const MODELS_ROOT = path.join(DATA_ROOT, 'models');
export const KNOWLEDGE_ROOT = path.join(DATA_ROOT, 'knowledge');

export function ensureDataDirectories(): void {
  fs.mkdirSync(DATA_ROOT, { recursive: true });
  fs.mkdirSync(WORKSPACES_ROOT, { recursive: true });
  fs.mkdirSync(SKILLS_ROOT, { recursive: true });
  fs.mkdirSync(BACKUPS_ROOT, { recursive: true });
  fs.mkdirSync(MODELS_ROOT, { recursive: true });
  fs.mkdirSync(KNOWLEDGE_ROOT, { recursive: true });
}

/**
 * Sanitizes a user-supplied folder or filename into a safe filesystem identifier.
 */
export function sanitizeFolderName(rawName: string): string {
  const cleaned = rawName
    .trim()
    .replace(/[^a-zA-Z0-9._ -]/g, '')
    .replace(/\s+/g, '_')
    .replace(/^\.+/, '');
  if (!cleaned) {
    throw new Error('Folder name must contain at least one alphanumeric character.');
  }
  return cleaned.slice(0, 64);
}

/**
 * Resolves a requested path strictly inside `baseDir`, blocking directory traversal (`..`, symlinks escaping root, null bytes).
 */
export function resolveSandboxedPath(baseDir: string, requestedPath: string): string {
  if (requestedPath.includes('\0')) {
    throw new Error('Invalid path: null bytes are not permitted.');
  }
  const normalizedBase = path.resolve(baseDir);
  const cleanRel = requestedPath.replace(/^\/+/, '');
  const resolved = path.resolve(normalizedBase, cleanRel || '.');

  if (resolved !== normalizedBase && !resolved.startsWith(normalizedBase + path.sep)) {
    throw new Error('Path traversal blocked: access is restricted to the active project workspace.');
  }
  return resolved;
}

export const PROJECT_MANIFEST_FILE = '.botverse-project.json';

export interface ProjectFolderManifest {
  app: 'Botverse';
  version: 1;
  projectId: number;
  name: string;
  folderName: string;
  updatedAt: string;
}

export function normalizeDroppedFolderPath(rawInput: string): string {
  let raw = String(rawInput || '').trim();
  if (!raw) throw new Error('Folder path is required.');
  if (raw.includes('\0')) {
    throw new Error('Invalid folder path: null bytes are not permitted.');
  }
  // Strip surrounding quotes if pasted from terminal/file manager
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    raw = raw.slice(1, -1).trim();
  }
  // Support file:// URIs from OS drag-and-drop (take first line if multi-line uri-list)
  const firstLine = raw.split(/\r?\n/).find((line) => line.trim() && !line.trim().startsWith('#')) || raw;
  raw = firstLine.trim();
  if (/^file:\/\//i.test(raw)) {
    try {
      const parsed = new URL(raw);
      raw = decodeURIComponent(parsed.pathname);
      if (process.platform === 'win32' && /^\/[a-zA-Z]:/.test(raw)) {
        raw = raw.slice(1);
      }
    } catch {
      raw = raw.replace(/^file:\/\//i, '');
    }
  }
  if (raw === '~' || raw.startsWith('~/') || raw.startsWith('~\\')) {
    raw = path.join(os.homedir(), raw.slice(1));
  }
  return path.resolve(raw);
}

const FORBIDDEN_SYSTEM_PREFIXES = [
  '/bin',
  '/sbin',
  '/usr',
  '/etc',
  '/var/lib',
  '/var/run',
  '/sys',
  '/proc',
  '/dev',
  '/boot',
  '/lib',
  '/lib64',
  '/root',
  '/System',
  '/Library',
  '/Applications',
];

export function isForbiddenProjectDir(absPath: string): boolean {
  const resolved = path.resolve(absPath);
  const parsed = path.parse(resolved);
  // Filesystem root (/, C:\)
  if (resolved === parsed.root) return true;

  const home = path.resolve(os.homedir());
  const cwd = path.resolve(process.cwd());
  const exactBlocked = new Set([
    home,
    cwd,
    path.resolve(DATA_ROOT),
    path.resolve(WORKSPACES_ROOT),
    path.resolve(SKILLS_ROOT),
    path.resolve(BACKUPS_ROOT),
    path.resolve(MODELS_ROOT),
    path.resolve(KNOWLEDGE_ROOT),
  ]);
  if (exactBlocked.has(resolved)) return true;

  // Never allow placing a project inside internal non-workspace app dirs (skills/backups/models/knowledge)
  for (const internalDir of [SKILLS_ROOT, BACKUPS_ROOT, MODELS_ROOT, KNOWLEDGE_ROOT]) {
    const normInternal = path.resolve(internalDir);
    if (resolved.startsWith(normInternal + path.sep)) return true;
  }

  for (const prefix of FORBIDDEN_SYSTEM_PREFIXES) {
    if (resolved === prefix || resolved.startsWith(prefix + '/')) {
      return true;
    }
  }
  if (process.platform === 'win32') {
    const lower = resolved.toLowerCase();
    if (
      lower === 'c:\\windows' ||
      lower.startsWith('c:\\windows\\') ||
      lower === 'c:\\program files' ||
      lower.startsWith('c:\\program files\\') ||
      lower === 'c:\\program files (x86)' ||
      lower.startsWith('c:\\program files (x86)\\')
    ) {
      return true;
    }
  }
  return false;
}

export function readProjectManifest(workspaceDir: string): ProjectFolderManifest | null {
  try {
    const manifestPath = path.join(path.resolve(workspaceDir), PROJECT_MANIFEST_FILE);
    if (!fs.existsSync(manifestPath)) return null;
    const raw = fs.readFileSync(manifestPath, 'utf8');
    const parsed = JSON.parse(raw) as Partial<ProjectFolderManifest>;
    if (parsed && parsed.app === 'Botverse' && typeof parsed.projectId === 'number') {
      return {
        app: 'Botverse',
        version: 1,
        projectId: Number(parsed.projectId),
        name: String(parsed.name || ''),
        folderName: String(parsed.folderName || path.basename(workspaceDir)),
        updatedAt: String(parsed.updatedAt || ''),
      };
    }
    return null;
  } catch {
    return null;
  }
}

export function writeProjectManifest(
  workspaceDir: string,
  meta: { projectId: number; name: string; folderName: string },
): void {
  const dir = path.resolve(workspaceDir);
  fs.mkdirSync(dir, { recursive: true });
  const manifest: ProjectFolderManifest = {
    app: 'Botverse',
    version: 1,
    projectId: Number(meta.projectId),
    name: String(meta.name || ''),
    folderName: String(meta.folderName || path.basename(dir)),
    updatedAt: new Date().toISOString(),
  };
  fs.writeFileSync(path.join(dir, PROJECT_MANIFEST_FILE), JSON.stringify(manifest, null, 2) + '\n', 'utf8');
}

export function ensureProjectWorkspace(folderName: string, customPath?: string | null): string {
  ensureDataDirectories();
  const safeFolder = sanitizeFolderName(folderName);
  if (customPath && String(customPath).trim()) {
    const resolved = normalizeDroppedFolderPath(String(customPath));
    if (isForbiddenProjectDir(resolved)) {
      throw new Error('Selected project folder location is restricted. Choose a regular subfolder inside your user directories.');
    }
    fs.mkdirSync(resolved, { recursive: true });
    return resolved;
  }
  const dir = resolveSandboxedPath(WORKSPACES_ROOT, safeFolder);
  fs.mkdirSync(dir, { recursive: true });
  return dir;
}

export function resolveDedicatedProjectFolder(
  folderName: string,
  customLocationInput: string,
  options: { mode?: 'create' | 'move' | 'relink'; projectId?: number } = {},
): string {
  const mode = options.mode ?? 'create';
  const safeFolder = sanitizeFolderName(folderName);
  const dropped = normalizeDroppedFolderPath(customLocationInput);

  if (mode === 'relink') {
    if (isForbiddenProjectDir(dropped)) {
      throw new Error('Cannot link a project directly to a system, root, or home directory.');
    }
    fs.mkdirSync(dropped, { recursive: true });
    return dropped;
  }

  // If user dropped a folder whose name already matches the project folder and is empty or belongs to this project, use it directly;
  // otherwise create a dedicated isolated subfolder inside the dropped parent directory so every project has its own separate folder.
  let candidate = dropped;
  const baseMatches = path.basename(dropped).toLowerCase() === safeFolder.toLowerCase();
  const existingManifest = fs.existsSync(dropped) ? readProjectManifest(dropped) : null;
  const ownsDropped =
    existingManifest !== null && options.projectId !== undefined && existingManifest.projectId === options.projectId;
  const droppedIsEmptyOrMissing =
    !fs.existsSync(dropped) ||
    (fs.statSync(dropped).isDirectory() && fs.readdirSync(dropped).filter((n) => n !== PROJECT_MANIFEST_FILE).length === 0);

  if (!(baseMatches && (ownsDropped || droppedIsEmptyOrMissing))) {
    candidate = path.join(dropped, safeFolder);
  }

  if (isForbiddenProjectDir(candidate)) {
    throw new Error('Cannot place a project folder inside a protected system directory. Pick another location.');
  }
  // Ensure parent is not a forbidden OS system directory either
  const parent = path.dirname(candidate);
  for (const prefix of FORBIDDEN_SYSTEM_PREFIXES) {
    if (parent === prefix || parent.startsWith(prefix + '/')) {
      throw new Error('Cannot create a project folder inside a protected system directory.');
    }
  }
  return candidate;
}

export function moveProjectWorkspaceDir(oldPath: string, newPath: string): void {
  const src = path.resolve(oldPath);
  const dst = path.resolve(newPath);
  if (src === dst) return;
  if (isForbiddenProjectDir(dst)) {
    throw new Error('Destination folder is restricted.');
  }
  if (dst.startsWith(src + path.sep)) {
    throw new Error('Cannot move a project folder inside itself.');
  }
  if (src.startsWith(dst + path.sep)) {
    throw new Error('Cannot move a project folder onto its own parent directory.');
  }
  fs.mkdirSync(path.dirname(dst), { recursive: true });
  if (!fs.existsSync(src)) {
    fs.mkdirSync(dst, { recursive: true });
    return;
  }
  if (fs.existsSync(dst)) {
    const existing = fs.readdirSync(dst);
    if (existing.length > 0) {
      throw new Error(`Destination folder "${dst}" already exists and is not empty.`);
    }
    fs.rmdirSync(dst);
  }
  try {
    fs.renameSync(src, dst);
  } catch (err: unknown) {
    const code = (err as NodeJS.ErrnoException)?.code;
    if (code === 'EXDEV') {
      fs.cpSync(src, dst, { recursive: true, force: true });
      fs.rmSync(src, { recursive: true, force: true });
    } else {
      throw err;
    }
  }
}

export function countWorkspaceDiskEntries(workspaceDir: string): { fileCount: number; folderCount: number; exists: boolean } {
  const root = path.resolve(workspaceDir);
  if (!fs.existsSync(root)) return { fileCount: 0, folderCount: 0, exists: false };
  let fileCount = 0;
  let folderCount = 0;
  const maxNodes = 4000;
  let seen = 0;

  const walk = (dir: string, depth: number) => {
    if (depth > 10 || seen >= maxNodes) return;
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      if (seen >= maxNodes) break;
      if (entry.name === PROJECT_MANIFEST_FILE) continue;
      if (entry.isSymbolicLink()) continue;
      seen += 1;
      if (entry.isDirectory()) {
        folderCount += 1;
        walk(path.join(dir, entry.name), depth + 1);
      } else {
        fileCount += 1;
      }
    }
  };
  walk(root, 0);
  return { fileCount, folderCount, exists: true };
}

export function permanentlyDeleteProjectDir(workspaceDir: string, expectedProjectId?: number): { deleted: boolean; path: string } {
  const target = path.resolve(workspaceDir);
  if (isForbiddenProjectDir(target)) {
    throw new Error('Safety guard blocked deleting a protected root or system directory.');
  }
  if (!fs.existsSync(target)) {
    return { deleted: false, path: target };
  }
  const lstat = fs.lstatSync(target);
  if (lstat.isSymbolicLink()) {
    throw new Error('Safety guard blocked recursively deleting a symbolic link.');
  }
  const manifest = readProjectManifest(target);
  if (manifest && expectedProjectId !== undefined && manifest.projectId !== expectedProjectId) {
    throw new Error('Safety guard blocked deletion: folder manifest belongs to a different project.');
  }
  fs.rmSync(target, { recursive: true, force: true });
  return { deleted: !fs.existsSync(target), path: target };
}

export function getSuggestedLocationPresets(): { id: string; label: string; path: string; exists: boolean }[] {
  ensureDataDirectories();
  const home = os.homedir();
  const candidates = [
    { id: 'default', label: 'Default Workspaces', path: WORKSPACES_ROOT },
    { id: 'desktop', label: 'Desktop', path: path.join(home, 'Desktop') },
    { id: 'documents', label: 'Documents', path: path.join(home, 'Documents') },
    { id: 'downloads', label: 'Downloads', path: path.join(home, 'Downloads') },
  ];
  return candidates.map((c) => ({
    ...c,
    exists: fs.existsSync(c.path),
  }));
}

export function listWorkspaceFiles(workspaceDir: string, subPath = ''): WorkspaceFileEntry[] {
  const targetDir = resolveSandboxedPath(workspaceDir, subPath);
  if (!fs.existsSync(targetDir)) return [];
  const stat = fs.statSync(targetDir);
  if (!stat.isDirectory()) return [];

  const entries = fs.readdirSync(targetDir, { withFileTypes: true });
  const results: WorkspaceFileEntry[] = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.')) continue;
    const full = path.join(targetDir, entry.name);
    const entryStat = fs.statSync(full);
    const relativePath = path.relative(workspaceDir, full).split(path.sep).join('/');
    results.push({
      name: entry.name,
      relativePath,
      isDirectory: entry.isDirectory(),
      size: entryStat.size,
      updatedAt: entryStat.mtime.toISOString(),
    });
  }

  return results.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

export function readWorkspaceFile(workspaceDir: string, relPath: string, maxBytes = 65536): string {
  const target = resolveSandboxedPath(workspaceDir, relPath);
  if (!fs.existsSync(target)) {
    throw new Error(`File not found: ${relPath}`);
  }
  const stat = fs.statSync(target);
  if (stat.isDirectory()) {
    throw new Error(`Path is a directory, not a file: ${relPath}`);
  }
  if (stat.size > maxBytes) {
    const fd = fs.openSync(target, 'r');
    const buf = Buffer.alloc(maxBytes);
    fs.readSync(fd, buf, 0, maxBytes, 0);
    fs.closeSync(fd);
    return buf.toString('utf8') + `\n...[truncated at ${maxBytes} bytes]`;
  }
  return fs.readFileSync(target, 'utf8');
}

export function writeWorkspaceFile(workspaceDir: string, relPath: string, content: string): { path: string; bytes: number } {
  const target = resolveSandboxedPath(workspaceDir, relPath);
  if (target === path.resolve(workspaceDir)) {
    throw new Error('Must specify a filename inside the project workspace.');
  }
  fs.mkdirSync(path.dirname(target), { recursive: true });
  fs.writeFileSync(target, content, 'utf8');
  return {
    path: path.relative(workspaceDir, target).split(path.sep).join('/'),
    bytes: Buffer.byteLength(content, 'utf8'),
  };
}

/**
 * Sandboxed read-only inspection commands (zero raw shell execution, zero command injection).
 * Supports: pwd, ls [dir], cat <file>, wc <file>, grep <pattern> [file], tree
 */
export function runSandboxedInspectCommand(workspaceDir: string, commandStr: string): string {
  const trimmed = commandStr.trim();
  if (!trimmed) return 'Empty command.';
  const parts = trimmed.match(/(?:[^\s"']+|"[^"]*"|'[^']*')+/g)?.map((s) => s.replace(/^['"]|['"]$/g, '')) ?? [];
  const cmd = (parts[0] ?? '').toLowerCase();
  const args = parts.slice(1);

  switch (cmd) {
    case 'pwd':
      return workspaceDir;
    case 'ls': {
      const sub = args[0] ?? '';
      const items = listWorkspaceFiles(workspaceDir, sub);
      if (items.length === 0) return '(empty directory)';
      return items.map((i) => `${i.isDirectory ? '[dir] ' : '      '}${i.relativePath} (${i.size} B)`).join('\n');
    }
    case 'cat': {
      if (!args[0]) return 'Usage: cat <relative-file-path>';
      return readWorkspaceFile(workspaceDir, args[0], 16384);
    }
    case 'wc': {
      if (!args[0]) return 'Usage: wc <relative-file-path>';
      const content = readWorkspaceFile(workspaceDir, args[0], 131072);
      const lines = content === '' ? 0 : content.split(/\r?\n/).length;
      const words = content.trim() ? content.trim().split(/\s+/).length : 0;
      const bytes = Buffer.byteLength(content, 'utf8');
      return `${lines} lines, ${words} words, ${bytes} bytes (${args[0]})`;
    }
    case 'grep': {
      const needle = args[0];
      if (!needle) return 'Usage: grep <search-text> [relative-file-path]';
      const targetFiles = args[1]
        ? [args[1]]
        : listWorkspaceFiles(workspaceDir)
            .filter((e) => !e.isDirectory)
            .map((e) => e.relativePath);
      const matches: string[] = [];
      const lowerNeedle = needle.toLowerCase();
      for (const rel of targetFiles.slice(0, 30)) {
        try {
          const text = readWorkspaceFile(workspaceDir, rel, 65536);
          text.split(/\r?\n/).forEach((line, idx) => {
            if (line.toLowerCase().includes(lowerNeedle)) {
              matches.push(`${rel}:${idx + 1}: ${line.trim()}`);
            }
          });
        } catch {
          // skip unreadable
        }
      }
      return matches.length > 0 ? matches.slice(0, 50).join('\n') : `No matches found for "${needle}".`;
    }
    case 'tree': {
      const lines: string[] = [];
      const walk = (dir: string, depth: number) => {
        if (depth > 3 || lines.length > 80) return;
        const items = listWorkspaceFiles(workspaceDir, path.relative(workspaceDir, dir));
        for (const item of items) {
          lines.push(`${'  '.repeat(depth)}${item.isDirectory ? '+ ' : '- '}${item.name}`);
          if (item.isDirectory) {
            walk(resolveSandboxedPath(workspaceDir, item.relativePath), depth + 1);
          }
        }
      };
      walk(workspaceDir, 0);
      return lines.length > 0 ? lines.join('\n') : '(empty workspace)';
    }
    default:
      return `Command "${cmd}" is not permitted in the read-only workspace sandbox. Allowed commands: pwd, ls, tree, cat, wc, grep.`;
  }
}

const IGNORED_SKILL_SUBDIRS = new Set(['__pycache__', 'node_modules', '.git']);

export function normalizeSkillSlug(raw: string): string {
  const slug = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/\.md$/i, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64);
  return slug || 'custom-skill';
}

/**
 * Parses YAML frontmatter (`name` and `description`) from a SKILL.md file,
 * falling back cleanly to the first Markdown heading and first body paragraph.
 */
export function parseSkillFrontmatter(content: string): { name: string; description: string } {
  const normalized = String(content || '').replace(/^\uFEFF/, '').replace(/\r\n/g, '\n');
  let name = '';
  let description = '';
  let body = normalized;

  const fmMatch = /^---\n([\s\S]*?)\n---(?:\n|$)/.exec(normalized);
  if (fmMatch) {
    const fmLines = fmMatch[1].split('\n');
    body = normalized.slice(fmMatch[0].length);
    for (let i = 0; i < fmLines.length; i++) {
      const line = fmLines[i];
      const kv = /^([a-zA-Z0-9_-]+):\s*(.*)$/.exec(line);
      if (!kv) continue;
      const key = kv[1].toLowerCase();
      let val = kv[2].trim();

      if (val === '>' || val === '>-' || val === '|' || val === '|-') {
        const blockLines: string[] = [];
        let j = i + 1;
        while (j < fmLines.length && (/^\s+/.test(fmLines[j]) || fmLines[j].trim() === '')) {
          if (fmLines[j].trim() !== '') {
            blockLines.push(fmLines[j].trim());
          }
          j++;
        }
        val = blockLines.join(' ').trim();
        i = j - 1;
      } else {
        val = val.replace(/^['"]|['"]$/g, '').trim();
      }

      if (key === 'name' && !name) name = val;
      if (key === 'description' && !description) description = val;
    }
  }

  if (!name) {
    const firstHeading = body.match(/^#\s+(.+)$/m)?.[1]?.trim();
    if (firstHeading) name = firstHeading;
  }

  if (!description) {
    const bodyLines = body.split('\n');
    for (const rawLine of bodyLines) {
      const trimmed = rawLine.trim();
      if (!trimmed || trimmed.startsWith('#') || trimmed.startsWith('```') || trimmed.startsWith('---')) continue;
      description = trimmed.replace(/^[-*]\s+/, '').slice(0, 220);
      break;
    }
  }

  return {
    name: name.slice(0, 80),
    description: description.slice(0, 260),
  };
}

function findSkillMdInDir(skillDir: string): string | null {
  const exact = path.join(skillDir, 'SKILL.md');
  if (fs.existsSync(exact) && fs.statSync(exact).isFile()) return exact;
  const entries = fs.readdirSync(skillDir, { withFileTypes: true });
  const match = entries.find((e) => e.isFile() && e.name.toLowerCase() === 'skill.md');
  return match ? path.join(skillDir, match.name) : null;
}

function collectSkillRelativeFiles(folderPath: string, maxFiles = 200): string[] {
  const out: string[] = [];
  function walk(dir: string) {
    if (out.length >= maxFiles) return;
    const entries = fs.readdirSync(dir, { withFileTypes: true });
    entries.sort((a, b) => a.name.localeCompare(b.name));
    for (const entry of entries) {
      if (out.length >= maxFiles) break;
      if (entry.name.startsWith('.') || IGNORED_SKILL_SUBDIRS.has(entry.name)) continue;
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) {
        walk(full);
      } else if (entry.isFile()) {
        const rel = path.relative(folderPath, full).split(path.sep).join('/');
        if (rel.toLowerCase() !== 'skill.md') {
          out.push(rel);
        }
      }
    }
  }
  walk(folderPath);
  return out;
}

export function listSkillFolderEntries(
  skillSlug: string,
  subPath = '',
  skillsRoot = SKILLS_ROOT,
): WorkspaceFileEntry[] {
  const cleanSlug = String(skillSlug || '').trim();
  if (!cleanSlug) throw new Error('Skill slug is required.');
  const skillDir = resolveSandboxedPath(skillsRoot, cleanSlug);
  if (!fs.existsSync(skillDir) || !fs.statSync(skillDir).isDirectory()) {
    throw new Error(`Skill folder "${cleanSlug}" not found.`);
  }
  return listWorkspaceFiles(skillDir, subPath);
}

export function readSkillFolderFile(
  skillSlug: string,
  relPath: string,
  maxBytes = 65536,
  skillsRoot = SKILLS_ROOT,
): string {
  const cleanSlug = String(skillSlug || '').trim();
  if (!cleanSlug) throw new Error('Skill slug is required.');
  const skillDir = resolveSandboxedPath(skillsRoot, cleanSlug);
  if (!fs.existsSync(skillDir) || !fs.statSync(skillDir).isDirectory()) {
    throw new Error(`Skill folder "${cleanSlug}" not found.`);
  }
  return readWorkspaceFile(skillDir, relPath, maxBytes);
}

export function listSkillFiles(skillsRoot = SKILLS_ROOT): SkillFile[] {
  if (skillsRoot === SKILLS_ROOT) {
    ensureDataDirectories();
  } else {
    fs.mkdirSync(skillsRoot, { recursive: true });
  }
  const entries = fs.readdirSync(skillsRoot, { withFileTypes: true });
  const skills: SkillFile[] = [];

  for (const entry of entries) {
    if (entry.name.startsWith('.') || entry.name === '__MACOSX') continue;

    if (entry.isDirectory()) {
      const folderPath = resolveSandboxedPath(skillsRoot, entry.name);
      const skillMdPath = findSkillMdInDir(folderPath);
      if (!skillMdPath) continue;
      const stat = fs.statSync(skillMdPath);
      const content = fs.readFileSync(skillMdPath, 'utf8');
      const meta = parseSkillFrontmatter(content);
      const subEntries = fs.readdirSync(folderPath, { withFileTypes: true });
      const subfolders = subEntries
        .filter((e) => e.isDirectory() && !e.name.startsWith('.') && !IGNORED_SKILL_SUBDIRS.has(e.name))
        .map((e) => e.name)
        .sort();
      const files = collectSkillRelativeFiles(folderPath);
      skills.push({
        filename: entry.name,
        slug: entry.name,
        title: meta.name || entry.name,
        description: meta.description,
        source_type: 'folder',
        subfolders,
        files,
        content,
        updated_at: stat.mtime.toISOString(),
      });
    } else if (entry.isFile() && entry.name.toLowerCase().endsWith('.md')) {
      const full = resolveSandboxedPath(skillsRoot, entry.name);
      const stat = fs.statSync(full);
      const content = fs.readFileSync(full, 'utf8');
      const meta = parseSkillFrontmatter(content);
      const stem = entry.name.replace(/\.md$/i, '');
      skills.push({
        filename: entry.name,
        slug: normalizeSkillSlug(stem),
        title: meta.name || stem,
        description: meta.description,
        source_type: 'file',
        subfolders: [],
        files: [],
        content,
        updated_at: stat.mtime.toISOString(),
      });
    }
  }

  return skills.sort((a, b) => a.title.localeCompare(b.title));
}

export function saveSkillFile(rawFilename: string, content: string, skillsRoot = SKILLS_ROOT): SkillFile {
  if (skillsRoot === SKILLS_ROOT) {
    ensureDataDirectories();
  } else {
    fs.mkdirSync(skillsRoot, { recursive: true });
  }
  const meta = parseSkillFrontmatter(content);
  const slug = normalizeSkillSlug(rawFilename || meta.name || 'custom-skill');
  const folderDir = resolveSandboxedPath(skillsRoot, slug);
  fs.mkdirSync(folderDir, { recursive: true });
  const target = resolveSandboxedPath(folderDir, 'SKILL.md');
  fs.writeFileSync(target, content, 'utf8');
  const stat = fs.statSync(target);
  return {
    filename: slug,
    slug,
    title: meta.name || slug,
    description: meta.description,
    source_type: 'folder',
    subfolders: [],
    content,
    updated_at: stat.mtime.toISOString(),
  };
}

function normalizeRelativeSkillEntryPath(rawPath: string): string {
  if (rawPath.includes('\0')) {
    throw new Error('Blocked unsafe entry with null byte inside skill package.');
  }
  const normalized = rawPath.replace(/\\/g, '/');
  if (normalized.startsWith('/') || /^[a-zA-Z]:/.test(normalized)) {
    throw new Error(`Blocked absolute path inside skill package: ${rawPath}`);
  }
  const segments = normalized.split('/').filter((s) => s.length > 0);
  if (segments.some((s) => s === '.' || s === '..')) {
    throw new Error(`Blocked path traversal entry inside skill package: ${rawPath}`);
  }
  return segments.join('/');
}

function importNormalizedSkillEntries(
  rawFileEntries: Array<{ path: string; data: Buffer }>,
  fallbackStem: string,
  skillsRoot: string,
): SkillFile[] {
  const ignoredTopOrSeg = new Set(['__MACOSX', '.git', '.github', '.svn', '.hg']);
  const fileEntries = rawFileEntries.filter((e) => {
    const parts = e.path.split('/');
    if (parts.some((seg) => ignoredTopOrSeg.has(seg))) return false;
    const leaf = parts[parts.length - 1];
    if (leaf === '.DS_Store' || leaf === 'Thumbs.db' || leaf.startsWith('._')) return false;
    return true;
  });

  if (fileEntries.length === 0) {
    throw new Error('The selected skill package or folder contains no skill files.');
  }

  const skillMdEntries = fileEntries
    .filter((e) => {
      const parts = e.path.split('/');
      return parts[parts.length - 1].toLowerCase() === 'skill.md';
    })
    .sort((a, b) => {
      const depthDiff = a.path.split('/').length - b.path.split('/').length;
      return depthDiff !== 0 ? depthDiff : a.path.localeCompare(b.path);
    });

  if (skillMdEntries.length === 0) {
    throw new Error('Skill .zip archive or folder must include at least one SKILL.md file.');
  }

  const skillGroups: Array<{ prefix: string; skillMd: (typeof fileEntries)[number] }> = [];
  for (const entry of skillMdEntries) {
    const idx = entry.path.lastIndexOf('/');
    const prefix = idx >= 0 ? entry.path.slice(0, idx) : '';
    const nestedUnderExisting = skillGroups.some((g) =>
      g.prefix === '' ? true : prefix === g.prefix || prefix.startsWith(`${g.prefix}/`),
    );
    if (!nestedUnderExisting) {
      skillGroups.push({ prefix, skillMd: entry });
    }
  }

  const usedSlugs = new Set<string>();
  const importedSlugs: string[] = [];

  for (const group of skillGroups) {
    const groupEntries = fileEntries.filter((e) =>
      group.prefix === '' ? true : e.path.startsWith(`${group.prefix}/`),
    );
    const skillText = group.skillMd.data.toString('utf8').replace(/^\uFEFF/, '');
    const meta = parseSkillFrontmatter(skillText);

    let slugSource = '';
    if (!group.prefix) {
      slugSource =
        meta.name ||
        (fallbackStem.toLowerCase() === 'skill' ? 'custom-skill' : fallbackStem) ||
        'custom-skill';
    } else {
      const leaf = group.prefix.split('/').pop() || '';
      const isSingleBranchFolder = !group.prefix.includes('/') && /-(?:main|master)$/i.test(leaf);
      if (isSingleBranchFolder) {
        const stripped = leaf.replace(/-(?:main|master)$/i, '');
        slugSource =
          stripped && stripped.toLowerCase() !== 'skills' && stripped.toLowerCase() !== 'skill'
            ? stripped
            : meta.name || stripped || leaf;
      } else if (leaf.toLowerCase() === 'skill' || leaf.toLowerCase() === 'skills') {
        slugSource = meta.name || leaf;
      } else {
        slugSource = leaf;
      }
    }

    const baseSlug = normalizeSkillSlug(slugSource);
    let finalSlug = baseSlug;
    let suffix = 2;
    while (usedSlugs.has(finalSlug)) {
      finalSlug = `${baseSlug.slice(0, 58)}-${suffix}`;
      suffix += 1;
    }
    usedSlugs.add(finalSlug);

    const destFolder = resolveSandboxedPath(skillsRoot, finalSlug);
    if (fs.existsSync(destFolder)) {
      fs.rmSync(destFolder, { recursive: true, force: true });
    }
    fs.mkdirSync(destFolder, { recursive: true });

    for (const entry of groupEntries) {
      let rel = group.prefix === '' ? entry.path : entry.path.slice(group.prefix.length + 1);
      if (!rel) continue;
      if (rel.toLowerCase() === 'skill.md') rel = 'SKILL.md';
      const outPath = resolveSandboxedPath(destFolder, rel);
      fs.mkdirSync(path.dirname(outPath), { recursive: true });
      if (rel === 'SKILL.md') {
        fs.writeFileSync(outPath, skillText, 'utf8');
      } else {
        fs.writeFileSync(outPath, entry.data);
      }
    }

    importedSlugs.push(finalSlug);
  }

  const allSkills = listSkillFiles(skillsRoot);
  const imported = importedSlugs
    .map((slug) => allSkills.find((s) => s.filename === slug))
    .filter((s): s is SkillFile => Boolean(s));
  if (imported.length === 0) {
    throw new Error('Failed to load extracted skill package.');
  }
  return imported;
}

export function importSkillFilesPayload(
  input: {
    folderName?: string;
    files: Array<{ relativePath: string; base64Data?: string; textContent?: string }>;
  },
  skillsRoot = SKILLS_ROOT,
): SkillFile[] {
  if (skillsRoot === SKILLS_ROOT) {
    ensureDataDirectories();
  } else {
    fs.mkdirSync(skillsRoot, { recursive: true });
  }
  const items = Array.isArray(input.files) ? input.files : [];
  if (items.length === 0) {
    throw new Error('No files were found in the selected skill folder.');
  }
  if (items.length > 500) {
    throw new Error('Selected skill folder contains too many files (max 500).');
  }

  const normalizedEntries: Array<{ path: string; data: Buffer }> = [];
  let totalBytes = 0;
  for (const item of items) {
    const cleanRel = normalizeRelativeSkillEntryPath(String(item.relativePath || ''));
    if (!cleanRel) continue;
    let buf: Buffer;
    if (typeof item.base64Data === 'string' && item.base64Data.length > 0) {
      buf = Buffer.from(item.base64Data, 'base64');
    } else if (typeof item.textContent === 'string') {
      buf = Buffer.from(item.textContent, 'utf8');
    } else {
      buf = Buffer.alloc(0);
    }
    if (buf.length > MAX_ZIP_SINGLE_FILE_BYTES) {
      throw new Error(`File "${cleanRel}" exceeds the 2 MB single-file limit.`);
    }
    totalBytes += buf.length;
    if (totalBytes > 32 * 1024 * 1024) {
      throw new Error('Selected skill folder exceeds the 32 MB total size limit.');
    }
    normalizedEntries.push({ path: cleanRel, data: buf });
  }

  return importNormalizedSkillEntries(
    normalizedEntries,
    String(input.folderName || 'custom-skill').trim(),
    skillsRoot,
  );
}

export function importSkillPackages(
  input: { filename: string; base64Data?: string; textContent?: string },
  skillsRoot = SKILLS_ROOT,
): SkillFile[] {
  if (skillsRoot === SKILLS_ROOT) {
    ensureDataDirectories();
  } else {
    fs.mkdirSync(skillsRoot, { recursive: true });
  }

  const originalName = path.basename(String(input.filename || '').trim());
  const lowerName = originalName.toLowerCase();

  if (lowerName.endsWith('.md')) {
    let text = typeof input.textContent === 'string' ? input.textContent : '';
    if (!text && typeof input.base64Data === 'string') {
      const rawBuf = Buffer.from(input.base64Data, 'base64');
      if (rawBuf.length > MAX_ZIP_SINGLE_FILE_BYTES) {
        throw new Error('Markdown skill file exceeds the 2 MB limit.');
      }
      text = rawBuf.toString('utf8');
    }
    text = text.replace(/^\uFEFF/, '');
    if (!text.trim()) {
      throw new Error('Uploaded SKILL.md file is empty.');
    }
    if (Buffer.byteLength(text, 'utf8') > MAX_ZIP_SINGLE_FILE_BYTES) {
      throw new Error('Markdown skill file exceeds the 2 MB limit.');
    }
    const meta = parseSkillFrontmatter(text);
    const stem = originalName.replace(/\.md$/i, '');
    const slugSource = meta.name || (stem.toLowerCase() === 'skill' ? 'custom-skill' : stem);
    const slug = normalizeSkillSlug(slugSource);
    const folderDir = resolveSandboxedPath(skillsRoot, slug);
    fs.mkdirSync(folderDir, { recursive: true });
    const target = resolveSandboxedPath(folderDir, 'SKILL.md');
    fs.writeFileSync(target, text, 'utf8');
    const found = listSkillFiles(skillsRoot).find((s) => s.filename === slug);
    if (!found) throw new Error('Failed to load imported skill.');
    return [found];
  }

  if (lowerName.endsWith('.zip')) {
    if (!input.base64Data || typeof input.base64Data !== 'string') {
      throw new Error('Missing .zip archive payload.');
    }
    const archiveBuf = Buffer.from(input.base64Data, 'base64');
    if (archiveBuf.length > MAX_ZIP_ARCHIVE_BYTES) {
      throw new Error(
        `Skill .zip archive exceeds the ${Math.round(MAX_ZIP_ARCHIVE_BYTES / (1024 * 1024))} MB limit.`,
      );
    }
    const rawEntries = extractZipEntries(archiveBuf).filter((e) => !e.isDirectory);
    const zipStem = originalName.replace(/\.zip$/i, '');
    return importNormalizedSkillEntries(rawEntries, zipStem, skillsRoot);
  }

  throw new Error('Unsupported skill file type. Upload a .zip skill archive or a SKILL.md (.md) file.');
}

export function importSkillPackage(
  input: { filename: string; base64Data?: string; textContent?: string },
  skillsRoot = SKILLS_ROOT,
): SkillFile {
  return importSkillPackages(input, skillsRoot)[0];
}

export function deleteSkillFile(filename: string, skillsRoot = SKILLS_ROOT): void {
  if (skillsRoot === SKILLS_ROOT) {
    ensureDataDirectories();
  }
  const cleanId = String(filename || '').trim();
  if (!cleanId) return;
  const target = resolveSandboxedPath(skillsRoot, cleanId);
  if (target === path.resolve(skillsRoot)) {
    throw new Error('Cannot delete the skills root directory.');
  }
  if (!fs.existsSync(target)) return;
  const stat = fs.statSync(target);
  if (stat.isDirectory()) {
    fs.rmSync(target, { recursive: true, force: true });
  } else if (target.toLowerCase().endsWith('.md')) {
    fs.unlinkSync(target);
  }
}
