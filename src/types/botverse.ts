export type AvatarState = 'idle' | 'working' | 'waiting';
export type BotStatusState = AvatarState | 'error';

export type BotToolId =
  | 'files'
  | 'web_search'
  | 'fetch_url'
  | 'browser'
  | 'python_eval'
  | 'terminal'
  | 'memory'
  | 'delegate';

export const ALL_BOT_TOOLS: { id: BotToolId; label: string; description: string }[] = [
  { id: 'files', label: 'Workspace Files', description: 'List, read, and write files inside the active project folder' },
  { id: 'web_search', label: 'Web Research', description: 'Real-time search grounding for current documentation and facts' },
  { id: 'fetch_url', label: 'Fetch URL', description: 'Extract clean text from public web documentation pages' },
  { id: 'browser', label: 'Virtual Browser (Lightpanda)', description: 'Headless JS-capable browser with DOM selectors and structured extraction' },
  { id: 'python_eval', label: 'Math & Logic Eval', description: 'AST-checked math, statistics, and expression evaluation' },
  { id: 'terminal', label: '3-Terminal Pool & Queue', description: '3 sandboxed bot terminals with automatic failover and FIFO queue' },
  { id: 'memory', label: 'Long-Term Memory', description: 'Store and retrieve project facts via SQLite FTS5' },
  { id: 'delegate', label: 'Agent Delegation', description: 'Hand off sub-tasks to other user-created specialist bots' },
];

export interface Project {
  id: number;
  name: string;
  folder_name: string;
  workspace_path: string;
  custom_path?: string;
  is_custom_location?: boolean;
  folder_exists?: boolean;
  created_at: string;
}

export interface ProjectDeletionPreview {
  projectId: number;
  name: string;
  folderName: string;
  workspacePath: string;
  isCustomLocation: boolean;
  folderExists: boolean;
  botCount: number;
  messageCount: number;
  memoryCount: number;
  terminalHistoryCount: number;
  terminalSummaryCount: number;
  searchHistoryCount: number;
  cronJobCount: number;
  activeTaskCount: number;
  diskFileCount: number;
  diskFolderCount: number;
}

export type SearchHistoryScope = 'memory' | 'agents' | 'libraries' | 'web' | 'terminal';

export interface SearchHistoryEntry {
  id: number;
  project_id: number | null;
  scope: SearchHistoryScope | string;
  query: string;
  result_count: number;
  created_at: string;
}

export interface ProviderProfile {
  id: number;
  label: string;
  provider_type: 'gemini' | 'openai_compat' | 'local';
  env_var_name: string;
  base_url: string;
  model_id: string;
  daily_cap: number;
  max_tokens?: number;
  used_today: number;
  last_reset_date: string;
  cooldown_until: number;
  is_free: boolean;
  priority: number;
  enabled: boolean;
  configured_on_server?: boolean;
  key_hint?: string;
  created_at: string;
}

export type VaultProviderId = 'gemini' | 'openrouter' | 'groq' | 'ollama';

export interface VaultEntryStatus {
  provider: VaultProviderId;
  label: string;
  description: string;
  is_local: boolean;
  configured: boolean;
  masked_hint: string;
  base_url: string;
  default_base_url: string;
  updated_at: string | null;
}

import type { AgentPersonalityId } from '../lib/personalities';

export type BotRoleTier = 'Leader' | 'Subleader' | 'Teammate' | 'Specialist' | 'Custom';

export interface Bot {
  id: number;
  project_id: number;
  name: string;
  description: string;
  system_prompt: string;
  personality?: AgentPersonalityId;
  provider_id: number | null;
  model_override?: string;
  pending_provider_id?: number | null;
  pending_model_override?: string | null;
  has_pending_switch?: boolean;
  tools: BotToolId[];
  accent_hue: number;
  avatar_seed: number;
  role_tier: string;
  team_label: string;
  last_message_preview?: string;
  last_active_at?: string | null;
  created_at: string;
}

