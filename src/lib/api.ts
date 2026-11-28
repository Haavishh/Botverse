import type {
  ActiveTask,
  AppSettings,
  Bot,
  BotToolId,
  BootstrapPayload,
  ChatMessage,
  ChatThread,
  MemoryItem,
  MessageAttachment,
  Project,
  ProviderProfile,
  ScheduledJob,
  SkillFile,
  WebhookPlugin,
  WorkspaceFileEntry,
} from '../types/botverse';

async function apiJson<T>(url: string, init?: RequestInit): Promise<T> {
  const res = await fetch(url, {
    headers: { 'Content-Type': 'application/json', ...(init?.headers ?? {}) },
    ...init,
  });
  const data = (await res.json().catch(() => ({}))) as { error?: string } & T;
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

export const botverseApi = {
  bootstrap: () => apiJson<BootstrapPayload>('/api/bootstrap'),
  updateSettings: (partial: Partial<AppSettings>) =>
    apiJson<AppSettings>('/api/settings', { method: 'PATCH', body: JSON.stringify(partial) }),

  createProject: (name: string) =>
    apiJson<Project>('/api/projects', { method: 'POST', body: JSON.stringify({ name }) }),
  renameProject: (projectId: number, name: string) =>
    apiJson<Project>(`/api/projects/${projectId}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  listProjectFiles: (projectId: number, subpath = '') =>
    apiJson<{ files: WorkspaceFileEntry[]; workspacePath: string }>(
      `/api/projects/${projectId}/files?subpath=${encodeURIComponent(subpath)}`,
    ),
  readProjectFile: (projectId: number, filePath: string) =>
    apiJson<{ path: string; content: string }>(
      `/api/projects/${projectId}/file?path=${encodeURIComponent(filePath)}`,
    ),
  writeProjectFile: (projectId: number, filePath: string, content: string) =>
    apiJson<{ path: string; bytes: number }>(`/api/projects/${projectId}/file`, {
      method: 'POST',
      body: JSON.stringify({ path: filePath, content }),
    }),

  createBot: (input: {
    name: string;
    description: string;
    system_prompt: string;
    provider_id: number | null;
    tools: BotToolId[];
    accent_hue: number;
  }) => apiJson<Bot>('/api/bots', { method: 'POST', body: JSON.stringify(input) }),
  updateBot: (
    id: number,
    input: Partial<{
      name: string;
      description: string;
      system_prompt: string;
      provider_id: number | null;
      tools: BotToolId[];
      accent_hue: number;
    }>,
  ) => apiJson<Bot>(`/api/bots/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
  deleteBot: (id: number) => apiJson<{ ok: boolean }>(`/api/bots/${id}`, { method: 'DELETE' }),

  createProvider: (input: {
    label: string;
    provider_type: 'gemini' | 'openai_compat' | 'local';
    env_var_name: string;
    base_url: string;
    model_id: string;
    daily_cap: number;
    is_free: boolean;
    priority: number;
  }) => apiJson<ProviderProfile>('/api/providers', { method: 'POST', body: JSON.stringify(input) }),
  updateProvider: (id: number, input: Partial<ProviderProfile>) =>
    apiJson<ProviderProfile>(`/api/providers/${id}`, { method: 'PATCH', body: JSON.stringify(input) }),
  deleteProvider: (id: number) => apiJson<{ ok: boolean }>(`/api/providers/${id}`, { method: 'DELETE' }),
  testProvider: (id: number) =>
    apiJson<{ ok: boolean; latencyMs: number; message: string }>(`/api/providers/${id}/test`, { method: 'POST' }),

  loadBotChat: (botId: number, projectId: number) =>
    apiJson<{ activeChat: ChatThread; threads: ChatThread[]; messages: ChatMessage[]; activeTask?: ActiveTask | null }>(
      `/api/chats?botId=${botId}&projectId=${projectId}`,
    ),
  createNewChat: (botId: number, projectId: number) =>
    apiJson<{ activeChat: ChatThread; threads: ChatThread[]; messages: ChatMessage[]; activeTask?: ActiveTask | null }>(
      '/api/chats',
      {
        method: 'POST',
        body: JSON.stringify({ botId, projectId }),
      },
    ),
  loadChatMessages: (chatId: number) =>
    apiJson<{ messages: ChatMessage[]; activeTask?: ActiveTask | null }>(`/api/chats/${chatId}/messages`),
  sendChatMessage: (chatId: number, botId: number, projectId: number, prompt: string, attachments: MessageAttachment[]) =>
    apiJson<{
      userMessage: ChatMessage;
      assistantMessage: ChatMessage;
      routedBot: Bot;
      activeTask?: ActiveTask | null;
      background?: boolean;
      providers: ProviderProfile[];
      bots: Bot[];
      memoryCount: number;
    }>(`/api/chats/${chatId}/send`, {
      method: 'POST',
      body: JSON.stringify({ botId, projectId, prompt, attachments }),
    }),
  pollChatTasks: (chatId: number) =>
    apiJson<{
      messages: ChatMessage[];
      activeTask: ActiveTask | null;
      tasks: ActiveTask[];
      providers: ProviderProfile[];
      memoryCount: number;
    }>(`/api/chats/${chatId}/tasks`),
  stopChatTask: (taskId: number) =>
    apiJson<{ task: ActiveTask | null; activeTask: ActiveTask | null }>(`/api/tasks/${taskId}/stop`, {
      method: 'POST',
    }),

  searchMemories: (q = '') =>
    apiJson<{ memories: MemoryItem[]; total: number }>(`/api/memories?q=${encodeURIComponent(q)}`),
  addMemory: (fact: string, category: string, projectId: number | null) =>
    apiJson<{ memory: MemoryItem; total: number }>('/api/memories', {
      method: 'POST',
      body: JSON.stringify({ fact, category, project_id: projectId }),
    }),
  deleteMemory: (id: number) => apiJson<{ ok: boolean; total: number }>(`/api/memories/${id}`, { method: 'DELETE' }),

  createJob: (input: {
    bot_id: number;
    project_id: number;
    title: string;
    prompt: string;
    schedule_type: 'once' | 'interval';
    interval_minutes: number;
  }) => apiJson<ScheduledJob>('/api/jobs', { method: 'POST', body: JSON.stringify(input) }),
  toggleJob: (id: number, enabled: boolean) =>
    apiJson<{ jobs: ScheduledJob[] }>(`/api/jobs/${id}`, { method: 'PATCH', body: JSON.stringify({ enabled }) }),
  runJobNow: (id: number) =>
    apiJson<{ jobs: ScheduledJob[]; output: string }>(`/api/jobs/${id}/run`, { method: 'POST' }),
  deleteJob: (id: number) => apiJson<{ ok: boolean }>(`/api/jobs/${id}`, { method: 'DELETE' }),

  listSkills: () => apiJson<{ skills: SkillFile[]; skillsDir: string }>('/api/skills'),
  saveSkill: (filename: string, content: string) =>
    apiJson<{ skill: SkillFile; skills: SkillFile[]; skillsDir?: string }>('/api/skills', {
      method: 'POST',
      body: JSON.stringify({ filename, content }),
    }),
  importSkill: (payload: { filename: string; base64Data?: string; textContent?: string }) =>
    apiJson<{ skill: SkillFile; importedCount?: number; skills: SkillFile[]; skillsDir?: string }>('/api/skills/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  importSkillFiles: (payload: {
    folderName?: string;
    files: Array<{ relativePath: string; base64Data?: string; textContent?: string }>;
  }) =>
    apiJson<{ skill: SkillFile; importedCount?: number; skills: SkillFile[]; skillsDir?: string }>(
      '/api/skills/import-files',
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  deleteSkill: (filename: string) =>
    apiJson<{ ok: boolean; skills: SkillFile[]; skillsDir?: string }>(`/api/skills/${encodeURIComponent(filename)}`, {
      method: 'DELETE',
    }),

  createPlugin: (input: { name: string; description: string; webhook_url: string; method: 'GET' | 'POST' }) =>
    apiJson<WebhookPlugin>('/api/plugins', { method: 'POST', body: JSON.stringify(input) }),
  deletePlugin: (id: number) => apiJson<{ ok: boolean }>(`/api/plugins/${id}`, { method: 'DELETE' }),

  createBackup: () =>
    apiJson<{ filename: string; bytes: number; createdAt: string; downloadUrl: string }>('/api/backup', {
      method: 'POST',
    }),
};
