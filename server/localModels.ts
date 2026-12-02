import { execFile } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { promisify } from 'node:util';
import type { DiscoveredLocalModel, GpuProfile, LocalModelImportResult } from '../src/types/botverse';
import { createProvider, getSettings, listBots, listProviders, updateBot, updateProvider } from './db';
import { buildLocalAiGpuOptions, detectGpuProfile } from './gpu';
import { ensureDataDirectories, MODELS_ROOT, resolveSandboxedPath } from './sandbox';
import { getVaultOllamaBaseUrl } from './vault';

const execFileAsync = promisify(execFile);

const ALLOWED_MODEL_EXTENSIONS = new Set(['.gguf', '.ggml', '.bin', '.safetensors', '.onnx', '.modelfile']);
export const MAX_INLINE_MODEL_UPLOAD_BYTES = 32 * 1024 * 1024;

const QUANT_RE = /(?:^|[-_.])((?:IQ[1-4]_(?:XXS|XS|S|M|NL)|Q[2-8]_[01K](?:_[SML]|_XS|_XXS)?|F16|F32|BF16|FP16|INT4|INT8))(?:$|[-_.])/i;
const PARAM_RE = /(?:^|[-_.])(\d+(?:\.\d+)?[bBmM])(?:$|[-_.])/;

export interface LocalModelManifestEntry {
  model_id: string;
  label: string;
  safe_filename: string;
  format: string;
  quantization: string;
  parameter_size: string;
  file_size: number;
  base_url: string;
  saved_model_path: string;
  modelfile_path: string;
  runtime_status: LocalModelImportResult['runtime_status'];
  updated_at: string;
}

export function validateLocalEndpointUrl(rawUrl: string): string {
  const cleaned = String(rawUrl || '').trim();
  if (!cleaned) return 'http://127.0.0.1:11434/v1';
  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new Error('Local model endpoint must be a valid http:// or https:// URL.');
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new Error('Local model endpoint must use http:// or https://.');
  }
  const host = parsed.hostname.toLowerCase().replace(/^\[|\]$/g, '');
  if (host === '169.254.169.254' || host.startsWith('169.254.')) {
    throw new Error('Link-local metadata addresses are not permitted.');
  }
  return cleaned.replace(/\/+$/, '');
}

export function sanitizeModelFilename(rawName: string): string {
  const base = path.posix.basename(String(rawName || '').replace(/\\/g, '/')).trim();
  if (!base || base.includes('\0')) {
    throw new Error('A valid model filename is required.');
  }
  const cleaned = base.replace(/[^a-zA-Z0-9._-]/g, '_').replace(/^\.+/, '');
  if (!cleaned) {
    throw new Error('Model filename must contain alphanumeric characters.');
  }
  return cleaned.slice(0, 160);
}

export function isSupportedLocalModelFilename(filename: string): boolean {
  const base = path.posix.basename(String(filename || '').replace(/\\/g, '/'));
  const lower = base.toLowerCase();
  if (lower === 'modelfile' || lower.startsWith('modelfile.')) return true;
  return ALLOWED_MODEL_EXTENSIONS.has(path.extname(lower));
}

export function slugifyModelId(raw: string): string {
  const slug = String(raw || '')
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9._:-]+/g, '-')
    .replace(/-{2,}/g, '-')
    .replace(/^[-.]+|[-.]+$/g, '');
  return (slug || 'local-model').slice(0, 80);
}