export interface ProjectGovernance {
  project_id: number;
  leader_bot_id: number | null;
  governance_mode: 'leader_controlled' | 'designated_bot' | 'collaborative';
  designated_bot_id: number | null;
  leader_rules: string;
  strict_leader_gate: boolean;
  helper_bot_id: number | null;
  helper_scope_mode: 'entire_project' | 'specific_range';
  helper_range_bot_ids: number[];
  updated_at?: string;
}

export interface TeamWorkTurnEntry {
  turn: number;
  max_turns: number;
  speaker_bot_id: number;
  speaker_bot_name: string;
  role_tier: string;
  delegated_to_bot_name?: string | null;
  helper_bot_id?: number | null;
  helper_bot_name?: string | null;
  helper_note?: string;
  content: string;
  model_trace: string;
  message_id?: number;
  created_at: string;
}

export interface TeamWorkRun {
  id: number;
  project_id: number;
  chat_id: number;
  goal: string;
  status: 'running' | 'paused' | 'done' | 'stopped' | 'error';
  control_signal: 'run' | 'pause' | 'stop';
  current_turn: number;
  max_turns: number;
  active_speaker_bot_id: number | null;
  active_speaker_bot_name?: string | null;
  helper_bot_id?: number | null;
  helper_bot_name?: string | null;
  turns: TeamWorkTurnEntry[];
  created_at: string;
  updated_at: string;
}

export interface ChatThread {
  id: number;
  bot_id: number;
  project_id: number;
  title: string;
  rolling_summary: string;
  handover_summary?: string;
  last_handover_at?: string | null;
  compacted_count: number;
  updated_at: string;
  created_at: string;
}

export interface ToolExecutionRecord {
  tool: string;
  args: Record<string, unknown>;
  result: string;
  status: 'ok' | 'error' | 'running';
  duration_ms: number;
  deferred?: boolean;
}

export interface MessageAttachment {
  name: string;
  mimeType: string;
  size: number;
  textContent?: string;
  base64Data?: string;
}

export interface ChatMessage {
  id: number;
  chat_id: number;
  role: 'user' | 'assistant';
  sender_bot_id: number | null;
  sender_bot_name: string | null;
  content: string;
  content_deferred?: boolean;
  team_turn_summary?: {
    turn?: number;
    max_turns?: number;
    role_tier?: string;
    delegated_to_bot_name?: string | null;
    helper_bot_name?: string | null;
  } | null;
  tools_used: ToolExecutionRecord[];
  attachments: { name: string; mimeType: string; size: number }[];
  model_trace: string;
  selected_tier?: 'trivial' | 'standard' | 'deep' | '';
  active_tools?: string[];
  routed_model?: string;
  created_at: string;
}

export interface CrossBotTurnHandoff {
  turn: number;
  max_turns: number;
  speaker_bot_id: number;
  speaker_bot_name: string;
  role_tier: string;
  delegated_to_bot_name?: string | null;
  helper_bot_name?: string | null;
  created_at: string;
}

export interface MessageTraceDetails {
  message: ChatMessage;
  teamWorkContext: {
    runId: number;
    goal: string;
    status: TeamWorkRun['status'];
    turn: number;
    maxTurns: number;
    roleTier: string;
    delegatedToBotName: string | null;
    helperBotId: number | null;
    helperBotName: string | null;
    previousTurn: CrossBotTurnHandoff | null;
    nextTurn: CrossBotTurnHandoff | null;
  } | null;
  peerExchanges: {
    messageId: number;
    createdAt: string;
    senderBotId: number | null;
    senderBotName: string;
    peerBotName: string;
    taskText: string;
    replyText: string;
    peerModelTrace: string;
    status: ToolExecutionRecord['status'];
    durationMs: number;
  }[];
}

export interface ActiveTaskInboxNote {
  text: string;
  at: string;
}

export interface ActiveTask {
  id: number;
  bot_id: number;
  bot_name?: string;
  chat_id: number;
  project_id: number;
  goal: string;
  status: 'running' | 'done' | 'stopped' | 'error';
  progress_note: string;
  control_signal: 'run' | 'stop';
  inbox_notes: ActiveTaskInboxNote[];
  result: string;
  model_trace: string;
  created_at: string;
  updated_at: string;
}

