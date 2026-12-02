import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import type {
  CommonFolderAlias,
  CommonFolderEntry,
  CommonFolderInfo,
  InstalledLibrary,
  LibraryEcosystem,
  OpenSourceLibraryCatalogItem,
  OpenSourceLibraryCategory,
  WorkspaceImportFilePayload,
} from '../src/types/botverse';
import { DATA_ROOT, KNOWLEDGE_ROOT, resolveSandboxedPath } from './sandbox';
import { ensureKnowledgeBases } from './knowledge';
import { validatePublicUrl } from '../src/lib/routing';
import { extractZipEntries } from './zip';

export const SHARED_COMMON_ROOT = path.join(DATA_ROOT, 'shared');

const MAX_IMPORT_FILES = 150;
const MAX_IMPORT_SINGLE_BYTES = 10 * 1024 * 1024;
const MAX_IMPORT_TOTAL_BYTES = 40 * 1024 * 1024;

const MAX_LIB_ARCHIVE_BYTES = 20 * 1024 * 1024;
const MAX_LIB_EXTRACTED_FILES = 400;
const MAX_LIB_EXTRACTED_BYTES = 48 * 1024 * 1024;

const IGNORED_DIRS = new Set([
  'node_modules',
  '.git',
  '__pycache__',
  '.venv',
  'venv',
  '.idea',
  '.vscode',
  '.cache',
  '.next',
  '.DS_Store',
]);

const SENSITIVE_BASENAMES = new Set([
  '.env',
  '.netrc',
  'id_rsa',
  'id_dsa',
  'id_ecdsa',
  'id_ed25519',
  'known_hosts',
  'authorized_keys',
  'credentials',
  'credentials.json',
  'shadow',
  'passwd',
  'api_keys.md',
]);

const SENSITIVE_EXTENSIONS = new Set([
  '.pem',
  '.key',
  '.p12',
  '.pfx',
  '.kdbx',
  '.jks',
  '.keystore',
  '.ppk',
]);

const ALLOWED_REGISTRY_HOSTS = new Set([
  'registry.npmjs.org',
  'pypi.org',
  'files.pythonhosted.org',
  'api.cdnjs.com',
  'cdnjs.cloudflare.com',
  'cdn.jsdelivr.net',
  'data.jsdelivr.com',
]);

export const OPEN_SOURCE_LIBRARY_CATEGORIES: OpenSourceLibraryCategory[] = [
  {
    id: 'web-networking',
    label: 'Web & Networking',
    description:
      'HTTP clients, API callers, and HTML parsers for fetching remote data, querying REST endpoints, and extracting structured content from web pages.',
  },
  {
    id: 'data-parsing',
    label: 'Data, Schemas & Parsing',
    description:
      'Libraries for parsing CSV and YAML files, transforming structured records, and validating data models with strict runtime type checks.',
  },
  {
    id: 'visualization-ui',
    label: 'Charts, Graphics & UI',
    description:
      'Visual toolkits for interactive charts, data-driven SVG graphics, 3D WebGL scenes, interactive maps, and crisp vector icons.',
  },
  {
    id: 'documents-templating',
    label: 'Documents, Math & Formatting',
    description:
      'Renderers and template engines for Markdown, HTML reports, text-to-diagram flowcharts, LaTeX math typesetting, and syntax highlighting.',
  },
  {
    id: 'cli-utilities',
    label: 'Dates, Archives & CLI',
    description:
      'Focused single-purpose utilities for date/time math, .zip archive creation and extraction, and rich formatted terminal output.',
  },
  {
    id: 'mixed',
    label: 'Mixed (Multi-Skill)',
    description:
      'Multi-purpose libraries that bridge several skill domains—combining capabilities across data transforms, AJAX networking, reactive UI state, templating, or symbolic math and code generation.',
    isMixed: true,
  },
];

