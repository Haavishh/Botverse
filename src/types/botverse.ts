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
  { id: 'terminal', label: 'Sandboxed Inspect', description: 'Read-only workspace inspection commands (ls, cat, wc, grep)' },
  { id: 'memory', label: 'Long-Term Memory', description: 'Store and retrieve project facts via SQLite FTS5' },
  { id: 'delegate', label: 'Agent Delegation', description: 'Hand off sub-tasks to other user-created specialist bots' },
];

export interface Project {
  id: number;
  name: string;
  folder_name: string;
  workspace_path: string;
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

export type BotRoleTier = 'Leader' | 'Subleader' | 'Teammate' | 'Specialist' | 'Custom';

export interface Bot {
  id: number;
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
  last_message_preview?: string;
  last_active_at?: string | null;
  created_at: string;
}

export interface ChatThread {
  id: number;
  bot_id: number;
  project_id: number;
  title: string;
  rolling_summary: string;
  compacted_count: number;
  updated_at: string;
  created_at: string;
}

export interface ToolExecutionRecord {
  tool: string;
  args: Record<string, unknown>;
  result: string;
  status: 'ok' | 'error';
  duration_ms: number;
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
  tools_used: ToolExecutionRecord[];
  attachments: { name: string; mimeType: string; size: number }[];
  model_trace: string;
  created_at: string;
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

export interface MemoryItem {
  id: number;
  project_id: number | null;
  bot_id: number | null;
  fact: string;
  category: string;
  created_at: string;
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

export interface AppSettings {
  theme: 'dark' | 'light';
  verbosity: 'concise' | 'detailed';
  strict_free_only: boolean;
  active_project_id: number | null;
  user_email: string;
  max_output_tokens: number;
  local_max_ram_mb: number;
  local_max_concurrent: number;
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
  plugins: WebhookPlugin[];
  browser?: {
    engine: string;
    installed: boolean;
    binaryPath: string;
    version: string;
  };
  memoryCount: number;
  dbPath: string;
}