export interface BulkProcessAgentResult {
  botId: number;
  botName: string;
  roleTier: string;
  teamLabel: string;
  accentHue: number;
  avatarSeed: number;
  status: 'running' | 'ok' | 'error';
  content: string;
  error?: string;
  providerLabel: string;
  modelTrace: string;
  toolsUsed: ToolExecutionRecord[];
  durationMs: number;
  wordCount: number;
  chatId: number | null;
}

export interface BulkProcessRun {
  runId: string;
  prompt: string;
  projectId: number;
  attachments: { name: string; mimeType: string; size: number }[];
  saveToThreads: boolean;
  createdAt: string;
  totalDurationMs: number;
  results: BulkProcessAgentResult[];
}

export interface BulkProcessResponse extends BulkProcessRun {
  providers: ProviderProfile[];
  bots: Bot[];
  memoryCount: number;
}

export interface MemoryItem {
  id: number;
  project_id: number | null;
  project_name?: string;
  folder_name?: string;
  bot_id: number | null;
  fact: string;
  category: string;
  created_at: string;
}

export interface MemoryProjectDistributionItem {
  project_id: number | null;
  project_name: string;
  folder_name: string;
  entry_count: number;
  indexed_chars: number;
  category_count: number;
  share_pct: number;
}

export interface MemoryDistributionSummary {
  total_indexed: number;
  folder_count: number;
  buckets: MemoryProjectDistributionItem[];
}

export interface ScheduledJob {
  id: number;
  bot_id: number;
  bot_name?: string;
  project_id: number;
  title: string;
  prompt: string;
  schedule_type: 'once' | 'interval';
  interval_minutes: number;
  next_run_at: string;
  last_run_at: string | null;
  last_output: string;
  enabled: boolean;
  created_at: string;
}

export interface SkillFile {
  filename: string;
  slug?: string;
  title: string;
  description?: string;
  source_type?: 'folder' | 'file';
  subfolders?: string[];
  files?: string[];
  content: string;
  updated_at: string;
}

export interface WebhookPlugin {
  id: number;
  name: string;
  description: string;
  webhook_url: string;
  method: 'GET' | 'POST';
  enabled: boolean;
  created_at: string;
}

export interface WorkspaceFileEntry {
  name: string;
  relativePath: string;
  isDirectory: boolean;
  size: number;
  updatedAt: string;
}

export type CommonFolderAlias = 'shared' | 'knowledge' | 'desktop' | 'documents' | 'downloads' | 'pictures';

export interface CommonFolderInfo {
  alias: CommonFolderAlias;
  label: string;
  description: string;
  path: string;
  available: boolean;
}

export interface CommonFolderEntry {
  name: string;
  relativePath: string;
  isDirectory: boolean;
  size: number;
  updatedAt: string;
}

export interface WorkspaceImportFilePayload {
  relativePath: string;
  textContent?: string;
  base64Data?: string;
  mimeType?: string;
}

export type LibraryEcosystem = 'npm' | 'pypi' | 'cdn';

export type LibraryCategoryId =
  | 'web-networking'
  | 'data-parsing'
  | 'visualization-ui'
  | 'documents-templating'
  | 'cli-utilities'
  | 'mixed';

export interface OpenSourceLibraryCategory {
  id: LibraryCategoryId;
  label: string;
  description: string;
  isMixed?: boolean;
}

export interface OpenSourceLibraryCatalogItem {
  ecosystem: LibraryEcosystem;
  name: string;
  version?: string;
  description: string;
  license?: string;
  homepage?: string;
  category?: LibraryCategoryId;
  skills?: string[];
}

export interface InstalledLibrary {
  id: string;
  ecosystem: LibraryEcosystem;
  name: string;
  version: string;
  description: string;
  license: string;
  homepage: string;
  installPath: string;
  fileCount: number;
  totalBytes: number;
  entryFiles: string[];
  installedAt: string;
}