export function parseLocalModelFilename(opts: {
  filename: string;
  fileSize?: number;
  headerBytes?: Buffer | null;
  modelfileText?: string | null;
}): {
  safe_filename: string;
  label: string;
  model_id: string;
  format: string;
  quantization: string;
  parameter_size: string;
  file_size: number;
  gguf_valid: boolean | null;
  from_ref: string;
} {
  const safeName = sanitizeModelFilename(opts.filename);
  const lower = safeName.toLowerCase();
  if (!isSupportedLocalModelFilename(safeName)) {
    throw new Error('Unsupported model file. Drop a .gguf, .ggml, .bin, .safetensors, .onnx, or Ollama Modelfile.');
  }

  const isModelfile = lower === 'modelfile' || lower.startsWith('modelfile.') || lower.endsWith('.modelfile');
  const ext = isModelfile ? '.modelfile' : path.extname(lower);
  const format = ext.replace(/^\./, '');
  let stem = !isModelfile && ext ? safeName.slice(0, -ext.length) : safeName;

  let fromRef = '';
  if (isModelfile && opts.modelfileText) {
    for (const line of opts.modelfileText.split(/\r?\n/)) {
      const m = line.match(/^\s*FROM\s+(.+?)\s*$/i);
      if (m) {
        fromRef = m[1].trim().replace(/^['"]|['"]$/g, '');
        break;
      }
    }
    if (fromRef) {
      const refName = path.posix.basename(fromRef.replace(/\\/g, '/'));
      const refExt = path.extname(refName);
      stem = (refExt ? refName.slice(0, -refExt.length) : refName) || stem;
    }
  }

  const quantMatch = stem.match(QUANT_RE);
  const quantization = quantMatch ? quantMatch[1].toUpperCase() : '';
  const paramMatch = stem.match(PARAM_RE);
  const parameterSize = paramMatch ? paramMatch[1].toUpperCase() : '';

  let ggufValid: boolean | null = null;
  if (format === 'gguf' && opts.headerBytes && opts.headerBytes.length >= 4) {
    ggufValid = opts.headerBytes.subarray(0, 4).toString('ascii') === 'GGUF';
  }

  let displayCore = stem;
  if (quantization) {
    const escapedQuant = quantization.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    displayCore = displayCore.replace(new RegExp(`[-_.]${escapedQuant}(?=$|[-_.])`, 'i'), '');
  }
  displayCore = displayCore.replace(/[-_]+/g, ' ').trim();
  const prettyTokens = displayCore
    .split(/\s+/)
    .filter(Boolean)
    .map((tok) => {
      if (/^\d+(?:\.\d+)?[bBmM]$/.test(tok)) return tok.toUpperCase();
      if (tok === tok.toLowerCase() && tok.length > 2) return tok[0].toUpperCase() + tok.slice(1);
      return tok;
    });
  const prettyName = prettyTokens.join(' ') || 'Local Model';
  const label = (quantization ? `${prettyName} (${quantization})` : prettyName).slice(0, 80);
  const modelId = slugifyModelId(stem);

  return {
    safe_filename: safeName,
    label,
    model_id: modelId,
    format,
    quantization,
    parameter_size: parameterSize,
    file_size: Math.max(0, Math.floor(Number(opts.fileSize) || 0)),
    gguf_valid: ggufValid,
    from_ref: fromRef,
  };
}

function getManifestPath(): string {
  ensureDataDirectories();
  return path.join(MODELS_ROOT, 'manifest.json');
}

export function loadLocalModelManifest(): Record<string, LocalModelManifestEntry> {
  const manifestPath = getManifestPath();
  if (!fs.existsSync(manifestPath)) return {};
  try {
    const parsed = JSON.parse(fs.readFileSync(manifestPath, 'utf8'));
    return parsed && typeof parsed === 'object' ? (parsed as Record<string, LocalModelManifestEntry>) : {};
  } catch {
    return {};
  }
}

export function saveLocalModelManifest(entries: Record<string, LocalModelManifestEntry>): void {
  const manifestPath = getManifestPath();
  fs.mkdirSync(path.dirname(manifestPath), { recursive: true });
  fs.writeFileSync(manifestPath, JSON.stringify(entries, null, 2), 'utf8');
}

export function getLocalModelManifestEntry(modelId: string): LocalModelManifestEntry | null {
  const manifest = loadLocalModelManifest();
  return manifest[String(modelId || '').trim()] ?? null;
}

export function buildOllamaModelfile(fromTarget: string, numCtx: number, gpuProfile?: GpuProfile): string {
  const prof = gpuProfile ?? detectGpuProfile();
  const gpuOpts = buildLocalAiGpuOptions(4096, numCtx, prof);
  const lines = [`FROM ${fromTarget}`, `PARAMETER num_ctx ${Number(gpuOpts.num_ctx ?? numCtx)}`];
  if (typeof gpuOpts.num_gpu === 'number') {
    lines.push(`PARAMETER num_gpu ${gpuOpts.num_gpu}`);
  }
  return `${lines.join('\n')}\n`;
}

function ollamaRootFromBaseUrl(baseUrl: string): string {
  const clean = baseUrl.replace(/\/+$/, '');
  return clean.endsWith('/v1') ? clean.slice(0, -3) : clean;
}

async function probeJson(url: string, timeoutMs = 1800): Promise<{ ok: boolean; data: unknown }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetch(url, { signal: controller.signal });
    if (!res.ok) return { ok: false, data: null };
    const data = await res.json();
    return { ok: true, data };
  } catch {
    return { ok: false, data: null };
  } finally {
    clearTimeout(timer);
  }
}