export const CURATED_OPEN_SOURCE_LIBRARIES: OpenSourceLibraryCatalogItem[] = [
  // Web & Networking
  {
    ecosystem: 'npm',
    name: 'axios',
    category: 'web-networking',
    description: 'Promise-based HTTP client with interceptors and JSON handling for browser and Node.js.',
    license: 'MIT',
  },
  {
    ecosystem: 'pypi',
    name: 'requests',
    category: 'web-networking',
    description: 'Ergonomic synchronous Python HTTP client library for REST APIs and downloads.',
    license: 'Apache-2.0',
  },
  {
    ecosystem: 'pypi',
    name: 'httpx',
    category: 'web-networking',
    description: 'Modern sync and async HTTP/2 client for Python automation and API workflows.',
    license: 'BSD-3-Clause',
  },
  {
    ecosystem: 'pypi',
    name: 'beautifulsoup4',
    category: 'web-networking',
    description: 'HTML and XML parser for reliable structured data extraction from web pages.',
    license: 'MIT',
  },

  // Data, Schemas & Parsing
  {
    ecosystem: 'npm',
    name: 'zod',
    category: 'data-parsing',
    description: 'TypeScript-first schema declaration and runtime data validation library.',
    license: 'MIT',
  },
  {
    ecosystem: 'pypi',
    name: 'pydantic',
    category: 'data-parsing',
    description: 'Fast data validation and settings management driven by Python type hints.',
    license: 'MIT',
  },
  {
    ecosystem: 'npm',
    name: 'papaparse',
    category: 'data-parsing',
    description: 'High-speed CSV parser and serializer for browser and Node.js datasets.',
    license: 'MIT',
  },
  {
    ecosystem: 'pypi',
    name: 'pyyaml',
    category: 'data-parsing',
    description: 'YAML parser and emitter for Python configuration files and structured manifests.',
    license: 'MIT',
  },

  // Charts, Graphics & UI
  {
    ecosystem: 'npm',
    name: 'd3',
    category: 'visualization-ui',
    description: 'Data-driven SVG and canvas engine for custom interactive visualizations.',
    license: 'ISC',
  },
  {
    ecosystem: 'npm',
    name: 'chart.js',
    category: 'visualization-ui',
    description: 'Simple yet flexible HTML5 canvas charting library for standard analytics plots.',
    license: 'MIT',
  },
  {
    ecosystem: 'npm',
    name: 'three',
    category: 'visualization-ui',
    description: '3D WebGL/WebGPU graphics library for interactive scenes and geometry.',
    license: 'MIT',
  },
  {
    ecosystem: 'cdn',
    name: 'leaflet',
    category: 'visualization-ui',
    description: 'Lightweight, mobile-friendly interactive geographic maps library.',
    license: 'BSD-2-Clause',
  },
  {
    ecosystem: 'npm',
    name: 'lucide',
    category: 'visualization-ui',
    description: 'Clean, consistent open-source SVG icon collection.',
    license: 'ISC',
  },

  // Documents, Math & Formatting
  {
    ecosystem: 'npm',
    name: 'marked',
    category: 'documents-templating',
    description: 'Fast, spec-compliant Markdown parser and HTML compiler.',
    license: 'MIT',
  },
  {
    ecosystem: 'pypi',
    name: 'jinja2',
    category: 'documents-templating',
    description: 'Expressive templating engine for generating HTML, reports, and text in Python.',
    license: 'BSD-3-Clause',
  },
  {
    ecosystem: 'npm',
    name: 'mermaid',
    category: 'documents-templating',
    description: 'Markdown-inspired diagram and flowchart renderer for architecture docs.',
    license: 'MIT',
  },
  {
    ecosystem: 'cdn',
    name: 'katex',
    category: 'documents-templating',
    description: 'Fast LaTeX mathematical typesetting renderer for web documents.',
    license: 'MIT',
  },
  {
    ecosystem: 'cdn',
    name: 'highlight.js',
    category: 'documents-templating',
    description: 'Automatic syntax highlighting for 190+ programming languages in the browser.',
    license: 'BSD-3-Clause',
  },

  // Dates, Archives & CLI
  {
    ecosystem: 'npm',
    name: 'dayjs',
    category: 'cli-utilities',
    description: 'Lightweight 2KB immutable date and time parsing and formatting library.',
    license: 'MIT',
  },
  {
    ecosystem: 'npm',
    name: 'jszip',
    category: 'cli-utilities',
    description: 'Create, inspect, and edit .zip archives directly in JavaScript.',
    license: 'MIT',
  },
  {
    ecosystem: 'pypi',
    name: 'rich',
    category: 'cli-utilities',
    description: 'Rich text, tables, progress bars, and formatting for Python terminals.',
    license: 'MIT',
  },

  // Mixed (Multi-Skill) — kept in a separate Mixed tab
  {
    ecosystem: 'npm',
    name: 'lodash',
    category: 'mixed',
    skills: ['Data Transforms', 'Functional Helpers', 'Strings & Objects'],
    description: 'All-in-one utility belt spanning collection transforms, functional pipelines, and string/object helpers.',
    license: 'MIT',
  },
  {
    ecosystem: 'cdn',
    name: 'htmx.org',
    category: 'mixed',
    skills: ['AJAX Networking', 'HTML Templating', 'UI Interactivity'],
    description: 'Combines HTTP networking, server-driven HTML swaps, and interactive UI transitions directly in markup.',
    license: 'BSD-2-Clause',
  },
  {
    ecosystem: 'cdn',
    name: 'alpinejs',
    category: 'mixed',
    skills: ['Reactive State', 'UI Components', 'DOM Transitions'],
    description: 'Blends reactive state binding, event handling, and lightweight component UI behavior inside HTML.',
    license: 'MIT',
  },
  {
    ecosystem: 'pypi',
    name: 'sympy',
    category: 'mixed',
    skills: ['Symbolic Math', 'Code Generation', 'LaTeX Formatting'],
    description: 'Unites symbolic algebra, calculus, code generation, and LaTeX math formatting in pure Python.',
    license: 'BSD-3-Clause',
  },
];

export function ensureSharedCommonFolder(): string {
  fs.mkdirSync(SHARED_COMMON_ROOT, { recursive: true });
  return SHARED_COMMON_ROOT;
}

export function isSensitiveFilename(name: string): boolean {
  const base = path.basename(name).trim().toLowerCase();
  if (!base || base.startsWith('.')) return true;
  if (SENSITIVE_BASENAMES.has(base)) return true;
  if (base.startsWith('.env') || base.includes('id_rsa') || base.includes('id_ed25519')) return true;
  const ext = path.extname(base);
  if (ext && SENSITIVE_EXTENSIONS.has(ext)) return true;
  return false;
}