export interface TerminalSlotState {
  id: 1 | 2 | 3;
  name: string;
  status: 'idle' | 'busy';
  cwd: string;
  activeBotName: string | null;
  activeCommand: string | null;
  startedAt: string | null;
  lastBotName: string | null;
  lastCommand: string | null;
  lastOutput: string;
  lastError: string | null;
  lastFinishedAt: string | null;
  lastDurationMs: number;
  runCount: number;
}

export interface TerminalQueueEntry {
  id: string;
  position: number;
  botName: string;
  command: string;
  preferredTerminal: number | null;
  enqueuedAt: string;
}

export interface TerminalHistoryEntry {
  id: string;
  terminalId: 1 | 2 | 3;
  bootId?: number;
  isCurrentBoot?: boolean;
  dayKey?: string;
  cwd?: string;
  botName: string;
  command: string;
  output: string;
  error: string | null;
  queuedMs: number;
  durationMs: number;
  finishedAt: string;
}

export interface TerminalBootSummary {
  id: number;
  projectId: number;
  bootId: number;
  summaryDate: string;
  bootStartedAt: string;
  commandCount: number;
  errorCount: number;
  bullets: string[];
  summaryMarkdown: string;
  createdAt: string;
}

export interface TerminalPoolSnapshot {
  projectId: number;
  slotCount: number;
  busyCount: number;
  idleCount: number;
  queueLength: number;
  currentBootId: number;
  currentBootStartedAt: string;
  savedHistoryCount: number;
  slots: TerminalSlotState[];
  queue: TerminalQueueEntry[];
  history: TerminalHistoryEntry[];
  bootSummaries: TerminalBootSummary[];
}

export interface TerminalRunResult {
  terminalId: 1 | 2 | 3;
  terminalName: string;
  command: string;
  output: string;
  cwd: string;
  queued: boolean;
  queuedMs: number;
  durationMs: number;
  snapshot: TerminalPoolSnapshot;
}

export type GpuMode = 'auto' | 'hardware' | 'software';

export interface DetectedGpuCard {
  card: string;
  vendor: string;
  device_id: string;
  driver: string;
  kind: 'integrated' | 'discrete' | 'software';
  name: string;
  boot_vga: boolean;
  legacy_igpu: boolean;
  supports_compute: boolean;
}

export interface GpuProfile {
  platform: string;
  gpu_mode: GpuMode;
  has_integrated_gpu: boolean;
  has_discrete_gpu: boolean;
  has_render_node: boolean;
  selected_name: string;
  selected_vendor: string;
  selected_driver: string;
  selected_kind: 'integrated' | 'discrete' | 'software';
  accel_mode: 'full-igpu' | 'gl-igpu-safe' | 'full-discrete' | 'gl-discrete-safe' | 'full-hardware' | 'software';
  supports_compute: boolean;
  legacy_igpu: boolean;
  cards: DetectedGpuCard[];
}

export interface DiscoveredLocalModel {
  model_id: string;
  label: string;
  runtime: 'ollama' | 'llama-server' | 'local-file';
  base_url: string;
  size_bytes: number;
  quantization?: string;
  parameter_size?: string;
  source_path?: string;
  already_registered?: boolean;
}

export interface LocalModelImportResult {
  provider: ProviderProfile;
  providers: ProviderProfile[];
  bot?: Bot | null;
  bots?: Bot[];
  model_id: string;
  label: string;
  format: string;
  quantization: string;
  parameter_size: string;
  file_size: number;
  gguf_valid: boolean | null;
  modelfile_path: string;
  saved_model_path: string;
  runtime_status:
    | 'ollama_registered'
    | 'ollama_ready'
    | 'llama_server_ready'
    | 'llama_cli_ready'
    | 'registered_pending_runtime';
  runtime_message: string;
  assigned_bot_id: number | null;
}

export interface AgentMetricRecord {
  id: number;
  project_id: number;
  bot_id: number | null;
  bot_name: string;
  provider_id: number | null;
  provider_label: string;
  model_id: string;
  source: 'chat' | 'bulk' | 'routine' | 'delegate';
  latency_ms: number;
  prompt_tokens: number;
  completion_tokens: number;
  total_tokens: number;
  tokens_estimated: boolean;
  tools_count: number;
  status: 'ok' | 'error';
  created_at: string;
}

