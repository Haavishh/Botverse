const LOCAL_MODEL_EXT_RE = /\.(?:gguf|ggml|bin|safetensors|onnx|modelfile)$/i;
export const MAX_INLINE_MODEL_BYTES = 32 * 1024 * 1024;

export function isLocalModelFileName(name: string): boolean {
  const raw = String(name || '').trim();
  if (!raw) return false;
  const base = raw.split(/[\\/]/).pop() ?? '';
  const lower = base.toLowerCase();
  return lower === 'modelfile' || lower.startsWith('modelfile.') || LOCAL_MODEL_EXT_RE.test(lower);
}

function bytesToBase64(bytes: Uint8Array): string {
  let binary = '';
  const chunk = 0x8000;
  for (let i = 0; i < bytes.length; i += chunk) {
    binary += String.fromCharCode(...bytes.subarray(i, i + chunk));
  }
  return btoa(binary);
}

export function formatByteSize(bytes: number): string {
  if (!bytes || bytes <= 0) return '';
  if (bytes >= 1024 * 1024 * 1024) return `${(bytes / (1024 * 1024 * 1024)).toFixed(2)} GB`;
  if (bytes >= 1024 * 1024) return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  if (bytes >= 1024) return `${Math.round(bytes / 1024)} KB`;
  return `${bytes} B`;
}

export async function readLocalModelFilePayload(
  file: File,
  opts?: { baseUrl?: string; assignBotId?: number | null },
): Promise<{
  filename: string;
  file_size: number;
  base_url?: string;
  assign_bot_id?: number | null;
  source_path?: string;
  header_b64?: string;
  content_b64?: string;
  text_content?: string;
}> {
  const payload: {
    filename: string;
    file_size: number;
    base_url?: string;
    assign_bot_id?: number | null;
    source_path?: string;
    header_b64?: string;
    content_b64?: string;
    text_content?: string;
  } = {
    filename: file.name,
    file_size: Number(file.size || 0),
    base_url: opts?.baseUrl || '',
    assign_bot_id: opts?.assignBotId ?? null,
  };

  const maybePath = (file as File & { path?: string }).path;
  if (typeof maybePath === 'string' && maybePath.trim()) {
    payload.source_path = maybePath;
  }

  const lower = file.name.toLowerCase();
  const isModelfile = lower === 'modelfile' || lower.startsWith('modelfile.') || lower.endsWith('.modelfile');
  if (isModelfile && file.size <= 512 * 1024) {
    payload.text_content = await file.text();
  } else {
    // Only slice the first 64 bytes for GGUF magic validation so multi-GB files never exhaust browser memory
    const headBuf = await file.slice(0, 64).arrayBuffer();
    payload.header_b64 = bytesToBase64(new Uint8Array(headBuf));
    if (!payload.source_path && file.size > 0 && file.size <= MAX_INLINE_MODEL_BYTES) {
      const fullBuf = await file.arrayBuffer();
      payload.content_b64 = bytesToBase64(new Uint8Array(fullBuf));
    }
  }
  return payload;
}