async function tryRegisterInOllama(
  ollamaRoot: string,
  modelId: string,
  modelfileContent: string,
  ggufPath?: string,
): Promise<{ ok: boolean; message: string }> {
  const probe = await probeJson(`${ollamaRoot}/api/tags`, 1500);
  if (!probe.ok) return { ok: false, message: '' };
  const payload: Record<string, unknown> = {
    name: modelId,
    model: modelId,
    stream: false,
    ...(ggufPath ? { from: ggufPath } : {}),
    ...(modelfileContent ? { modelfile: modelfileContent } : {}),
  };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), 20_000);
  try {
    const res = await fetch(`${ollamaRoot}/api/create`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      signal: controller.signal,
      body: JSON.stringify(payload),
    });
    if (res.ok) {
      return { ok: true, message: `Registered '${modelId}' directly in local Ollama (${ollamaRoot}).` };
    }
    return { ok: false, message: `Ollama create returned HTTP ${res.status}.` };
  } catch (err) {
    return { ok: false, message: err instanceof Error ? err.message : 'Ollama create skipped.' };
  } finally {
    clearTimeout(timer);
  }
}

export async function findLlamaCliBinary(): Promise<string | null> {
  const candidates = ['llama-cli', 'llama-cpp', 'llamafile'];
  const pathDirs = (process.env.PATH || '').split(path.delimiter).filter(Boolean);
  for (const bin of candidates) {
    for (const dir of pathDirs) {
      const full = path.join(dir, bin);
      try {
        fs.accessSync(full, fs.constants.X_OK);
        return full;
      } catch {
        // continue
      }
    }
  }
  return null;
}

