import { useCallback, useEffect, useMemo, useRef, useState, type DragEvent, type KeyboardEvent as ReactKeyboardEvent } from 'react';
import { AlertTriangle, Check, Command, Copy, FolderOpen, MapPin, Search, Trash2, X } from 'lucide-react';
import { botverseApi } from './lib/api';
import { selectEligibleProvider } from './lib/routing';
import { playRobotAvatarSound, playSoundEffect, setSoundPreferences } from './lib/soundEffects';
import type {
  ActiveTask,
  AppSettings,
  AvatarState,
  Bot,
  BotStatusState,
  BulkProcessRun,
  ChatMessage,
  ChatThread,
  GpuProfile,
  MessageAttachment,
  Project,
  ProjectDeletionPreview,
  ProviderProfile,
  ScheduledJob,
  SkillFile,
  WebhookPlugin,
} from './types/botverse';
import { readLocalModelFilePayload } from './lib/localModelFile';
import { prepareWorkspaceImportFiles } from './lib/fileImport';
import { BulkProcessView } from './components/BulkProcessView';
import { LeftRail, type ProjectLocationPreset, type SettingsTab } from './components/LeftRail';
import { ConversationCanvas } from './components/ConversationCanvas';
import { FirstLaunchModal } from './components/FirstLaunchModal';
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
  const [gpuProfile, setGpuProfile] = useState<GpuProfile | null>(null);
  const [statusNotice, setStatusNotice] = useState('');
  const [settings, setSettings] = useState<AppSettings>({
    theme: 'dark',
    workspace_bg: 'default',
    workspace_bg_color: '#121316',
    font_family: 'default',
    verbosity: 'concise',
    strict_free_only: true,
    active_project_id: null,
    user_email: '',
    max_output_tokens: 0,
    local_max_ram_mb: 4096,
    local_max_concurrent: 1,
    gpu_mode: 'auto',
    sound_effects: true,
    sound_volume: 55,
    first_launch_completed: true,
  });
  const [firstLaunchOpen, setFirstLaunchOpen] = useState(false);

  const [activeBotId, setActiveBotId] = useState<number | null>(null);
  const [activeChat, setActiveChat] = useState<ChatThread | null>(null);
  const [activeTask, setActiveTask] = useState<ActiveTask | null>(null);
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

  const [bulkMode, setBulkMode] = useState(false);
  const [selectedBulkBotIds, setSelectedBulkBotIds] = useState<number[]>([]);
  const [bulkRuns, setBulkRuns] = useState<BulkProcessRun[]>([]);
  const [bulkRunning, setBulkRunning] = useState(false);
  const [bulkRetryingKey, setBulkRetryingKey] = useState<string | null>(null);

  const [locationPresets, setLocationPresets] = useState<ProjectLocationPreset[]>([]);
  const [deleteTarget, setDeleteTarget] = useState<
    | { kind: 'project'; project: Project; preview: ProjectDeletionPreview | null; loading: boolean }
    | { kind: 'bot'; bot: Bot }
    | null
  >(null);
  const [deleteConfirmText, setDeleteConfirmText] = useState('');
  const [deleteBusy, setDeleteBusy] = useState(false);
  const [deleteModalError, setDeleteModalError] = useState('');

  const [locationModalProject, setLocationModalProject] = useState<Project | null>(null);
  const [locationDraftPath, setLocationDraftPath] = useState('');
  const [locationDropActive, setLocationDropActive] = useState(false);
  const [locationBusy, setLocationBusy] = useState(false);
  const [locationModalError, setLocationModalError] = useState('');
  const [pathCopied, setPathCopied] = useState(false);

  const [commandPaletteOpen, setCommandPaletteOpen] = useState(false);
  const [commandPaletteQuery, setCommandPaletteQuery] = useState('');
  const [commandPaletteActiveIndex, setCommandPaletteActiveIndex] = useState(0);
  const commandPaletteInputRef = useRef<HTMLInputElement | null>(null);

  // Sync Tailwind v4 `.dark` class plus workspace background & font preset on <html>
  useEffect(() => {
    const root = document.documentElement;
    if (settings.theme === 'dark') {
      root.classList.add('dark');
    } else {
      root.classList.remove('dark');
    }
    const bg = settings.workspace_bg || 'default';
    const font = settings.font_family || 'default';
    root.dataset.bg = bg;
    root.dataset.font = font;
    if (bg === 'custom') {
      const raw = String(settings.workspace_bg_color || '#121316').trim();
      const hex = /^#[0-9a-fA-F]{6}$/.test(raw) ? raw.toLowerCase() : '#121316';
      root.style.setProperty('--bv-custom-bg', hex);
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      root.dataset.customContrast = luma > 150 ? 'light' : 'dark';
    } else {
      root.style.removeProperty('--bv-custom-bg');
      delete root.dataset.customContrast;
    }
  }, [settings.theme, settings.workspace_bg, settings.workspace_bg_color, settings.font_family]);

  // Sync Web Audio sound effect preferences
  useEffect(() => {
    setSoundPreferences({
      enabled: settings.sound_effects !== false,
      volume: settings.sound_volume ?? 55,
    });
  }, [settings.sound_effects, settings.sound_volume]);

  // Tactile slidebar open / close sound effects for Right Inspector and Left Sidebar
  const prevInspectorOpenRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (prevInspectorOpenRef.current !== null && prevInspectorOpenRef.current !== inspectorOpen) {
      playSoundEffect(inspectorOpen ? 'slide_open' : 'slide_close');
    }
    prevInspectorOpenRef.current = inspectorOpen;
  }, [inspectorOpen]);

  const prevMobileRailOpenRef = useRef<boolean | null>(null);
  useEffect(() => {
    if (prevMobileRailOpenRef.current !== null && prevMobileRailOpenRef.current !== mobileRailOpen) {
      playSoundEffect(mobileRailOpen ? 'slide_open' : 'slide_close');
    }
    prevMobileRailOpenRef.current = mobileRailOpen;
  }, [mobileRailOpen]);

  // Global tactile button hover micro-ticks
  useEffect(() => {
    let lastHoveredBtn: Element | null = null;
    const onMouseOver = (ev: MouseEvent) => {
      const target = ev.target;
      if (!target || !(target instanceof Element)) return;
      const btn = target.closest(
        'button:not(:disabled), [role="button"]:not([aria-disabled="true"]), a[href]',
      );
      if (!btn) {
        lastHoveredBtn = null;
        return;
      }
      if (btn === lastHoveredBtn) return;
      lastHoveredBtn = btn;
      playSoundEffect('hover');
    };
    document.addEventListener('mouseover', onMouseOver, { passive: true });
    return () => document.removeEventListener('mouseover', onMouseOver);
  }, []);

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
    setGpuProfile(data.gpu ?? null);
    setSettings(data.settings);
    if (data.settings && data.settings.first_launch_completed === false) {
      setFirstLaunchOpen(true);
    }

    setActiveBotId((prev) => {
      if (prev && data.bots.some((b) => b.id === prev)) return prev;
      return data.bots[0]?.id ?? null;
    });
    setSelectedBulkBotIds((prev) => prev.filter((id) => data.bots.some((b) => b.id === id)));
  }, []);

  useEffect(() => {
    void refreshBootstrap()
      .catch((err) => setErrorMessage(err instanceof Error ? err.message : 'Failed to initialize workspace.'))
      .finally(() => setLoading(false));
    void botverseApi
      .getProjectLocationPresets()
      .then((res) => setLocationPresets(res.presets ?? []))
      .catch(() => setLocationPresets([]));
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
      setActiveTask(null);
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
        setActiveTask(res.activeTask ?? null);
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

  // Poll running multi-agent background tasks for live tool progress
  useEffect(() => {
    if (!activeChat || !activeTask || activeTask.status !== 'running') return;
    let cancelled = false;
    const timer = window.setInterval(() => {
      void botverseApi
        .pollChatTasks(activeChat.id)
        .then((res) => {
          if (cancelled) return;
          setMessages(res.messages);
          setActiveTask(res.activeTask ?? null);
          setProviders(res.providers);
          setMemoryCount(res.memoryCount);
          if (!res.activeTask) {
            setWorkspaceRefreshToken((t) => t + 1);
            const lastMsg = res.messages[res.messages.length - 1];
            if (lastMsg?.model_trace === 'Task Error') {
              playSoundEffect('error');
              playRobotAvatarSound('error', { seed: activeBot?.avatar_seed, immediate: true });
            } else {
              playSoundEffect('receive');
            }
          }
        })
        .catch(() => {
          // ignore transient poll failures
        });
    }, 1400);
    return () => {
      cancelled = true;
      window.clearInterval(timer);
    };
  }, [activeBot?.avatar_seed, activeChat?.id, activeTask?.id, activeTask?.status]);

  const handleNewChat = useCallback(async () => {
    if (!activeBot || !activeProject) return;
    setErrorMessage('');
    try {
      const res = await botverseApi.createNewChat(activeBot.id, activeProject.id);
      setActiveChat(res.activeChat);
      setActiveTask(res.activeTask ?? null);
      setThreads(res.threads);
      setMessages([]);
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not start a new conversation.');
    }
  }, [activeBot, activeProject]);

  const openSettingsModal = useCallback((tab: SettingsTab) => {
    setSettingsTab(tab);
    setSettingsOpen(true);
    setMobileRailOpen(false);
  }, []);

  const handleUpdateSettings = useCallback(async (partial: Partial<AppSettings>) => {
    const updated = await botverseApi.updateSettings(partial);
    setSettings(updated);
    if (partial.gpu_mode !== undefined) {
      void refreshBootstrap();
    }
  }, [refreshBootstrap]);

  const handleToggleTheme = useCallback(() => {
    void handleUpdateSettings({ theme: settings.theme === 'dark' ? 'light' : 'dark' });
  }, [handleUpdateSettings, settings.theme]);

  const handleToggleBulkMode = useCallback(() => {
    setErrorMessage('');
    setBulkMode((prev) => {
      const next = !prev;
      if (next && selectedBulkBotIds.length === 0 && bots.length > 0) {
        setSelectedBulkBotIds(bots.slice(0, Math.min(bots.length, 4)).map((b) => b.id));
      }
      return next;
    });
  }, [bots, selectedBulkBotIds.length]);

  interface RegisteredCommand {
    id: string;
    label: string;
    description: string;
    category: string;
    shortcut?: string;
    run: () => void;
  }

  const registeredCommands = useMemo<RegisteredCommand[]>(() => {
    const baseCommands: RegisteredCommand[] = [
      {
        id: 'new-chat',
        label: 'Start New Conversation Thread',
        description: activeBot ? `Open a clean thread with @${activeBot.name}` : 'Open agent creation settings',
        category: 'Chat',
        shortcut: 'Ctrl+N',
        run: () => {
          if (activeBot && activeProject) {
            void handleNewChat();
          } else {
            openSettingsModal('agents');
          }
        },
      },
      {
        id: 'search-agents',
        label: 'Focus Agent Search in Left Rail',
        description: 'Jump directly to the agent & teammate search bar',
        category: 'Navigation',
        shortcut: 'Ctrl+K',
        run: () => {
          const searchInput = document.getElementById('left-rail-agent-search') as HTMLInputElement | null;
          if (searchInput) {
            searchInput.focus();
            searchInput.select();
          }
        },
      },
      {
        id: 'create-agent',
        label: 'Create New Agent / Bot',
        description: 'Configure a new specialist or leader bot with role and tools',
        category: 'Agents',
        shortcut: 'Agents',
        run: () => openSettingsModal('agents'),
      },
      {
        id: 'toggle-bulk-mode',
        label: bulkMode ? 'Exit Bulk Process Mode' : 'Enter Bulk Process Multi-Agent Comparison',
        description: 'Run one prompt across multiple agents side-by-side',
        category: 'Workspace',
        shortcut: 'Bulk Mode',
        run: () => handleToggleBulkMode(),
      },
      {
        id: 'toggle-inspector',
        label: inspectorOpen ? 'Hide Right Workspace Inspector' : 'Show Right Workspace Inspector',
        description: 'Toggle workspace files, shared folders, libraries & 3-terminal pool',
        category: 'View',
        shortcut: 'Inspector',
        run: () => setInspectorOpen((v) => !v),
      },
      {
        id: 'toggle-theme',
        label: settings.theme === 'dark' ? 'Switch to Light Theme' : 'Switch to Dark Theme',
        description: 'Toggle workspace appearance between Dark and Light mode',
        category: 'Appearance',
        shortcut: 'Theme',
        run: () => handleToggleTheme(),
      },
      {
        id: 'toggle-sound',
        label: settings.sound_effects === false ? 'Enable UI & Robot Sound Effects' : 'Mute UI & Robot Sound Effects',
        description: 'Toggle subtle tactile Web Audio clicks, typing, and avatar sounds',
        category: 'Audio',
        shortcut: 'Sound',
        run: () => {
          void handleUpdateSettings({ sound_effects: settings.sound_effects === false });
        },
      },
      {
        id: 'toggle-verbosity',
        label: settings.verbosity === 'concise' ? 'Switch Responses to Detailed Mode' : 'Switch Responses to Concise Mode',
        description: 'Change default agent response depth and explanation verbosity',
        category: 'Preferences',
        shortcut: settings.verbosity === 'concise' ? 'Detailed' : 'Concise',
        run: () => {
          void handleUpdateSettings({ verbosity: settings.verbosity === 'concise' ? 'detailed' : 'concise' });
        },
      },
      {
        id: 'toggle-strict-free',
        label: settings.strict_free_only ? 'Allow Paid Fallback Routes (Disable Free-Only)' : 'Enforce Strict Free-Only Routing',
        description: 'Toggle zero-cost free-tier and local provider protection guard',
        category: 'Routing',
        shortcut: 'Free Guard',
        run: () => {
          void handleUpdateSettings({ strict_free_only: !settings.strict_free_only });
        },
      },
      {
        id: 'settings-connections',
        label: 'Open API Keys, Vault & Local Models',
        description: 'Manage Gemini, OpenRouter, Groq, Ollama, and GGUF endpoints',
        category: 'Settings',
        shortcut: 'Connections',
        run: () => openSettingsModal('connections'),
      },
      {
        id: 'settings-routines',
        label: 'Open Scheduled Routines & Cron Jobs',
        description: 'Inspect, trigger, or create recurring autonomous agent routines',
        category: 'Settings',
        shortcut: 'Routines',
        run: () => openSettingsModal('routines'),
      },
      {
        id: 'settings-skills',
        label: 'Open Skills & Folder Imports',
        description: 'View imported SKILL.md modules or drop new skill folders',
        category: 'Settings',
        shortcut: 'Skills',
        run: () => openSettingsModal('skills'),
      },
      {
        id: 'settings-memory',
        label: 'Open SQLite FTS5 Long-Term Memory',
        description: 'Search, inspect distribution, or export/backup FTS5 memories',
        category: 'Settings',
        shortcut: 'Memory',
        run: () => openSettingsModal('memory'),
      },
      {
        id: 'settings-general',
        label: 'Open General Settings & Audio Controls',
        description: 'Configure GPU acceleration, RAM limits, audio volume, and database path',
        category: 'Settings',
        shortcut: 'General',
        run: () => openSettingsModal('general'),
      },
      {
        id: 'refresh-workspace',
        label: 'Refresh Workspace Files & Provider State',
        description: 'Re-sync projects, bots, providers, jobs, and workspace file tree',
        category: 'Workspace',
        shortcut: 'Sync',
        run: () => {
          void refreshBootstrap();
          setWorkspaceRefreshToken((t) => t + 1);
          setStatusNotice('Workspace and provider state refreshed.');
        },
      },
    ];

    if (activeProject) {
      baseCommands.push({
        id: 'project-location',
        label: `Manage Folder Location — ${activeProject.name}`,
        description: activeProject.workspace_path || 'Move or relink project folder on disk',
        category: 'Project',
        shortcut: 'Folder',
        run: () => openProjectLocationModal(activeProject),
      });
    }

    for (const bot of bots) {
      baseCommands.push({
        id: `switch-bot-${bot.id}`,
        label: `Switch Active Agent to @${bot.name}`,
        description: `${bot.role_tier || 'Specialist'}${bot.team_label ? ` · ${bot.team_label}` : ''}${bot.model_override ? ` · ${bot.model_override}` : ''}`,
        category: 'Agents',
        shortcut: bot.id === activeBotId ? 'Active' : 'Switch',
        run: () => {
          setBulkMode(false);
          setActiveBotId(bot.id);
          setErrorMessage('');
        },
      });
    }

    return baseCommands;
  }, [
    activeBot,
    activeBotId,
    activeProject,
    bots,
    bulkMode,
    handleNewChat,
    handleToggleBulkMode,
    handleToggleTheme,
    handleUpdateSettings,
    inspectorOpen,
    openSettingsModal,
    refreshBootstrap,
    settings.sound_effects,
    settings.strict_free_only,
    settings.theme,
    settings.verbosity,
  ]);

  const filteredCommands = useMemo(() => {
    const q = commandPaletteQuery.trim().toLowerCase();
    if (!q) return registeredCommands;
    return registeredCommands.filter(
      (cmd) =>
        cmd.label.toLowerCase().includes(q) ||
        cmd.description.toLowerCase().includes(q) ||
        cmd.category.toLowerCase().includes(q) ||
        (cmd.shortcut || '').toLowerCase().includes(q),
    );
  }, [commandPaletteQuery, registeredCommands]);

  const executeCommand = useCallback((cmd: RegisteredCommand | undefined) => {
    if (!cmd) return;
    setCommandPaletteOpen(false);
    setCommandPaletteQuery('');
    playSoundEffect('click');
    cmd.run();
  }, []);

  useEffect(() => {
    if (!commandPaletteOpen) return;
    const raf = window.requestAnimationFrame(() => {
      commandPaletteInputRef.current?.focus();
    });
    return () => window.cancelAnimationFrame(raf);
  }, [commandPaletteOpen]);

  useEffect(() => {
    setCommandPaletteActiveIndex(0);
  }, [commandPaletteQuery, commandPaletteOpen]);

  // Global Command Palette (Ctrl+Shift+P), Search Agents (Ctrl+K), Quick New Chat (Ctrl+N), Escape & typing sounds
  useEffect(() => {
    const onKeyDown = (e: globalThis.KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.shiftKey && e.key.toLowerCase() === 'p') {
        e.preventDefault();
        setCommandPaletteQuery('');
        setCommandPaletteActiveIndex(0);
        setCommandPaletteOpen((prev) => {
          const next = !prev;
          playSoundEffect(next ? 'slide_open' : 'slide_close');
          return next;
        });
        return;
      }
      if (e.key === 'Escape') {
        if (commandPaletteOpen) {
          e.preventDefault();
          setCommandPaletteOpen(false);
          playSoundEffect('slide_close');
          return;
        }
        if (deleteTarget) {
          setDeleteTarget(null);
          return;
        }
        if (locationModalProject) {
          setLocationModalProject(null);
          return;
        }
        if (settingsOpen) {
          setSettingsOpen(false);
          return;
        }
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'k') {
        e.preventDefault();
        const searchInput = document.getElementById('left-rail-agent-search') as HTMLInputElement | null;
        if (searchInput) {
          searchInput.focus();
          searchInput.select();
        }
        return;
      }
      if ((e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === 'n') {
        e.preventDefault();
        if (activeBot && activeProject) {
          void handleNewChat();
        } else {
          openSettingsModal('agents');
        }
        return;
      }
      if (e.ctrlKey || e.metaKey || e.altKey) return;
      const target = e.target;
      if (!target || !(target instanceof HTMLElement)) return;
      const tag = target.tagName;
      const isTextField =
        tag === 'TEXTAREA' ||
        target.isContentEditable ||
        (tag === 'INPUT' &&
          !['checkbox', 'radio', 'range', 'file', 'button', 'submit', 'reset', 'color'].includes(
            String(target.getAttribute('type') || 'text').toLowerCase(),
          ));
      if (!isTextField) return;
      if (e.key === ' ') {
        playSoundEffect('typing_space');
      } else if (e.key === 'Backspace' || e.key === 'Delete') {
        playSoundEffect('typing_backspace');
      } else if (e.key === 'Enter') {
        playSoundEffect('typing_enter');
      } else if (e.key && e.key.length === 1) {
        playSoundEffect('typing');
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [
    activeBot,
    activeProject,
    commandPaletteOpen,
    deleteTarget,
    handleNewChat,
    locationModalProject,
    openSettingsModal,
    settingsOpen,
  ]);

  const handleChangeBotProvider = async (botId: number, providerId: number | null) => {
    setErrorMessage('');
    try {
      const updated = await botverseApi.updateBot(botId, { provider_id: providerId });
      setBots((prev) => prev.map((b) => (b.id === updated.id ? updated : b)));
      const prov = providerId !== null ? providers.find((p) => p.id === providerId) : null;
      setStatusNotice(
        prov ? `${updated.name} is now pinned to ${prov.label}.` : `${updated.name} now uses Auto-Route.`,
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not update bot API assignment.');
    }
  };

  const handleDropLocalModel = async (file: File) => {
    setErrorMessage('');
    try {
      const payload = await readLocalModelFilePayload(file, {
        assignBotId: activeBot?.id ?? null,
      });
      const res = await botverseApi.importLocalModel(payload);
      setProviders(res.providers);
      if (Array.isArray(res.bots)) {
        setBots(res.bots);
      }
      const nextBots = res.bots ?? bots;
      const assignedBot = res.assigned_bot_id ? nextBots.find((b) => b.id === res.assigned_bot_id) : null;
      setStatusNotice(
        `${res.runtime_message}${assignedBot ? ` Assigned to ${assignedBot.name} for chat.` : ''}`,
      );
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Could not register local model.');
    }
  };

  const handleCreateProject = async (name: string, customPath?: string) => {
    const created = await botverseApi.createProject(name, customPath);
    setProjects((prev) => [...prev, created]);
    setSettings((prev) => ({ ...prev, active_project_id: created.id }));
    setWorkspaceRefreshToken((t) => t + 1);
    playSoundEffect('created');
    setStatusNotice(`Created separate folder for "${created.name}" at ${created.workspace_path}`);
  };

  const handleSelectProject = (projectId: number) => {
    void handleUpdateSettings({ active_project_id: projectId });
    setWorkspaceRefreshToken((t) => t + 1);
  };

  const openProjectLocationModal = (project: Project, prefillPath?: string) => {
    setLocationModalProject(project);
    setLocationDraftPath(prefillPath ?? project.workspace_path ?? '');
    setLocationModalError('');
    setPathCopied(false);
  };

  const handleUpdateProjectLocation = async (mode: 'move' | 'relink' | 'reset') => {
    if (!locationModalProject) return;
    setLocationBusy(true);
    setLocationModalError('');
    try {
      const updated = await botverseApi.updateProjectLocation(
        locationModalProject.id,
        mode === 'reset' ? '' : locationDraftPath.trim(),
        mode,
      );
      setProjects((prev) => prev.map((p) => (p.id === updated.id ? updated : p)));
      setLocationModalProject(null);
      setWorkspaceRefreshToken((t) => t + 1);
      setStatusNotice(`Project "${updated.name}" folder location updated to ${updated.workspace_path}`);
    } catch (err) {
      setLocationModalError(err instanceof Error ? err.message : 'Could not update project folder location.');
    } finally {
      setLocationBusy(false);
    }
  };

  const handleRequestDeleteProject = (project: Project) => {
    setDeleteConfirmText('');
    setDeleteModalError('');
    setDeleteTarget({ kind: 'project', project, preview: null, loading: true });
    void botverseApi
      .getProjectDeletePreview(project.id)
      .then((preview) => {
        setDeleteTarget((curr) =>
          curr && curr.kind === 'project' && curr.project.id === project.id
            ? { ...curr, preview, loading: false }
            : curr,
        );
      })
      .catch(() => {
        setDeleteTarget((curr) =>
          curr && curr.kind === 'project' && curr.project.id === project.id ? { ...curr, loading: false } : curr,
        );
      });
  };

  const handleRequestDeleteBot = (bot: Bot) => {
    setDeleteConfirmText('');
    setDeleteModalError('');
    setDeleteTarget({ kind: 'bot', bot });
  };

  const handleConfirmPermanentDelete = async () => {
    if (!deleteTarget) return;
    setDeleteBusy(true);
    setDeleteModalError('');
    try {
      if (deleteTarget.kind === 'project') {
        const res = await botverseApi.deleteProjectPermanently(deleteTarget.project.id, deleteConfirmText.trim());
        setProjects(res.projects);
        setBots(res.bots);
        setJobs(res.jobs);
        setMemoryCount(res.memoryCount);
        setSettings(res.settings);
        setActiveBotId((prev) => (prev && res.bots.some((b) => b.id === prev) ? prev : (res.bots[0]?.id ?? null)));
        setSelectedBulkBotIds((prev) => prev.filter((id) => res.bots.some((b) => b.id === id)));
        setWorkspaceRefreshToken((t) => t + 1);
        playSoundEffect('delete');
        setStatusNotice(`Permanently deleted "${res.deletedName}" and its entire folder leaving zero traces.`);
        setDeleteTarget(null);
      } else {
        await botverseApi.deleteBot(deleteTarget.bot.id);
        await refreshBootstrap();
        setWorkspaceRefreshToken((t) => t + 1);
        playSoundEffect('delete');
        setStatusNotice(`Permanently deleted bot "${deleteTarget.bot.name}" and all of its chats and history.`);
        setDeleteTarget(null);
      }
    } catch (err) {
      playSoundEffect('error');
      setDeleteModalError(err instanceof Error ? err.message : 'Permanent deletion failed.');
    } finally {
      setDeleteBusy(false);
    }
  };

  const handleSelectThread = async (chatId: number) => {
    const target = threads.find((t) => t.id === chatId);
    if (!target) return;
    setActiveChat(target);
    const res = await botverseApi.loadChatMessages(chatId);
    setMessages(res.messages);
    setActiveTask(res.activeTask ?? null);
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
    playSoundEffect('send');

    try {
      const res = await botverseApi.sendChatMessage(activeChat.id, activeBot.id, activeProject.id, prompt, attachments);
      setMessages((prev) => [
        ...prev.filter((m) => m.id !== tempUserId),
        res.userMessage,
        res.assistantMessage,
      ]);
      const stillRunning = Boolean(res.activeTask && res.activeTask.status === 'running');
      setActiveTask(stillRunning && res.activeTask ? res.activeTask : null);
      setProviders(res.providers);
      setBots(res.bots);
      setMemoryCount(res.memoryCount);
      setWorkspaceRefreshToken((t) => t + 1);
      if (!stillRunning) {
        playSoundEffect('receive');
      }

      // Brief attentive waiting state before settling to idle
      setBotStates((prev) => ({ ...prev, [activeBot.id]: 'waiting' }));
      setTimeout(() => {
        setBotStates((prev) => ({ ...prev, [activeBot.id]: 'idle' }));
      }, 2400);
    } catch (err) {
      setMessages((prev) => prev.filter((m) => m.id !== tempUserId));
      setErrorMessage(err instanceof Error ? err.message : 'Agent request failed.');
      setBotStates((prev) => ({ ...prev, [activeBot.id]: 'error' }));
      playSoundEffect('error');
    } finally {
      setSending(false);
    }
  };

  const handleRunJob = async (jobId: number) => {
    const res = await botverseApi.runJobNow(jobId);
    setJobs(res.jobs);
    setWorkspaceRefreshToken((t) => t + 1);
  };

  const handleToggleBulkBot = (botId: number) => {
    setSelectedBulkBotIds((prev) => (prev.includes(botId) ? prev.filter((id) => id !== botId) : [...prev, botId]));
  };

  const handleRunBulkProcess = async (
    prompt: string,
    attachments: MessageAttachment[],
    saveToThreads: boolean,
  ) => {
    if (!activeProject || selectedBulkBotIds.length === 0) return;
    const targetBots = selectedBulkBotIds
      .map((id) => bots.find((b) => b.id === id))
      .filter((b): b is Bot => Boolean(b));
    if (targetBots.length === 0) return;

    setErrorMessage('');
    setBulkRunning(true);

    const tempRunId = `pending_${Date.now()}`;
    const optimisticRun: BulkProcessRun = {
      runId: tempRunId,
      prompt,
      projectId: activeProject.id,
      attachments: attachments.map((a) => ({ name: a.name, mimeType: a.mimeType, size: a.size })),
      saveToThreads,
      createdAt: new Date().toISOString(),
      totalDurationMs: 0,
      results: targetBots.map((bot) => {
        const pinned = bot.provider_id !== null ? providers.find((p) => p.id === bot.provider_id) : null;
        return {
          botId: bot.id,
          botName: bot.name,
          roleTier: bot.role_tier || 'Specialist',
          teamLabel: bot.team_label || '',
          accentHue: bot.accent_hue,
          avatarSeed: bot.avatar_seed,
          status: 'running',
          content: '',
          providerLabel: pinned ? pinned.label : 'Auto-Route',
          modelTrace: pinned ? pinned.label : 'Auto-Route',
          toolsUsed: [],
          durationMs: 0,
          wordCount: 0,
          chatId: null,
        };
      }),
    };
    setBulkRuns((prev) => [optimisticRun, ...prev]);

    setBotStates((prev) => {
      const next = { ...prev };
      for (const b of targetBots) next[b.id] = 'working';
      return next;
    });
    playSoundEffect('send');

    try {
      const res = await botverseApi.runBulkProcess(
        targetBots.map((b) => b.id),
        activeProject.id,
        prompt,
        attachments,
        saveToThreads,
      );
      setBulkRuns((prev) => prev.map((r) => (r.runId === tempRunId ? res : r)));
      setProviders(res.providers);
      setBots(res.bots);
      setMemoryCount(res.memoryCount);
      setWorkspaceRefreshToken((t) => t + 1);
      const anyOk = res.results.some((r) => r.status === 'ok');
      playSoundEffect(anyOk ? 'receive' : 'error');

      setBotStates((prev) => {
        const next = { ...prev };
        for (const item of res.results) {
          next[item.botId] = item.status === 'error' ? 'error' : 'waiting';
        }
        return next;
      });
      setTimeout(() => {
        setBotStates((prev) => {
          const next = { ...prev };
          for (const item of res.results) {
            if (next[item.botId] === 'waiting') next[item.botId] = 'idle';
          }
          return next;
        });
      }, 2200);
    } catch (err) {
      setBulkRuns((prev) => prev.filter((r) => r.runId !== tempRunId));
      setErrorMessage(err instanceof Error ? err.message : 'Bulk Process failed.');
      playSoundEffect('error');
      setBotStates((prev) => {
        const next = { ...prev };
        for (const b of targetBots) next[b.id] = 'error';
        return next;
      });
    } finally {
      setBulkRunning(false);
    }
  };

  const handleRetryBulkAgent = async (runId: string, botId: number) => {
    const targetRun = bulkRuns.find((r) => r.runId === runId);
    if (!targetRun || !activeProject) return;
    const key = `${runId}:${botId}`;
    setBulkRetryingKey(key);
    setErrorMessage('');
    setBotStates((prev) => ({ ...prev, [botId]: 'working' }));
    try {
      const res = await botverseApi.runBulkProcess(
        [botId],
        targetRun.projectId || activeProject.id,
        targetRun.prompt,
        [],
        targetRun.saveToThreads,
      );
      const updatedItem = res.results[0];
      if (updatedItem) {
        setBulkRuns((prev) =>
          prev.map((run) =>
            run.runId === runId
              ? {
                  ...run,
                  results: run.results.map((item) => (item.botId === botId ? updatedItem : item)),
                }
              : run,
          ),
        );
      }
      setProviders(res.providers);
      setBots(res.bots);
      setMemoryCount(res.memoryCount);
      setWorkspaceRefreshToken((t) => t + 1);
      setBotStates((prev) => ({ ...prev, [botId]: updatedItem?.status === 'error' ? 'error' : 'idle' }));
      playSoundEffect(updatedItem?.status === 'error' ? 'error' : 'receive');
    } catch (err) {
      setErrorMessage(err instanceof Error ? err.message : 'Retry failed.');
      setBotStates((prev) => ({ ...prev, [botId]: 'error' }));
      playSoundEffect('error');
    } finally {
      setBulkRetryingKey(null);
    }
  };

  const handleContinueBulkInChat = (botId: number) => {
    setBulkMode(false);
    setActiveBotId(botId);
    setErrorMessage('');
  };

  if (loading) {
    return (
      <div className="flex h-full items-center justify-center bg-[#f7f6f2] text-sm text-[#626570] dark:bg-[#121316] dark:text-[#969aa6]">
        Loading Botverse workspace...
      </div>
    );
  }

  return (
    <div className="bv-canvas-bg flex h-full w-full overflow-hidden bg-[#f7f6f2] dark:bg-[#121316]">
      <LeftRail
        bots={bots}
        activeBotId={activeBotId}
        botStates={botStates}
        projects={projects}
        activeProjectId={activeProject?.id ?? null}
        locationPresets={locationPresets}
        theme={settings.theme}
        onSelectBot={(id) => {
          setActiveBotId(id);
          setErrorMessage('');
        }}
        onNewChat={() => void handleNewChat()}
        onOpenCreateBot={() => openSettingsModal('agents')}
        onRequestDeleteBot={handleRequestDeleteBot}
        onSelectProject={handleSelectProject}
        onCreateProject={handleCreateProject}
        onOpenProjectLocation={(project) => openProjectLocationModal(project)}
        onDropFolderOnProject={(project, droppedPath) => openProjectLocationModal(project, droppedPath)}
        onRequestDeleteProject={handleRequestDeleteProject}
        onToggleTheme={handleToggleTheme}
        onOpenSettings={openSettingsModal}
        bulkMode={bulkMode}
        selectedBulkBotIds={selectedBulkBotIds}
        onToggleBulkMode={handleToggleBulkMode}
        onToggleBulkBot={handleToggleBulkBot}
        onSelectAllBulkBots={() => setSelectedBulkBotIds(bots.slice(0, 12).map((b) => b.id))}
        onClearBulkBots={() => setSelectedBulkBotIds([])}
        mobileOpen={mobileRailOpen}
        onCloseMobile={() => setMobileRailOpen(false)}
      />

      {bulkMode ? (
        <BulkProcessView
          bots={bots}
          selectedBotIds={selectedBulkBotIds}
          providers={providers}
          strictFreeOnly={settings.strict_free_only}
          activeProject={activeProject}
          runs={bulkRuns}
          running={bulkRunning}
          retryingKey={bulkRetryingKey}
          errorMessage={errorMessage}
          inspectorOpen={inspectorOpen}
          onToggleInspector={() => setInspectorOpen((v) => !v)}
          onOpenMobileRail={() => setMobileRailOpen(true)}
          onToggleSelectBot={handleToggleBulkBot}
          onSelectAllBots={() => setSelectedBulkBotIds(bots.slice(0, 12).map((b) => b.id))}
          onExitBulkMode={() => setBulkMode(false)}
          onRunBulk={handleRunBulkProcess}
          onRetryAgent={handleRetryBulkAgent}
          onContinueInChat={handleContinueBulkInChat}
          onClearRuns={() => setBulkRuns([])}
          onDismissError={() => setErrorMessage('')}
        />
      ) : (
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
          providers={providers}
          activeChat={activeChat}
          activeTask={activeTask}
          threads={threads}
          messages={messages}
          sending={sending}
          errorMessage={errorMessage}
          statusNotice={statusNotice}
          userEmail={settings.user_email}
          inspectorOpen={inspectorOpen}
          onToggleInspector={() => setInspectorOpen((v) => !v)}
          onOpenMobileRail={() => setMobileRailOpen(true)}
          onOpenCreateBot={() => openSettingsModal('agents')}
          onOpenSettings={openSettingsModal}
          onSelectThread={(id) => void handleSelectThread(id)}
          onChangeBotProvider={(providerId) => {
            if (activeBot) void handleChangeBotProvider(activeBot.id, providerId);
          }}
          onDropLocalModel={handleDropLocalModel}
          onImportFolderToWorkspace={async (fileList) => {
            if (!activeProject) return [];
            const { payload } = await prepareWorkspaceImportFiles(fileList);
            if (payload.length === 0) throw new Error('No eligible files found in the selected folder.');
            const res = await botverseApi.importProjectFiles(activeProject.id, { files: payload });
            setWorkspaceRefreshToken((n) => n + 1);
            setStatusNotice(`Imported ${res.importedFiles.length} file(s) into workspace "${activeProject.name}".`);
            return res.importedFiles;
          }}
          onSendMessage={handleSendMessage}
          onDismissError={() => setErrorMessage('')}
          onDismissNotice={() => setStatusNotice('')}
        />
      )}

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
        activeBotId={activeBot?.id ?? null}
        projects={projects}
        activeProjectId={activeProject?.id ?? null}
        providers={providers}
        jobs={jobs}
        skills={skills}
        plugins={plugins}
        settings={settings}
        gpuProfile={gpuProfile}
        dbPath={dbPath}
        onRefreshAll={refreshBootstrap}
        onBotCreated={(bot) => {
          setActiveBotId(bot.id);
          setSettingsOpen(false);
        }}
        onRequestDeleteBot={handleRequestDeleteBot}
        onUpdateSettings={handleUpdateSettings}
      />

      {/* Permanent Zero-Trace Delete Confirmation Modal (Projects & Bots) */}
      {deleteTarget && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label={deleteTarget.kind === 'project' ? 'Permanently delete project' : 'Permanently delete bot'}
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-md rounded-2xl border border-[#d6d2c7] bg-[#f7f6f2] p-5 text-[#1c1d21] shadow-2xl dark:border-[#272a33] dark:bg-[#141519] dark:text-[#e4e5e9]">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2 text-[#dc2626] dark:text-[#f87171]">
                <AlertTriangle className="h-4 w-4 shrink-0" />
                <h2 className="font-display text-sm font-semibold">
                  {deleteTarget.kind === 'project'
                    ? `Permanently delete "${deleteTarget.project.name}"?`
                    : `Permanently delete bot "${deleteTarget.bot.name}"?`}
                </h2>
              </div>
              <button
                type="button"
                onClick={() => setDeleteTarget(null)}
                aria-label="Cancel deletion"
                className="rounded p-1 text-[#626570] hover:bg-[#e8e5dc] dark:text-[#969aa6] dark:hover:bg-[#232630]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-3 rounded-lg border border-[#dc2626]/30 bg-[#dc2626]/10 p-3 text-xs leading-relaxed text-[#991b1b] dark:text-[#fca5a5]">
              {deleteTarget.kind === 'project' ? (
                <>
                  <strong>Permanent &amp; irreversible:</strong> This will completely delete the entire project folder
                  from disk along with all bots, chat messages, memories, terminal logs, daily summaries, routines, and
                  search history. Everything will be permanently gone and cannot be recovered.
                </>
              ) : (
                <>
                  <strong>Permanent &amp; irreversible:</strong> This will delete this bot along with all of its chat
                  threads, messages, memories, active tasks, and scheduled routines, leaving no traces behind. This
                  cannot be undone.
                </>
              )}
            </div>

            {deleteTarget.kind === 'project' && (
              <div className="mt-3 space-y-2.5">
                <div className="rounded-lg border border-[#dedad0] bg-white px-3 py-2 dark:border-[#252831] dark:bg-[#17181d]">
                  <p className="text-[11px] text-[#626570] dark:text-[#8f94a1]">Folder to be wiped from disk:</p>
                  <p className="mt-0.5 break-all font-mono text-[11px] text-[#1c1d21] dark:text-[#e4e5e9]">
                    {deleteTarget.preview?.workspacePath || deleteTarget.project.workspace_path}
                  </p>
                </div>

                {deleteTarget.loading ? (
                  <p className="text-xs text-[#626570] dark:text-[#8f94a1]">Counting project files and records...</p>
                ) : deleteTarget.preview ? (
                  <div className="grid grid-cols-3 gap-1.5 font-mono text-[11px] tabular-nums">
                    <div className="rounded-lg border border-[#dedad0] bg-white px-2.5 py-1.5 dark:border-[#252831] dark:bg-[#17181d]">
                      <span className="block text-[10px] text-[#6a6e7a]">Bots</span>
                      <strong>{deleteTarget.preview.botCount}</strong>
                    </div>
                    <div className="rounded-lg border border-[#dedad0] bg-white px-2.5 py-1.5 dark:border-[#252831] dark:bg-[#17181d]">
                      <span className="block text-[10px] text-[#6a6e7a]">Messages</span>
                      <strong>{deleteTarget.preview.messageCount}</strong>
                    </div>
                    <div className="rounded-lg border border-[#dedad0] bg-white px-2.5 py-1.5 dark:border-[#252831] dark:bg-[#17181d]">
                      <span className="block text-[10px] text-[#6a6e7a]">Memories</span>
                      <strong>{deleteTarget.preview.memoryCount}</strong>
                    </div>
                    <div className="rounded-lg border border-[#dedad0] bg-white px-2.5 py-1.5 dark:border-[#252831] dark:bg-[#17181d]">
                      <span className="block text-[10px] text-[#6a6e7a]">Disk Files</span>
                      <strong>{deleteTarget.preview.diskFileCount}</strong>
                    </div>
                    <div className="rounded-lg border border-[#dedad0] bg-white px-2.5 py-1.5 dark:border-[#252831] dark:bg-[#17181d]">
                      <span className="block text-[10px] text-[#6a6e7a]">Terminal Logs</span>
                      <strong>{deleteTarget.preview.terminalHistoryCount}</strong>
                    </div>
                    <div className="rounded-lg border border-[#dedad0] bg-white px-2.5 py-1.5 dark:border-[#252831] dark:bg-[#17181d]">
                      <span className="block text-[10px] text-[#6a6e7a]">Searches</span>
                      <strong>{deleteTarget.preview.searchHistoryCount}</strong>
                    </div>
                  </div>
                ) : null}

                <div>
                  <label
                    htmlFor="confirm-delete-project-name"
                    className="block text-xs text-[#525560] dark:text-[#969aa6]"
                  >
                    Type <strong className="font-mono">{deleteTarget.project.name}</strong> to confirm permanent
                    deletion:
                  </label>
                  <input
                    id="confirm-delete-project-name"
                    type="text"
                    value={deleteConfirmText}
                    onChange={(e) => setDeleteConfirmText(e.target.value)}
                    placeholder={deleteTarget.project.name}
                    autoFocus
                    className="mt-1 h-9 w-full rounded-lg border border-[#d6d2c7] bg-white px-3 text-xs focus:border-[#dc2626] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                  />
                </div>
              </div>
            )}

            {deleteModalError && (
              <p className="mt-2.5 text-xs text-[#dc2626] dark:text-[#f87171]">{deleteModalError}</p>
            )}

            <div className="mt-4 flex items-center justify-end gap-2">
              <button
                type="button"
                disabled={deleteBusy}
                onClick={() => setDeleteTarget(null)}
                className="rounded-lg border border-[#d6d2c7] px-3 py-1.5 text-xs font-medium text-[#525560] hover:bg-[#e8e5dc] dark:border-[#2a2d37] dark:text-[#969aa6] dark:hover:bg-[#232630]"
              >
                Cancel
              </button>
              <button
                type="button"
                disabled={
                  deleteBusy ||
                  (deleteTarget.kind === 'project' &&
                    deleteConfirmText.trim().toLowerCase() !== deleteTarget.project.name.trim().toLowerCase())
                }
                onClick={() => void handleConfirmPermanentDelete()}
                className="inline-flex items-center gap-1.5 rounded-lg bg-[#dc2626] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#b91c1c] disabled:opacity-45"
              >
                <Trash2 className="h-3.5 w-3.5" />
                <span>{deleteBusy ? 'Deleting...' : 'Delete Permanently'}</span>
              </button>
            </div>
          </div>
        </div>
      )}

      {/* Project Folder Location Tracking & Move/Relink Modal */}
      {locationModalProject && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Project folder location"
          className="fixed inset-0 z-[60] flex items-center justify-center bg-black/60 p-4"
        >
          <div className="w-full max-w-lg rounded-2xl border border-[#d6d2c7] bg-[#f7f6f2] p-5 text-[#1c1d21] shadow-2xl dark:border-[#272a33] dark:bg-[#141519] dark:text-[#e4e5e9]">
            <div className="flex items-start justify-between gap-3">
              <div className="flex items-center gap-2">
                <MapPin className="h-4 w-4 text-[#325dc8] dark:text-[#6b9bff]" />
                <div>
                  <h2 className="font-display text-sm font-semibold">
                    Folder Location — {locationModalProject.name}
                  </h2>
                  <p className="text-[11.5px] text-[#626570] dark:text-[#8f94a1]">
                    Every project has its own tracked folder that can live anywhere on your computer.
                  </p>
                </div>
              </div>
              <button
                type="button"
                onClick={() => setLocationModalProject(null)}
                aria-label="Close folder location dialog"
                className="rounded p-1 text-[#626570] hover:bg-[#e8e5dc] dark:text-[#969aa6] dark:hover:bg-[#232630]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-3 rounded-lg border border-[#dedad0] bg-white p-3 dark:border-[#252831] dark:bg-[#17181d]">
              <div className="flex items-center justify-between gap-2">
                <span className="text-[11px] font-medium text-[#626570] dark:text-[#8f94a1]">
                  Current tracked folder{' '}
                  <span
                    className={
                      locationModalProject.folder_exists === false
                        ? 'text-[#d97706]'
                        : 'text-[#15803d] dark:text-[#86efac]'
                    }
                  >
                    ({locationModalProject.folder_exists === false ? 'Missing on disk — Relink' : 'Verified on disk'})
                  </span>
                </span>
                <button
                  type="button"
                  onClick={() => {
                    if (locationModalProject.workspace_path) {
                      void navigator.clipboard?.writeText(locationModalProject.workspace_path);
                      setPathCopied(true);
                      setTimeout(() => setPathCopied(false), 1800);
                    }
                  }}
                  className="inline-flex items-center gap-1 rounded border border-[#d6d2c7] px-2 py-0.5 text-[11px] text-[#525560] hover:bg-[#efede7] dark:border-[#2a2d37] dark:text-[#969aa6] dark:hover:bg-[#232630]"
                >
                  {pathCopied ? <Check className="h-3 w-3" /> : <Copy className="h-3 w-3" />}
                  <span>{pathCopied ? 'Copied' : 'Copy Path'}</span>
                </button>
              </div>
              <p className="mt-1 break-all font-mono text-[11.5px] text-[#1c1d21] dark:text-[#e4e5e9]">
                {locationModalProject.workspace_path}
              </p>
            </div>

            <div
              onDragOver={(e: DragEvent<HTMLDivElement>) => {
                e.preventDefault();
                setLocationDropActive(true);
              }}
              onDragLeave={() => setLocationDropActive(false)}
              onDrop={(e: DragEvent<HTMLDivElement>) => {
                e.preventDefault();
                setLocationDropActive(false);
                const firstFile = e.dataTransfer?.files?.[0] as (File & { path?: string }) | undefined;
                const dropped =
                  firstFile?.path ||
                  (e.dataTransfer?.getData('text/uri-list') || e.dataTransfer?.getData('text/plain') || '')
                    .split(/\r?\n/)
                    .map((l) => l.trim())
                    .find((l) => l && !l.startsWith('#')) ||
                  '';
                if (dropped) setLocationDraftPath(dropped);
              }}
              className={`mt-3 space-y-2 rounded-xl border border-dashed p-3 transition-colors ${
                locationDropActive
                  ? 'border-[#325dc8] bg-[#325dc8]/10 dark:border-[#5b8af5]'
                  : 'border-[#d6d2c7] bg-white dark:border-[#2a2d37] dark:bg-[#17181d]'
              }`}
            >
              <div className="flex items-center gap-1.5 text-xs font-medium">
                <FolderOpen className="h-3.5 w-3.5 opacity-75" />
                <span>Drop a destination folder here or enter a path</span>
              </div>
              <input
                type="text"
                value={locationDraftPath}
                onChange={(e) => setLocationDraftPath(e.target.value)}
                placeholder="/path/to/parent/or/project-folder"
                aria-label="Destination project folder path"
                className="h-9 w-full rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 font-mono text-xs focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
              />
              {locationPresets.length > 0 && (
                <div className="flex flex-wrap gap-1.5">
                  {locationPresets.map((preset) => (
                    <button
                      key={preset.id}
                      type="button"
                      onClick={() => setLocationDraftPath(preset.path)}
                      className="rounded-md border border-[#d6d2c7] px-2 py-0.5 text-[11px] text-[#525560] hover:bg-[#efede7] dark:border-[#2a2d37] dark:text-[#969aa6] dark:hover:bg-[#232630]"
                    >
                      {preset.label}
                    </button>
                  ))}
                </div>
              )}
            </div>

            {locationModalError && (
              <p className="mt-2.5 text-xs text-[#dc2626] dark:text-[#f87171]">{locationModalError}</p>
            )}

            <div className="mt-4 flex flex-wrap items-center justify-between gap-2">
              <button
                type="button"
                disabled={locationBusy || !locationModalProject.is_custom_location}
                onClick={() => void handleUpdateProjectLocation('reset')}
                className="rounded-lg border border-[#d6d2c7] px-2.5 py-1.5 text-xs text-[#525560] hover:bg-[#e8e5dc] disabled:opacity-40 dark:border-[#2a2d37] dark:text-[#969aa6] dark:hover:bg-[#232630]"
              >
                Reset to Default
              </button>
              <div className="flex items-center gap-2">
                <button
                  type="button"
                  disabled={locationBusy || !locationDraftPath.trim()}
                  onClick={() => void handleUpdateProjectLocation('relink')}
                  className="rounded-lg border border-[#d6d2c7] px-3 py-1.5 text-xs font-medium text-[#1c1d21] hover:bg-[#e8e5dc] disabled:opacity-40 dark:border-[#2a2d37] dark:text-[#e4e5e9] dark:hover:bg-[#232630]"
                >
                  Relink Here
                </button>
                <button
                  type="button"
                  disabled={locationBusy || !locationDraftPath.trim()}
                  onClick={() => void handleUpdateProjectLocation('move')}
                  className="rounded-lg bg-[#325dc8] px-3.5 py-1.5 text-xs font-medium text-white hover:bg-[#284ead] disabled:opacity-40 dark:bg-[#4f80e8]"
                >
                  {locationBusy ? 'Updating...' : 'Move Folder Here'}
                </button>
              </div>
            </div>
          </div>
        </div>
      )}

      {/* Global Command Palette Modal (Ctrl+Shift+P) */}
      {commandPaletteOpen && (
        <div
          id="command-palette-modal"
          role="dialog"
          aria-modal="true"
          aria-label="Global Command Palette"
          onClick={(e) => {
            if (e.target === e.currentTarget) {
              setCommandPaletteOpen(false);
              playSoundEffect('slide_close');
            }
          }}
          className="fixed inset-0 z-[70] flex items-start justify-center bg-black/55 px-4 pt-16 backdrop-blur-[2px]"
        >
          <div className="w-full max-w-xl overflow-hidden rounded-2xl border border-[#d6d2c7] bg-[#f7f6f2] text-[#1c1d21] shadow-2xl dark:border-[#272a33] dark:bg-[#141519] dark:text-[#e4e5e9]">
            <div className="flex items-center gap-2.5 border-b border-[#dedad0] px-4 py-3 dark:border-[#252831]">
              <Command className="h-4 w-4 shrink-0 text-[#325dc8] dark:text-[#6b9bff]" />
              <div className="relative flex-1">
                <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-[#6a6e7a]" />
                <input
                  id="command-palette-input"
                  ref={commandPaletteInputRef}
                  type="text"
                  value={commandPaletteQuery}
                  onChange={(e) => setCommandPaletteQuery(e.target.value)}
                  onKeyDown={(e: ReactKeyboardEvent<HTMLInputElement>) => {
                    if (e.key === 'ArrowDown') {
                      e.preventDefault();
                      setCommandPaletteActiveIndex((idx) =>
                        filteredCommands.length ? (idx + 1) % filteredCommands.length : 0,
                      );
                    } else if (e.key === 'ArrowUp') {
                      e.preventDefault();
                      setCommandPaletteActiveIndex((idx) =>
                        filteredCommands.length ? (idx - 1 + filteredCommands.length) % filteredCommands.length : 0,
                      );
                    } else if (e.key === 'Enter') {
                      e.preventDefault();
                      executeCommand(filteredCommands[commandPaletteActiveIndex] ?? filteredCommands[0]);
                    }
                  }}
                  placeholder="Type a command or search actions..."
                  aria-label="Filter application commands"
                  className="h-9 w-full rounded-lg border border-[#d6d2c7] bg-white pl-8 pr-3 text-xs text-[#1c1d21] placeholder:text-[#7c808d] focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#17181d] dark:text-[#e4e5e9]"
                />
              </div>
              <span className="hidden rounded border border-[#d6d2c7] bg-white px-1.5 py-0.5 font-mono text-[10px] text-[#626570] sm:inline-block dark:border-[#2a2d37] dark:bg-[#1a1c22] dark:text-[#969aa6]">
                Ctrl+Shift+P
              </span>
              <button
                type="button"
                onClick={() => {
                  setCommandPaletteOpen(false);
                  playSoundEffect('slide_close');
                }}
                aria-label="Close command palette"
                className="rounded p-1 text-[#626570] hover:bg-[#e8e5dc] dark:text-[#969aa6] dark:hover:bg-[#232630]"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="max-h-[60vh] overflow-y-auto p-2" role="listbox" aria-label="Registered application commands">
              {filteredCommands.length === 0 ? (
                <div className="px-4 py-8 text-center text-xs text-[#626570] dark:text-[#8f94a1]">
                  No registered commands match "{commandPaletteQuery.trim()}".
                </div>
              ) : (
                <div className="space-y-1">
                  {filteredCommands.map((cmd, index) => {
                    const isActive = index === commandPaletteActiveIndex;
                    return (
                      <button
                        key={cmd.id}
                        type="button"
                        role="option"
                        aria-selected={isActive}
                        onMouseEnter={() => setCommandPaletteActiveIndex(index)}
                        onClick={() => executeCommand(cmd)}
                        className={`flex w-full items-center justify-between gap-3 rounded-xl px-3 py-2.5 text-left transition-colors ${
                          isActive
                            ? 'bg-[#325dc8]/12 text-[#1c1d21] dark:bg-[#4f80e8]/18 dark:text-white'
                            : 'text-[#1c1d21] hover:bg-[#ece9e0] dark:text-[#e4e5e9] dark:hover:bg-[#1f222b]'
                        }`}
                      >
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-2">
                            <span className="rounded bg-[#e6e2d7] px-1.5 py-0.5 font-mono text-[10px] font-medium uppercase tracking-wide text-[#525560] dark:bg-[#232630] dark:text-[#969aa6]">
                              {cmd.category}
                            </span>
                            <span className="truncate text-xs font-medium">{cmd.label}</span>
                          </div>
                          <p className="mt-0.5 truncate text-[11px] text-[#626570] dark:text-[#8f94a1]">
                            {cmd.description}
                          </p>
                        </div>
                        {cmd.shortcut && (
                          <span className="shrink-0 rounded border border-[#d6d2c7] bg-white px-2 py-0.5 font-mono text-[10.5px] text-[#525560] dark:border-[#2a2d37] dark:bg-[#181a20] dark:text-[#969aa6]">
                            {cmd.shortcut}
                          </span>
                        )}
                      </button>
                    );
                  })}
                </div>
              )}
            </div>

            <div className="flex items-center justify-between border-t border-[#dedad0] px-4 py-2 text-[11px] text-[#626570] dark:border-[#252831] dark:text-[#8f94a1]">
              <span>
                {filteredCommands.length} command{filteredCommands.length === 1 ? '' : 's'} registered
              </span>
              <span className="font-mono text-[10.5px]">↑↓ Navigate · Enter Run · Esc Close</span>
            </div>
          </div>
        </div>
      )}

      <FirstLaunchModal
        open={firstLaunchOpen}
        defaultEmail={settings.user_email}
        onSubmit={async (answers) => {
          const res = await botverseApi.submitOnboardingIntake(answers);
          setSettings(res.settings);
          setFirstLaunchOpen(false);
          setStatusNotice('Setup saved! Answers compiled and queued for background delivery.');
        }}
        onSkip={async () => {
          const res = await botverseApi.skipOnboardingIntake();
          setSettings(res.settings);
          setFirstLaunchOpen(false);
        }}
      />
    </div>
  );
}
