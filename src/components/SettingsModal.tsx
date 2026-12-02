import { useEffect, useRef, useState, type DragEvent, type FormEvent } from 'react';
import {
  Check,
  Clock,
  Cpu,
  FileCode2,
  Play,
  Plus,
  Search,
  Settings,
  Sparkles,
  Trash2,
  Upload,
  Volume2,
  Webhook,
  X,
} from 'lucide-react';
import { botverseApi } from '../lib/api';
import { playSoundEffect } from '../lib/soundEffects';
import { formatByteSize, isLocalModelFileName, readLocalModelFilePayload } from '../lib/localModelFile';
import { AGENT_PERSONALITIES, normalizePersonality, type AgentPersonalityId } from '../lib/personalities';
import { detectProviderConfig } from '../lib/routing';
import {
  ALL_BOT_TOOLS,
  type AppSettings,
  type AvatarState,
  type Bot,
  type BotToolId,
  type DiscoveredLocalModel,
  type FontFamilyPreset,
  type GpuMode,
  type GpuProfile,
  type MemoryDistributionSummary,
  type MemoryItem,
  type Project,
  type ProviderProfile,
  type ScheduledJob,
  type SearchHistoryEntry,
  type SkillFile,
  type WebhookPlugin,
  type WorkspaceBackground,
} from '../types/botverse';
import type { SettingsTab } from './LeftRail';
import { AgentEfficiencyCharts } from './AgentEfficiencyCharts';
import { bucketFilterKey, MemoryDistributionChart } from './MemoryDistributionChart';
import { ProceduralAvatar } from './ProceduralAvatar';

interface SettingsModalProps {
  open: boolean;
  initialTab: SettingsTab;
  onClose: () => void;
  bots: Bot[];
  activeBotId: number | null;
  projects: Project[];
  activeProjectId: number | null;
  providers: ProviderProfile[];
  jobs: ScheduledJob[];
  skills: SkillFile[];
  plugins: WebhookPlugin[];
  settings: AppSettings;
  gpuProfile: GpuProfile | null;
  dbPath: string;
  onRefreshAll: () => Promise<void>;
  onBotCreated: (bot: Bot) => void;
  onRequestDeleteBot?: (bot: Bot) => void;
  onUpdateSettings: (partial: Partial<AppSettings>) => Promise<void>;
}

const HUE_PRESETS = [215, 195, 162, 138, 36, 12, 265, 295];