export async function discoverLocalModels(opts?: {
  ollamaBaseUrl?: string;
  llamaServerUrl?: string;
}): Promise<{
  models: DiscoveredLocalModel[];
  modelsDir: string;
  ollamaOnline: boolean;
  llamaServerOnline: boolean;
  llamaCliAvailable: boolean;
}> {
  ensureDataDirectories();
  const existingIds = new Set(
    listProviders()
      .filter((p) => p.provider_type === 'local')
      .map((p) => p.model_id.trim().toLowerCase()),
  );
  const discovered: DiscoveredLocalModel[] = [];
  const seen = new Set<string>();

  const ollamaClean = validateLocalEndpointUrl(opts?.ollamaBaseUrl || getVaultOllamaBaseUrl() || 'http://127.0.0.1:11434/v1');
  const ollamaRoot = ollamaRootFromBaseUrl(ollamaClean);
  const ollamaProbe = await probeJson(`${ollamaRoot}/api/tags`, 1800);
  if (ollamaProbe.ok && ollamaProbe.data && typeof ollamaProbe.data === 'object') {
    const modelsList = (ollamaProbe.data as { models?: Array<Record<string, unknown>> }).models ?? [];
    for (const m of modelsList) {
      const mid = String(m.name || m.model || '').trim();
      if (!mid) continue;
      const key = `ollama:${mid.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      const details = (m.details as Record<string, unknown> | undefined) ?? {};
      discovered.push({
        model_id: mid,
        label: `Ollama · ${mid}`,
        runtime: 'ollama',
        base_url: `${ollamaRoot}/v1`,
        size_bytes: Number(m.size ?? 0),
        quantization: String(details.quantization_level ?? ''),
        parameter_size: String(details.parameter_size ?? ''),
        already_registered: existingIds.has(mid.toLowerCase()),
      });
    }
  }

  const llamaClean = validateLocalEndpointUrl(opts?.llamaServerUrl || 'http://127.0.0.1:8080/v1');
  const llamaProbe = await probeJson(`${llamaClean}/models`, 1500);
  if (llamaProbe.ok && llamaProbe.data && typeof llamaProbe.data === 'object') {
    const items = (llamaProbe.data as { data?: Array<Record<string, unknown>> }).data ?? [];
    for (const m of items) {
      const mid = String(m.id || '').trim();
      if (!mid) continue;
      const key = `llama-server:${mid.toLowerCase()}`;
      if (seen.has(key)) continue;
      seen.add(key);
      discovered.push({
        model_id: mid,
        label: `llama.cpp · ${path.basename(mid, path.extname(mid))}`,
        runtime: 'llama-server',
        base_url: llamaClean,
        size_bytes: 0,
        already_registered: existingIds.has(mid.toLowerCase()),
      });
    }
  }

  const manifest = loadLocalModelManifest();
  for (const [mid, meta] of Object.entries(manifest)) {
    const key = `local-file:${mid.toLowerCase()}`;
    if (seen.has(key)) continue;
    seen.add(key);
    discovered.push({
      model_id: mid,
      label: meta.label || mid,
      runtime: 'local-file',
      base_url: meta.base_url || ollamaClean,
      size_bytes: meta.file_size || 0,
      quantization: meta.quantization || '',
      parameter_size: meta.parameter_size || '',
      source_path: meta.saved_model_path || '',
      already_registered: existingIds.has(mid.toLowerCase()),
    });
  }

  return {
    models: discovered,
    modelsDir: MODELS_ROOT,
    ollamaOnline: ollamaProbe.ok,
    llamaServerOnline: llamaProbe.ok,
    llamaCliAvailable: Boolean(await findLlamaCliBinary()),
  };
}

export async function importLocalModel(payload: {
  filename?: string;
  source_path?: string;
  file_size?: number;
  header_b64?: string;
  content_b64?: string;
  text_content?: string;
  label?: string;
  model_id?: string;
  base_url?: string;
  assign_bot_id?: number | null;
}): Promise<LocalModelImportResult> {
  ensureDataDirectories();
  const sourcePathRaw = String(payload.source_path || '').trim();
  const filenameRaw = String(payload.filename || '').trim() || (sourcePathRaw ? path.basename(sourcePathRaw) : '');
  if (!filenameRaw) {
    throw new Error('Drop a local model file (.gguf, .ggml, .bin, .safetensors, or Modelfile).');
  }

  let fileSize = Math.max(0, Math.floor(Number(payload.file_size) || 0));
  let headerBytes: Buffer | null = null;
  if (payload.header_b64 && typeof payload.header_b64 === 'string') {
    try {
      headerBytes = Buffer.from(payload.header_b64.slice(0, 256), 'base64').subarray(0, 64);
    } catch {
      headerBytes = null;
    }
  }

  let contentBytes: Buffer | null = null;
  if (typeof payload.content_b64 === 'string' && payload.content_b64.trim()) {
    const buf = Buffer.from(payload.content_b64, 'base64');
    if (buf.length > MAX_INLINE_MODEL_UPLOAD_BYTES) {
      throw new Error('Inline model upload exceeds 32 MB. Drop multi-GB GGUFs by reference or register with Ollama.');
    }
    contentBytes = buf;
    if (!headerBytes) headerBytes = buf.subarray(0, 64);
    if (!fileSize) fileSize = buf.length;
  } else if (typeof payload.text_content === 'string' && payload.text_content.trim()) {
    contentBytes = Buffer.from(payload.text_content, 'utf8');
    if (!fileSize) fileSize = contentBytes.length;
  }

  let resolvedDiskPath = '';
  if (sourcePathRaw) {
    const candidate = path.resolve(sourcePathRaw);
    try {
      const stat = fs.statSync(candidate);
      if (stat.isFile() && isSupportedLocalModelFilename(path.basename(candidate))) {
        resolvedDiskPath = candidate;
        if (!fileSize) fileSize = stat.size;
        if (!headerBytes) {
          const fd = fs.openSync(candidate, 'r');
          const buf = Buffer.alloc(64);
          const bytesRead = fs.readSync(fd, buf, 0, 64, 0);
          fs.closeSync(fd);
          headerBytes = buf.subarray(0, bytesRead);
        }
      }
    } catch {
      // source path not directly accessible on server host
    }
  }

  const lowerName = path.basename(filenameRaw).toLowerCase();
  const modelfileText =
    contentBytes && (lowerName === 'modelfile' || lowerName.startsWith('modelfile.') || lowerName.endsWith('.modelfile'))
      ? contentBytes.toString('utf8')
      : null;

  const meta = parseLocalModelFilename({
    filename: filenameRaw,
    fileSize,
    headerBytes,
    modelfileText,
  });

  if (meta.format === 'gguf' && meta.gguf_valid === false) {
    throw new Error(`"${meta.safe_filename}" does not have a valid GGUF binary header.`);
  }

  const label = String(payload.label || '').trim().slice(0, 80) || meta.label;
  const modelId = payload.model_id ? slugifyModelId(payload.model_id) : meta.model_id;
  const settings = getSettings();
  const gpuProfile = detectGpuProfile({ gpuMode: settings.gpu_mode });
  const endpointUrl = validateLocalEndpointUrl(
    String(payload.base_url || getVaultOllamaBaseUrl() || 'http://127.0.0.1:11434/v1'),
  );

  let savedModelPath = resolvedDiskPath;
  if (contentBytes && meta.format !== 'modelfile') {
    const dest = resolveSandboxedPath(MODELS_ROOT, meta.safe_filename);
    fs.writeFileSync(dest, contentBytes);
    savedModelPath = dest;
  }

  const fromTarget = savedModelPath || meta.from_ref || `./${meta.safe_filename}`;
  const numCtx = settings.local_max_ram_mb <= 4096 ? 4096 : 8192;
  const modelfileBody =
    modelfileText && modelfileText.trim()
      ? modelfileText
      : buildOllamaModelfile(fromTarget, numCtx, gpuProfile);
  const modelfileDest = resolveSandboxedPath(MODELS_ROOT, `${slugifyModelId(modelId)}.Modelfile`);
  fs.writeFileSync(modelfileDest, modelfileBody, 'utf8');

  let runtimeStatus: LocalModelImportResult['runtime_status'] = 'registered_pending_runtime';
  let runtimeMessage = `Saved "${label}" (${modelId}). Start Ollama and run: ollama create ${modelId} -f "${modelfileDest}"`;

  const ollamaRoot = ollamaRootFromBaseUrl(endpointUrl);
  const ollamaProbe = await probeJson(`${ollamaRoot}/api/tags`, 1500);
  if (ollamaProbe.ok && ollamaProbe.data && typeof ollamaProbe.data === 'object') {
    const installed = new Set(
      ((ollamaProbe.data as { models?: Array<Record<string, unknown>> }).models ?? []).map((m) =>
        String(m.name || m.model || '').trim().toLowerCase(),
      ),
    );
    if (installed.has(modelId.toLowerCase()) || installed.has(`${modelId.toLowerCase()}:latest`)) {
      runtimeStatus = 'ollama_ready';
      runtimeMessage = `Connected "${modelId}" to running Ollama (${endpointUrl}).`;
    } else if (savedModelPath || modelfileText) {
      const reg = await tryRegisterInOllama(ollamaRoot, modelId, modelfileBody, savedModelPath || undefined);
      if (reg.ok) {
        runtimeStatus = 'ollama_registered';
        runtimeMessage = reg.message;
      } else {
        runtimeStatus = 'ollama_ready';
        runtimeMessage = `Ollama is running at ${ollamaRoot}. To load this GGUF file, run: ollama create ${modelId} -f "${modelfileDest}"`;
      }
    }
  } else {
    const llamaProbe = await probeJson(`${endpointUrl}/models`, 1200);
    if (llamaProbe.ok) {
      runtimeStatus = 'llama_server_ready';
      runtimeMessage = `Connected "${label}" to running llama.cpp server (${endpointUrl}).`;
    } else if (savedModelPath && (await findLlamaCliBinary())) {
      runtimeStatus = 'llama_cli_ready';
      runtimeMessage = `Registered "${label}" for direct local llama-cli inference (${savedModelPath}).`;
    }
  }

  const manifest = loadLocalModelManifest();
  manifest[modelId] = {
    model_id: modelId,
    label,
    safe_filename: meta.safe_filename,
    format: meta.format,
    quantization: meta.quantization,
    parameter_size: meta.parameter_size,
    file_size: meta.file_size,
    base_url: endpointUrl,
    saved_model_path: savedModelPath,
    modelfile_path: modelfileDest,
    runtime_status: runtimeStatus,
    updated_at: new Date().toISOString(),
  };
  saveLocalModelManifest(manifest);

  const existing = listProviders().find(
    (p) => p.provider_type === 'local' && p.model_id.toLowerCase() === modelId.toLowerCase(),
  );
  const provider = existing
    ? (updateProvider(existing.id, {
        label,
        base_url: endpointUrl,
        enabled: true,
        is_free: true,
      }) ?? existing)
    : createProvider({
        label,
        provider_type: 'local',
        env_var_name: '',
        base_url: endpointUrl,
        model_id: modelId,
        daily_cap: 10000,
        max_tokens: 0,
        is_free: true,
        priority: 9,
      });

  let assignedBot = null;
  if (payload.assign_bot_id !== undefined && payload.assign_bot_id !== null && Number.isFinite(Number(payload.assign_bot_id))) {
    assignedBot = updateBot(Number(payload.assign_bot_id), { provider_id: provider.id });
  }

  return {
    provider,
    providers: listProviders(),
    bot: assignedBot,
    bots: listBots(),
    model_id: modelId,
    label,
    format: meta.format,
    quantization: meta.quantization,
    parameter_size: meta.parameter_size,
    file_size: meta.file_size,
    gguf_valid: meta.gguf_valid,
    modelfile_path: modelfileDest,
    saved_model_path: savedModelPath,
    runtime_status: runtimeStatus,
    runtime_message: runtimeMessage,
    assigned_bot_id: assignedBot ? assignedBot.id : null,
  };
}

export async function runLlamaCliCompletion(opts: {
  ggufPath: string;
  systemInstruction: string;
  history: Array<{ role: 'user' | 'assistant'; content: string }>;
  userPrompt: string;
  numCtx: number;
  maxTokens: number;
  gpuProfile?: GpuProfile;
}): Promise<string> {
  const binary = await findLlamaCliBinary();
  if (!binary) {
    throw new Error('llama-cli binary not found on PATH.');
  }
  const resolved = path.resolve(opts.ggufPath);
  const ext = path.extname(resolved).toLowerCase();
  if (!fs.existsSync(resolved) || !fs.statSync(resolved).isFile() || (ext !== '.gguf' && ext !== '.ggml')) {
    throw new Error(`Local GGUF model file not found: ${opts.ggufPath}`);
  }

  const gpuOpts = buildLocalAiGpuOptions(4096, opts.numCtx, opts.gpuProfile);
  const ngl = typeof gpuOpts.num_gpu === 'number' ? gpuOpts.num_gpu : 0;

  const parts = [`System:\n${opts.systemInstruction.trim()}\n`];
  for (const m of opts.history.slice(-6)) {
    parts.push(`${m.role === 'user' ? 'User' : 'Assistant'}:\n${m.content.trim()}\n`);
  }
  parts.push(`User:\n${opts.userPrompt.trim()}\nAssistant:\n`);
  const fullPrompt = parts.join('\n');

  const nPredict = Math.max(64, Math.min(4096, Math.floor(opts.maxTokens || 512)));
  const args = [
    '-m',
    resolved,
    '-c',
    String(Math.max(512, Math.floor(opts.numCtx || 2048))),
    '-n',
    String(nPredict),
    '-ngl',
    String(ngl),
    '--no-display-prompt',
    '-p',
    fullPrompt,
  ];
  const { stdout } = await execFileAsync(binary, args, { timeout: 90_000, maxBuffer: 8 * 1024 * 1024 });
  return stdout.trim() || 'Local model completed without text output.';
}
