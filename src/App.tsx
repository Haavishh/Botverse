import { useCallback, useEffect, useMemo, useState } from 'react';
import { botverseApi } from './lib/api';
import { selectEligibleProvider } from './lib/routing';
import type {
  AppSettings,
  AvatarState,
  Bot,
  BotStatusState,
  ChatMessage,
  ChatThread,
  MessageAttachment,
  Project,
  ProviderProfile,
  ScheduledJob,
  SkillFile,
  WebhookPlugin,
} from './types/botverse';
import { LeftRail, type SettingsTab } from './components/LeftRail';
import { ConversationCanvas } from './components/ConversationCanvas';
import { RightInspector } from './components/RightInspector';
import { SettingsModal } from './components/SettingsModal';

export default function App() {
  const [loading, setLoading] = useState(true);
  const [projects, setProjects] = useState<Project[]>([]);
  const [bots, setBots] = useState<Bot[]>([]);
  const [providers, setProviders] = useState<ProviderProfile[]>([]);
  const [jobs, setJobs] = useState<ScheduledJob[]>([]);
  const [skills, setSkills] = useState<SkillFile[]>([]);
  const [plugins, setPlugins] = useState<WebhookPlugin[]>([]);
  const [memoryCount, setMemoryCount] = useState(0);
  const [dbPath, setDbPath] = useState('');
  const [settings, setSettings] = useState<AppSettings>({
    theme: 'dark',
    verbosity: 'concise',
    strict_free_only: true,
    active_project_id: null,
    user_email: '',
    max_output_tokens: 0,
    local_max_ram_mb: 4096,
    local_max_concurrent: 1,
  });

  const [activeBotId, setActiveBotId] = useState<number | null>(null);
  const [activeChat, setActiveChat] = useState<ChatThread | null>(null);
  const [threads, setThreads] = useState<ChatThread[]>([]);
  const [messages, setMessages] = useState<ChatMessage[]>([]);
  const [botStates, setBotStates] = useState<Record<number, BotStatusState>>({});
  const [sending, setSending] = useState(false);
  const [errorMessage, setErrorMessage] = useState('');

  const [inspectorOpen, setInspectorOpen] = useState(() =>
    typeof window !== 'undefined' ? window.innerWidth >= 1024 : true,
  );
  const [mobileRailOpen, setMobileRailOpen] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsTab, setSettingsTab] = useState<SettingsTab>('connections');
  const [workspaceRefreshToken, setWorkspaceRefreshToken] = useState(0);

  // Sync Tailwind v4 `.dark` class on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
  }, [settings.theme]);

  const refreshBootstrap = useCallback(async () => {
    const data = await botverseApi.bootstrap();
    setProjects(data.projects);
    setBots(data.bots);
    setProviders(data.providers);
    setJobs(data.jobs);
    setSkills(data.skills);
    setPlugins(data.plugins);
    setMemoryCount(data.memoryCount);
    setDbPath(data.dbPath);
    setSettings(data.settings);

    setActiveBotId((prev) => {
      if (prev && data.bots.some((b) => b.id === prev)) return prev;
      return data.bots[0]?.id ?? null;
    });
  }, []);

  useEffect(() => {
    void refreshBootstrap()
      .catch((err) => setErrorMessage(err instanceof Error ? err.message : 'Failed to initialize workspace.'))
      .finally(() => setLoading(false));
  }, [refreshBootstrap]);

  const activeProject = useMemo(() => {
    return projects.find((p) => p.id === settings.active_project_id) ?? projects[0] ?? null;
  }, [projects, settings.active_project_id]);

  const activeBot = useMemo(() => {
    return bots.find((b) => b.id === activeBotId) ?? null;
  }, [bots, activeBotId]);

  const activeProvider = useMemo(() => {
    if (!activeBot) return null;
    const sel = selectEligibleProvider(providers, activeBot.provider_id, settings.strict_free_only, Date.now());
    return sel.provider;
  }, [activeBot, providers, settings.strict_free_only]);

  // Load chat thread whenever active bot or active project changes
  useEffect(() => {
    if (!activeBot || !activeProject) {
      setActiveChat(null);
      setThreads([]);
      setMessages([]);
      return;
    }
    let cancelled = false;
    void botverseApi
      .loadBotChat(activeBot.id, activeProject.id)
      .then((res) => {
        if (cancelled) return;
        setActiveChat(res.activeChat);
        setThreads(res.threads);
        setMessages(res.messages);
      })
      .catch((err) => {
        if (!cancelled) setErrorMessage(err instanceof Error ? err.message : 'Failed to load conversation.');
      });
    return () => {
      cancelled = true;
    };
  }, [activeBot?.id, activeProject?.id]);

  const handleNewChat = useCallback(async () => {
    if (!activeBot || !activeProject) return;
    setErrorMessage('');
    try {
      const res = await botverseApi.createNewChat(activeBot.id, activeProject.id);
      setActiveChat(res.activeChat);
      setThreads(res.threads);
      setMessages([]);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not start a new conversation.');
    }
  }, [activeBot, activeProject]);

  // Ctrl+K / Cmd+K quick new chat shortcut
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        if (activeBot && activeProject) {
          void handleNewChat();
        } else {
          setSettingsTab('agents');
          setSettingsOpen(true);
        }
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [activeBot, activeProject, handleNewChat]);

  const handleUpdateSettings = async (partial: Partial<AppSettings>) => {
    const updated = await botverseApi.updateSettings(partial);
    setSettings(updated);
  };

  const handleToggleTheme = () => {
    void handleUpdateSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' });
  };

  const handleCreateProject = async (name: string) => {
    const created = await botverseApi.createProject(name);
    setProjects((prev) => [...prev, created]);
    setSettings((prev) => ({ ...prev, active_project_id: created.id }));
    setWorkspaceRefreshToken((t) => t + 1);
  };

  const handleSelectProject = (projectId: number) => {
    void handleUpdateSettings({ active_project_id: projectId });
    setWorkspaceRefreshToken((t) => t + 1);
  };

  const handleSelectThread = async (chatId: number) => {
    const target = threads.find((t) => t.id === chatId);
    if (!target) return;
    setActiveChat(target);
    const res = await botverseApi.loadChatMessages(chatId);
    setMessages(res.messages);
  };

  const handleSendMessage = async (prompt: string, attachments: MessageAttachment[]) => {
    if (!activeBot || !activeProject || !activeChat) return;
    setErrorMessage('');
    setSending(true);
    setBotStates((prev) => ({ ...prev, [activeBot.id]: 'working' }));

    // Optimistic user message display
    const tempUserId = -Date.now();
    const optimisticUser: ChatMessage = {
      id: tempUserId,
      chat_id: activeChat.id,
      role: 'user',
      sender_bot_id: null,
      sender_bot_name: null,
      content: prompt,
      tools_used: [],
      attachments: attachments.map((a) => ({ name: a.name, mimeType: a.mimeType, size: a.size })),
      model_trace: '',
      created_at: new Date().toISOString(),
    };
    setMessages((prev) => [...prev, optimisticUser]);

    try {
      const res = await botverseApi.sendChatMessage(activeChat.id, activeBot.id, activeProject.id, prompt, attachments);
      setMessages((prev) => [
        ...prev.filter((m) => m.id !== tempUserId),
        res.userMessage,
        res.assistantMessage,
      ]);
      setProviders(res.providers);
      setBots(res.bots);
      setMemoryCount(res.memoryCount);
      setWorkspaceRefreshToken((t) => t + 1);

      // Brief attentive waiting state before settling to idle
      setBotStates((prev) => ({ ...prev, [activeBot.id]: 'waiting' }));
      setTimeout(() => {
        setBotStates((prev) => ({ ...prev, [activeBot.id]: 'idle' }));
      }, 2400);
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== tempUserId));
      setErrorMessage(err instanceof Error ? err.message : 'Agent request failed.');
      setBotStates((prev) => ({ ...prev, [activeBot.id]: 'error' }));
    } finally {
      setSending(false);
    }
  };

  const handleRunJob = async (jobId: number) => {
    const res = await botverseApi.runJobNow(jobId);
    setJobs(res.jobs);
    setWorkspaceRefreshToken((t) => t + 1);
  };

  const openSettingsModal = (tab: SettingsTab) => {
    setSettingsTab(tab);
    setSettingsOpen(true);
    setMobileRailOpen(false);
  };

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center bg-[#f7f6f2] text-sm text-[#626570] dark:bg-[#121316] dark:text-[#969aa6]">
        Loading Botverse workspace...
      </div>
    );
  }

  return (
    <div className="flex h-full w-full overflow-hidden bg-[#f7f6f2] dark:bg-[#121316]">
      <LeftRail
        bots={bots}
        activeBotId={activeBotId}
        botStates={botStates}
        projects={projects}
        activeProjectId={activeProject?.id ?? null}
        theme={settings.theme}
        onSelectBot={(id) => {
          setActiveBotId(id);
          setErrorMessage('');
        }}
        onNewChat={() => void handleNewChat()}
        onOpenCreateBot={() => openSettingsModal('agents')}
        onSelectProject={handleSelectProject}
        onCreateProject={handleCreateProject}
        onToggleTheme={handleToggleTheme}
        onOpenSettings={openSettingsModal}
        mobileOpen={mobileRailOpen}
        onCloseMobile={() => setMobileRailOpen(false)}
      />

      <ConversationCanvas
        bots={bots}
        activeBot={activeBot}
        activeBotState={
          activeBot
            ? ((botStates[activeBot.id] === 'error' ? 'idle' : (botStates[activeBot.id] ?? 'idle')) as AvatarState)
            : 'idle'
        }
        activeProject={activeProject}
        activeProvider={activeProvider}
        activeChat={activeChat}
        threads={threads}
        messages={messages}
        sending={sending}
        errorMessage={errorMessage}
        userEmail={settings.user_email}
        inspectorOpen={inspectorOpen}
        onToggleInspector={() => setInspectorOpen((v) => !v)}
        onOpenMobileRail={() => setMobileRailOpen(true)}
        onOpenCreateBot={() => openSettingsModal('agents')}
        onOpenSettings={openSettingsModal}
        onSelectThread={(id) => void handleSelectThread(id)}
        onSendMessage={handleSendMessage}
        onDismissError={() => setErrorMessage('')}
      />

      <RightInspector
        open={inspectorOpen}
        onClose={() => setInspectorOpen(false)}
        activeProject={activeProject}
        settings={settings}
        memoryCount={memoryCount}
        jobs={jobs}
        refreshToken={workspaceRefreshToken}
        onUpdateSettings={handleUpdateSettings}
        onOpenSettings={openSettingsModal}
        onRunJob={handleRunJob}
      />

      <SettingsModal
        open={settingsOpen}
        initialTab={settingsTab}
        onClose={() => setSettingsOpen(false)}
        bots={bots}
        projects={projects}
        activeProjectId={activeProject?.id ?? null}
        providers={providers}
        jobs={jobs}
        skills={skills}
        plugins={plugins}
        settings={settings}
        dbPath={dbPath}
        onRefreshAll={refreshBootstrap}
        onBotCreated={(bot) => {
          setActiveBotId(bot.id);
          setSettingsOpen(false);
        }}
        onUpdateSettings={handleUpdateSettings}
      />
    </div>
  );
}
