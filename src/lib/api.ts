import type {
  ActiveTask,
  AppSettings,
  Bot,
  BotToolId,
  BootstrapPayload,
  BulkProcessResponse,
  ChatMessage,
  ChatThread,
  CommonFolderEntry,
  CommonFolderInfo,
  DiscoveredLocalModel,
  InstalledLibrary,
  LibraryEcosystem,
  LocalModelImportResult,
  MemoryDistributionSummary,
  MemoryItem,
  MessageAttachment,
  MessageTraceDetails,
  OnboardingAnswers,
  OnboardingSubmission,
  OpenSourceLibraryCatalogItem,
  OpenSourceLibraryCategory,
  Project,
  ProjectAgentMetricsSummary,
  ProjectDeletionPreview,
  ProviderProfile,
  ScheduledJob,
  SearchHistoryEntry,
  SkillFile,
  TerminalBootSummary,
  TerminalPoolSnapshot,
  TerminalRunResult,
  WebhookPlugin,
  WorkspaceFileEntry,
  WorkspaceImportFilePayload,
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
  getOnboardingStatus: () =>
    apiJson<{
      first_launch_completed: boolean;
      recipient: string;
      submissions: OnboardingSubmission[];
    }>('/api/onboarding/status'),
  submitOnboardingIntake: (answers: OnboardingAnswers) =>
    apiJson<{ ok: boolean; submission: OnboardingSubmission; settings: AppSettings }>('/api/onboarding/submit', {
      method: 'POST',
      body: JSON.stringify(answers),
    }),
  skipOnboardingIntake: () =>
    apiJson<{ ok: boolean; settings: AppSettings }>('/api/onboarding/skip', {
      method: 'POST',
      body: JSON.stringify({}),
    }),

  getProjectLocationPresets: () =>
    apiJson<{ presets: Array<{ id: string; label: string; path: string; exists: boolean }> }>(
      '/api/project-location-presets',
    ),
  createProject: (name: string, customPath?: string) =>
    apiJson<Project>('/api/projects', { method: 'POST', body: JSON.stringify({ name, customPath: customPath || '' }) }),
  renameProject: (projectId: number, name: string) =>
    apiJson<Project>(`/api/projects/${projectId}`, { method: 'PATCH', body: JSON.stringify({ name }) }),
  updateProjectLocation: (projectId: number, customPath: string, mode: 'move' | 'relink' | 'reset' = 'move') =>
    apiJson<Project>(`/api/projects/${projectId}/location`, {
      method: 'PATCH',
      body: JSON.stringify({ customPath, mode }),
    }),
  getProjectDeletePreview: (projectId: number) =>
    apiJson<ProjectDeletionPreview>(`/api/projects/${projectId}/delete-preview`),
  deleteProjectPermanently: (projectId: number, confirmName: string) =>
    apiJson<{
      ok: boolean;
      deletedProjectId: number;
      deletedName: string;
      deletedFolderPath: string;
      folderDeleted: boolean;
      nextActiveProjectId: number;
      projects: Project[];
      bots: Bot[];
      jobs: ScheduledJob[];
      memoryCount: number;
      settings: AppSettings;
    }>(`/api/projects/${projectId}`, {
      method: 'DELETE',
      body: JSON.stringify({ confirmPermanent: true, confirmName }),
    }),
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
  createProjectFolder: (projectId: number, folderPath: string) =>
    apiJson<{ path: string; files: WorkspaceFileEntry[] }>(`/api/projects/${projectId}/folders`, {
      method: 'POST',
      body: JSON.stringify({ path: folderPath }),
    }),
  importProjectFiles: (
    projectId: number,
    payload: { files: WorkspaceImportFilePayload[]; destSubpath?: string; extractZips?: boolean },
  ) =>
    apiJson<{ importedFiles: string[]; skippedCount: number; totalBytes: number; files: WorkspaceFileEntry[] }>(
      `/api/projects/${projectId}/import-files`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  listCommonFolders: (alias = '', subpath = '') => {
    const params = new URLSearchParams();
    if (alias) params.set('alias', alias);
    if (subpath) params.set('subpath', subpath);
    const qs = params.toString();
    return apiJson<{
      folders: CommonFolderInfo[];
      alias?: string;
      subpath?: string;
      entries?: CommonFolderEntry[];
    }>(`/api/common-folders${qs ? `?${qs}` : ''}`);
  },
  importCommonItem: (projectId: number, alias: string, relPath: string, destSubpath = '') =>
    apiJson<{
      importedFiles: string[];
      skippedCount: number;
      totalBytes: number;
      destination: string;
      files: WorkspaceFileEntry[];
    }>(`/api/projects/${projectId}/import-common`, {
      method: 'POST',
      body: JSON.stringify({ alias, path: relPath, destSubpath }),
    }),
  listProjectLibraries: (projectId: number) =>
    apiJson<{
      installed: InstalledLibrary[];
      catalog: OpenSourceLibraryCatalogItem[];
      categories: OpenSourceLibraryCategory[];
    }>(`/api/projects/${projectId}/libraries`),
  searchOpenSourceLibraries: (query: string, ecosystem: LibraryEcosystem | 'all' = 'all') =>
    apiJson<{ results: OpenSourceLibraryCatalogItem[] }>(
      `/api/libraries/search?q=${encodeURIComponent(query)}&ecosystem=${encodeURIComponent(ecosystem)}`,
    ),
  downloadProjectLibrary: (
    projectId: number,
    payload: { ecosystem: LibraryEcosystem; name: string; version?: string },
  ) =>
    apiJson<{ library: InstalledLibrary; installed: InstalledLibrary[]; files: WorkspaceFileEntry[] }>(
      `/api/projects/${projectId}/libraries/download`,
      {
        method: 'POST',
        body: JSON.stringify(payload),
      },
    ),
  removeProjectLibrary: (projectId: number, ecosystem: LibraryEcosystem, name: string) =>
    apiJson<{ ok: boolean; installed: InstalledLibrary[]; files: WorkspaceFileEntry[] }>(
      `/api/projects/${projectId}/libraries`,
      {
        method: 'DELETE',
        body: JSON.stringify({ ecosystem, name }),
      },
    ),
  getProjectTerminals: (projectId: number) =>
    apiJson<TerminalPoolSnapshot>(`/api/projects/${projectId}/terminals`),
  runProjectTerminal: (
    projectId: number,
    payload: { command: string; botName?: string; preferredTerminal?: number | null },
  ) =>
    apiJson<TerminalRunResult>(`/api/projects/${projectId}/terminals/run`, {
      method: 'POST',
      body: JSON.stringify(payload),
    }),
  resetProjectTerminals: (projectId: number) =>
    apiJson<TerminalPoolSnapshot>(`/api/projects/${projectId}/terminals/reset`, {
      method: 'POST',
    }),
  summarizeProjectTerminals: (projectId: number) =>
    apiJson<{
      createdCount: number;
      skipped: number;
      created: TerminalBootSummary[];
      snapshot: TerminalPoolSnapshot;
    }>(`/api/projects/${projectId}/terminals/summarize`, {
      method: 'POST',
    }),
  pruneProjectTerminals: (
    projectId: number,
    options: { olderThanDays?: number; previousBootsOnly?: boolean; includeSummaries?: boolean; clearAll?: boolean },
  ) =>
    apiJson<{ deletedHistory: number; deletedSummaries: number; snapshot: TerminalPoolSnapshot }>(
      `/api/projects/${projectId}/terminals/prune`,
      {
        method: 'POST',
        body: JSON.stringify(options),
      },
    ),

  createBot: (input: {
    name: string;
    description: string;
    system_prompt: string;
    personality?: string;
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
      personality: string;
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

  discoverLocalModels: () =>
    apiJson<{
      models: DiscoveredLocalModel[];
      modelsDir: string;
      ollamaOnline: boolean;
      llamaServerOnline: boolean;
      llamaCliAvailable: boolean;
    }>('/api/local-models/discover'),
  importLocalModel: (payload: {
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
  }) =>
    apiJson<LocalModelImportResult>('/api/local-models/import', {
      method: 'POST',
      body: JSON.stringify(payload),
    }),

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
  getMessageTrace: (messageId: number, peerBotName?: string) => {
    const qs = peerBotName ? `?peer=${encodeURIComponent(peerBotName)}` : '';
    return apiJson<MessageTraceDetails>(`/api/messages/${messageId}/trace${qs}`);
  },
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
  runBulkProcess: (
    botIds: number[],
    projectId: number,
    prompt: string,
    attachments: MessageAttachment[] = [],
    saveToThreads = true,
  ) =>
    apiJson<BulkProcessResponse>('/api/bulk-process', {
      method: 'POST',
      body: JSON.stringify({ botIds, projectId, prompt, attachments, saveToThreads }),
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

  getMemoryDistribution: () => apiJson<MemoryDistributionSummary>('/api/memories/distribution'),
  searchMemories: (q = '', projectId?: number | string | null) => {
    const params = new URLSearchParams();
    if (q) params.set('q', q);
    if (projectId !== undefined && projectId !== null && projectId !== '') {
      params.set('projectId', String(projectId));
    }
    const qs = params.toString();
    return apiJson<{ memories: MemoryItem[]; total: number; distribution?: MemoryDistributionSummary }>(
      `/api/memories${qs ? `?${qs}` : ''}`,
    );
  },
  addMemory: (fact: string, category: string, projectId: number | null) =>
    apiJson<{ memory: MemoryItem; total: number; distribution?: MemoryDistributionSummary }>('/api/memories', {
      method: 'POST',
      body: JSON.stringify({ fact, category, project_id: projectId }),
    }),
  deleteMemory: (id: number) =>
    apiJson<{ ok: boolean; total: number; distribution?: MemoryDistributionSummary }>(`/api/memories/${id}`, {
      method: 'DELETE',
    }),

  listSearchHistory: (options?: { scope?: string; projectId?: number | null; limit?: number }) => {
    const params = new URLSearchParams();
    if (options?.scope) params.set('scope', options.scope);
    if (options?.projectId) params.set('projectId', String(options.projectId));
    if (options?.limit) params.set('limit', String(options.limit));
    const qs = params.toString();
    return apiJson<{ entries: SearchHistoryEntry[] }>(`/api/search-history${qs ? `?${qs}` : ''}`);
  },
  getProjectMetrics: (projectId: number, options?: { days?: number | null; botId?: number | null }) => {
    const params = new URLSearchParams();
    if (options?.days === null) params.set('days', 'all');
    else if (options?.days !== undefined) params.set('days', String(options.days));
    if (options?.botId) params.set('botId', String(options.botId));
    const qs = params.toString();
    return apiJson<ProjectAgentMetricsSummary>(`/api/projects/${projectId}/metrics${qs ? `?${qs}` : ''}`);
  },
  recordSearchHistory: (scope: string, query: string, projectId?: number | null, resultCount = 0) =>
    apiJson<{ entry: SearchHistoryEntry | null }>('/api/search-history', {
      method: 'POST',
      body: JSON.stringify({ scope, query, projectId: projectId || null, resultCount }),
    }),
  deleteSearchHistoryEntry: (id: number) =>
    apiJson<{ ok: boolean; deleted: boolean }>(`/api/search-history/${id}`, { method: 'DELETE' }),
  pruneSearchHistory: (options: {
    olderThanDays?: number;
    scope?: string;
    projectId?: number | null;
    clearAll?: boolean;
  }) =>
    apiJson<{ ok: boolean; deletedCount: number; remainingCount: number; entries: SearchHistoryEntry[] }>(
      '/api/search-history/prune',
      {
        method: 'POST',
        body: JSON.stringify(options),
      },
    ),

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