function getCommonFolderDefs(): Array<{ alias: CommonFolderAlias; label: string; description: string; dir: string }> {
  ensureSharedCommonFolder();
  fs.mkdirSync(KNOWLEDGE_ROOT, { recursive: true });
  const home = os.homedir();
  return [
    {
      alias: 'shared',
      label: 'Shared Common',
      description: 'Cross-workspace shared files & folders accessible to all agents',
      dir: SHARED_COMMON_ROOT,
    },
    {
      alias: 'knowledge',
      label: 'Knowledge Base',
      description: 'Code knowledge DB, general knowledge DB, and local environment info',
      dir: KNOWLEDGE_ROOT,
    },
    {
      alias: 'desktop',
      label: 'Desktop',
      description: 'Standard Desktop folder',
      dir: path.join(home, 'Desktop'),
    },
    {
      alias: 'documents',
      label: 'Documents',
      description: 'Standard Documents folder',
      dir: path.join(home, 'Documents'),
    },
    {
      alias: 'downloads',
      label: 'Downloads',
      description: 'Standard Downloads folder',
      dir: path.join(home, 'Downloads'),
    },
    {
      alias: 'pictures',
      label: 'Pictures',
      description: 'Standard Pictures folder',
      dir: path.join(home, 'Pictures'),
    },
  ];
}

export function listCommonFolders(): CommonFolderInfo[] {
  return getCommonFolderDefs().map((def) => {
    let available = false;
    try {
      available = fs.existsSync(def.dir) && fs.statSync(def.dir).isDirectory();
    } catch {
      available = false;
    }
    return {
      alias: def.alias,
      label: def.label,
      description: def.description,
      path: def.dir,
      available,
    };
  });
}

function resolveCommonFolderRoot(alias: string): string {
  const clean = String(alias || '').trim().toLowerCase();
  if (clean === 'knowledge') {
    ensureKnowledgeBases(false);
  }
  const def = getCommonFolderDefs().find((d) => d.alias === clean);
  if (!def) {
    throw new Error(`Unsupported common folder "${alias}". Allowed: shared, knowledge, desktop, documents, downloads, pictures.`);
  }
  if (!fs.existsSync(def.dir) || !fs.statSync(def.dir).isDirectory()) {
    throw new Error(`Common folder "${def.label}" is not present on this system.`);
  }
  return path.resolve(def.dir);
}

export function listCommonFolderFiles(alias: string, subPath = ''): CommonFolderEntry[] {
  const root = resolveCommonFolderRoot(alias);
  const targetDir = resolveSandboxedPath(root, subPath);
  if (!fs.existsSync(targetDir)) return [];
  const lstat = fs.lstatSync(targetDir);
  if (lstat.isSymbolicLink() || !lstat.isDirectory()) {
    throw new Error('Requested common path is not a readable directory.');
  }

  const entries = fs.readdirSync(targetDir, { withFileTypes: true });
  const results: CommonFolderEntry[] = [];

  for (const entry of entries) {
    if (IGNORED_DIRS.has(entry.name) || isSensitiveFilename(entry.name)) continue;
    const full = path.join(targetDir, entry.name);
    let st: fs.Stats;
    try {
      st = fs.lstatSync(full);
    } catch {
      continue;
    }
    if (st.isSymbolicLink()) continue;
    const relativePath = path.relative(root, full).split(path.sep).join('/');
    results.push({
      name: entry.name,
      relativePath,
      isDirectory: st.isDirectory(),
      size: st.size,
      updatedAt: st.mtime.toISOString(),
    });
  }

  return results.sort((a, b) => {
    if (a.isDirectory !== b.isDirectory) return a.isDirectory ? -1 : 1;
    return a.name.localeCompare(b.name);
  });
}

/**
 * Safely copies a file or folder from an allowlisted common folder into the active project workspace.
 */
export function importFromCommonFolder(
  workspaceDir: string,
  alias: string,
  relPath: string,
  destSubpath = '',
): { importedFiles: string[]; skippedCount: number; totalBytes: number; destination: string } {
  const root = resolveCommonFolderRoot(alias);
  const cleanRel = String(relPath || '').trim();
  if (!cleanRel) {
    throw new Error('Specify a file or folder path inside the common folder to import.');
  }
  const sourcePath = resolveSandboxedPath(root, cleanRel);
  if (!fs.existsSync(sourcePath)) {
    throw new Error(`Item not found in ${alias}: ${cleanRel}`);
  }
  const srcStat = fs.lstatSync(sourcePath);
  if (srcStat.isSymbolicLink()) {
    throw new Error('Symbolic links cannot be imported for security reasons.');
  }
  if (isSensitiveFilename(path.basename(sourcePath))) {
    throw new Error('Hidden or credential files cannot be imported.');
  }

  const destRoot = destSubpath.trim()
    ? resolveSandboxedPath(workspaceDir, destSubpath.trim())
    : path.resolve(workspaceDir);
  fs.mkdirSync(destRoot, { recursive: true });

  const importedFiles: string[] = [];
  let skippedCount = 0;
  let totalBytes = 0;

  const copySingleFile = (srcFile: string, dstFile: string) => {
    const base = path.basename(srcFile);
    if (isSensitiveFilename(base)) {
      skippedCount += 1;
      return;
    }
    const st = fs.lstatSync(srcFile);
    if (st.isSymbolicLink() || !st.isFile()) {
      skippedCount += 1;
      return;
    }
    if (st.size > MAX_IMPORT_SINGLE_BYTES || importedFiles.length >= MAX_IMPORT_FILES || totalBytes + st.size > MAX_IMPORT_TOTAL_BYTES) {
      skippedCount += 1;
      return;
    }
    const safeDst = resolveSandboxedPath(workspaceDir, path.relative(workspaceDir, dstFile));
    fs.mkdirSync(path.dirname(safeDst), { recursive: true });
    fs.copyFileSync(srcFile, safeDst);
    totalBytes += st.size;
    importedFiles.push(path.relative(workspaceDir, safeDst).split(path.sep).join('/'));
  };

  if (srcStat.isFile()) {
    const targetFile = resolveSandboxedPath(destRoot, path.basename(sourcePath));
    copySingleFile(sourcePath, targetFile);
  } else if (srcStat.isDirectory()) {
    const folderName = path.basename(sourcePath);
    const targetFolder = resolveSandboxedPath(destRoot, folderName);
    const walk = (currSrc: string, currDst: string) => {
      if (importedFiles.length >= MAX_IMPORT_FILES) return;
      for (const entry of fs.readdirSync(currSrc, { withFileTypes: true })) {
        if (IGNORED_DIRS.has(entry.name) || isSensitiveFilename(entry.name)) {
          skippedCount += 1;
          continue;
        }
        const nextSrc = path.join(currSrc, entry.name);
        let st: fs.Stats;
        try {
          st = fs.lstatSync(nextSrc);
        } catch {
          skippedCount += 1;
          continue;
        }
        if (st.isSymbolicLink()) {
          skippedCount += 1;
          continue;
        }
        const nextDst = resolveSandboxedPath(currDst, entry.name);
        if (st.isDirectory()) {
          walk(nextSrc, nextDst);
        } else if (st.isFile()) {
          copySingleFile(nextSrc, nextDst);
        }
      }
    };
    walk(sourcePath, targetFolder);
  }

  if (importedFiles.length === 0) {
    throw new Error('No eligible files were imported (check file size limits or hidden file restrictions).');
  }

  return {
    importedFiles,
    skippedCount,
    totalBytes,
    destination: path.relative(workspaceDir, destRoot).split(path.sep).join('/') || '.',
  };
}