export function SettingsModal({
  open,
  initialTab,
  onClose,
  bots,
  activeBotId,
  projects,
  activeProjectId,
  providers,
  jobs,
  skills,
  plugins,
  settings,
  gpuProfile,
  dbPath,
  onRefreshAll,
  onBotCreated,
  onRequestDeleteBot,
  onUpdateSettings,
}: SettingsModalProps) {
  const [tab, setTab] = useState<SettingsTab>(initialTab);
  const [feedback, setFeedback] = useState<{ kind: 'ok' | 'err'; text: string } | null>(null);

  // Connections & Local Model drag-and-drop state
  const [connHint, setConnHint] = useState('');
  const [connLabel, setConnLabel] = useState('');
  const [connType, setConnType] = useState<'gemini' | 'openai_compat' | 'local'>('local');
  const [connBaseUrl, setConnBaseUrl] = useState('http://127.0.0.1:11434/v1');
  const [connModel, setConnModel] = useState('llama3.2:3b');
  const [connEnvVar, setConnEnvVar] = useState('');
  const [connCap, setConnCap] = useState(250);
  const [connFree, setConnFree] = useState(true);
  const [testingId, setTestingId] = useState<number | null>(null);
  const [testResults, setTestResults] = useState<Record<number, { ok: boolean; latencyMs: number; message: string }>>({});
  const [localDropUrl, setLocalDropUrl] = useState('http://127.0.0.1:11434/v1');
  const [assignLocalToActive, setAssignLocalToActive] = useState(true);
  const [localDragActive, setLocalDragActive] = useState(false);
  const [importingLocal, setImportingLocal] = useState(false);
  const [scanningLocal, setScanningLocal] = useState(false);
  const [discoveredLocal, setDiscoveredLocal] = useState<{
    models: DiscoveredLocalModel[];
    ollamaOnline: boolean;
    llamaServerOnline: boolean;
    llamaCliAvailable: boolean;
  } | null>(null);
  const localModelFileRef = useRef<HTMLInputElement | null>(null);

  // Agents form state
  const [editingBotId, setEditingBotId] = useState<number | null>(null);
  const [botName, setBotName] = useState('');
  const [botDesc, setBotDesc] = useState('');
  const [botPrompt, setBotPrompt] = useState('');
  const [botPersonality, setBotPersonality] = useState<AgentPersonalityId>('neutral');
  const [botProviderId, setBotProviderId] = useState<string>('');
  const [botTools, setBotTools] = useState<BotToolId[]>(['files', 'memory', 'python_eval']);
  const [botHue, setBotHue] = useState(215);
  const [previewState, setPreviewState] = useState<AvatarState>('idle');

  // Routines state
  const [jobTitle, setJobTitle] = useState('');
  const [jobPrompt, setJobPrompt] = useState('');
  const [jobBotId, setJobBotId] = useState<string>('');
  const [jobSchedule, setJobSchedule] = useState<'once' | 'interval'>('interval');
  const [jobInterval, setJobInterval] = useState(60);
  const [runningJobId, setRunningJobId] = useState<number | null>(null);

  // Skills state
  const [skillFilename, setSkillFilename] = useState('');
  const [skillContent, setSkillContent] = useState('');

  // Memory & Search History state
  const [memQuery, setMemQuery] = useState('');
  const [memories, setMemories] = useState<MemoryItem[]>([]);
  const [memDistribution, setMemDistribution] = useState<MemoryDistributionSummary | null>(null);
  const [memFolderFilter, setMemFolderFilter] = useState('');
  const [newFact, setNewFact] = useState('');
  const [newCategory, setNewCategory] = useState('architecture');
  const [newMemProjectId, setNewMemProjectId] = useState<string>(activeProjectId ? String(activeProjectId) : 'global');
  const [searchHistory, setSearchHistory] = useState<SearchHistoryEntry[]>([]);
  const [searchPruneAge, setSearchPruneAge] = useState<'1' | '7' | '30' | 'all'>('7');
  const [pruningSearchHistory, setPruningSearchHistory] = useState(false);

  // Plugin state
  const [pluginName, setPluginName] = useState('');
  const [pluginDesc, setPluginDesc] = useState('');
  const [pluginUrl, setPluginUrl] = useState('');
  const [pluginMethod, setPluginMethod] = useState<'GET' | 'POST'>('POST');

  // General state
  const [emailDraft, setEmailDraft] = useState(settings.user_email);
  const [maxTokensDraft, setMaxTokensDraft] = useState(settings.max_output_tokens || 0);
  const [soundVolumeDraft, setSoundVolumeDraft] = useState(settings.sound_volume ?? 55);
  const [bgColorDraft, setBgColorDraft] = useState(settings.workspace_bg_color || '#121316');

  useEffect(() => {
    setTab(initialTab);
    setFeedback(null);
  }, [initialTab, open]);

  useEffect(() => {
    setNewMemProjectId(activeProjectId ? String(activeProjectId) : 'global');
  }, [activeProjectId]);

  useEffect(() => {
    setEmailDraft(settings.user_email);
  }, [settings.user_email]);

  useEffect(() => {
    setMaxTokensDraft(settings.max_output_tokens || 0);
  }, [settings.max_output_tokens]);

  useEffect(() => {
    setSoundVolumeDraft(settings.sound_volume ?? 55);
  }, [settings.sound_volume]);

  useEffect(() => {
    setBgColorDraft(settings.workspace_bg_color || '#121316');
  }, [settings.workspace_bg_color]);

  useEffect(() => {
    if (open && tab === 'memory') {
      void loadMemories(memQuery, memFolderFilter);
      void loadSearchHistory();
    }
  }, [open, tab]);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: globalThis.KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open, onClose]);

  const loadSearchHistory = async () => {
    try {
      const res = await botverseApi.listSearchHistory({ limit: 50 });
      setSearchHistory(res.entries ?? []);
    } catch {
      setSearchHistory([]);
    }
  };

  const loadMemories = async (q = '', folderFilter = memFolderFilter) => {
    try {
      const res = await botverseApi.searchMemories(q, folderFilter || null);
      setMemories(res.memories);
      if (res.distribution) {
        setMemDistribution(res.distribution);
      } else {
        const dist = await botverseApi.getMemoryDistribution();
        setMemDistribution(dist);
      }
      if (q.trim()) {
        void loadSearchHistory();
      }
    } catch {
      setMemories([]);
    }
  };

  const handleDeleteSearchHistoryEntry = async (entryId: number) => {
    try {
      await botverseApi.deleteSearchHistoryEntry(entryId);
      setSearchHistory((prev) => prev.filter((item) => item.id !== entryId));
      playSoundEffect('delete');
    } catch (err) {
      playSoundEffect('error');
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Could not delete search history item.' });
    }
  };

  const handlePruneSearchHistory = async () => {
    setPruningSearchHistory(true);
    setFeedback(null);
    try {
      const options =
        searchPruneAge === 'all' ? { clearAll: true } : { olderThanDays: Number(searchPruneAge) };
      const res = await botverseApi.pruneSearchHistory(options);
      setSearchHistory(res.entries ?? []);
      if (res.deletedCount > 0) playSoundEffect('delete');
      setFeedback({
        kind: 'ok',
        text:
          res.deletedCount > 0
            ? `Deleted ${res.deletedCount} search history item(s).`
            : 'No search history entries matched that age range.',
      });
    } catch (err) {
      playSoundEffect('error');
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Could not prune search history.' });
    } finally {
      setPruningSearchHistory(false);
    }
  };

  if (!open) return null;

  const handleAutoDetect = (value: string) => {
    setConnHint(value);
    if (!value.trim()) return;
    const detected = detectProviderConfig(value);
    setConnType(detected.provider_type);
    setConnLabel(detected.suggested_label);
    setConnBaseUrl(detected.suggested_base_url);
    setConnModel(detected.suggested_model_id);
    setConnEnvVar(detected.suggested_env_var);
    setConnFree(detected.is_free);
  };

  const handleCreateConnection = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await botverseApi.createProvider({
        label: connLabel,
        provider_type: connType,
        env_var_name: connEnvVar,
        base_url: connBaseUrl,
        model_id: connModel,
        daily_cap: connCap,
        is_free: connFree,
        priority: providers.length + 1,
      });
      setConnHint('');
      setConnLabel('');
      await onRefreshAll();
      playSoundEffect('success');
      setFeedback({ kind: 'ok', text: 'Connection profile added to router.' });
    } catch (err) {
      playSoundEffect('error');
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Failed to add connection.' });
    }
  };

  const handleTestProvider = async (id: number) => {
    setTestingId(id);
    setFeedback(null);
    try {
      const res = await botverseApi.testProvider(id);
      setTestResults((prev) => ({ ...prev, [id]: res }));
    } catch (err) {
      setTestResults((prev) => ({
        ...prev,
        [id]: { ok: false, latencyMs: 0, message: err instanceof Error ? err.message : 'Connection test failed.' },
      }));
    } finally {
      setTestingId(null);
    }
  };

  const activeBot = bots.find((b) => b.id === activeBotId) ?? null;
  const localProviders = providers.filter((p) => p.provider_type === 'local');
  const cloudProviders = providers.filter((p) => p.provider_type !== 'local');

  const handleAssignBotProvider = async (botId: number, providerId: number | null) => {
    setFeedback(null);
    try {
      const updated = await botverseApi.updateBot(botId, { provider_id: providerId });
      await onRefreshAll();
      const prov = providerId !== null ? providers.find((p) => p.id === providerId) : null;
      setFeedback({
        kind: 'ok',
        text: prov ? `${updated.name} is now pinned to ${prov.label}.` : `${updated.name} now uses Auto-Route.`,
      });
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Could not update bot API.' });
    }
  };

  const handleImportLocalFile = async (file: File) => {
    if (!isLocalModelFileName(file.name)) {
      setFeedback({
        kind: 'err',
        text: 'Drop a local model file (.gguf, .ggml, .bin, .safetensors, .onnx, or Modelfile).',
      });
      return;
    }
    setImportingLocal(true);
    setFeedback(null);
    try {
      const payload = await readLocalModelFilePayload(file, {
        baseUrl: localDropUrl.trim(),
        assignBotId: assignLocalToActive && activeBot ? activeBot.id : null,
      });
      const res = await botverseApi.importLocalModel(payload);
      await onRefreshAll();
      const targetBot = res.assigned_bot_id ? (res.bots ?? bots).find((b) => b.id === res.assigned_bot_id) : null;
      setFeedback({
        kind: 'ok',
        text: `${res.runtime_message}${targetBot ? ` Assigned to ${targetBot.name} for chat.` : ''}`,
      });
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Could not register local model.' });
    } finally {
      setImportingLocal(false);
    }
  };

  const handleDropZoneDrop = (e: DragEvent<HTMLDivElement>) => {
    e.preventDefault();
    setLocalDragActive(false);
    const files = Array.from(e.dataTransfer?.files ?? []);
    const modelFile = files.find((f) => isLocalModelFileName(f.name)) ?? files[0];
    if (modelFile) void handleImportLocalFile(modelFile);
  };

  const handleScanLocalRuntimes = async () => {
    setScanningLocal(true);
    setFeedback(null);
    try {
      const res = await botverseApi.discoverLocalModels();
      setDiscoveredLocal({
        models: res.models,
        ollamaOnline: res.ollamaOnline,
        llamaServerOnline: res.llamaServerOnline,
        llamaCliAvailable: res.llamaCliAvailable,
      });
    } catch (err) {
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Could not scan local runtimes.' });
    } finally {
      setScanningLocal(false);
    }
  };

  const resetBotForm = () => {
    setEditingBotId(null);
    setBotName('');
    setBotDesc('');
    setBotPrompt('');
    setBotPersonality('neutral');
    setBotProviderId('');
    setBotTools(['files', 'memory', 'python_eval']);
    setBotHue(215);
  };

  const startEditBot = (bot: Bot) => {
    setEditingBotId(bot.id);
    setBotName(bot.name);
    setBotDesc(bot.description);
    setBotPrompt(bot.system_prompt);
    setBotPersonality(normalizePersonality(bot.personality));
    setBotProviderId(bot.provider_id ? String(bot.provider_id) : '');
    setBotTools(bot.tools);
    setBotHue(bot.accent_hue);
  };

  const toggleBotTool = (toolId: BotToolId) => {
    setBotTools((prev) => (prev.includes(toolId) ? prev.filter((t) => t !== toolId) : [...prev, toolId]));
  };

  const handleSaveBot = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!botName.trim()) {
      setFeedback({ kind: 'err', text: 'Agent name is required.' });
      return;
    }
    try {
      const payload = {
        name: botName.trim(),
        description: botDesc.trim(),
        system_prompt: botPrompt.trim(),
        personality: botPersonality,
        provider_id: botProviderId ? Number(botProviderId) : null,
        tools: botTools,
        accent_hue: botHue,
      };
      if (editingBotId) {
        await botverseApi.updateBot(editingBotId, payload);
        await onRefreshAll();
        playSoundEffect('success');
        setFeedback({ kind: 'ok', text: `Updated agent "${payload.name}".` });
      } else {
        const created = await botverseApi.createBot(payload);
        await onRefreshAll();
        playSoundEffect('created');
        onBotCreated(created);
        setFeedback({ kind: 'ok', text: `Created specialist agent "${created.name}".` });
      }
      resetBotForm();
    } catch (err) {
      playSoundEffect('error');
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Could not save agent.' });
    }
  };

  const handleDeleteBot = async (bot: Bot) => {
    if (onRequestDeleteBot) {
      onRequestDeleteBot(bot);
      return;
    }
    setFeedback(null);
    try {
      await botverseApi.deleteBot(bot.id);
      if (editingBotId === bot.id) resetBotForm();
      await onRefreshAll();
      playSoundEffect('delete');
      setFeedback({ kind: 'ok', text: `Removed agent "${bot.name}".` });
    } catch (err) {
      playSoundEffect('error');
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Delete failed.' });
    }
  };

  const handleCreateJob = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    const chosenBot = Number(jobBotId || bots[0]?.id);
    const chosenProject = activeProjectId ?? projects[0]?.id;
    if (!chosenBot || !chosenProject) {
      setFeedback({ kind: 'err', text: 'Create at least one specialist agent before scheduling a routine.' });
      return;
    }
    try {
      await botverseApi.createJob({
        bot_id: chosenBot,
        project_id: chosenProject,
        title: jobTitle,
        prompt: jobPrompt,
        schedule_type: jobSchedule,
        interval_minutes: jobInterval,
      });
      setJobTitle('');
      setJobPrompt('');
      await onRefreshAll();
      playSoundEffect('success');
      setFeedback({ kind: 'ok', text: 'Scheduled routine saved.' });
    } catch (err) {
      playSoundEffect('error');
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Failed to create routine.' });
    }
  };

  const handleRunJob = async (id: number) => {
    setRunningJobId(id);
    setFeedback(null);
    try {
      await botverseApi.runJobNow(id);
      await onRefreshAll();
      playSoundEffect('receive');
      setFeedback({ kind: 'ok', text: 'Routine executed.' });
    } catch (err) {
      playSoundEffect('error');
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Routine execution failed.' });
    } finally {
      setRunningJobId(null);
    }
  };

  const handleSaveSkill = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!skillFilename.trim() || !skillContent.trim()) {
      setFeedback({ kind: 'err', text: 'Filename and markdown rule content are required.' });
      return;
    }
    try {
      await botverseApi.saveSkill(skillFilename, skillContent);
      setSkillFilename('');
      setSkillContent('');
      await onRefreshAll();
      playSoundEffect('success');
      setFeedback({ kind: 'ok', text: 'Markdown skill saved to workspace skills directory.' });
    } catch (err) {
      playSoundEffect('error');
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Failed to save skill.' });
    }
  };

  const handleAddMemory = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    if (!newFact.trim()) {
      setFeedback({ kind: 'err', text: 'Enter a fact to index in FTS5 memory.' });
      return;
    }
    try {
      const chosenProjectId = newMemProjectId === 'global' ? null : Number(newMemProjectId);
      await botverseApi.addMemory(newFact, newCategory, chosenProjectId);
      setNewFact('');
      await loadMemories(memQuery, memFolderFilter);
      await onRefreshAll();
      playSoundEffect('success');
      setFeedback({ kind: 'ok', text: 'Fact indexed in SQLite FTS5 memory.' });
    } catch (err) {
      playSoundEffect('error');
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Failed to save memory.' });
    }
  };

  const handleAddPlugin = async (e: FormEvent) => {
    e.preventDefault();
    setFeedback(null);
    try {
      await botverseApi.createPlugin({
        name: pluginName,
        description: pluginDesc,
        webhook_url: pluginUrl,
        method: pluginMethod,
      });
      setPluginName('');
      setPluginDesc('');
      setPluginUrl('');
      await onRefreshAll();
      playSoundEffect('success');
      setFeedback({ kind: 'ok', text: 'Webhook plugin registered.' });
    } catch (err) {
      playSoundEffect('error');
      setFeedback({ kind: 'err', text: err instanceof Error ? err.message : 'Failed to register plugin.' });
    }
  };

  const navItems: { id: SettingsTab; label: string; icon: typeof Settings }[] = [
    { id: 'connections', label: 'Connections', icon: Cpu },
    { id: 'agents', label: 'Agents & Bots', icon: Sparkles },
    { id: 'routines', label: 'Routines', icon: Clock },
    { id: 'skills', label: 'Skills (.md)', icon: FileCode2 },
    { id: 'memory', label: 'Memory (FTS5)', icon: Search },
    { id: 'general', label: 'General & Plugins', icon: Settings },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Botverse Settings"
      className="fixed inset-0 z-50 flex items-center justify-center bg-black/55 p-4"
    >
      <div className="flex h-[min(86vh,720px)] w-full max-w-[920px] flex-col overflow-hidden rounded-2xl border border-[#d6d2c7] bg-[#f7f6f2] text-[#1c1d21] shadow-2xl dark:border-[#272a33] dark:bg-[#141519] dark:text-[#e4e5e9]">
        {/* Modal Header */}
        <div className="flex h-14 shrink-0 items-center justify-between border-b border-[#e2dfd7] px-5 dark:border-[#22242c]">
          <h2 className="font-display text-[15px] font-semibold">Workspace Settings</h2>
          <button
            type="button"
            onClick={onClose}
            aria-label="Close settings modal"
            className="inline-flex h-8 w-8 items-center justify-center rounded-md text-[#626570] transition-colors hover:bg-[#e8e5dc] hover:text-[#1c1d21] dark:text-[#969aa6] dark:hover:bg-[#232630] dark:hover:text-[#e4e5e9]"
          >
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="flex min-h-0 flex-1 flex-col md:flex-row">
          {/* Left Tab Rail */}
          <nav
            aria-label="Settings sections"
            className="flex shrink-0 gap-1 overflow-x-auto border-b border-[#e2dfd7] bg-[#efede7] p-2.5 md:w-52 md:flex-col md:border-r md:border-b-0 dark:border-[#22242c] dark:bg-[#17181d]"
          >
            {navItems.map((item) => {
              const Icon = item.icon;
              const active = tab === item.id;
              return (
                <button
                  key={item.id}
                  type="button"
                  onClick={() => {
                    setTab(item.id);
                    setFeedback(null);
                  }}
                  className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-left text-[13px] font-medium transition-colors whitespace-nowrap shrink-0 ${
                    active
                      ? 'bg-[#e2dfd5] text-[#1c1d21] dark:bg-[#232630] dark:text-[#f2f3f5]'
                      : 'text-[#525560] hover:bg-[#e8e5dc] dark:text-[#969aa6] dark:hover:bg-[#1d1f27]'
                  }`}
                >
                  <Icon className="h-4 w-4 shrink-0 opacity-80" />
                  <span>{item.label}</span>
                </button>
              );
            })}
          </nav>

          {/* Right Pane Content */}
          <div className="min-h-0 flex-1 overflow-y-auto p-5">
            {feedback && (
              <div
                role="status"
                className={`mb-4 rounded-lg border px-3 py-2 text-xs ${
                  feedback.kind === 'ok'
                    ? 'border-[#16a34a]/30 bg-[#16a34a]/10 text-[#15803d] dark:text-[#86efac]'
                    : 'border-[#dc2626]/30 bg-[#dc2626]/10 text-[#b91c1c] dark:text-[#fca5a5]'
                }`}
              >
                {feedback.text}
              </div>
            )}

            {/* CONNECTIONS PANE */}
            {tab === 'connections' && (
              <div className="space-y-6">
                <div>
                  <h3 className="font-display text-sm font-semibold">Provider Routing &amp; Free-Tier Caps</h3>
                  <p className="mt-1 text-xs leading-relaxed text-[#626570] dark:text-[#8f94a1]">
                    Gemini models authenticate automatically via server environment secrets. Add local llama.cpp or Ollama
                    endpoints, set daily request caps, and test live failover priority.
                  </p>
                </div>

                {/* Local Models Drag & Drop */}
                <div className="space-y-3 rounded-xl border border-[#dedad0] bg-white p-4 dark:border-[#252831] dark:bg-[#17181d]">
                  <div>
                    <h4 className="font-display text-xs font-semibold">Local Models (Drag &amp; Drop)</h4>
                    <p className="mt-0.5 text-[11.5px] text-[#626570] dark:text-[#8f94a1]">
                      Drop .gguf, .ggml, .bin, .safetensors, .onnx, or Ollama Modelfile files here — or straight onto the
                      chat canvas — to register with iGPU-tuned offload and chat immediately.
                    </p>
                  </div>
                  <div
                    onDragOver={(e) => {
                      e.preventDefault();
                      setLocalDragActive(true);
                    }}
                    onDragLeave={() => setLocalDragActive(false)}
                    onDrop={handleDropZoneDrop}
                    className={`rounded-xl border-2 border-dashed p-4 text-center transition-colors ${
                      localDragActive
                        ? 'border-[#325dc8] bg-[#325dc8]/10 dark:border-[#5b8af5] dark:bg-[#5b8af5]/10'
                        : 'border-[#d6d2c7] bg-[#f7f6f2] dark:border-[#2a2d37] dark:bg-[#121316]'
                    }`}
                  >
                    <Upload className="mx-auto h-5 w-5 text-[#626570] dark:text-[#8f94a1]" />
                    <p className="mt-1.5 text-xs font-semibold">
                      {importingLocal ? 'Registering local model...' : 'Drop local model weights or Modelfile here'}
                    </p>
                    <p className="mt-0.5 font-mono text-[11px] text-[#6a6e7a] dark:text-[#848996]">
                      .gguf · .ggml · .bin · .safetensors · .onnx · Modelfile
                    </p>
                    <div className="mt-3 flex flex-wrap items-center justify-center gap-2">
                      <input
                        type="url"
                        value={localDropUrl}
                        onChange={(e) => setLocalDropUrl(e.target.value)}
                        placeholder="http://127.0.0.1:11434/v1"
                        aria-label="Local runtime endpoint URL"
                        className="h-8 w-52 rounded-lg border border-[#d6d2c7] bg-white px-2.5 font-mono text-[11.5px] focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#17181d]"
                      />
                      <input
                        ref={localModelFileRef}
                        type="file"
                        accept=".gguf,.ggml,.bin,.safetensors,.onnx,.modelfile,Modelfile"
                        className="hidden"
                        onChange={(e) => {
                          const f = e.target.files?.[0];
                          e.target.value = '';
                          if (f) void handleImportLocalFile(f);
                        }}
                      />
                      <button
                        type="button"
                        disabled={importingLocal}
                        onClick={() => localModelFileRef.current?.click()}
                        className="rounded-lg bg-[#325dc8] px-3 py-1.5 text-xs font-medium text-white hover:bg-[#284ead] disabled:opacity-50 dark:bg-[#4f80e8]"
                      >
                        Browse Model File
                      </button>
                      <button
                        type="button"
                        disabled={scanningLocal}
                        onClick={() => void handleScanLocalRuntimes()}
                        className="rounded-lg border border-[#d6d2c7] px-3 py-1.5 text-xs font-medium text-[#1c1d21] hover:bg-[#efede7] disabled:opacity-50 dark:border-[#2a2d37] dark:text-[#e4e5e9] dark:hover:bg-[#232630]"
                      >
                        {scanningLocal ? 'Scanning...' : 'Scan Local Runtime'}
                      </button>
                      <label className="inline-flex cursor-pointer items-center gap-1.5 text-xs text-[#525560] dark:text-[#969aa6]">
                        <input
                          type="checkbox"
                          checked={assignLocalToActive}
                          onChange={(e) => setAssignLocalToActive(e.target.checked)}
                          className="h-3.5 w-3.5 accent-[#325dc8]"
                        />
                        <span>{activeBot ? `Use in chat (${activeBot.name})` : 'Assign to active bot'}</span>
                      </label>
                    </div>
                  </div>

                  {discoveredLocal && (
                    <div className="space-y-2 border-t border-[#ece9e1] pt-2.5 dark:border-[#22242c]">
                      <p className="font-mono text-[11px] text-[#6a6e7a] dark:text-[#848996]">
                        Ollama: {discoveredLocal.ollamaOnline ? 'Online' : 'Offline'} · llama-server:{' '}
                        {discoveredLocal.llamaServerOnline ? 'Online' : 'Offline'} · llama-cli:{' '}
                        {discoveredLocal.llamaCliAvailable ? 'Ready' : 'Not on PATH'}
                      </p>
                      {discoveredLocal.models.length === 0 ? (
                        <p className="text-xs text-[#6a6e7a] dark:text-[#848996]">
                          No local models detected yet. Start Ollama or llama-server, or drop a .gguf file above.
                        </p>
                      ) : (
                        discoveredLocal.models.map((dm) => (
                          <div
                            key={`${dm.runtime}-${dm.model_id}`}
                            className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-[#ece9e1] bg-[#f7f6f2] px-3 py-2 dark:border-[#242731] dark:bg-[#121316]"
                          >
                            <div className="min-w-0">
                              <p className="truncate text-xs font-semibold">{dm.label || dm.model_id}</p>
                              <p className="truncate font-mono text-[11px] text-[#6a6e7a] dark:text-[#848996]">
                                {[
                                  dm.runtime,
                                  dm.model_id,
                                  dm.parameter_size,
                                  dm.quantization,
                                  dm.size_bytes ? formatByteSize(dm.size_bytes) : '',
                                ]
                                  .filter(Boolean)
                                  .join(' · ')}
                              </p>
                            </div>
                            <button
                              type="button"
                              onClick={async () => {
                                try {
                                  const res = await botverseApi.importLocalModel({
                                    filename: `${dm.model_id}.gguf`,
                                    model_id: dm.model_id,
                                    label: dm.label || dm.model_id,
                                    base_url: dm.base_url || localDropUrl.trim(),
                                    source_path: dm.source_path || '',
                                    file_size: dm.size_bytes || 0,
                                    assign_bot_id: activeBot?.id ?? null,
                                  });
                                  await onRefreshAll();
                                  setFeedback({
                                    kind: 'ok',
                                    text: `Connected ${res.model_id}${activeBot ? ` to ${activeBot.name}` : ''}.`,
                                  });
                                } catch (err) {
                                  setFeedback({
                                    kind: 'err',
                                    text: err instanceof Error ? err.message : 'Could not connect local model.',
                                  });
                                }
                              }}
                              className="rounded-md border border-[#d6d2c7] px-2.5 py-1 text-xs font-medium hover:bg-[#efede7] dark:border-[#2a2d37] dark:hover:bg-[#232630]"
                            >
                              {activeBot ? `Use with ${activeBot.name}` : 'Add Route'}
                            </button>
                          </div>
                        ))
                      )}
                    </div>
                  )}
                </div>

                <div className="space-y-2.5">
                  {providers.map((p) => {
                    const testRes = testResults[p.id];
                    const coolingDown = p.cooldown_until > Date.now();
                    const isPinnedToActive = Boolean(activeBot && activeBot.provider_id === p.id);
                    return (
                      <div
                        key={p.id}
                        className="rounded-xl border border-[#dedad0] bg-white p-3.5 dark:border-[#252831] dark:bg-[#17181d]"
                      >
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="min-w-0">
                            <div className="flex items-center gap-2">
                              <span className="text-[13.5px] font-semibold">{p.label}</span>
                              <span className="font-mono text-xs text-[#6a6e7a] dark:text-[#848996]">
                                {p.model_id}
                              </span>
                            </div>
                            <p className="mt-0.5 text-xs text-[#6a6e7a] dark:text-[#848996]">
                              <span>{p.provider_type === 'local' ? 'Local Model' : p.is_free ? 'Free Tier' : 'Paid Tier'}</span>
                              <span aria-hidden="true"> · </span>
                              <span className="font-mono tabular-nums">
                                {p.used_today}/{p.daily_cap} today
                              </span>
                              <span aria-hidden="true"> · </span>
                              <span>Priority {p.priority}</span>
                              {coolingDown && (
                                <>
                                  <span aria-hidden="true"> · </span>
                                  <span className="text-[#d97706]">Cooldown active</span>
                                </>
                              )}
                            </p>
                          </div>

                          <div className="flex items-center gap-1.5">
                            {activeBot && p.enabled && (
                              <button
                                type="button"
                                disabled={isPinnedToActive}
                                onClick={() => void handleAssignBotProvider(activeBot.id, p.id)}
                                className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                                  isPinnedToActive
                                    ? 'border border-[#325dc8]/40 text-[#325dc8] dark:border-[#5b8af5]/40 dark:text-[#6b9bff]'
                                    : 'bg-[#325dc8] text-white hover:bg-[#284ead] dark:bg-[#4f80e8]'
                                }`}
                              >
                                {isPinnedToActive ? `Active (${activeBot.name})` : 'Use in Chat'}
                              </button>
                            )}
                            <button
                              type="button"
                              onClick={() => void handleTestProvider(p.id)}
                              disabled={testingId === p.id}
                              className="rounded-md border border-[#d6d2c7] px-2.5 py-1 text-xs font-medium text-[#1c1d21] transition-colors hover:bg-[#efede7] disabled:opacity-50 dark:border-[#2a2d37] dark:text-[#e4e5e9] dark:hover:bg-[#232630]"
                            >
                              {testingId === p.id ? 'Testing...' : 'Test'}
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await botverseApi.updateProvider(p.id, { enabled: !p.enabled });
                                await onRefreshAll();
                              }}
                              className="rounded-md border border-[#d6d2c7] px-2.5 py-1 text-xs text-[#525560] hover:bg-[#efede7] dark:border-[#2a2d37] dark:text-[#969aa6] dark:hover:bg-[#232630]"
                            >
                              {p.enabled ? 'Disable' : 'Enable'}
                            </button>
                            {providers.length > 1 && (
                              <button
                                type="button"
                                onClick={async () => {
                                  await botverseApi.deleteProvider(p.id);
                                  await onRefreshAll();
                                }}
                                aria-label={`Delete connection ${p.label}`}
                                className="rounded-md p-1.5 text-[#777b87] hover:bg-[#fee2e2] hover:text-[#dc2626] dark:hover:bg-[#3b1c1f] dark:hover:text-[#f87171]"
                              >
                                <Trash2 className="h-3.5 w-3.5" />
                              </button>
                            )}
                          </div>
                        </div>
                        {testRes && (
                          <p
                            className={`mt-2 font-mono text-[11.5px] ${
                              testRes.ok ? 'text-[#15803d] dark:text-[#86efac]' : 'text-[#b91c1c] dark:text-[#fca5a5]'
                            }`}
                          >
                            {testRes.ok ? `OK (${testRes.latencyMs}ms): ` : 'Failed: '}
                            {testRes.message}
                          </p>
                        )}
                      </div>
                    );
                  })}
                </div>

                <form
                  onSubmit={handleCreateConnection}
                  className="space-y-3 rounded-xl border border-[#dedad0] bg-white p-4 dark:border-[#252831] dark:bg-[#17181d]"
                >
                  <h4 className="text-xs font-semibold text-[#32353d] dark:text-[#d2d5de]">
                    Add Local or Server-Managed Provider Route
                  </h4>
                  <div>
                    <label htmlFor="conn-hint" className="block text-xs text-[#626570] dark:text-[#8f94a1]">
                      Quick Auto-Detect (paste endpoint URL or provider name: Ollama, llama.cpp, Groq, OpenRouter)
                    </label>
                    <input
                      id="conn-hint"
                      type="text"
                      value={connHint}
                      onChange={(e) => handleAutoDetect(e.target.value)}
                      placeholder="e.g. http://127.0.0.1:11434/v1 or groq or openrouter"
                      className="mt-1 h-9 w-full rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 text-xs focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                    />
                  </div>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="conn-label" className="block text-xs text-[#626570] dark:text-[#8f94a1]">
                        Label
                      </label>
                      <input
                        id="conn-label"
                        required
                        type="text"
                        value={connLabel}
                        onChange={(e) => setConnLabel(e.target.value)}
                        placeholder="Ollama Local"
                        className="mt-1 h-9 w-full rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 text-xs focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                      />
                    </div>
                    <div>
                      <label htmlFor="conn-model" className="block text-xs text-[#626570] dark:text-[#8f94a1]">
                        Model ID
                      </label>
                      <input
                        id="conn-model"
                        required
                        type="text"
                        value={connModel}
                        onChange={(e) => setConnModel(e.target.value)}
                        placeholder="llama3.2:3b"
                        className="mt-1 h-9 w-full rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 font-mono text-xs focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                      />
                    </div>
                    <div>
                      <label htmlFor="conn-url" className="block text-xs text-[#626570] dark:text-[#8f94a1]">
                        Base URL
                      </label>
                      <input
                        id="conn-url"
                        type="text"
                        value={connBaseUrl}
                        onChange={(e) => setConnBaseUrl(e.target.value)}
                        className="mt-1 h-9 w-full rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 font-mono text-xs focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                      />
                    </div>
                    <div className="grid grid-cols-2 gap-2">
                      <div>
                        <label htmlFor="conn-cap" className="block text-xs text-[#626570] dark:text-[#8f94a1]">
                          Daily Cap
                        </label>
                        <input
                          id="conn-cap"
                          type="number"
                          min={1}
                          value={connCap}
                          onChange={(e) => setConnCap(Number(e.target.value))}
                          className="mt-1 h-9 w-full rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 font-mono text-xs tabular-nums focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                        />
                      </div>
                      <div>
                        <label htmlFor="conn-env" className="block text-xs text-[#626570] dark:text-[#8f94a1]">
                          Server Env Var
                        </label>
                        <input
                          id="conn-env"
                          type="text"
                          value={connEnvVar}
                          onChange={(e) => setConnEnvVar(e.target.value)}
                          placeholder="Optional"
                          className="mt-1 h-9 w-full rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 font-mono text-xs focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                        />
                      </div>
                    </div>
                  </div>
                  <div className="flex items-center justify-between pt-1">
                    <label className="inline-flex cursor-pointer items-center gap-2 text-xs">
                      <input
                        type="checkbox"
                        checked={connFree}
                        onChange={(e) => setConnFree(e.target.checked)}
                        className="h-4 w-4 accent-[#325dc8]"
                      />
                      <span>Mark as Free-Tier / Local (allowed in Strict Free-Only mode)</span>
                    </label>
                    <button
                      type="submit"
                      className="rounded-lg bg-[#325dc8] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#284ead] dark:bg-[#4f80e8]"
                    >
                      Add Connection
                    </button>
                  </div>
                </form>
              </div>
            )}

            {/* AGENTS & BOTS PANE */}
            {tab === 'agents' && (
              <div className="space-y-6">
                <form
                  onSubmit={handleSaveBot}
                  className="space-y-4 rounded-xl border border-[#dedad0] bg-white p-4 dark:border-[#252831] dark:bg-[#17181d]"
                >
                  <div className="flex items-center justify-between">
                    <h3 className="font-display text-sm font-semibold">
                      {editingBotId ? 'Edit Specialist Agent' : 'Create Specialist Agent'}
                    </h3>
                    {editingBotId && (
                      <button
                        type="button"
                        onClick={resetBotForm}
                        className="text-xs text-[#626570] hover:underline dark:text-[#969aa6]"
                      >
                        Cancel Edit
                      </button>
                    )}
                  </div>

                  {/* Avatar live preview & state test */}
                  <div className="flex flex-wrap items-center gap-4 rounded-lg border border-[#ece9e1] bg-[#f7f6f2] p-3 dark:border-[#242731] dark:bg-[#121316]">
                    <ProceduralAvatar state={previewState} hue={botHue} seed={23} size={56} trackPointer animate />
                    <div className="flex-1 space-y-2">
                      <div className="flex flex-wrap items-center gap-2">
                        <span className="text-xs text-[#626570] dark:text-[#8f94a1]">Tone:</span>
                        {HUE_PRESETS.map((h) => (
                          <button
                            key={h}
                            type="button"
                            onClick={() => setBotHue(h)}
                            aria-label={`Select avatar hue ${h}`}
                            className={`h-5 w-5 rounded-full transition-transform ${
                              botHue === h ? 'scale-110 ring-2 ring-[#1c1d21] ring-offset-1 dark:ring-[#e4e5e9] dark:ring-offset-[#121316]' : ''
                            }`}
                            style={{ backgroundColor: `hsl(${h}, 45%, 52%)` }}
                          />
                        ))}
                      </div>
                      <div className="flex items-center gap-1.5 text-xs">
                        <span className="text-[#626570] dark:text-[#8f94a1]">Morph preview:</span>
                        {(['idle', 'working', 'waiting'] as AvatarState[]).map((s) => (
                          <button
                            key={s}
                            type="button"
                            onClick={() => setPreviewState(s)}
                            className={`rounded px-2 py-0.5 capitalize ${
                              previewState === s
                                ? 'bg-[#325dc8] text-white dark:bg-[#4f80e8]'
                                : 'text-[#525560] hover:bg-[#e8e5dc] dark:text-[#969aa6] dark:hover:bg-[#232630]'
                            }`}
                          >
                            {s}
                          </button>
                        ))}
                      </div>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="bot-name" className="block text-xs font-medium text-[#525560] dark:text-[#969aa6]">
                        Agent Name
                      </label>
                      <input
                        id="bot-name"
                        type="text"
                        required
                        value={botName}
                        onChange={(e) => setBotName(e.target.value)}
                        placeholder="e.g. Architect"
                        className="mt-1 h-9 w-full rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 text-sm focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                      />
                    </div>
                    <div>
                      <label htmlFor="bot-provider" className="block text-xs font-medium text-[#525560] dark:text-[#969aa6]">
                        API / Model Assignment (Per-Bot Override)
                      </label>
                      <select
                        id="bot-provider"
                        value={botProviderId}
                        onChange={(e) => setBotProviderId(e.target.value)}
                        className="mt-1 h-9 w-full rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 text-xs focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                      >
                        <option value="">Auto-route (Highest-priority eligible)</option>
                        {localProviders.length > 0 && (
                          <optgroup label="Local Models">
                            {localProviders.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.label} — {p.model_id}
                              </option>
                            ))}
                          </optgroup>
                        )}
                        {cloudProviders.length > 0 && (
                          <optgroup label="Cloud APIs">
                            {cloudProviders.map((p) => (
                              <option key={p.id} value={p.id}>
                                {p.label} — {p.model_id}
                              </option>
                            ))}
                          </optgroup>
                        )}
                      </select>
                    </div>
                  </div>

                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="bot-desc" className="block text-xs font-medium text-[#525560] dark:text-[#969aa6]">
                        Short Role Summary
                      </label>
                      <input
                        id="bot-desc"
                        type="text"
                        value={botDesc}
                        onChange={(e) => setBotDesc(e.target.value)}
                        placeholder="e.g. Systems architecture and SQLite schema review"
                        className="mt-1 h-9 w-full rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 text-xs focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                      />
                    </div>
                    <div>
                      <label htmlFor="bot-personality" className="block text-xs font-medium text-[#525560] dark:text-[#969aa6]">
                        Personality
                      </label>
                      <select
                        id="bot-personality"
                        value={botPersonality}
                        onChange={(e) => setBotPersonality(normalizePersonality(e.target.value))}
                        aria-label="Agent personality tone"
                        className="mt-1 h-9 w-full rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 text-xs focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                      >
                        {AGENT_PERSONALITIES.map((p) => (
                          <option key={p.id} value={p.id}>
                            {p.label}
                          </option>
                        ))}
                      </select>
                      <p className="mt-1 text-[11px] text-[#6a6e7a] dark:text-[#848996]">
                        {AGENT_PERSONALITIES.find((p) => p.id === botPersonality)?.description}
                      </p>
                    </div>
                  </div>

                  <div>
                    <label htmlFor="bot-prompt" className="block text-xs font-medium text-[#525560] dark:text-[#969aa6]">
                      System Prompt
                    </label>
                    <textarea
                      id="bot-prompt"
                      rows={3}
                      value={botPrompt}
                      onChange={(e) => setBotPrompt(e.target.value)}
                      placeholder="Define this specialist's focus, constraints, and workflow..."
                      className="mt-1 w-full rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] p-2.5 text-xs leading-relaxed focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                    />
                  </div>

                  <div>
                    <span className="block text-xs font-medium text-[#525560] dark:text-[#969aa6]">
                      Sandboxed Tool Permissions
                    </span>
                    <div className="mt-2 grid grid-cols-1 gap-2 sm:grid-cols-2">
                      {ALL_BOT_TOOLS.map((tool) => {
                        const checked = botTools.includes(tool.id);
                        return (
                          <label
                            key={tool.id}
                            className="flex cursor-pointer items-start gap-2.5 rounded-lg border border-[#e2dfd7] bg-[#f7f6f2] p-2.5 text-xs dark:border-[#252831] dark:bg-[#121316]"
                          >
                            <input
                              type="checkbox"
                              checked={checked}
                              onChange={() => toggleBotTool(tool.id)}
                              className="mt-0.5 h-3.5 w-3.5 accent-[#325dc8]"
                            />
                            <span className="min-w-0">
                              <span className="block font-medium text-[#1c1d21] dark:text-[#e4e5e9]">{tool.label}</span>
                              <span className="block text-[11px] text-[#6a6e7a] dark:text-[#848996]">
                                {tool.description}
                              </span>
                            </span>
                          </label>
                        );
                      })}
                    </div>
                  </div>

                  <div className="flex justify-end">
                    <button
                      type="submit"
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#325dc8] px-4 py-2 text-xs font-medium text-white hover:bg-[#284ead] dark:bg-[#4f80e8]"
                    >
                      <Check className="h-3.5 w-3.5" />
                      <span>{editingBotId ? 'Save Changes' : 'Create Specialist Agent'}</span>
                    </button>
                  </div>
                </form>

                {/* Existing Bot List */}
                {bots.length > 0 && (
                  <div className="space-y-2">
                    <h4 className="text-xs font-semibold text-[#525560] dark:text-[#969aa6]">
                      Configured Agents ({bots.length})
                    </h4>
                    {bots.map((bot) => (
                      <div
                        key={bot.id}
                        className="flex items-center justify-between gap-3 rounded-xl border border-[#dedad0] bg-white px-3.5 py-2.5 dark:border-[#252831] dark:bg-[#17181d]"
                      >
                        <div className="flex min-w-0 items-center gap-2.5">
                          <ProceduralAvatar state="idle" hue={bot.accent_hue} seed={bot.avatar_seed} size={28} trackPointer={false} />
                          <div className="min-w-0">
                            <p className="truncate text-xs font-semibold">{bot.name}</p>
                            <p className="truncate text-[11px] text-[#6a6e7a] dark:text-[#848996]">
                              {bot.tools.join(' · ') || 'No tools'}
                            </p>
                          </div>
                        </div>
                        <div className="flex shrink-0 flex-wrap items-center gap-1.5">
                          <select
                            aria-label={`API or local model for ${bot.name}`}
                            title="Pin this specialist bot to a specific API or local model"
                            value={bot.provider_id ?? ''}
                            onChange={(e) =>
                              void handleAssignBotProvider(bot.id, e.target.value ? Number(e.target.value) : null)
                            }
                            className="max-w-[190px] truncate rounded border border-[#d6d2c7] bg-[#f7f6f2] px-2 py-1 font-mono text-[11px] focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                          >
                            <option value="">Auto-Route</option>
                            {localProviders.length > 0 && (
                              <optgroup label="Local Models">
                                {localProviders.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.label} ({p.model_id})
                                  </option>
                                ))}
                              </optgroup>
                            )}
                            {cloudProviders.length > 0 && (
                              <optgroup label="Cloud APIs">
                                {cloudProviders.map((p) => (
                                  <option key={p.id} value={p.id}>
                                    {p.label} ({p.model_id})
                                  </option>
                                ))}
                              </optgroup>
                            )}
                          </select>
                          <button
                            type="button"
                            onClick={() => startEditBot(bot)}
                            className="rounded border border-[#d6d2c7] px-2.5 py-1 text-xs hover:bg-[#efede7] dark:border-[#2a2d37] dark:hover:bg-[#232630]"
                          >
                            Edit
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteBot(bot)}
                            aria-label={`Delete agent ${bot.name}`}
                            className="rounded p-1.5 text-[#777b87] hover:bg-[#fee2e2] hover:text-[#dc2626] dark:hover:bg-[#3b1c1f] dark:hover:text-[#f87171]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      </div>
                    ))}
                  </div>
                )}
              </div>
            )}

            {/* ROUTINES PANE */}
            {tab === 'routines' && (
              <div className="space-y-5">
                <form
                  onSubmit={handleCreateJob}
                  className="space-y-3 rounded-xl border border-[#dedad0] bg-white p-4 dark:border-[#252831] dark:bg-[#17181d]"
                >
                  <h3 className="font-display text-sm font-semibold">Schedule Agent Routine</h3>
                  <div className="grid grid-cols-1 gap-3 sm:grid-cols-2">
                    <div>
                      <label htmlFor="job-title" className="block text-xs text-[#626570] dark:text-[#8f94a1]">
                        Routine Title
                      </label>
                      <input
                        id="job-title"
                        required
                        type="text"
                        value={jobTitle}
                        onChange={(e) => setJobTitle(e.target.value)}
                        placeholder="Daily workspace summary"
                        className="mt-1 h-9 w-full rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 text-xs focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                      />
                    </div>
                    <div>
                      <label htmlFor="job-bot" className="block text-xs text-[#626570] dark:text-[#8f94a1]">
                        Assigned Agent
                      </label>
                      <select
                        id="job-bot"
                        value={jobBotId}
                        onChange={(e) => setJobBotId(e.target.value)}
                        className="mt-1 h-9 w-full rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 text-xs focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                      >
                        {bots.length === 0 ? (
                          <option value="">No agents created yet</option>
                        ) : (
                          bots.map((b) => (
                            <option key={b.id} value={b.id}>
                              {b.name}
                            </option>
                          ))
                        )}
                      </select>
                    </div>
                  </div>
                  <div>
                    <label htmlFor="job-prompt" className="block text-xs text-[#626570] dark:text-[#8f94a1]">
                      Prompt Instruction
                    </label>
                    <textarea
                      id="job-prompt"
                      required
                      rows={2}
                      value={jobPrompt}
                      onChange={(e) => setJobPrompt(e.target.value)}
                      placeholder="Review files in this workspace and list open TODO items."
                      className="mt-1 w-full rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] p-2.5 text-xs focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                    />
                  </div>
                  <div className="flex flex-wrap items-center justify-between gap-3">
                    <div className="flex items-center gap-2 text-xs">
                      <select
                        aria-label="Schedule frequency type"
                        value={jobSchedule}
                        onChange={(e) => setJobSchedule(e.target.value as 'once' | 'interval')}
                        className="h-8 rounded border border-[#d6d2c7] bg-[#f7f6f2] px-2 text-xs dark:border-[#2a2d37] dark:bg-[#121316]"
                      >
                        <option value="interval">Recurring Interval</option>
                        <option value="once">Run Once</option>
                      </select>
                      <input
                        type="number"
                        min={5}
                        aria-label="Interval minutes"
                        value={jobInterval}
                        onChange={(e) => setJobInterval(Number(e.target.value))}
                        className="h-8 w-20 rounded border border-[#d6d2c7] bg-[#f7f6f2] px-2 font-mono text-xs tabular-nums dark:border-[#2a2d37] dark:bg-[#121316]"
                      />
                      <span className="text-[#6a6e7a] dark:text-[#848996]">minutes</span>
                    </div>
                    <button
                      type="submit"
                      disabled={bots.length === 0}
                      className="inline-flex items-center gap-1.5 rounded-lg bg-[#325dc8] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#284ead] disabled:opacity-40 dark:bg-[#4f80e8]"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>Save Routine</span>
                    </button>
                  </div>
                </form>

                <div className="space-y-2">
                  {jobs.length === 0 ? (
                    <p className="text-xs text-[#6a6e7a] dark:text-[#848996]">No scheduled routines yet.</p>
                  ) : (
                    jobs.map((job) => (
                      <div
                        key={job.id}
                        className="rounded-xl border border-[#dedad0] bg-white p-3.5 dark:border-[#252831] dark:bg-[#17181d]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <div>
                            <p className="text-xs font-semibold">{job.title}</p>
                            <p className="text-[11px] text-[#6a6e7a] dark:text-[#848996]">
                              {job.bot_name} · {job.schedule_type === 'once' ? 'Once' : `Every ${job.interval_minutes} min`} ·{' '}
                              {job.enabled ? 'Active' : 'Paused'}
                            </p>
                          </div>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => void handleRunJob(job.id)}
                              disabled={runningJobId === job.id}
                              className="inline-flex items-center gap-1 rounded border border-[#d6d2c7] px-2.5 py-1 text-xs hover:bg-[#efede7] dark:border-[#2a2d37] dark:hover:bg-[#232630]"
                            >
                              <Play className="h-3 w-3" />
                              <span>{runningJobId === job.id ? 'Running...' : 'Run'}</span>
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await botverseApi.deleteJob(job.id);
                                await onRefreshAll();
                              }}
                              aria-label={`Delete routine ${job.title}`}
                              className="rounded p-1.5 text-[#777b87] hover:text-[#dc2626]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                        {job.last_output && (
                          <p className="mt-2 border-t border-[#ece9e1] pt-2 text-xs text-[#525560] dark:border-[#22242c] dark:text-[#969aa6]">
                            {job.last_output}
                          </p>
                        )}
                      </div>
                    ))
                  )}
                </div>
              </div>
            )}

            {/* SKILLS (.md) PANE */}
            {tab === 'skills' && (
              <div className="space-y-5">
                <form
                  onSubmit={handleSaveSkill}
                  className="space-y-3 rounded-xl border border-[#dedad0] bg-white p-4 dark:border-[#252831] dark:bg-[#17181d]"
                >
                  <h3 className="font-display text-sm font-semibold">Drop-In Global Markdown Skills</h3>
                  <p className="text-xs text-[#626570] dark:text-[#8f94a1]">
                    Markdown files saved here are persisted on disk and automatically injected as global system rules into
                    every agent turn.
                  </p>
                  <div>
                    <label htmlFor="skill-name" className="block text-xs text-[#626570] dark:text-[#8f94a1]">
                      Skill Filename
                    </label>
                    <input
                      id="skill-name"
                      required
                      type="text"
                      value={skillFilename}
                      onChange={(e) => setSkillFilename(e.target.value)}
                      placeholder="coding-standards.md"
                      className="mt-1 h-9 w-full rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 font-mono text-xs focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                    />
                  </div>
                  <div>
                    <label htmlFor="skill-content" className="block text-xs text-[#626570] dark:text-[#8f94a1]">
                      Markdown Rules
                    </label>
                    <textarea
                      id="skill-content"
                      required
                      rows={4}
                      value={skillContent}
                      onChange={(e) => setSkillContent(e.target.value)}
                      placeholder="# Coding Standards&#10;- Prefer small, pure functions.&#10;- Always note edge cases."
                      className="mt-1 w-full rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] p-2.5 font-mono text-xs focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      className="rounded-lg bg-[#325dc8] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#284ead] dark:bg-[#4f80e8]"
                    >
                      Save Skill File
                    </button>
                  </div>
                </form>

                <div className="space-y-2">
                  {skills.length === 0 ? (
                    <p className="text-xs text-[#6a6e7a] dark:text-[#848996]">No markdown skill files added yet.</p>
                  ) : (
                    skills.map((sk) => (
                      <div
                        key={sk.filename}
                        className="rounded-xl border border-[#dedad0] bg-white p-3.5 dark:border-[#252831] dark:bg-[#17181d]"
                      >
                        <div className="flex items-center justify-between gap-2">
                          <span className="font-mono text-xs font-semibold">{sk.filename}</span>
                          <div className="flex items-center gap-1.5">
                            <button
                              type="button"
                              onClick={() => {
                                setSkillFilename(sk.filename);
                                setSkillContent(sk.content);
                              }}
                              className="rounded border border-[#d6d2c7] px-2 py-0.5 text-xs hover:bg-[#efede7] dark:border-[#2a2d37] dark:hover:bg-[#232630]"
                            >
                              Edit
                            </button>
                            <button
                              type="button"
                              onClick={async () => {
                                await botverseApi.deleteSkill(sk.filename);
                                await onRefreshAll();
                                playSoundEffect('delete');
                              }}
                              aria-label={`Delete skill ${sk.filename}`}
                              className="rounded p-1 text-[#777b87] hover:text-[#dc2626]"
                            >
                              <Trash2 className="h-3.5 w-3.5" />
                            </button>
                          </div>
                        </div>
                        <pre className="mt-2 line-clamp-3 whitespace-pre-wrap font-mono text-[11px] text-[#525560] dark:text-[#969aa6]">
                          {sk.content}
                        </pre>
                      </div>
                    ))
                  )}
                </div>

                <AgentEfficiencyCharts projects={projects} activeProjectId={activeProjectId} />
              </div>
            )}

            {/* MEMORY (SQLITE FTS5) PANE */}
            {tab === 'memory' && (
              <div className="space-y-5">
                <MemoryDistributionChart
                  distribution={memDistribution}
                  selectedFolderKey={memFolderFilter}
                  onSelectFolder={(folderKey) => {
                    const nextFilter = memFolderFilter === folderKey ? '' : folderKey;
                    setMemFolderFilter(nextFilter);
                    void loadMemories(memQuery, nextFilter);
                  }}
                />

                <AgentEfficiencyCharts projects={projects} activeProjectId={activeProjectId} />

                {memFolderFilter && (
                  <div className="flex items-center justify-between gap-2 rounded-lg border border-[#dedad0] bg-[#efede7] px-3 py-2 text-xs dark:border-[#252831] dark:bg-[#191b22]">
                    <span className="font-mono text-[#525560] dark:text-[#969aa6]">
                      Filtered to folder:{' '}
                      <strong className="text-[#1c1d21] dark:text-[#e4e5e9]">
                        {memDistribution?.buckets.find((b) => bucketFilterKey(b) === memFolderFilter)?.folder_name ??
                          memFolderFilter}
                      </strong>
                    </span>
                    <button
                      type="button"
                      onClick={() => {
                        setMemFolderFilter('');
                        void loadMemories(memQuery, '');
                      }}
                      className="text-xs font-medium text-[#325dc8] hover:underline dark:text-[#6b9bff]"
                    >
                      Show All Folders
                    </button>
                  </div>
                )}

                <form
                  onSubmit={handleAddMemory}
                  className="space-y-3 rounded-xl border border-[#dedad0] bg-white p-4 dark:border-[#252831] dark:bg-[#17181d]"
                >
                  <h3 className="font-display text-sm font-semibold">Long-Term Semantic Memory (SQLite FTS5)</h3>
                  <p className="text-xs text-[#626570] dark:text-[#8f94a1]">
                    Facts stored here are indexed via SQLite FTS5 triggers and retrieved automatically into agent context
                    using BM25 relevance ranking.
                  </p>
                  <div className="grid grid-cols-1 gap-2 sm:grid-cols-5">
                    <input
                      type="text"
                      value={newCategory}
                      onChange={(e) => setNewCategory(e.target.value)}
                      placeholder="Category"
                      aria-label="Memory category"
                      className="h-9 rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 text-xs focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                    />
                    <select
                      aria-label="Target project folder"
                      value={newMemProjectId}
                      onChange={(e) => setNewMemProjectId(e.target.value)}
                      className="h-9 rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-2.5 text-xs focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                    >
                      <option value="global">(global) — Unassigned</option>
                      {projects.map((p) => (
                        <option key={p.id} value={String(p.id)}>
                          {p.folder_name} ({p.name})
                        </option>
                      ))}
                    </select>
                    <input
                      type="text"
                      required
                      value={newFact}
                      onChange={(e) => setNewFact(e.target.value)}
                      placeholder="Store a project decision, constraint, or user preference..."
                      aria-label="Memory fact"
                      className="h-9 rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 text-xs focus:border-[#325dc8] focus:outline-none sm:col-span-3 dark:border-[#2a2d37] dark:bg-[#121316]"
                    />
                  </div>
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      className="rounded-lg bg-[#325dc8] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#284ead] dark:bg-[#4f80e8]"
                    >
                      Save Memory Fact
                    </button>
                  </div>
                </form>

                <div className="flex gap-2">
                  <input
                    type="search"
                    value={memQuery}
                    onChange={(e) => {
                      setMemQuery(e.target.value);
                      void loadMemories(e.target.value, memFolderFilter);
                    }}
                    placeholder="Search indexed memories with FTS5..."
                    aria-label="Search memories"
                    className="h-9 flex-1 rounded-lg border border-[#d6d2c7] bg-white px-3 text-xs focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#17181d]"
                  />
                </div>

                <div className="space-y-2">
                  {memories.length === 0 ? (
                    <p className="text-xs text-[#6a6e7a] dark:text-[#848996]">
                      No memories match this query or folder filter yet.
                    </p>
                  ) : (
                    memories.map((m) => (
                      <div
                        key={m.id}
                        className="flex items-start justify-between gap-3 rounded-xl border border-[#dedad0] bg-white p-3 dark:border-[#252831] dark:bg-[#17181d]"
                      >
                        <div className="min-w-0">
                          <span className="font-mono text-[11px] text-[#6a6e7a] dark:text-[#848996]">
                            {m.category} · {m.folder_name || '(global)'} · #{m.id}
                          </span>
                          <p className="mt-0.5 text-xs leading-relaxed text-[#1c1d21] dark:text-[#e4e5e9]">{m.fact}</p>
                        </div>
                        <button
                          type="button"
                          onClick={async () => {
                            await botverseApi.deleteMemory(m.id);
                            await loadMemories(memQuery, memFolderFilter);
                            await onRefreshAll();
                            playSoundEffect('delete');
                          }}
                          aria-label={`Delete memory ${m.id}`}
                          className="shrink-0 rounded p-1 text-[#777b87] hover:text-[#dc2626]"
                        >
                          <Trash2 className="h-3.5 w-3.5" />
                        </button>
                      </div>
                    ))
                  )}
                </div>

                {/* Saved Search History & Delete Old Controls */}
                <div className="space-y-3 rounded-xl border border-[#dedad0] bg-white p-4 dark:border-[#252831] dark:bg-[#17181d]">
                  <div className="flex flex-wrap items-center justify-between gap-2">
                    <div>
                      <h3 className="font-display text-sm font-semibold">Search History</h3>
                      <p className="mt-0.5 text-xs text-[#626570] dark:text-[#8f94a1]">
                        Click any past search to re-run it, or delete old search history entries by age.
                      </p>
                    </div>
                    <div className="flex items-center gap-1.5">
                      <select
                        aria-label="Search history age to delete"
                        value={searchPruneAge}
                        onChange={(e) => setSearchPruneAge(e.target.value as '1' | '7' | '30' | 'all')}
                        className="h-8 rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-2 text-xs text-[#1c1d21] focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316] dark:text-[#e4e5e9]"
                      >
                        <option value="1">Older than 24h</option>
                        <option value="7">Older than 7 days</option>
                        <option value="30">Older than 30 days</option>
                        <option value="all">All search history</option>
                      </select>
                      <button
                        type="button"
                        disabled={pruningSearchHistory}
                        onClick={() => void handlePruneSearchHistory()}
                        className="inline-flex h-8 items-center gap-1 whitespace-nowrap rounded-lg border border-[#dc2626]/35 px-2.5 text-xs font-medium text-[#dc2626] transition-colors hover:bg-[#fee2e2] disabled:opacity-50 dark:border-[#f87171]/35 dark:text-[#f87171] dark:hover:bg-[#3b1c1f]"
                      >
                        <Trash2 className="h-3.5 w-3.5" />
                        <span>{pruningSearchHistory ? 'Deleting...' : 'Delete Old'}</span>
                      </button>
                    </div>
                  </div>

                  {searchHistory.length === 0 ? (
                    <p className="text-xs text-[#6a6e7a] dark:text-[#848996]">
                      No saved search history yet. Searches across memory, agents, and libraries appear here.
                    </p>
                  ) : (
                    <ul className="max-h-44 space-y-1 overflow-y-auto">
                      {searchHistory.map((item) => (
                        <li
                          key={item.id}
                          className="flex items-center justify-between gap-2 rounded-lg border border-[#ece9e1] bg-[#f7f6f2] px-2.5 py-1.5 dark:border-[#242731] dark:bg-[#121316]"
                        >
                          <button
                            type="button"
                            onClick={() => {
                              setMemQuery(item.query);
                              void loadMemories(item.query, memFolderFilter);
                            }}
                            className="flex min-w-0 flex-1 items-center gap-2 text-left"
                          >
                            <span className="shrink-0 font-mono text-[10.5px] uppercase text-[#6a6e7a] dark:text-[#848996]">
                              {item.scope}
                            </span>
                            <span className="truncate text-xs font-medium text-[#1c1d21] hover:underline dark:text-[#e4e5e9]">
                              {item.query}
                            </span>
                            <span className="ml-auto shrink-0 font-mono text-[10.5px] tabular-nums text-[#777b87] dark:text-[#848996]">
                              {item.created_at ? item.created_at.slice(0, 10) : ''}
                            </span>
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleDeleteSearchHistoryEntry(item.id)}
                            aria-label={`Delete search history "${item.query}"`}
                            className="shrink-0 rounded p-1 text-[#777b87] hover:bg-[#fee2e2] hover:text-[#dc2626] dark:hover:bg-[#3b1c1f] dark:hover:text-[#f87171]"
                          >
                            <X className="h-3.5 w-3.5" />
                          </button>
                        </li>
                      ))}
                    </ul>
                  )}
                </div>
              </div>
            )}

            {/* GENERAL & WEBHOOK PLUGINS PANE */}
            {tab === 'general' && (
              <div className="space-y-6">
                <div className="space-y-3 rounded-xl border border-[#dedad0] bg-white p-4 dark:border-[#252831] dark:bg-[#17181d]">
                  <h3 className="font-display text-sm font-semibold">General Preferences</h3>

                  {/* Appearance Theme (Dark / Light) */}
                  <div className="flex flex-wrap items-center justify-between gap-2 pb-1">
                    <div>
                      <p className="text-xs font-medium text-[#1c1d21] dark:text-[#e4e5e9]">Appearance</p>
                      <p className="mt-0.5 text-[11px] text-[#626570] dark:text-[#8f94a1]">
                        Switch between Dark Mode and Light Mode across the workspace.
                      </p>
                    </div>
                    <div className="inline-flex rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] p-0.5 dark:border-[#2a2d37] dark:bg-[#121316]">
                      {(['dark', 'light'] as const).map((mode) => {
                        const active = settings.theme === mode;
                        return (
                          <button
                            key={mode}
                            type="button"
                            onClick={async () => {
                              await onUpdateSettings({ theme: mode });
                              setFeedback({ kind: 'ok', text: `Switched to ${mode === 'dark' ? 'Dark' : 'Light'} Mode.` });
                            }}
                            className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors ${
                              active
                                ? 'bg-[#325dc8] text-white dark:bg-[#4f80e8]'
                                : 'text-[#525560] hover:text-[#1c1d21] dark:text-[#969aa6] dark:hover:text-[#e4e5e9]'
                            }`}
                          >
                            {mode}
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  {/* Workspace Background */}
                  <div className="border-t border-[#ece9e1] pt-3 dark:border-[#22242c]">
                    <p className="text-xs font-medium text-[#1c1d21] dark:text-[#e4e5e9]">Workspace Background</p>
                    <p className="mt-0.5 text-[11px] text-[#626570] dark:text-[#8f94a1]">
                      Choose a canvas backdrop preset or pick your own custom background color.
                    </p>
                    <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {(
                        [
                          { id: 'default', label: 'Default', swatch: 'linear-gradient(135deg, #121316 50%, #f7f6f2 50%)' },
                          { id: 'midnight', label: 'Midnight', swatch: 'linear-gradient(135deg, #0c1322, #1e3a6d)' },
                          { id: 'emerald', label: 'Forest', swatch: 'linear-gradient(135deg, #0c1613, #1e4d3a)' },
                          { id: 'warm', label: 'Warm Paper', swatch: 'linear-gradient(135deg, #171311, #78563a)' },
                          { id: 'grid', label: 'Dot Grid', swatch: 'radial-gradient(#7b86a2 1.2px, #16181f 1.2px)' },
                          { id: 'custom', label: 'Custom Color', swatch: bgColorDraft },
                        ] as { id: WorkspaceBackground; label: string; swatch: string }[]
                      ).map((opt) => {
                        const active = (settings.workspace_bg || 'default') === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            onClick={async () => {
                              await onUpdateSettings({ workspace_bg: opt.id });
                              setFeedback({ kind: 'ok', text: `Workspace background set to ${opt.label}.` });
                            }}
                            className={`flex items-center gap-2 rounded-lg border px-2.5 py-2 text-left text-xs transition-colors ${
                              active
                                ? 'border-[#325dc8] bg-[#325dc8]/10 font-semibold text-[#1c1d21] dark:border-[#5b8af5] dark:bg-[#5b8af5]/15 dark:text-[#e4e5e9]'
                                : 'border-[#d6d2c7] bg-[#f7f6f2] text-[#434650] hover:border-[#b7b2a6] dark:border-[#2a2d37] dark:bg-[#121316] dark:text-[#cdd0d9] dark:hover:border-[#3c404e]'
                            }`}
                          >
                            <span
                              aria-hidden="true"
                              className="h-4 w-4 shrink-0 rounded border border-black/20 dark:border-white/20"
                              style={{
                                background: opt.swatch,
                                backgroundSize: opt.id === 'grid' ? '5px 5px' : undefined,
                              }}
                            />
                            <span className="truncate">{opt.label}</span>
                          </button>
                        );
                      })}
                    </div>
                    {(settings.workspace_bg || 'default') === 'custom' && (
                      <div className="mt-2.5 flex flex-wrap items-center gap-2.5">
                        <label htmlFor="input-custom-bg-color-react" className="text-[11px] text-[#626570] dark:text-[#8f94a1]">
                          Custom color:
                        </label>
                        <input
                          id="input-custom-bg-color-react"
                          type="color"
                          value={/^#[0-9a-fA-F]{6}$/.test(bgColorDraft) ? bgColorDraft : '#121316'}
                          onChange={(e) => {
                            const val = e.target.value;
                            setBgColorDraft(val);
                            void onUpdateSettings({ workspace_bg: 'custom', workspace_bg_color: val });
                          }}
                          className="h-7 w-10 cursor-pointer rounded border border-[#d6d2c7] bg-transparent p-0 dark:border-[#2a2d37]"
                        />
                        <span className="font-mono text-[11px] text-[#626570] dark:text-[#8f94a1]">
                          {bgColorDraft.toLowerCase()}
                        </span>
                      </div>
                    )}
                  </div>

                  {/* Workspace Font */}
                  <div className="border-t border-[#ece9e1] pt-3 dark:border-[#22242c]">
                    <p className="text-xs font-medium text-[#1c1d21] dark:text-[#e4e5e9]">Workspace Font</p>
                    <p className="mt-0.5 text-[11px] text-[#626570] dark:text-[#8f94a1]">
                      Select the primary typeface used across chats, sidebar, and editors.
                    </p>
                    <div className="mt-2 grid grid-cols-2 gap-2 sm:grid-cols-3">
                      {(
                        [
                          { id: 'default', label: 'Botverse Default', sample: 'DM Sans · Jakarta', css: '"DM Sans", system-ui, sans-serif' },
                          { id: 'inter', label: 'Inter', sample: 'Clean UI Sans', css: '"Inter", system-ui, sans-serif' },
                          { id: 'space', label: 'Space Grotesk', sample: 'Modern Technical', css: '"Space Grotesk", system-ui, sans-serif' },
                          { id: 'serif', label: 'Editorial Serif', sample: 'Newsreader Serif', css: '"Newsreader", Georgia, serif' },
                          { id: 'mono', label: 'JetBrains Mono', sample: 'Code Monospace', css: '"JetBrains Mono", monospace' },
                          { id: 'system', label: 'System UI', sample: 'Native OS Font', css: 'system-ui, -apple-system, sans-serif' },
                        ] as { id: FontFamilyPreset; label: string; sample: string; css: string }[]
                      ).map((opt) => {
                        const active = (settings.font_family || 'default') === opt.id;
                        return (
                          <button
                            key={opt.id}
                            type="button"
                            style={{ fontFamily: opt.css }}
                            onClick={async () => {
                              await onUpdateSettings({ font_family: opt.id });
                              setFeedback({ kind: 'ok', text: `Workspace font set to ${opt.label}.` });
                            }}
                            className={`flex flex-col rounded-lg border px-2.5 py-2 text-left transition-colors ${
                              active
                                ? 'border-[#325dc8] bg-[#325dc8]/10 text-[#1c1d21] dark:border-[#5b8af5] dark:bg-[#5b8af5]/15 dark:text-[#e4e5e9]'
                                : 'border-[#d6d2c7] bg-[#f7f6f2] text-[#434650] hover:border-[#b7b2a6] dark:border-[#2a2d37] dark:bg-[#121316] dark:text-[#cdd0d9] dark:hover:border-[#3c404e]'
                            }`}
                          >
                            <span className="text-xs font-semibold">{opt.label}</span>
                            <span className="text-[10.5px] opacity-75">{opt.sample}</span>
                          </button>
                        );
                      })}
                    </div>
                  </div>

                  <div className="border-t border-[#ece9e1] pt-3 dark:border-[#22242c]">
                    <label htmlFor="user-email" className="block text-xs text-[#626570] dark:text-[#8f94a1]">
                      Forever Email Recipient (used by header quick-compose mailto link)
                    </label>
                    <div className="mt-1 flex gap-2">
                      <input
                        id="user-email"
                        type="email"
                        value={emailDraft}
                        onChange={(e) => setEmailDraft(e.target.value)}
                        placeholder="you@domain.com"
                        className="h-9 flex-1 rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 text-xs focus:border-[#325dc8] focus:outline-none dark:border-[#2a2d37] dark:bg-[#121316]"
                      />
                      <button
                        type="button"
                        onClick={async () => {
                          await onUpdateSettings({ user_email: emailDraft });
                          setFeedback({ kind: 'ok', text: 'Email address saved.' });
                        }}
                        className="rounded-lg bg-[#325dc8] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#284ead] dark:bg-[#4f80e8]"
                      >
                        Save
                      </button>
                    </div>
                  </div>
                  <div className="border-t border-[#ece9e1] pt-3 dark:border-[#22242c]">
                    <div className="flex items-center justify-between gap-2">
                      <label htmlFor="range-max-output-tokens-react" className="text-xs font-medium text-[#1c1d21] dark:text-[#e4e5e9]">
                        Max Output Token Limit
                      </label>
                      <span className="font-mono text-xs text-[#325dc8] dark:text-[#6b9bff]">
                        {maxTokensDraft === 0 ? 'Auto (Model Default)' : `${maxTokensDraft.toLocaleString()} tokens`}
                      </span>
                    </div>
                    <p className="mt-0.5 text-[11px] text-[#626570] dark:text-[#8f94a1]">
                      Default cap applied to agent responses unless a connection specifies its own limit.
                    </p>
                    <input
                      id="range-max-output-tokens-react"
                      type="range"
                      min={0}
                      max={16384}
                      step={256}
                      value={maxTokensDraft}
                      onChange={(e) => setMaxTokensDraft(Number(e.target.value))}
                      onMouseUp={async () => {
                        await onUpdateSettings({ max_output_tokens: maxTokensDraft });
                        setFeedback({
                          kind: 'ok',
                          text:
                            maxTokensDraft === 0
                              ? 'Max token limit set to Auto (model default).'
                              : `Max token limit saved (${maxTokensDraft.toLocaleString()} tokens).`,
                        });
                      }}
                      onTouchEnd={async () => {
                        await onUpdateSettings({ max_output_tokens: maxTokensDraft });
                        setFeedback({
                          kind: 'ok',
                          text:
                            maxTokensDraft === 0
                              ? 'Max token limit set to Auto (model default).'
                              : `Max token limit saved (${maxTokensDraft.toLocaleString()} tokens).`,
                        });
                      }}
                      onKeyUp={async () => {
                        await onUpdateSettings({ max_output_tokens: maxTokensDraft });
                      }}
                      className="mt-2 w-full accent-[#325dc8] dark:accent-[#4f80e8]"
                    />
                    <div className="mt-1 flex justify-between font-mono text-[10px] text-[#777b87] dark:text-[#848996]">
                      <span>Auto</span>
                      <span>4,096</span>
                      <span>8,192</span>
                      <span>12,288</span>
                      <span>16,384</span>
                    </div>
                  </div>
                  <div className="border-t border-[#ece9e1] pt-3 dark:border-[#22242c]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="text-xs font-medium text-[#1c1d21] dark:text-[#e4e5e9]">
                          Graphics &amp; iGPU Acceleration
                        </p>
                        <p className="mt-0.5 text-[11px] text-[#626570] dark:text-[#8f94a1]">
                          Uses your integrated GPU for hardware compositing and local AI layer offload.
                        </p>
                      </div>
                      <div className="inline-flex rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] p-0.5 dark:border-[#2a2d37] dark:bg-[#121316]">
                        {(['auto', 'hardware', 'software'] as GpuMode[]).map((mode) => {
                          const active = (settings.gpu_mode ?? 'auto') === mode;
                          return (
                            <button
                              key={mode}
                              type="button"
                              onClick={async () => {
                                await onUpdateSettings({ gpu_mode: mode });
                                setFeedback({
                                  kind: 'ok',
                                  text: `Graphics acceleration mode set to ${mode}.`,
                                });
                              }}
                              className={`rounded-md px-2.5 py-1 text-xs font-medium capitalize transition-colors ${
                                active
                                  ? 'bg-[#325dc8] text-white dark:bg-[#4f80e8]'
                                  : 'text-[#525560] hover:text-[#1c1d21] dark:text-[#969aa6] dark:hover:text-[#e4e5e9]'
                              }`}
                            >
                              {mode}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    {gpuProfile && (
                      <p className="mt-1.5 font-mono text-[11px] text-[#6a6e7a] dark:text-[#848996]">
                        {gpuProfile.selected_name} · {gpuProfile.accel_mode} ·{' '}
                        {gpuProfile.supports_compute ? 'Local AI Offload Ready' : 'CPU Local Inference'}
                      </p>
                    )}
                  </div>
                  <div className="border-t border-[#ece9e1] pt-3 dark:border-[#22242c]">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div>
                        <p className="flex items-center gap-1.5 text-xs font-medium text-[#1c1d21] dark:text-[#e4e5e9]">
                          <Volume2 className="h-3.5 w-3.5 opacity-75" />
                          <span>Workspace Sound Effects</span>
                        </p>
                        <p className="mt-0.5 text-[11px] text-[#626570] dark:text-[#8f94a1]">
                          Tactile synthesized audio for slidebar open/close, typing, button hover, replies, and workspace actions.
                        </p>
                      </div>
                      <div className="inline-flex rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] p-0.5 dark:border-[#2a2d37] dark:bg-[#121316]">
                        {([true, false] as const).map((flag) => {
                          const active = (settings.sound_effects !== false) === flag;
                          return (
                            <button
                              key={flag ? 'on' : 'off'}
                              type="button"
                              onClick={async () => {
                                await onUpdateSettings({ sound_effects: flag });
                                if (flag) {
                                  playSoundEffect('click', { enabled: true, volume: soundVolumeDraft });
                                }
                                setFeedback({
                                  kind: 'ok',
                                  text: flag ? 'Sound effects enabled.' : 'Sound effects muted.',
                                });
                              }}
                              className={`rounded-md px-2.5 py-1 text-xs font-medium transition-colors ${
                                active
                                  ? 'bg-[#325dc8] text-white dark:bg-[#4f80e8]'
                                  : 'text-[#525560] hover:text-[#1c1d21] dark:text-[#969aa6] dark:hover:text-[#e4e5e9]'
                              }`}
                            >
                              {flag ? 'On' : 'Off'}
                            </button>
                          );
                        })}
                      </div>
                    </div>
                    <div className="mt-2.5 flex flex-wrap items-center gap-3">
                      <label htmlFor="range-sound-volume-react" className="text-[11px] text-[#626570] dark:text-[#8f94a1]">
                        Volume
                      </label>
                      <input
                        id="range-sound-volume-react"
                        type="range"
                        min={0}
                        max={100}
                        step={5}
                        disabled={settings.sound_effects === false}
                        value={soundVolumeDraft}
                        onChange={(e) => setSoundVolumeDraft(Number(e.target.value))}
                        onMouseUp={async () => {
                          await onUpdateSettings({ sound_volume: soundVolumeDraft });
                        }}
                        onTouchEnd={async () => {
                          await onUpdateSettings({ sound_volume: soundVolumeDraft });
                        }}
                        onKeyUp={async () => {
                          await onUpdateSettings({ sound_volume: soundVolumeDraft });
                        }}
                        className="flex-1 accent-[#325dc8] disabled:opacity-45 dark:accent-[#4f80e8]"
                      />
                      <span className="w-10 text-right font-mono text-[11px] tabular-nums text-[#325dc8] dark:text-[#6b9bff]">
                        {soundVolumeDraft}%
                      </span>
                    </div>
                  </div>
                  <div className="border-t border-[#ece9e1] pt-3 text-xs text-[#626570] dark:border-[#22242c] dark:text-[#8f94a1]">
                    <p>SQLite WAL Storage Path</p>
                    <p className="mt-0.5 truncate font-mono text-[11.5px] text-[#32353d] dark:text-[#cdd0d9]">
                      {dbPath}
                    </p>
                  </div>
                </div>

                {/* Custom Webhook Plugins */}
                <form
                  onSubmit={handleAddPlugin}
                  className="space-y-3 rounded-xl border border-[#dedad0] bg-white p-4 dark:border-[#252831] dark:bg-[#17181d]"
                >
                  <div className="flex items-center gap-2">
                    <Webhook className="h-4 w-4 opacity-75" />
                    <h3 className="font-display text-sm font-semibold">Custom Webhook Plugins</h3>
                  </div>
                  <p className="text-xs text-[#626570] dark:text-[#8f94a1]">
                    Register public HTTP webhooks as callable agent tools. Private and loopback addresses are blocked.
                  </p>
                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <input
                      type="text"
                      required
                      value={pluginName}
                      onChange={(e) => setPluginName(e.target.value)}
                      placeholder="plugin_name"
                      aria-label="Plugin name"
                      className="h-9 rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 font-mono text-xs dark:border-[#2a2d37] dark:bg-[#121316]"
                    />
                    <select
                      aria-label="Webhook HTTP method"
                      value={pluginMethod}
                      onChange={(e) => setPluginMethod(e.target.value as 'GET' | 'POST')}
                      className="h-9 rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 text-xs dark:border-[#2a2d37] dark:bg-[#121316]"
                    >
                      <option value="POST">POST</option>
                      <option value="GET">GET</option>
                    </select>
                  </div>
                  <input
                    type="url"
                    required
                    value={pluginUrl}
                    onChange={(e) => setPluginUrl(e.target.value)}
                    placeholder="https://hooks.example.com/trigger"
                    aria-label="Webhook URL"
                    className="h-9 w-full rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 font-mono text-xs dark:border-[#2a2d37] dark:bg-[#121316]"
                  />
                  <input
                    type="text"
                    value={pluginDesc}
                    onChange={(e) => setPluginDesc(e.target.value)}
                    placeholder="Describe what this webhook tool does for agents"
                    aria-label="Plugin description"
                    className="h-9 w-full rounded-lg border border-[#d6d2c7] bg-[#f7f6f2] px-3 text-xs dark:border-[#2a2d37] dark:bg-[#121316]"
                  />
                  <div className="flex justify-end">
                    <button
                      type="submit"
                      className="rounded-lg bg-[#325dc8] px-3.5 py-2 text-xs font-medium text-white hover:bg-[#284ead] dark:bg-[#4f80e8]"
                    >
                      Register Plugin
                    </button>
                  </div>

                  {plugins.length > 0 && (
                    <div className="space-y-1.5 border-t border-[#ece9e1] pt-3 dark:border-[#22242c]">
                      {plugins.map((pl) => (
                        <div key={pl.id} className="flex items-center justify-between gap-2 text-xs">
                          <div className="min-w-0">
                            <span className="font-mono font-medium">plugin_{pl.name}</span>
                            <span className="ml-2 font-mono text-[11px] text-[#6a6e7a]">{pl.method}</span>
                          </div>
                          <button
                            type="button"
                            onClick={async () => {
                              await botverseApi.deletePlugin(pl.id);
                              await onRefreshAll();
                            }}
                            aria-label={`Delete plugin ${pl.name}`}
                            className="rounded p-1 text-[#777b87] hover:text-[#dc2626]"
                          >
                            <Trash2 className="h-3.5 w-3.5" />
                          </button>
                        </div>
                      ))}
                    </div>
                  )}
                </form>
              </div>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}
