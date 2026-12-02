import type { WorkspaceImportFilePayload } from '../types/botverse';

const SKIP_SEGMENTS = new Set(['node_modules', '.git', '__pycache__', '.venv', 'venv', '.DS_Store']);

const TEXT_EXTENSIONS = new Set([
  '.txt', '.md', '.markdown', '.rst', '.csv', '.tsv', '.json', '.jsonl', '.xml', '.yaml', '.yml',
  '.toml', '.ini', '.cfg', '.conf', '.log', '.sql', '.graphql', '.gql',
  '.js', '.jsx', '.mjs', '.cjs', '.ts', '.tsx', '.py', '.java', '.kt', '.swift',
  '.c', '.h', '.cpp', '.hpp', '.cc', '.cs', '.go', '.rs', '.rb', '.php', '.lua', '.r', '.dart',
  '.sh', '.bash', '.zsh', '.ps1', '.bat', '.cmd',
  '.html', '.htm', '.css', '.scss', '.sass', '.less', '.svg', '.vue', '.svelte', '.astro',
  '.gitignore', '.editorconfig', '.dockerignore',
]);

export function isLikelyTextFile(file: File): boolean {
  if (file.type.startsWith('text/') || file.type === 'application/json' || file.type === 'application/xml' || file.type === 'image/svg+xml') {
    return true;
  }
  const lower = file.name.toLowerCase();
  if (lower === 'dockerfile' || lower === 'makefile' || lower === 'readme' || lower === 'license') {
    return true;
  }
  const dot = lower.lastIndexOf('.');
  return dot >= 0 && TEXT_EXTENSIONS.has(lower.slice(dot));
}

export function arrayBufferToBase64(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  const chunk = 0x8000;
  let binary = '';
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

/**
 * Converts a FileList or File[] (including nested folders via webkitRelativePath)
 * into WorkspaceImportFilePayload[] ready for POST /api/projects/:id/import-files.
 */
export async function prepareWorkspaceImportFiles(
  fileList: FileList | File[],
  maxFiles = 120,
  maxSingleBytes = 8 * 1024 * 1024,
): Promise<{ payload: WorkspaceImportFilePayload[]; skipped: number }> {
  const files = Array.from(fileList);
  const payload: WorkspaceImportFilePayload[] = [];
  let skipped = 0;

  for (const file of files) {
    if (payload.length >= maxFiles) {
      skipped += 1;
      continue;
    }
    const rawRel = (file as File & { webkitRelativePath?: string }).webkitRelativePath || file.name;
    const segments = rawRel.replace(/\\/g, '/').split('/').filter(Boolean);
    if (segments.length === 0 || segments.some((s) => SKIP_SEGMENTS.has(s) || s.startsWith('.'))) {
      skipped += 1;
      continue;
    }
    if (file.size > maxSingleBytes) {
      skipped += 1;
      continue;
    }

    const relativePath = segments.join('/');
    if (isLikelyTextFile(file)) {
      const textContent = await file.text();
      payload.push({
        relativePath,
        textContent,
        mimeType: file.type || 'text/plain',
      });
    } else {
      const buf = await file.arrayBuffer();
      payload.push({
        relativePath,
        base64Data: arrayBufferToBase64(buf),
        mimeType: file.type || 'application/octet-stream',
      });
    }
  }

  return { payload, skipped };
}