/**
 * Sanitize a relative file path from browser file/folder uploads (preserving nested folders safely).
 */
function sanitizeImportRelativePath(rawPath: string): string | null {
  const normalized = String(rawPath || '')
    .replace(/\\/g, '/')
    .replace(/^\/+/, '')
    .trim();
  if (!normalized || normalized.includes('\0')) return null;

  const segments = normalized.split('/').filter(Boolean);
  if (segments.length === 0) return null;

  const safeSegments: string[] = [];
  for (let i = 0; i < segments.length; i++) {
    const seg = segments[i];
    if (seg === '.' || seg === '..') return null;
    if (i < segments.length - 1 && IGNORED_DIRS.has(seg)) return null;
    if (seg.startsWith('.')) return null;
    const cleaned = seg.replace(/[<>:"|?*\x00-\x1f]/g, '_').trim();
    if (!cleaned || cleaned === '.' || cleaned === '..') return null;
    safeSegments.push(cleaned);
  }
  const leaf = safeSegments[safeSegments.length - 1];
  if (isSensitiveFilename(leaf)) return null;
  return safeSegments.join('/');
}

/**
 * Imports universal files and entire folders (text, code, office docs, PDFs, images, archives)
 * into the active sandboxed project workspace.
 */
export function importWorkspaceFilesPayload(
  workspaceDir: string,
  files: WorkspaceImportFilePayload[],
  opts?: { destSubpath?: string; extractZips?: boolean },
): { importedFiles: string[]; skippedCount: number; totalBytes: number } {
  if (!Array.isArray(files) || files.length === 0) {
    throw new Error('No files provided for workspace import.');
  }

  const destBase = opts?.destSubpath?.trim()
    ? resolveSandboxedPath(workspaceDir, opts.destSubpath.trim())
    : path.resolve(workspaceDir);
  fs.mkdirSync(destBase, { recursive: true });

  const importedFiles: string[] = [];
  let skippedCount = 0;
  let totalBytes = 0;

  for (const item of files) {
    if (importedFiles.length >= MAX_IMPORT_FILES) {
      skippedCount += 1;
      continue;
    }
    const safeRel = sanitizeImportRelativePath(item.relativePath);
    if (!safeRel) {
      skippedCount += 1;
      continue;
    }

    let buf: Buffer;
    if (typeof item.base64Data === 'string' && item.base64Data.length > 0) {
      buf = Buffer.from(item.base64Data, 'base64');
    } else if (typeof item.textContent === 'string') {
      buf = Buffer.from(item.textContent, 'utf8');
    } else {
      skippedCount += 1;
      continue;
    }

    if (buf.length > MAX_IMPORT_SINGLE_BYTES || totalBytes + buf.length > MAX_IMPORT_TOTAL_BYTES) {
      skippedCount += 1;
      continue;
    }

    if (opts?.extractZips && safeRel.toLowerCase().endsWith('.zip')) {
      const folderName = path.basename(safeRel, path.extname(safeRel)).replace(/[^a-zA-Z0-9._-]/g, '_') || 'archive';
      const zipDest = resolveSandboxedPath(destBase, folderName);
      const entries = extractZipEntries(buf);
      for (const entry of entries) {
        if (entry.isDirectory) continue;
        if (importedFiles.length >= MAX_IMPORT_FILES) {
          skippedCount += 1;
          continue;
        }
        const entryRel = sanitizeImportRelativePath(entry.path);
        if (!entryRel) {
          skippedCount += 1;
          continue;
        }
        if (entry.data.length > MAX_IMPORT_SINGLE_BYTES || totalBytes + entry.data.length > MAX_IMPORT_TOTAL_BYTES) {
          skippedCount += 1;
          continue;
        }
        const target = resolveSandboxedPath(zipDest, entryRel);
        fs.mkdirSync(path.dirname(target), { recursive: true });
        fs.writeFileSync(target, entry.data);
        totalBytes += entry.data.length;
        importedFiles.push(path.relative(workspaceDir, target).split(path.sep).join('/'));
      }
      continue;
    }

    const target = resolveSandboxedPath(destBase, safeRel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, buf);
    totalBytes += buf.length;
    importedFiles.push(path.relative(workspaceDir, target).split(path.sep).join('/'));
  }

  if (importedFiles.length === 0) {
    throw new Error('No eligible files could be imported (hidden/credential files and oversized files are skipped).');
  }

  return { importedFiles, skippedCount, totalBytes };
}

export function createWorkspaceFolder(workspaceDir: string, relPath: string): { path: string } {
  const clean = String(relPath || '').trim();
  if (!clean) {
    throw new Error('Folder path is required.');
  }
  const target = resolveSandboxedPath(workspaceDir, clean);
  if (target === path.resolve(workspaceDir)) {
    throw new Error('Specify a subfolder name inside the workspace.');
  }
  fs.mkdirSync(target, { recursive: true });
  return { path: path.relative(workspaceDir, target).split(path.sep).join('/') };
}

// ---------------------------------------------------------------------------
// Open-Source Library Search, Download & Safe Extraction (Zero Shell Execution)
// ---------------------------------------------------------------------------

export function validateLibraryName(ecosystem: LibraryEcosystem, rawName: string): string {
  const name = String(rawName || '').trim();
  if (!name || name.length > 100 || name.includes('..') || name.includes('\\')) {
    throw new Error('Invalid library name.');
  }
  if (ecosystem === 'pypi') {
    if (!/^[a-zA-Z0-9]([a-zA-Z0-9._-]*[a-zA-Z0-9])?$/.test(name)) {
      throw new Error(`Invalid PyPI package name: "${name}".`);
    }
    return name.toLowerCase();
  }
  if (!/^(@[a-z0-9-~][a-z0-9-._~]*\/)?[a-z0-9-~][a-z0-9-._~]*$/i.test(name)) {
    throw new Error(`Invalid ${ecosystem} package name: "${name}".`);
  }
  return name.toLowerCase();
}

export function validateLibraryVersion(rawVersion?: string): string {
  const version = String(rawVersion || '').trim();
  if (!version || version.toLowerCase() === 'latest') return '';
  if (!/^[a-zA-Z0-9.+_-]{1,40}$/.test(version) || version.includes('..')) {
    throw new Error(`Invalid version specifier: "${version}".`);
  }
  return version;
}

function assertAllowedRegistryUrl(rawUrl: string): URL {
  const parsed = validatePublicUrl(rawUrl);
  if (!ALLOWED_REGISTRY_HOSTS.has(parsed.hostname.toLowerCase())) {
    throw new Error(`Download blocked: host "${parsed.hostname}" is not an approved open-source registry.`);
  }
  return parsed;
}

async function fetchRegistryJson(rawUrl: string): Promise<Record<string, unknown>> {
  const safeUrl = assertAllowedRegistryUrl(rawUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 18_000);
  try {
    const res = await fetch(safeUrl.toString(), {
      headers: { Accept: 'application/json', 'User-Agent': 'Botverse-LibraryManager/1.0' },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Registry returned HTTP ${res.status} for ${safeUrl.pathname}`);
    }
    return (await res.json()) as Record<string, unknown>;
  } finally {
    clearTimeout(timer);
  }
}

async function fetchRegistryBuffer(rawUrl: string, maxBytes = MAX_LIB_ARCHIVE_BYTES): Promise<Buffer> {
  const safeUrl = assertAllowedRegistryUrl(rawUrl);
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 30_000);
  try {
    const res = await fetch(safeUrl.toString(), {
      headers: { 'User-Agent': 'Botverse-LibraryManager/1.0' },
      signal: controller.signal,
    });
    if (!res.ok) {
      throw new Error(`Download failed with HTTP ${res.status}.`);
    }
    const contentLen = Number(res.headers.get('content-length') || '0');
    if (contentLen > maxBytes) {
      throw new Error(`Archive exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB safety limit.`);
    }
    const arr = await res.arrayBuffer();
    const buf = Buffer.from(arr);
    if (buf.length > maxBytes) {
      throw new Error(`Archive exceeds the ${Math.round(maxBytes / (1024 * 1024))} MB safety limit.`);
    }
    return buf;
  } finally {
    clearTimeout(timer);
  }
}

/**
 * Pure-Node USTAR/PAX .tar.gz extractor with strict path confinement and symlink rejection.
 */
export function extractTarGzEntries(gzBuf: Buffer): Array<{ path: string; data: Buffer }> {
  const tarBuf = zlib.gunzipSync(gzBuf, { maxOutputLength: MAX_LIB_EXTRACTED_BYTES });
  const entries: Array<{ path: string; data: Buffer }> = [];
  let offset = 0;
  let totalBytes = 0;
  let paxPath: string | null = null;

  const readStr = (start: number, len: number): string => {
    const slice = tarBuf.subarray(start, start + len);
    const nul = slice.indexOf(0);
    return slice.subarray(0, nul === -1 ? len : nul).toString('utf8');
  };

  while (offset + 512 <= tarBuf.length) {
    const header = tarBuf.subarray(offset, offset + 512);
    // Two zero blocks denote EOF
    let allZero = true;
    for (let i = 0; i < 512; i++) {
      if (header[i] !== 0) {
        allZero = false;
        break;
      }
    }
    if (allZero) break;

    const rawName = readStr(offset, 100);
    const sizeOct = readStr(offset + 124, 12).trim();
    const typeFlag = String.fromCharCode(header[156] || 48);
    const prefix = readStr(offset + 345, 155);
    const size = parseInt(sizeOct || '0', 8);
    offset += 512;

    if (!Number.isFinite(size) || size < 0 || offset + size > tarBuf.length) {
      throw new Error('Corrupted tar archive header.');
    }

    const data = Buffer.from(tarBuf.subarray(offset, offset + size));
    offset += Math.ceil(size / 512) * 512;

    // PAX extended header for long filenames
    if (typeFlag === 'x' || typeFlag === 'g') {
      const paxText = data.toString('utf8');
      const match = paxText.match(/\d+ path=([^\n]+)\n/);
      if (match) paxPath = match[1];
      continue;
    }
    // GNU LongLink filename
    if (typeFlag === 'L') {
      paxPath = data.toString('utf8').replace(/\0+$/, '');
      continue;
    }

    const fullName = paxPath ?? (prefix ? `${prefix}/${rawName}` : rawName);
    paxPath = null;

    // Only extract regular files ('0' or '\0'); reject symlinks/hardlinks/devices
    if (typeFlag !== '0' && typeFlag !== '\0') {
      continue;
    }

    if (entries.length >= MAX_LIB_EXTRACTED_FILES) {
      break;
    }
    totalBytes += data.length;
    if (totalBytes > MAX_LIB_EXTRACTED_BYTES) {
      throw new Error('Extracted library exceeds maximum uncompressed size limit.');
    }

    entries.push({ path: fullName, data });
  }

  return entries;
}

function stripLeadingArchiveSegment(rawPath: string): string {
  const norm = rawPath.replace(/\\/g, '/').replace(/^\/+/, '');
  const parts = norm.split('/').filter(Boolean);
  if (parts.length <= 1) return parts[0] || '';
  return parts.slice(1).join('/');
}

function libsManifestPath(workspaceDir: string): string {
  return resolveSandboxedPath(workspaceDir, 'libs/libraries.json');
}

export function listWorkspaceLibraries(workspaceDir: string): InstalledLibrary[] {
  const manifestFile = libsManifestPath(workspaceDir);
  if (!fs.existsSync(manifestFile)) return [];
  try {
    const raw = JSON.parse(fs.readFileSync(manifestFile, 'utf8'));
    return Array.isArray(raw) ? (raw as InstalledLibrary[]) : [];
  } catch {
    return [];
  }
}

function saveWorkspaceLibraries(workspaceDir: string, libs: InstalledLibrary[]): void {
  const manifestFile = libsManifestPath(workspaceDir);
  fs.mkdirSync(path.dirname(manifestFile), { recursive: true });
  fs.writeFileSync(manifestFile, JSON.stringify(libs, null, 2), 'utf8');
}

function packageFolderSlug(name: string): string {
  return name.replace(/^@/, '').replace(/\//g, '__').replace(/[^a-zA-Z0-9._-]/g, '_');
}

export async function searchOpenSourceLibraries(
  query: string,
  ecosystem: LibraryEcosystem | 'all' = 'all',
): Promise<OpenSourceLibraryCatalogItem[]> {
  const q = String(query || '').trim().toLowerCase();
  const curatedMatches = CURATED_OPEN_SOURCE_LIBRARIES.filter((item) => {
    if (ecosystem !== 'all' && item.ecosystem !== ecosystem) return false;
    if (!q) return true;
    const catMeta = OPEN_SOURCE_LIBRARY_CATEGORIES.find((c) => c.id === item.category);
    return (
      item.name.toLowerCase().includes(q) ||
      item.description.toLowerCase().includes(q) ||
      (item.category && item.category.toLowerCase().includes(q)) ||
      (catMeta && (catMeta.label.toLowerCase().includes(q) || catMeta.description.toLowerCase().includes(q))) ||
      (item.skills ?? []).some((s) => s.toLowerCase().includes(q))
    );
  });

  if (!q) return curatedMatches;

  const liveResults: OpenSourceLibraryCatalogItem[] = [];
  const seen = new Set<string>();
  const pushUnique = (item: OpenSourceLibraryCatalogItem) => {
    const key = `${item.ecosystem}:${item.name.toLowerCase()}`;
    if (seen.has(key)) return;
    seen.add(key);
    liveResults.push(item);
  };

  if (ecosystem === 'all' || ecosystem === 'npm') {
    try {
      const data = await fetchRegistryJson(
        `https://registry.npmjs.org/-/v1/search?text=${encodeURIComponent(q)}&size=8`,
      );
      const objects = Array.isArray(data.objects) ? data.objects : [];
      for (const obj of objects) {
        const pkg = (obj as { package?: Record<string, unknown> }).package;
        if (!pkg || typeof pkg.name !== 'string') continue;
        pushUnique({
          ecosystem: 'npm',
          name: pkg.name,
          version: typeof pkg.version === 'string' ? pkg.version : undefined,
          description: typeof pkg.description === 'string' ? pkg.description : 'Open-source npm package',
          homepage: typeof (pkg.links as Record<string, unknown> | undefined)?.homepage === 'string'
            ? String((pkg.links as Record<string, unknown>).homepage)
            : undefined,
        });
      }
    } catch {
      // fall back to curated catalog cleanly
    }
  }

  if (ecosystem === 'all' || ecosystem === 'cdn') {
    try {
      const data = await fetchRegistryJson(
        `https://api.cdnjs.com/libraries?search=${encodeURIComponent(q)}&fields=description,version,homepage&limit=6`,
      );
      const results = Array.isArray(data.results) ? data.results : [];
      for (const item of results) {
        const rec = item as Record<string, unknown>;
        if (typeof rec.name !== 'string') continue;
        pushUnique({
          ecosystem: 'cdn',
          name: rec.name,
          version: typeof rec.version === 'string' ? rec.version : undefined,
          description: typeof rec.description === 'string' ? rec.description : 'Browser-ready open-source CDN library',
          homepage: typeof rec.homepage === 'string' ? rec.homepage : undefined,
        });
      }
    } catch {
      // ignore CDN search errors
    }
  }

  if (ecosystem === 'all' || ecosystem === 'pypi') {
    // Exact PyPI lookup for typed package name
    if (/^[a-zA-Z0-9]([a-zA-Z0-9._-]*[a-zA-Z0-9])?$/.test(q)) {
      try {
        const data = await fetchRegistryJson(`https://pypi.org/pypi/${encodeURIComponent(q)}/json`);
        const info = (data.info ?? {}) as Record<string, unknown>;
        if (typeof info.name === 'string') {
          pushUnique({
            ecosystem: 'pypi',
            name: info.name,
            version: typeof info.version === 'string' ? info.version : undefined,
            description: typeof info.summary === 'string' ? info.summary : 'Open-source Python package on PyPI',
            license: typeof info.license === 'string' ? info.license.slice(0, 48) : undefined,
            homepage: typeof info.home_page === 'string' ? info.home_page : undefined,
          });
        }
      } catch {
        // not an exact PyPI match; curated matches still included below
      }
    }
  }

  for (const item of curatedMatches) pushUnique(item);
  return liveResults.slice(0, 16);
}

/**
 * Downloads and safely extracts an open-source library from npm, PyPI, or cdnjs/jsDelivr
 * into `<workspace>/libs/<ecosystem>/<package>/` with zero shell execution.
 */
export async function downloadOpenSourceLibrary(
  workspaceDir: string,
  params: { ecosystem: LibraryEcosystem; name: string; version?: string },
): Promise<InstalledLibrary> {
  const ecosystem = params.ecosystem;
  if (ecosystem !== 'npm' && ecosystem !== 'pypi' && ecosystem !== 'cdn') {
    throw new Error('Ecosystem must be "npm", "pypi", or "cdn".');
  }
  const pkgName = validateLibraryName(ecosystem, params.name);
  const reqVersion = validateLibraryVersion(params.version);

  const installRel = `libs/${ecosystem}/${packageFolderSlug(pkgName)}`;
  const destDir = resolveSandboxedPath(workspaceDir, installRel);

  let resolvedVersion = reqVersion || 'latest';
  let description = '';
  let license = 'Open Source';
  let homepage = '';
  let filesToWrite: Array<{ relPath: string; data: Buffer }> = [];

  if (ecosystem === 'npm') {
    const encodedName = pkgName.startsWith('@')
      ? `@${encodeURIComponent(pkgName.slice(1).split('/')[0])}%2F${encodeURIComponent(pkgName.slice(1).split('/')[1] || '')}`
      : encodeURIComponent(pkgName);
    const metaUrl = reqVersion
      ? `https://registry.npmjs.org/${encodedName}/${encodeURIComponent(reqVersion)}`
      : `https://registry.npmjs.org/${encodedName}/latest`;
    const meta = await fetchRegistryJson(metaUrl);
    resolvedVersion = String(meta.version || resolvedVersion);
    description = String(meta.description || '');
    license = typeof meta.license === 'string' ? meta.license : 'MIT';
    homepage = typeof meta.homepage === 'string' ? meta.homepage : `https://www.npmjs.com/package/${pkgName}`;
    const dist = (meta.dist ?? {}) as Record<string, unknown>;
    const tarballUrl = String(dist.tarball || '');
    if (!tarballUrl) {
      throw new Error(`No tarball download URL found for npm package "${pkgName}".`);
    }
    const tgzBuf = await fetchRegistryBuffer(tarballUrl);
    const extracted = extractTarGzEntries(tgzBuf);
    filesToWrite = extracted
      .map((e) => ({ relPath: stripLeadingArchiveSegment(e.path), data: e.data }))
      .filter((e) => Boolean(e.relPath));
  } else if (ecosystem === 'pypi') {
    const metaUrl = reqVersion
      ? `https://pypi.org/pypi/${encodeURIComponent(pkgName)}/${encodeURIComponent(reqVersion)}/json`
      : `https://pypi.org/pypi/${encodeURIComponent(pkgName)}/json`;
    const meta = await fetchRegistryJson(metaUrl);
    const info = (meta.info ?? {}) as Record<string, unknown>;
    resolvedVersion = String(info.version || resolvedVersion);
    description = String(info.summary || '');
    license = typeof info.license === 'string' && info.license.trim() ? info.license.trim().slice(0, 48) : 'Open Source';
    homepage = typeof info.home_page === 'string' && info.home_page ? info.home_page : `https://pypi.org/project/${pkgName}/`;

    const urls = Array.isArray(meta.urls) ? (meta.urls as Array<Record<string, unknown>>) : [];
    const wheel =
      urls.find((u) => u.packagetype === 'bdist_wheel' && String(u.filename || '').includes('none-any.whl')) ||
      urls.find((u) => u.packagetype === 'bdist_wheel');
    const sdist = urls.find((u) => u.packagetype === 'sdist' && String(u.filename || '').endsWith('.tar.gz'));
    const chosen = wheel || sdist;
    if (!chosen || typeof chosen.url !== 'string') {
      throw new Error(`No downloadable wheel or source archive found on PyPI for "${pkgName}".`);
    }
    const archiveBuf = await fetchRegistryBuffer(chosen.url);
    if (String(chosen.filename || '').endsWith('.whl') || String(chosen.filename || '').endsWith('.zip')) {
      const zipEntries = extractZipEntries(archiveBuf);
      filesToWrite = zipEntries
        .filter((e) => !e.isDirectory)
        .map((e) => ({ relPath: e.path, data: e.data }));
    } else {
      const tarEntries = extractTarGzEntries(archiveBuf);
      filesToWrite = tarEntries
        .map((e) => ({ relPath: stripLeadingArchiveSegment(e.path), data: e.data }))
        .filter((e) => Boolean(e.relPath));
    }
  } else {
    // CDN ecosystem: try cdnjs first, then jsDelivr npm bundle
    let downloadedFromCdnjs = false;
    try {
      const meta = await fetchRegistryJson(`https://api.cdnjs.com/libraries/${encodeURIComponent(pkgName)}`);
      if (typeof meta.latest === 'string' && meta.latest.startsWith('https://')) {
        resolvedVersion = reqVersion || String(meta.version || 'latest');
        description = String(meta.description || '');
        license = typeof meta.license === 'string' ? meta.license : 'Open Source';
        homepage = typeof meta.homepage === 'string' ? meta.homepage : `https://cdnjs.com/libraries/${pkgName}`;
        const assetUrl = reqVersion && typeof meta.filename === 'string'
          ? `https://cdnjs.cloudflare.com/ajax/libs/${encodeURIComponent(pkgName)}/${encodeURIComponent(reqVersion)}/${meta.filename}`
          : String(meta.latest);
        const assetBuf = await fetchRegistryBuffer(assetUrl);
        const filename = path.basename(new URL(assetUrl).pathname) || `${pkgName}.min.js`;
        filesToWrite = [{ relPath: filename, data: assetBuf }];
        downloadedFromCdnjs = true;
      }
    } catch {
      downloadedFromCdnjs = false;
    }

    if (!downloadedFromCdnjs) {
      const verSuffix = reqVersion ? `@${encodeURIComponent(reqVersion)}` : '';
      const bundleUrl = `https://cdn.jsdelivr.net/npm/${pkgName}${verSuffix}`;
      const assetBuf = await fetchRegistryBuffer(bundleUrl);
      const safeFile = `${packageFolderSlug(pkgName)}.bundle.js`;
      filesToWrite = [{ relPath: safeFile, data: assetBuf }];
      description = description || `Browser-ready CDN bundle from jsDelivr for ${pkgName}`;
      homepage = homepage || `https://www.jsdelivr.com/package/npm/${pkgName}`;
    }
  }

  if (filesToWrite.length === 0) {
    throw new Error(`Archive for "${pkgName}" contained no extractable files.`);
  }

  fs.rmSync(destDir, { recursive: true, force: true });
  fs.mkdirSync(destDir, { recursive: true });

  let writtenCount = 0;
  let writtenBytes = 0;
  const entryFiles: string[] = [];

  for (const f of filesToWrite) {
    if (writtenCount >= MAX_LIB_EXTRACTED_FILES) break;
    const normRel = f.relPath.replace(/\\/g, '/').replace(/^\/+/, '');
    if (!normRel || normRel.includes('..') || normRel.includes('\0')) continue;
    if (writtenBytes + f.data.length > MAX_LIB_EXTRACTED_BYTES) break;

    const target = resolveSandboxedPath(destDir, normRel);
    fs.mkdirSync(path.dirname(target), { recursive: true });
    fs.writeFileSync(target, f.data);
    writtenCount += 1;
    writtenBytes += f.data.length;

    const workspaceRel = path.relative(workspaceDir, target).split(path.sep).join('/');
    if (
      entryFiles.length < 6 &&
      (/\.(m?js|cjs|ts|d\.ts|py|css|md)$/i.test(normRel) || normRel === 'package.json')
    ) {
      entryFiles.push(workspaceRel);
    }
  }

  const record: InstalledLibrary = {
    id: `${ecosystem}:${pkgName}`,
    ecosystem,
    name: pkgName,
    version: resolvedVersion,
    description,
    license,
    homepage,
    installPath: installRel,
    fileCount: writtenCount,
    totalBytes: writtenBytes,
    entryFiles,
    installedAt: new Date().toISOString(),
  };

  const existing = listWorkspaceLibraries(workspaceDir).filter((l) => l.id !== record.id);
  saveWorkspaceLibraries(workspaceDir, [record, ...existing]);
  return record;
}

export function removeWorkspaceLibrary(
  workspaceDir: string,
  ecosystem: LibraryEcosystem,
  rawName: string,
): InstalledLibrary[] {
  const pkgName = validateLibraryName(ecosystem, rawName);
  const installRel = `libs/${ecosystem}/${packageFolderSlug(pkgName)}`;
  const destDir = resolveSandboxedPath(workspaceDir, installRel);
  if (fs.existsSync(destDir)) {
    fs.rmSync(destDir, { recursive: true, force: true });
  }
  const remaining = listWorkspaceLibraries(workspaceDir).filter((l) => l.id !== `${ecosystem}:${pkgName}`);
  saveWorkspaceLibraries(workspaceDir, remaining);
  return remaining;
}