export interface AgentConfigEfficiencyItem {
  configKey: string;
  botId: number | null;
  botName: string;
  providerLabel: string;
  modelId: string;
  runs: number;
  okRuns: number;
  errorCount: number;
  avgLatencyMs: number;
  minLatencyMs: number;
  maxLatencyMs: number;
  avgPromptTokens: number;
  avgCompletionTokens: number;
  avgTotalTokens: number;
  totalTokens: number;
  tokensPerSec: number;
  msPer100Tokens: number;
  toolsCount: number;
  efficiencyScore: number;
  isMostEfficient: boolean;
}

export interface AgentMetricsTrendPoint {
  id: number;
  createdAt: string;
  label: string;
  botId: number | null;
  botName: string;
  providerLabel: string;
  modelId: string;
  source: 'chat' | 'bulk' | 'routine' | 'delegate';
  latencyMs: number;
  promptTokens: number;
  completionTokens: number;
  totalTokens: number;
  tokensEstimated: boolean;
  toolsCount: number;
  status: 'ok' | 'error';
}

export interface ProjectAgentMetricsSummary {
  projectId: number;
  projectName: string;
  days: number | null;
  summary: {
    totalRuns: number;
    okRuns: number;
    errorCount: number;
    errorRatePct: number;
    avgLatencyMs: number;
    p95LatencyMs: number;
    totalPromptTokens: number;
    totalCompletionTokens: number;
    totalTokens: number;
    avgTokensPerRun: number;
    tokensPerSec: number;
    mostEfficientBot: {
      botName: string;
      modelId: string;
      providerLabel: string;
      avgLatencyMs: number;
      avgTotalTokens: number;
      tokensPerSec: number;
    } | null;
  };
  byBot: AgentConfigEfficiencyItem[];
  trends: AgentMetricsTrendPoint[];
}

export type WorkspaceBackground = 'default' | 'midnight' | 'emerald' | 'warm' | 'grid' | 'custom';
export type FontFamilyPreset = 'default' | 'inter' | 'space' | 'serif' | 'mono' | 'system';

export interface AppSettings {
  theme: 'dark' | 'light';
  workspace_bg?: WorkspaceBackground;
  workspace_bg_color?: string;
  font_family?: FontFamilyPreset;
  verbosity: 'concise' | 'detailed';
  strict_free_only: boolean;
  active_project_id: number | null;
  user_email: string;
  max_output_tokens: number;
  local_max_ram_mb: number;
  local_max_concurrent: number;
  gpu_mode?: GpuMode;
  sound_effects?: boolean;
  sound_volume?: number;
  local_fast_answer?: boolean;
  first_launch_completed?: boolean;
  first_launch_completed_at?: string;
}

export interface OnboardingAnswers {
  userName?: string;
  userEmail?: string;
  primaryGoal: string;
  preferredStack?: string;
  experienceLevel?: string;
  hardwareProfile?: string;
  routingPreference?: string;
  notes?: string;
}

export interface OnboardingSubmission {
  id: number;
  recipient: string;
  answers: OnboardingAnswers;
  compiled_subject: string;
  compiled_text: string;
  compiled_markdown: string;
  delivery_status: 'queued' | 'sent' | 'failed';
  delivery_transport: string;
  delivery_error: string;
  sent_at: string | null;
  created_at: string;
}

export interface BootstrapPayload {
  projects: Project[];
  bots: Bot[];
  providers: ProviderProfile[];
  vault?: VaultEntryStatus[];
  vaultPath?: string;
  settings: AppSettings;
  jobs: ScheduledJob[];
  skills: SkillFile[];
  skillsDir?: string;
  modelsDir?: string;
  knowledgeDir?: string;
  plugins: WebhookPlugin[];
  browser?: {
    engine: string;
    installed: boolean;
    binaryPath: string;
    version: string;
  };
  gpu?: GpuProfile;
  memoryCount: number;
  dbPath: string;
}
