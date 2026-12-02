/**
 * Botverse Workspace Controller (Zero-Dependency Vanilla JS)
 * Powers both native Python pywebview and live Express web preview identically.
 */
(function () {
  'use strict';

  const Bridge = window.BotverseBridge;
  const Avatar = window.BotverseAvatar;
  const { detectProviderConfig, renderSafeMarkdown, OPENROUTER_FREE_PRESETS } = window.BotverseUtils;

  const AVAILABLE_TOOLS = [
    { id: 'files', label: 'Workspace Files (Read / Write)' },
    { id: 'memory', label: 'Long-Term Memory (SQLite FTS5)' },
    { id: 'python_eval', label: 'AST Python Math & Logic' },
    { id: 'terminal', label: '3-Terminal Pool & Queue' },
    { id: 'web_search', label: 'Web Search Grounding' },
    { id: 'fetch_url', label: 'Fetch Public URLs (SSRF-safe)' },
    { id: 'browser', label: 'Virtual Browser (Lightpanda)' },
    { id: 'delegate', label: 'Delegate to Specialist Agents' },
  ];

  function isDrawerNavViewport() {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    return w < 800 || (w / h <= 1.05 && w < 920);
  }

  function isOverlayInspectorViewport() {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    return w < 1180 || (w / h <= 1.25 && w < 1280);
  }

  function syncAspectDataset() {
    const w = window.innerWidth;
    const h = Math.max(1, window.innerHeight);
    const ratio = w / h;
    let fmt = 'wide';
    if (ratio < 0.9) fmt = 'portrait';
    else if (ratio <= 1.15) fmt = 'square';
    else if (ratio <= 1.4) fmt = 'classic';
    else if (ratio <= 1.95) fmt = 'wide';
    else if (ratio <= 2.55) fmt = 'ultrawide';
    else fmt = 'superwide';
    document.documentElement.setAttribute('data-aspect', fmt);
  }

  const BOT_ROLE_TIERS = ['Leader', 'Subleader', 'Teammate', 'Specialist', 'Custom'];

  const AGENT_PERSONALITIES = [
    { id: 'neutral', label: 'Default (Neutral)', description: 'Balanced, clear, and objective assistant tone.' },
    { id: 'sarcastic', label: 'Sarcastic', description: 'Dry wit and subtle irony while staying genuinely helpful.' },
    { id: 'stoic', label: 'Stoic', description: 'Calm, measured, composed, and unbothered under pressure.' },
    { id: 'enthusiastic', label: 'Enthusiastic', description: 'Upbeat, encouraging, high-energy, and momentum-driven.' },
    { id: 'analytical', label: 'Analytical', description: 'Methodical, precise, evidence-first, and structured.' },
    { id: 'empathetic', label: 'Empathetic', description: 'Warm, supportive, attentive to user context and friction.' },
    { id: 'direct', label: 'Direct / Blunt', description: 'Terse, candid, zero-fluff answers focused on action.' },
  ];

  function normalizePersonality(raw) {
    const norm = String(raw || '').trim().toLowerCase();
    return AGENT_PERSONALITIES.some((p) => p.id === norm) ? norm : 'neutral';
  }

  const DEFAULT_MODEL_PRESETS = {
    gemini: [
      { model_id: 'gemini-4-hydrogen', label: 'Gemini 4 Hydrogen (Fast & Balanced)' },
      { model_id: 'gemini-3.1-flash-lite', label: 'Gemini 3.1 Flash-Lite (Low Latency)' },
      { model_id: 'gemini-4-neon', label: 'Gemini 4 Neon (Deep Reasoning)' },
      { model_id: 'gemini-2.5-pro', label: 'Gemini 2.5 Pro' },
      { model_id: 'gemini-2.5-flash', label: 'Gemini 2.5 Flash' },
    ],
    openrouter: [
      { model_id: 'openrouter/free', label: 'OpenRouter Auto (Free Router)' },
      { model_id: 'nvidia/nemotron-3-ultra-550b-a55b:free', label: 'Nemotron 3 Ultra 550B (Free)' },
      { model_id: 'nvidia/nemotron-3.5-lightning:free', label: 'Nemotron 3.5 Lightning (Free)' },
      { model_id: 'recursive/flint-v1.0:free', label: 'Recursive Flint v1.0 (Free)' },
      { model_id: 'meta-llama/llama-3.3-70b-instruct:free', label: 'Llama 3.3 70B Instruct (Free)' },
      { model_id: 'qwen/qwen-2.5-coder-32b-instruct:free', label: 'Qwen 2.5 Coder 32B (Free)' },
      { model_id: 'deepseek/deepseek-r1:free', label: 'DeepSeek R1 (Free)' },
    ],
    groq: [
      { model_id: 'llama-3.3-70b-versatile', label: 'Llama 3.3 70B Versatile' },
      { model_id: 'llama-3.1-8b-instant', label: 'Llama 3.1 8B Instant' },
      { model_id: 'qwen-2.5-coder-32b', label: 'Qwen 2.5 Coder 32B' },
      { model_id: 'deepseek-r1-distill-llama-70b', label: 'DeepSeek R1 Distill Llama 70B' },
      { model_id: 'mixtral-8x7b-32768', label: 'Mixtral 8x7B 32k' },
    ],
    local: [
      { model_id: 'llama3.2:3b', label: 'Llama 3.2 3B (Local)' },
      { model_id: 'qwen2.5-coder:7b', label: 'Qwen 2.5 Coder 7B (Local)' },
      { model_id: 'deepseek-r1:7b', label: 'DeepSeek R1 7B (Local)' },
      { model_id: 'mistral:7b', label: 'Mistral 7B (Local)' },
      { model_id: 'phi4:14b', label: 'Phi-4 14B (Local)' },
    ],
    openai_compat: [
      { model_id: 'gpt-4o-mini', label: 'GPT-4o Mini' },
      { model_id: 'gpt-4o', label: 'GPT-4o' },
    ],
  };

  const state = {
    projects: [],
    bots: [],
    providers: [],
    modelPresets: null,
    vault: [],
    vaultPath: '',
    settings: {
      theme: 'dark',
      workspace_bg: 'default',
      workspace_bg_color: '#121316',
      font_family: 'default',
      verbosity: 'concise',
      strict_free_only: false,
      active_project_id: null,
      max_output_tokens: 0,
      local_max_ram_mb: 4096,
      local_max_concurrent: 1,
      gpu_mode: 'auto',
      sound_effects: true,
      sound_volume: 55,
    },
    gpu: null,
    modelsDir: '',
    discoveredLocalModels: null,
    scanningLocalModels: false,
    jobs: [],
    skills: [],
    skillsDir: '',
    plugins: [],
    browser: null,
    memories: [],
    memoryCount: 0,
    memoryDistribution: null,
    memoryFolderFilter: '',
    memoryVizCleanup: null,
    efficiencyVizCleanup: null,
    efficiencyProjectId: null,
    efficiencyDays: '30',
    efficiencyMetric: 'latency',
    searchHistory: [],
    locationPresets: [],
    pendingDelete: null,
    locationModalProjectId: null,
    dbPath: '',
    activeProjectId: null,
    activeBotId: null,
    activeChat: null,
    threads: [],
    messages: [],
    files: [],
    currentSubpath: '',
    commonOpen: false,
    commonFolders: [],
    commonAlias: 'shared',
    commonSubpath: '',
    commonEntries: [],
    loadingCommon: false,
    installedLibs: [],
    catalogLibs: [],
    catalogCategories: [],
    libTab: 'categories',
    libCategoryFilter: 'all',
    libEcosystem: 'npm',
    libQuery: '',
    libSearchResults: null,
    downloadingLibKey: null,
    terminalPool: null,
    terminalPollTimer: null,
    terminalInFlight: 0,
    terminalArchiveTab: 'summaries',
    selectedTerminalOutput: null,
    attachments: [],
    sendingBotId: null,
    activeTask: null,
    taskPollTimer: null,
    botErrors: {},
    searchQuery: '',
    threadSearchQuery: '',
    agentSearchOpen: false,
    agentSearchFilter: 'all',
    agentSearchAllFolders: false,
    agentSearchFocusIdx: 0,
    agentSearchAvatarCtrls: [],
    inspectorOpen: !isOverlayInspectorViewport(),
    mobileNavOpen: false,
    leftRailCollapsed: false,
    modalOpen: false,
    modalTab: 'general',
    teamWorkModalOpen: false,
    globalSearchModalOpen: false,
    commandPaletteModalOpen: false,
    exportModalOpen: false,
    onboardingModalOpen: false,
    firstLaunchModalOpen: false,
    editingBotId: null,
    renamingProjectId: null,
    renamingBotId: null,
    renamingHeaderBot: false,
    creatingBot: false,
    creatorHue: 150,
    creatorSeed: 0,
    previewAvatarCtrl: null,
    headerAvatarCtrl: null,
    welcomeAvatarCtrl: null,
    creatorVariantCtrls: [],
    rosterAvatarCtrls: [],
    bulkMode: false,
    selectedBulkBotIds: [],
    bulkRuns: [],
    bulkRunning: false,
    bulkRunningBotIds: [],
    bulkRetryingKey: null,
    bulkLayout: 'grid',
    bulkSaveToThreads: true,
    bulkAvatarCtrls: [],
  };

  const $ = (id) => document.getElementById(id);

  function showToast(msg, isError) {
    const bar = $('toast-bar');
    if (!bar) return;
    bar.textContent = msg;
    bar.classList.toggle('error', Boolean(isError));
    bar.classList.remove('hidden');
    clearTimeout(showToast._timer);
    showToast._timer = setTimeout(() => bar.classList.add('hidden'), 4800);
  }

  function activeProject() {
    return state.projects.find((p) => p.id === state.activeProjectId) || state.projects[0] || null;
  }

  function activeWorkspaceBots() {
    if (!state.activeProjectId) return state.bots;
    return state.bots.filter((b) => !b.project_id || b.project_id === state.activeProjectId);
  }

  function normalizeBotName(name) {
    return String(name || '').trim().replace(/\s+/g, ' ');
  }

  function hasDuplicateBotName(name, excludeBotId, projectId) {
    const target = normalizeBotName(name).toLowerCase();
    if (!target) return false;
    const targetProjId = projectId !== undefined && projectId !== null ? Number(projectId) : state.activeProjectId;
    const scopeBots = targetProjId
      ? state.bots.filter((b) => !b.project_id || Number(b.project_id) === Number(targetProjId))
      : activeWorkspaceBots();
    return scopeBots.some(
      (b) => Number(b.id) !== Number(excludeBotId) && normalizeBotName(b.name).toLowerCase() === target
    );
  }

  function formatBotRoleBadge(bot) {
    if (!bot) return '';
    const role = String(bot.role_tier || 'Specialist').trim();
    const team = String(bot.team_label || '').trim();
    if (role && role !== 'Specialist' && team) return `${role} · ${team}`;
    if (role && role !== 'Specialist') return role;
    if (team) return team;
    return '';
  }

  function getBotStatus(botId) {
    if (state.sendingBotId === botId) return 'working';
    if (state.bulkRunning && state.bulkRunningBotIds.includes(botId)) return 'working';
    if (state.activeTask && state.activeTask.status === 'running' && state.activeTask.bot_id === botId) {
      return 'working';
    }
    if (state.botErrors[botId]) return 'error';
    return 'idle';
  }

  function isBotWorking(botId) {
    return getBotStatus(botId) === 'working';
  }
  window.isBotWorking = isBotWorking;

  function activeBot() {
    const wsBots = activeWorkspaceBots();
    return wsBots.find((b) => b.id === state.activeBotId) || null;
  }

  function activeProviderForBot(bot) {
    if (bot && bot.provider_id) {
      const pinned = state.providers.find((p) => Number(p.id) === Number(bot.provider_id));
      if (pinned) return pinned;
    }
    return (
      state.providers.find((p) => p.enabled && p.configured_on_server) ||
      state.providers.find((p) => p.enabled) ||
      state.providers[0] ||
      null
    );
  }

  function inferProviderFamily(provider) {
    if (!provider) return 'gemini';
    const ptype = String(provider.provider_type || '').toLowerCase();
    const baseUrl = String(provider.base_url || '').toLowerCase();
    const envVar = String(provider.env_var_name || '').toUpperCase();
    const label = String(provider.label || '').toLowerCase();
    if (ptype === 'local' || baseUrl.includes('11434') || baseUrl.includes('127.0.0.1') || baseUrl.includes('localhost')) {
      return 'local';
    }
    if (ptype === 'gemini' || envVar.includes('GEMINI') || baseUrl.includes('generativelanguage.googleapis.com')) {
      return 'gemini';
    }
    if (envVar.includes('OPENROUTER') || baseUrl.includes('openrouter.ai') || label.includes('openrouter') || label.includes('nemotron') || label.includes('flint')) {
      return 'openrouter';
    }
    if (envVar.includes('GROQ') || baseUrl.includes('groq.com') || label.includes('groq')) {
      return 'groq';
    }
    return 'openai_compat';
  }

  function getModelCatalogForFamily(family) {
    const src = (state.modelPresets && state.modelPresets[family]) || DEFAULT_MODEL_PRESETS[family] || [];
    const seen = new Set();
    const list = [];
    for (const item of src) {
      const mid = String(item.model_id || '').trim();
      if (!mid || seen.has(mid)) continue;
      seen.add(mid);
      list.push({ model_id: mid, label: item.label || mid });
    }
    for (const p of state.providers) {
      if (inferProviderFamily(p) === family) {
        const mid = String(p.model_id || '').trim();
        if (mid && !seen.has(mid)) {
          seen.add(mid);
          list.push({ model_id: mid, label: `${cleanProviderLabel(p.label)} (${mid})` });
        }
      }
    }
    return list;
  }

  function getModelOptionsForProvider(provider) {
    if (!provider) {
      const seen = new Set();
      const all = [];
      for (const fam of ['gemini', 'openrouter', 'groq', 'local']) {
        for (const item of getModelCatalogForFamily(fam)) {
          if (!seen.has(item.model_id)) {
            seen.add(item.model_id);
            all.push(item);
          }
        }
      }
      return all;
    }
    const fam = inferProviderFamily(provider);
    const list = getModelCatalogForFamily(fam);
    const curMid = String(provider.model_id || '').trim();
    if (curMid && !list.some((x) => x.model_id === curMid)) {
      list.unshift({ model_id: curMid, label: `${curMid} (Route Default)` });
    }
    return list;
  }

  function populateBotModelSelect(sel, bot, provider) {
    if (!sel) return;
    sel.replaceChildren();
    const currentOverride = String((bot && bot.model_override) || '').trim();
    const defaultModelId = provider ? String(provider.model_id || '') : '';

    const optDefault = document.createElement('option');
    optDefault.value = '';
    optDefault.textContent = defaultModelId ? `Default (${defaultModelId})` : 'Auto (Smart Tiered)';
    if (!currentOverride) {
      optDefault.selected = true;
    }
    sel.appendChild(optDefault);

    const options = getModelOptionsForProvider(provider);
    let matched = !currentOverride;
    for (const item of options) {
      const opt = document.createElement('option');
      opt.value = item.model_id;
      opt.textContent = item.label && item.label !== item.model_id ? `${item.model_id}` : item.model_id;
      opt.title = item.label || item.model_id;
      if (currentOverride && item.model_id === currentOverride) {
        opt.selected = true;
        matched = true;
      }
      sel.appendChild(opt);
    }

    if (currentOverride && !matched) {
      const optCustom = document.createElement('option');
      optCustom.value = currentOverride;
      optCustom.textContent = `${currentOverride} (Custom)`;
      optCustom.selected = true;
      sel.appendChild(optCustom);
    }
  }

  function formatTargetApiDescription(providerId, modelOverride) {
    const cleanMod = String(modelOverride || '').trim();
    if (providerId === null || providerId === undefined || providerId === '') {
      return cleanMod ? `Auto-Route (${cleanMod})` : 'Auto-Route';
    }
    const prov = state.providers.find((p) => Number(p.id) === Number(providerId));
    const provLabel = prov ? cleanProviderLabel(prov.label) : `Route #${providerId}`;
    const effModel = cleanMod || (prov ? prov.model_id : '');
    return effModel ? `${provLabel} · ${effModel}` : provLabel;
  }

  function syncPendingApiSwitchBanner() {
    const banner = $('pending-api-switch-banner');
    const textEl = $('pending-api-switch-text');
    if (!banner || !textEl) return;
    const bot = activeBot();
    if (!state.bulkMode && !isCreatorMode() && bot && bot.has_pending_switch) {
      const targetDesc = formatTargetApiDescription(bot.pending_provider_id, bot.pending_model_override);
      textEl.textContent = `Mid-task API switch queued for ${bot.name}: will switch to ${targetDesc} and feed full communication summary when the task completes.`;
      banner.classList.remove('hidden');
    } else {
      textEl.textContent = '';
      banner.classList.add('hidden');
    }
  }

  function applyAppearance(settingsObj) {
    const s = settingsObj || state.settings || {};
    const mode = s.theme === 'light' ? 'light' : 'dark';
    const bg = ['default', 'midnight', 'emerald', 'warm', 'grid', 'custom'].includes(s.workspace_bg)
      ? s.workspace_bg
      : 'default';
    const font = ['default', 'inter', 'space', 'serif', 'mono', 'system'].includes(s.font_family)
      ? s.font_family
      : 'default';
    const rawHex = String(s.workspace_bg_color || '#121316').trim();
    const hex = /^#[0-9a-fA-F]{6}$/.test(rawHex) ? rawHex.toLowerCase() : '#121316';

    const root = document.documentElement;
    root.setAttribute('data-theme', mode);
    root.setAttribute('data-bg', bg);
    root.setAttribute('data-font', font);

    if (bg === 'custom') {
      root.style.setProperty('--bv-custom-bg', hex);
      const r = parseInt(hex.slice(1, 3), 16);
      const g = parseInt(hex.slice(3, 5), 16);
      const b = parseInt(hex.slice(5, 7), 16);
      const luma = 0.299 * r + 0.587 * g + 0.114 * b;
      root.setAttribute('data-custom-contrast', luma > 150 ? 'light' : 'dark');
    } else {
      root.style.removeProperty('--bv-custom-bg');
      root.removeAttribute('data-custom-contrast');
    }

    const darkBtn = $('seg-theme-dark');
    const lightBtn = $('seg-theme-light');
    if (darkBtn) darkBtn.classList.toggle('active', mode === 'dark');
    if (lightBtn) lightBtn.classList.toggle('active', mode === 'light');
  }

  function applyTheme(theme) {
    applyAppearance({ ...(state.settings || {}), theme });
  }

  function playUiSound(kind, override) {
    if (window.BotverseSound && typeof window.BotverseSound.play === 'function') {
      window.BotverseSound.play(kind, override);
    }
  }

  function syncSoundControls() {
    const enabled = state.settings?.sound_effects !== false;
    const volume = Number(state.settings?.sound_volume ?? 55);
    if (window.BotverseSound && typeof window.BotverseSound.configure === 'function') {
      window.BotverseSound.configure({ enabled, volume });
    }
  }

  let prevInspectorOpenState = null;
  let prevMobileNavOpenState = null;

  function syncDrawerVisibility(silent) {
    syncAspectDataset();
    const inspector = $('right-inspector');
    inspector.classList.toggle('collapsed', !state.inspectorOpen);
    const openInspectorBtn = $('btn-toggle-inspector');
    if (openInspectorBtn) {
      openInspectorBtn.classList.toggle('hidden', Boolean(state.inspectorOpen));
      openInspectorBtn.setAttribute('aria-expanded', String(Boolean(state.inspectorOpen)));
    }
    const rail = $('left-rail');
    const isCollapsed = Boolean(state.leftRailCollapsed && !isDrawerNavViewport());
    rail.classList.toggle('is-collapsed', isCollapsed);
    rail.classList.toggle('mobile-open', state.mobileNavOpen);
    const collapseBtn = $('btn-collapse-left-rail');
    if (collapseBtn) {
      collapseBtn.setAttribute('aria-expanded', String(!isCollapsed));
      collapseBtn.title = isCollapsed ? 'Expand sidebar' : 'Collapse sidebar (compact bot row)';
      collapseBtn.setAttribute('aria-label', isCollapsed ? 'Expand left sidebar' : 'Collapse left sidebar');
    }
    const mobileMenuBtn = $('btn-mobile-menu');
    if (mobileMenuBtn) {
      mobileMenuBtn.setAttribute('aria-expanded', String(Boolean(state.mobileNavOpen)));
    }
    const backdrop = $('mobile-backdrop');
    const needBackdrop = state.mobileNavOpen || (state.inspectorOpen && isOverlayInspectorViewport());
    backdrop.classList.toggle('hidden', !needBackdrop);

    if (!silent && prevInspectorOpenState !== null && prevMobileNavOpenState !== null) {
      if (state.inspectorOpen !== prevInspectorOpenState) {
        playUiSound(state.inspectorOpen ? 'slide_open' : 'slide_close');
      } else if (state.mobileNavOpen !== prevMobileNavOpenState) {
        playUiSound(state.mobileNavOpen ? 'slide_open' : 'slide_close');
      }
    }
    prevInspectorOpenState = Boolean(state.inspectorOpen);
    prevMobileNavOpenState = Boolean(state.mobileNavOpen);
  }

  function createPencilIconSvg() {
    const ns = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(ns, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '13');
    svg.setAttribute('height', '13');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.9');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    const p1 = document.createElementNS(ns, 'path');
    p1.setAttribute('d', 'M12 20h9');
    const p2 = document.createElementNS(ns, 'path');
    p2.setAttribute('d', 'M16.5 3.5a2.12 2.12 0 1 1 3 3L7 19l-4 1 1-4Z');
    svg.append(p1, p2);
    return svg;
  }

  function createTrashIconSvg() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '13');
    svg.setAttribute('height', '13');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.9');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    const p1 = document.createElementNS(NS, 'path');
    p1.setAttribute('d', 'M3 6h18');
    const p2 = document.createElementNS(NS, 'path');
    p2.setAttribute('d', 'M8 6V4a1 1 0 0 1 1-1h6a1 1 0 0 1 1 1v2');
    const p3 = document.createElementNS(NS, 'path');
    p3.setAttribute('d', 'M19 6l-1 14a2 2 0 0 1-2 2H8a2 2 0 0 1-2-2L5 6');
    svg.append(p1, p2, p3);
    return svg;
  }

  function createFolderLocationIconSvg() {
    const NS = 'http://www.w3.org/2000/svg';
    const svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 24 24');
    svg.setAttribute('width', '13');
    svg.setAttribute('height', '13');
    svg.setAttribute('fill', 'none');
    svg.setAttribute('stroke', 'currentColor');
    svg.setAttribute('stroke-width', '1.9');
    svg.setAttribute('stroke-linecap', 'round');
    svg.setAttribute('stroke-linejoin', 'round');
    const p1 = document.createElementNS(NS, 'path');
    p1.setAttribute('d', 'M22 19a2 2 0 0 1-2 2H4a2 2 0 0 1-2-2V5a2 2 0 0 1 2-2h5l2 3h9a2 2 0 0 1 2 2z');
    svg.append(p1);
    return svg;
  }

  function extractDroppedFolderPath(dataTransfer) {
    if (!dataTransfer) return '';
    // 1. Native desktop File.path when exposed
    if (dataTransfer.files && dataTransfer.files.length > 0) {
      const f0 = dataTransfer.files[0];
      if (f0 && typeof f0.path === 'string' && f0.path.trim()) {
        return f0.path.trim();
      }
    }
    // 2. OS file:// URI list drop
    const uriList = dataTransfer.getData('text/uri-list') || '';
    if (uriList.trim()) {
      const first = uriList.split(/\r?\n/).find((l) => l.trim() && !l.trim().startsWith('#'));
      if (first) return first.trim();
    }
    // 3. Plain-text folder path drop
    const plain = (dataTransfer.getData('text/plain') || '').trim();
    if (plain && (plain.includes('/') || plain.includes('\\') || plain.startsWith('~') || plain.startsWith('file://'))) {
      return plain;
    }
    // 4. Browser sandboxed directory drop (browsers hide absolute OS path, but expose folder name)
    if (dataTransfer.items && dataTransfer.items.length > 0) {
      const item = dataTransfer.items[0];
      const entry = typeof item.webkitGetAsEntry === 'function' ? item.webkitGetAsEntry() : null;
      if (entry && entry.name) {
        const defPreset = (state.locationPresets || []).find((p) => p.id === 'default');
        return defPreset ? `${defPreset.path}/${entry.name}` : `~/${entry.name}`;
      }
    }
    return '';
  }

  async function ensureLocationPresetsLoaded() {
    if (state.locationPresets && state.locationPresets.length > 0) return state.locationPresets;
    try {
      const data = await Bridge.getProjectLocationPresets();
      state.locationPresets = data.presets || [];
    } catch {
      state.locationPresets = [];
    }
    return state.locationPresets;
  }

  function renderLocationPresetButtons(containerEl, inputEl) {
    if (!containerEl || !inputEl) return;
    containerEl.replaceChildren();
    for (const preset of state.locationPresets || []) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'folder-preset-btn';
      btn.textContent = preset.label;
      btn.title = preset.path;
      btn.addEventListener('click', () => {
        inputEl.value = preset.id === 'default' ? '' : preset.path;
        inputEl.focus();
      });
      containerEl.appendChild(btn);
    }
  }

  function closeConfirmDeleteModal() {
    state.pendingDelete = null;
    const modal = $('confirm-delete-modal');
    if (modal) modal.classList.add('hidden');
  }

  async function openConfirmDeleteProjectModal(project) {
    const modal = $('confirm-delete-modal');
    if (!modal || !project) return;
    state.pendingDelete = { kind: 'project', project, preview: null };

    $('confirm-delete-title').textContent = `Delete Project "${project.name}" Permanently`;
    $('confirm-delete-warning').textContent =
      'Reminder: This project folder and EVERYTHING inside it will be permanently deleted and cannot be recovered. All bots, chat messages, memories, terminal history, summaries, search history, routines, and files will be completely erased leaving zero traces behind.';
    const pathBox = $('confirm-delete-path');
    pathBox.textContent = `Folder on disk: ${project.workspace_path || project.folder_name}`;
    pathBox.classList.remove('hidden');

    const countsGrid = $('confirm-delete-counts');
    countsGrid.replaceChildren();
    countsGrid.classList.remove('hidden');
    const loadingCell = document.createElement('div');
    loadingCell.className = 'muted-note';
    loadingCell.textContent = 'Inspecting project traces...';
    countsGrid.appendChild(loadingCell);

    const typeWrap = $('confirm-delete-type-wrap');
    typeWrap.classList.remove('hidden');
    $('confirm-delete-type-label').textContent = `Type "${project.name}" to permanently delete everything:`;
    const typeInput = $('input-confirm-delete-name');
    typeInput.value = '';
    typeInput.placeholder = project.name;

    const errEl = $('confirm-delete-error');
    errEl.textContent = '';
    errEl.classList.add('hidden');

    const execBtn = $('btn-exec-delete-modal');
    execBtn.textContent = 'Delete Project Permanently';
    execBtn.disabled = true;

    modal.classList.remove('hidden');
    requestAnimationFrame(() => typeInput.focus());

    try {
      const preview = await Bridge.getProjectDeletePreview(project.id);
      if (!state.pendingDelete || state.pendingDelete.kind !== 'project' || state.pendingDelete.project.id !== project.id) {
        return;
      }
      state.pendingDelete.preview = preview;
      pathBox.textContent = `Folder on disk: ${preview.workspacePath}`;
      countsGrid.replaceChildren();
      const items = [
        { label: 'Bots', val: preview.botCount },
        { label: 'Messages', val: preview.messageCount },
        { label: 'Memories', val: preview.memoryCount },
        { label: 'Disk Files', val: preview.diskFileCount },
        { label: 'Terminal Logs', val: preview.terminalHistoryCount },
        { label: 'Searches', val: preview.searchHistoryCount },
      ];
      for (const it of items) {
        const cell = document.createElement('div');
        cell.className = 'confirm-count-cell';
        const v = document.createElement('span');
        v.className = 'confirm-count-val mono';
        v.textContent = String(it.val ?? 0);
        const l = document.createElement('span');
        l.className = 'confirm-count-lbl';
        l.textContent = it.label;
        cell.append(v, l);
        countsGrid.appendChild(cell);
      }
    } catch (err) {
      countsGrid.replaceChildren();
      errEl.textContent = err.message || 'Could not inspect project contents.';
      errEl.classList.remove('hidden');
    }
  }

  function openConfirmDeleteBotModal(bot) {
    const modal = $('confirm-delete-modal');
    if (!modal || !bot) return;
    state.pendingDelete = { kind: 'bot', bot };

    $('confirm-delete-title').textContent = `Delete Bot "${bot.name}" Permanently`;
    $('confirm-delete-warning').textContent =
      `Reminder: Deleting "${bot.name}" will permanently erase this bot, all its conversation text, memories tied to it, and scheduled routines. This cannot be recovered and leaves no traces behind.`;
    $('confirm-delete-path').classList.add('hidden');
    $('confirm-delete-counts').classList.add('hidden');
    $('confirm-delete-type-wrap').classList.add('hidden');

    const errEl = $('confirm-delete-error');
    errEl.textContent = '';
    errEl.classList.add('hidden');

    const execBtn = $('btn-exec-delete-modal');
    execBtn.textContent = 'Delete Bot Permanently';
    execBtn.disabled = false;

    modal.classList.remove('hidden');
    requestAnimationFrame(() => execBtn.focus());
  }

  function closeProjectLocationModal() {
    state.locationModalProjectId = null;
    const modal = $('project-location-modal');
    if (modal) modal.classList.add('hidden');
  }

  async function openProjectLocationModal(project, prefilledPath) {
    const modal = $('project-location-modal');
    if (!modal || !project) return;
    state.locationModalProjectId = project.id;

    $('location-project-name').textContent = project.name;
    const statusEl = $('location-status-text');
    const exists = project.folder_exists !== false;
    statusEl.textContent = exists
      ? project.is_custom_location
        ? 'Custom location · Verified on disk'
        : 'Default workspace · Verified on disk'
      : 'Folder missing on disk — Relink below';
    statusEl.className = `location-status-text mono ${exists ? 'is-ok' : 'is-missing'}`;

    $('location-current-path').textContent = project.workspace_path || project.folder_name;
    const openBtn = $('btn-open-project-folder');
    if (openBtn) openBtn.classList.toggle('hidden', !Bridge.isNativeDesktop());
    const browseBtn = $('btn-browse-location-modal');
    if (browseBtn) browseBtn.classList.toggle('hidden', !Bridge.isNativeDesktop());

    const inputEl = $('input-location-modal-path');
    inputEl.value = prefilledPath || '';
    const errEl = $('location-modal-error');
    errEl.textContent = '';
    errEl.classList.add('hidden');

    await ensureLocationPresetsLoaded();
    renderLocationPresetButtons($('location-modal-presets'), inputEl);

    modal.classList.remove('hidden');
    requestAnimationFrame(() => inputEl.focus());
  }

  function renderProjects() {
    const list = $('project-list');
    list.replaceChildren();
    for (const p of state.projects) {
      if (state.renamingProjectId === p.id) {
        const form = document.createElement('form');
        form.className = 'inline-rename-form';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'text-input-sm';
        input.maxLength = 64;
        input.value = p.name;
        input.setAttribute('aria-label', `Rename workspace ${p.name}`);
        const saveBtn = document.createElement('button');
        saveBtn.type = 'submit';
        saveBtn.className = 'btn-primary-xs';
        saveBtn.textContent = 'Save';
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn-link-sm';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', () => {
          state.renamingProjectId = null;
          renderProjects();
        });
        input.addEventListener('keydown', (ev) => {
          if (ev.key === 'Escape') {
            ev.preventDefault();
            state.renamingProjectId = null;
            renderProjects();
          }
        });
        form.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const nextName = input.value.trim();
          if (!nextName) return;
          try {
            const updated = await Bridge.renameProject(p.id, nextName);
            state.projects = state.projects.map((x) => (x.id === updated.id ? updated : x));
            state.renamingProjectId = null;
            renderProjects();
            renderHeader();
            renderInspector();
            showToast(`Renamed workspace to ${updated.name}.`);
          } catch (err) {
            showToast(err.message || 'Could not rename workspace.', true);
          }
        });
        form.append(input, saveBtn, cancelBtn);
        list.appendChild(form);
        requestAnimationFrame(() => {
          input.focus();
          input.select();
        });
        continue;
      }

      const row = document.createElement('div');
      row.className = 'project-row-wrap';
      row.title = `Tracked folder: ${p.workspace_path || p.folder_name}`;

      // Allow dropping a folder directly onto any project row to move/relink it there
      row.addEventListener('dragover', (ev) => {
        ev.preventDefault();
        row.classList.add('is-dragover');
      });
      row.addEventListener('dragleave', () => row.classList.remove('is-dragover'));
      row.addEventListener('drop', (ev) => {
        ev.preventDefault();
        row.classList.remove('is-dragover');
        const dropped = extractDroppedFolderPath(ev.dataTransfer);
        void openProjectLocationModal(p, dropped);
      });

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'project-item' + (p.id === state.activeProjectId ? ' active' : '');
      const nameSpan = document.createElement('span');
      nameSpan.textContent = p.name;
      const pathSpan = document.createElement('span');
      const isMissing = p.folder_exists === false;
      pathSpan.className = 'project-item-path mono' + (isMissing ? ' is-missing' : '');
      pathSpan.textContent = isMissing
        ? 'Missing · Relink'
        : p.is_custom_location
          ? `${p.folder_name} · custom`
          : p.folder_name;
      btn.appendChild(nameSpan);
      btn.appendChild(pathSpan);
      btn.addEventListener('click', () => selectProject(p.id));

      const actions = document.createElement('div');
      actions.className = 'project-row-actions';

      const renBtn = document.createElement('button');
      renBtn.type = 'button';
      renBtn.className = 'row-icon-btn';
      renBtn.title = `Rename ${p.name}`;
      renBtn.setAttribute('aria-label', `Rename workspace ${p.name}`);
      renBtn.appendChild(createPencilIconSvg());
      renBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        state.renamingProjectId = p.id;
        renderProjects();
      });

      actions.append(renBtn);
      row.append(btn, actions);
      list.appendChild(row);
    }
  }

  function renderBotRoster() {
    for (const ctrl of state.rosterAvatarCtrls) {
      if (ctrl && typeof ctrl.destroy === 'function') ctrl.destroy();
    }
    state.rosterAvatarCtrls = [];

    const list = $('bot-roster');
    list.replaceChildren();
    const wsBots = activeWorkspaceBots();
    const bulkToggleBtn = $('btn-toggle-bulk-mode');
    const bulkSelBar = $('bulk-selection-bar');
    const bulkSelCount = $('bulk-selection-count');
    if (bulkToggleBtn) {
      bulkToggleBtn.classList.toggle('hidden', wsBots.length < 2);
      bulkToggleBtn.classList.toggle('active', state.bulkMode);
      bulkToggleBtn.textContent = state.bulkMode ? 'Exit Bulk' : 'Bulk';
      bulkToggleBtn.setAttribute('aria-pressed', state.bulkMode ? 'true' : 'false');
    }
    if (bulkSelBar) {
      bulkSelBar.classList.toggle('hidden', !state.bulkMode || wsBots.length === 0);
    }
    if (bulkSelCount) {
      bulkSelCount.textContent = `${state.selectedBulkBotIds.length} of ${wsBots.length} selected`;
    }
    const q = state.searchQuery.trim().toLowerCase();
    const filtered = wsBots.filter((b) => botMatchesSearchQuery(b, q, state.agentSearchFilter));

    const clearBtn = $('btn-clear-agent-search');
    if (clearBtn) {
      clearBtn.classList.toggle('hidden', !q && state.agentSearchFilter === 'all');
    }
    renderAgentSearchPanel();

    if (filtered.length === 0) {
      if (wsBots.length === 0 && !q && state.agentSearchFilter === 'all') {
        const firstBtn = document.createElement('button');
        firstBtn.type = 'button';
        firstBtn.className = 'bot-item first-bot-card active';
        const avSlot = document.createElement('div');
        avSlot.className = 'bot-avatar-slot sm';
        const ctrl = Avatar.mountAvatar(avSlot, {
          size: 32,
          hue: state.creatorHue,
          seed: state.creatorSeed,
          state: 'idle',
          animate: false,
          label: 'New bot preview',
        });
        state.rosterAvatarCtrls.push(ctrl);
        const label = document.createElement('span');
        label.className = 'bot-item-name';
        label.textContent = 'Create your first Bot';
        firstBtn.append(avSlot, label);
        firstBtn.addEventListener('click', () => {
          state.mobileNavOpen = false;
          syncDrawerVisibility();
          openBotCreator();
          const nameInput = $('creator-bot-name');
          if (nameInput) nameInput.focus();
        });
        list.appendChild(firstBtn);

        const emptyNote = document.createElement('div');
        emptyNote.className = 'roster-empty';
        emptyNote.textContent = 'No chats yet';
        list.appendChild(emptyNote);
      } else {
        const empty = document.createElement('div');
        empty.className = 'roster-empty';
        empty.textContent = q ? `No agents match "${state.searchQuery.trim()}".` : 'No matching agents found.';
        list.appendChild(empty);

        if (q) {
          const quickCreateBtn = document.createElement('button');
          quickCreateBtn.type = 'button';
          quickCreateBtn.className = 'btn-secondary-sm';
          quickCreateBtn.style.width = '100%';
          quickCreateBtn.style.marginTop = '6px';
          quickCreateBtn.textContent = `+ Create agent "${state.searchQuery.trim().slice(0, 28)}"`;
          quickCreateBtn.addEventListener('click', () => {
            const draftName = state.searchQuery.trim().slice(0, 48);
            state.searchQuery = '';
            state.agentSearchOpen = false;
            if ($('input-agent-search')) $('input-agent-search').value = '';
            renderBotRoster();
            openBotCreator();
            const nameInput = $('creator-bot-name');
            if (nameInput) {
              nameInput.value = draftName;
              nameInput.dispatchEvent(new Event('input'));
              nameInput.focus();
            }
          });
          list.appendChild(quickCreateBtn);
        }
      }
      return;
    }

    for (const bot of filtered) {
      if (state.renamingBotId === bot.id) {
        const form = document.createElement('form');
        form.className = 'inline-rename-form';
        const input = document.createElement('input');
        input.type = 'text';
        input.className = 'text-input-sm';
        input.maxLength = 48;
        input.value = bot.name;
        input.setAttribute('aria-label', `Rename bot ${bot.name}`);
        const saveBtn = document.createElement('button');
        saveBtn.type = 'submit';
        saveBtn.className = 'btn-primary-xs';
        saveBtn.textContent = 'Save';
        const cancelBtn = document.createElement('button');
        cancelBtn.type = 'button';
        cancelBtn.className = 'btn-link-sm';
        cancelBtn.textContent = 'Cancel';
        cancelBtn.addEventListener('click', () => {
          state.renamingBotId = null;
          renderBotRoster();
        });
        input.addEventListener('keydown', (ev) => {
          if (ev.key === 'Escape') {
            ev.preventDefault();
            state.renamingBotId = null;
            renderBotRoster();
          }
        });
        form.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          const nextName = normalizeBotName(input.value);
          if (!nextName) return;
          if (hasDuplicateBotName(nextName, bot.id, bot.project_id)) {
            showToast(`A bot named "${nextName}" already exists in this workspace.`, true);
            input.focus();
            return;
          }
          try {
            const updated = await Bridge.updateBot(bot.id, { name: nextName });
            state.bots = state.bots.map((x) => (x.id === updated.id ? updated : x));
            state.renamingBotId = null;
            renderBotRoster();
            renderHeader();
            renderMessages();
            showToast(`Renamed bot to ${updated.name}.`);
          } catch (err) {
            showToast(err.message || 'Could not rename bot.', true);
          }
        });
        form.append(input, saveBtn, cancelBtn);
        list.appendChild(form);
        requestAnimationFrame(() => {
          input.focus();
          input.select();
        });
        continue;
      }

      const isActive = !state.bulkMode && bot.id === state.activeBotId;
      const isBulkSelected = state.bulkMode && state.selectedBulkBotIds.includes(bot.id);
      const botStatus = getBotStatus(bot.id);
      const isWorking = botStatus === 'working';
      const isError = botStatus === 'error';

      const wrap = document.createElement('div');
      wrap.className = 'bot-row-wrap';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bot-item' + (isActive ? ' active' : '') + (isBulkSelected ? ' bulk-selected' : '');
      btn.title = `${bot.name} (${botStatus})`;
      if (state.bulkMode) {
        btn.setAttribute('role', 'checkbox');
        btn.setAttribute('aria-checked', isBulkSelected ? 'true' : 'false');
        const checkBox = document.createElement('span');
        checkBox.className = 'bot-bulk-check' + (isBulkSelected ? ' checked' : '');
        checkBox.textContent = isBulkSelected ? '✓' : '';
        checkBox.setAttribute('aria-hidden', 'true');
        btn.appendChild(checkBox);
      }

      const avWrap = document.createElement('div');
      avWrap.className = 'bot-avatar-wrap';

      const avSlot = document.createElement('div');
      avSlot.className = 'bot-avatar-slot' + (isWorking ? ' working' : isError ? ' error' : '');
      avSlot.style.setProperty('--bot-hue', String(bot.accent_hue < 0 ? 210 : bot.accent_hue));
      const ctrl = Avatar.mountAvatar(avSlot, {
        size: state.leftRailCollapsed ? 30 : 36,
        hue: bot.accent_hue,
        seed: bot.avatar_seed,
        state: isWorking ? 'working' : 'idle',
        animate: state.leftRailCollapsed || isWorking || isActive,
        label: `${bot.name} avatar`,
      });
      state.rosterAvatarCtrls.push(ctrl);

      const statusDot = document.createElement('span');
      statusDot.className = `bot-status-dot ${botStatus}`;
      statusDot.dataset.status = botStatus;
      statusDot.setAttribute('aria-hidden', 'true');
      statusDot.title = isWorking
        ? 'Status: working'
        : isError
          ? `Status: error — ${state.botErrors[bot.id]}`
          : 'Status: idle';

      avWrap.append(avSlot, statusDot);

      const info = document.createElement('div');
      info.className = 'bot-item-info';

      const top = document.createElement('div');
      top.className = 'bot-item-top';
      const nameEl = document.createElement('span');
      nameEl.className = 'bot-item-name';
      nameEl.textContent = bot.name;
      top.appendChild(nameEl);

      const statusEl = document.createElement('span');
      statusEl.className = 'bot-item-status mono' + (isWorking ? ' working' : isError ? ' error' : '');
      statusEl.textContent = botStatus;
      top.appendChild(statusEl);

      info.appendChild(top);

      const badgeText = formatBotRoleBadge(bot);
      if (badgeText) {
        const roleRow = document.createElement('div');
        roleRow.className = 'bot-item-role-row';
        const badge = document.createElement('span');
        const tierKey = String(bot.role_tier || '').toLowerCase();
        badge.className =
          'bot-role-badge' +
          (tierKey === 'leader' ? ' tier-leader' : tierKey === 'subleader' ? ' tier-subleader' : '');
        badge.textContent = badgeText;
        badge.title = badgeText;
        roleRow.appendChild(badge);
        info.appendChild(roleRow);
      }

      const preview = document.createElement('div');
      preview.className = 'bot-item-preview';
      preview.textContent = isError
        ? state.botErrors[bot.id]
        : bot.last_message_preview || bot.description || 'Ready for instructions';

      info.appendChild(preview);
      btn.appendChild(avWrap);
      btn.appendChild(info);
      btn.addEventListener('click', () => {
        if (state.bulkMode) {
          toggleBulkBotSelection(bot.id);
          return;
        }
        state.mobileNavOpen = false;
        syncDrawerVisibility();
        selectBot(bot.id);
      });

      const renBtn = document.createElement('button');
      renBtn.type = 'button';
      renBtn.className = 'row-icon-btn';
      renBtn.title = `Rename ${bot.name}`;
      renBtn.setAttribute('aria-label', `Rename bot ${bot.name}`);
      renBtn.appendChild(createPencilIconSvg());
      renBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        state.renamingBotId = bot.id;
        renderBotRoster();
      });

      const delBotBtn = document.createElement('button');
      delBotBtn.type = 'button';
      delBotBtn.className = 'row-icon-btn danger-icon bot-row-delete-btn';
      delBotBtn.title = `Delete bot ${bot.name} permanently`;
      delBotBtn.setAttribute('aria-label', `Delete bot ${bot.name} permanently`);
      delBotBtn.appendChild(createTrashIconSvg());
      delBotBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        openConfirmDeleteBotModal(bot);
      });

      if (state.bulkMode) {
        wrap.append(btn);
      } else {
        wrap.append(btn, renBtn, delBotBtn);
      }
      list.appendChild(wrap);
    }
  }

  function botMatchesSearchQuery(bot, queryLower, roleFilter) {
    if (!bot) return false;
    const isWorking = isBotWorking(bot.id) || (state.activeTask && state.activeBotId === bot.id);
    const tier = String(bot.role_tier || 'specialist').toLowerCase();
    if (roleFilter === 'working' && !isWorking) return false;
    if (roleFilter === 'leader' && tier !== 'leader' && tier !== 'subleader') return false;
    if (roleFilter === 'specialist' && tier !== 'specialist' && tier !== 'teammate') return false;
    if (!queryLower) return true;

    const proj = state.projects.find((p) => p.id === bot.project_id);
    const prov =
      bot.provider_id != null ? state.providers.find((p) => p.id === bot.provider_id) : null;
    const toolsText = Array.isArray(bot.tools) ? bot.tools.join(' ') : String(bot.tools || '');
    const haystack = [
      bot.name || '',
      bot.description || '',
      bot.system_prompt || '',
      bot.last_message_preview || '',
      bot.role_tier || '',
      bot.team_label || '',
      toolsText,
      proj ? proj.name : '',
      prov ? `${prov.label} ${prov.model_id || ''} ${prov.provider_type || ''}` : 'auto-route',
    ]
      .join(' ')
      .toLowerCase();

    const tokens = queryLower.split(/\s+/).filter(Boolean);
    return tokens.every((tok) => haystack.includes(tok));
  }

  function getAgentSearchPanelResults() {
    const queryLower = (state.searchQuery || '').trim().toLowerCase();
    const roleFilter = state.agentSearchFilter || 'all';
    const pool = state.agentSearchAllFolders ? state.bots : activeWorkspaceBots();
    return pool.filter((b) => botMatchesSearchQuery(b, queryLower, roleFilter));
  }

  function selectBotFromSearch(bot) {
    if (!bot) return;
    const searchInput = $('input-agent-search');
    state.agentSearchOpen = false;
    state.searchQuery = '';
    state.agentSearchFilter = 'all';
    state.agentSearchFocusIdx = 0;
    state.mobileNavOpen = false;
    if (searchInput) {
      searchInput.value = '';
      searchInput.blur();
    }
    syncDrawerVisibility();
    if (bot.project_id && Number(bot.project_id) !== Number(state.activeProjectId)) {
      selectProject(bot.project_id).then(() => {
        selectBot(bot.id);
      });
    } else {
      selectBot(bot.id);
    }
    renderBotRoster();
  }

  function renderAgentSearchPanel() {
    const panel = $('agent-search-panel');
    const clearBtn = $('btn-clear-agent-search');
    const kbdHint = $('kbd-agent-search');
    const hasQuery = Boolean((state.searchQuery || '').trim());
    const hasFilter =
      (state.agentSearchFilter && state.agentSearchFilter !== 'all') ||
      Boolean(state.agentSearchAllFolders);

    if (clearBtn) {
      clearBtn.classList.toggle('hidden', !hasQuery && !hasFilter);
    }
    if (kbdHint) {
      kbdHint.classList.toggle('hidden', hasQuery || hasFilter || state.agentSearchOpen);
    }
    if (!panel) return;

    const shouldShow = state.agentSearchOpen || hasQuery || hasFilter;
    panel.classList.toggle('hidden', !shouldShow);
    if (!shouldShow) {
      panel.replaceChildren();
      return;
    }

    panel.replaceChildren();

    const filterRow = document.createElement('div');
    filterRow.className = 'agent-search-filters';

    const chips = [
      { id: 'all', label: 'All' },
      { id: 'working', label: 'Working' },
      { id: 'leader', label: 'Leaders' },
      { id: 'specialist', label: 'Specialists' },
    ];

    for (const c of chips) {
      const chipBtn = document.createElement('button');
      chipBtn.type = 'button';
      chipBtn.className =
        'agent-search-chip' + (state.agentSearchFilter === c.id ? ' active' : '');
      chipBtn.textContent = c.label;
      chipBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        state.agentSearchFilter = c.id;
        state.agentSearchFocusIdx = 0;
        renderBotRoster();
      });
      filterRow.appendChild(chipBtn);
    }

    if (state.projects.length > 1) {
      const scopeChip = document.createElement('button');
      scopeChip.type = 'button';
      scopeChip.className =
        'agent-search-chip scope-chip' + (state.agentSearchAllFolders ? ' active' : '');
      scopeChip.textContent = state.agentSearchAllFolders ? 'All Folders' : 'This Folder';
      scopeChip.title = 'Toggle searching across all workspace folders';
      scopeChip.addEventListener('mousedown', (e) => {
        e.preventDefault();
        state.agentSearchAllFolders = !state.agentSearchAllFolders;
        state.agentSearchFocusIdx = 0;
        renderBotRoster();
      });
      filterRow.appendChild(scopeChip);
    }

    panel.appendChild(filterRow);

    const results = getAgentSearchPanelResults();
    if (state.agentSearchFocusIdx >= results.length) {
      state.agentSearchFocusIdx = Math.max(0, results.length - 1);
    }

    const listEl = document.createElement('div');
    listEl.className = 'agent-search-results';

    if (results.length === 0) {
      const emptyBox = document.createElement('div');
      emptyBox.className = 'agent-search-empty';
      const msg = document.createElement('div');
      msg.className = 'agent-search-empty-title';
      msg.textContent = hasQuery
        ? `No agents matching "${state.searchQuery.trim()}"`
        : 'No agents match the active filter.';
      emptyBox.appendChild(msg);

      const sub = document.createElement('div');
      sub.className = 'agent-search-empty-sub';
      sub.textContent =
        !state.agentSearchAllFolders && state.bots.length > activeWorkspaceBots().length
          ? 'Try switching to "All Folders" or create a new specialist agent.'
          : 'Create a custom agent with this name right away.';
      emptyBox.appendChild(sub);

      const createBtn = document.createElement('button');
      createBtn.type = 'button';
      createBtn.className = 'btn btn-primary btn-xs agent-search-create-btn';
      const proposedName = (state.searchQuery || '').trim();
      createBtn.textContent = proposedName
        ? `+ Create "${proposedName.slice(0, 28)}"`
        : '+ Create New Agent';
      createBtn.addEventListener('mousedown', (e) => {
        e.preventDefault();
        const seedName = (state.searchQuery || '').trim().slice(0, 48);
        state.agentSearchOpen = false;
        state.searchQuery = '';
        state.agentSearchFilter = 'all';
        const searchInput = $('input-agent-search');
        if (searchInput) searchInput.value = '';
        openBotCreator();
        if (seedName) {
          const nameInput = $('creator-bot-name');
          if (nameInput) {
            nameInput.value = seedName;
            nameInput.dispatchEvent(new Event('input'));
            nameInput.focus();
          }
        }
        renderAgentSearchPanel();
      });
      emptyBox.appendChild(createBtn);
      listEl.appendChild(emptyBox);
    } else {
      results.forEach((bot, idx) => {
        const item = document.createElement('button');
        item.type = 'button';
        item.className =
          'agent-search-item' +
          (idx === state.agentSearchFocusIdx ? ' highlighted' : '') +
          (bot.id === state.activeBotId && !state.creatingBot ? ' current' : '');

        const dot = document.createElement('span');
        const working = isBotWorking(bot.id) || (state.activeTask && state.activeBotId === bot.id);
        const err = Boolean(state.botErrors[bot.id]);
        dot.className =
          'agent-search-dot' + (working ? ' working' : err ? ' error' : ' idle');
        dot.style.setProperty('--bot-hue', String(bot.accent_hue || 210));
        item.appendChild(dot);

        const body = document.createElement('div');
        body.className = 'agent-search-item-body';

        const topRow = document.createElement('div');
        topRow.className = 'agent-search-item-top';

        const nameSpan = document.createElement('span');
        nameSpan.className = 'agent-search-item-name';
        nameSpan.textContent = bot.name;
        topRow.appendChild(nameSpan);

        const roleLabel = formatBotRoleBadge(bot) || String(bot.role_tier || 'Specialist');
        const badge = document.createElement('span');
        badge.className = 'agent-search-item-role mono';
        badge.textContent = roleLabel;
        topRow.appendChild(badge);

        body.appendChild(topRow);

        const metaRow = document.createElement('div');
        metaRow.className = 'agent-search-item-meta';
        const proj = state.projects.find((p) => p.id === bot.project_id);
        const folderPrefix =
          state.agentSearchAllFolders && proj ? `[${proj.name}] ` : '';
        metaRow.textContent =
          folderPrefix +
          (bot.description || bot.last_message_preview || 'Ready for instructions');
        body.appendChild(metaRow);

        item.appendChild(body);

        item.addEventListener('mouseenter', () => {
          state.agentSearchFocusIdx = idx;
        });
        item.addEventListener('mousedown', (e) => {
          e.preventDefault();
          selectBotFromSearch(bot);
        });
        listEl.appendChild(item);
      });
    }

    panel.appendChild(listEl);
  }

  function isCreatorMode() {
    return state.creatingBot || !activeBot();
  }

  function destroyCreatorControls() {
    if (state.welcomeAvatarCtrl) {
      state.welcomeAvatarCtrl.destroy();
      state.welcomeAvatarCtrl = null;
    }
    for (const c of state.creatorVariantCtrls) {
      if (c && typeof c.destroy === 'function') c.destroy();
    }
    state.creatorVariantCtrls = [];
  }

  function syncCreatorAvatarVisuals() {
    if (state.welcomeAvatarCtrl) {
      state.welcomeAvatarCtrl.setHue(state.creatorHue);
      state.welcomeAvatarCtrl.setSeed(state.creatorSeed);
    }
    for (const c of state.creatorVariantCtrls) {
      if (c && typeof c.setHue === 'function') c.setHue(state.creatorHue);
    }
    if (isCreatorMode() && state.headerAvatarCtrl) {
      state.headerAvatarCtrl.setHue(state.creatorHue);
      state.headerAvatarCtrl.setSeed(state.creatorSeed);
    }
    if (activeWorkspaceBots().length === 0) {
      renderBotRoster();
    }
  }

  const LOCAL_MODEL_EXT_RE = /\.(?:gguf|ggml|bin|safetensors|onnx|modelfile)$/i;
  const MAX_INLINE_MODEL_BYTES = 32 * 1024 * 1024;

  function isLocalModelFileName(name) {
    const raw = String(name || '').trim();
    if (!raw) return false;
    const base = raw.split(/[\\/]/).pop() || '';
    const lower = base.toLowerCase();
    return lower === 'modelfile' || lower.startsWith('modelfile.') || LOCAL_MODEL_EXT_RE.test(lower);
  }

  function bytesToBase64(bytes) {
    let binary = '';
    const chunk = 0x8000;
    for (let i = 0; i < bytes.length; i += chunk) {
      binary += String.fromCharCode.apply(null, bytes.subarray(i, i + chunk));
    }
    return btoa(binary);
  }

  function formatByteSize(bytes) {
    const n = Number(bytes || 0);
    if (!n || n <= 0) return '';
    if (n >= 1024 * 1024 * 1024) return `${(n / (1024 * 1024 * 1024)).toFixed(2)} GB`;
    if (n >= 1024 * 1024) return `${(n / (1024 * 1024)).toFixed(1)} MB`;
    if (n >= 1024) return `${Math.round(n / 1024)} KB`;
    return `${n} B`;
  }

  async function readLocalModelFilePayload(file, opts) {
    const payload = {
      filename: file.name,
      file_size: Number(file.size || 0),
      base_url: (opts && opts.baseUrl) || '',
      assign_bot_id: opts && opts.assignBotId !== undefined ? opts.assignBotId : null,
    };
    if (file.path && typeof file.path === 'string') {
      payload.source_path = file.path;
    }
    const lower = String(file.name || '').toLowerCase();
    const isModelfile = lower === 'modelfile' || lower.startsWith('modelfile.') || lower.endsWith('.modelfile');
    if (isModelfile && file.size <= 512 * 1024) {
      payload.text_content = await file.text();
    } else {
      // Only slice the first 64 bytes for GGUF header validation so multi-GB files never exhaust browser RAM
      const headBuf = await file.slice(0, 64).arrayBuffer();
      payload.header_b64 = bytesToBase64(new Uint8Array(headBuf));
      if (!payload.source_path && file.size > 0 && file.size <= MAX_INLINE_MODEL_BYTES) {
        const fullBuf = await file.arrayBuffer();
        payload.content_b64 = bytesToBase64(new Uint8Array(fullBuf));
      }
    }
    return payload;
  }

  function populateGroupedProviderSelect(sel, selectedProviderId, autoLabel) {
    if (!sel) return;
    sel.replaceChildren();
    const optAuto = document.createElement('option');
    optAuto.value = '';
    optAuto.textContent = autoLabel || 'Auto-Route (Highest-priority eligible)';
    if (selectedProviderId === null || selectedProviderId === undefined || selectedProviderId === '') {
      optAuto.selected = true;
    }
    sel.appendChild(optAuto);

    const localProviders = state.providers.filter((p) => p.provider_type === 'local');
    const cloudProviders = state.providers.filter((p) => p.provider_type !== 'local');

    const appendGroup = (groupLabel, list) => {
      if (!list.length) return;
      const grp = document.createElement('optgroup');
      grp.label = groupLabel;
      for (const p of list) {
        const opt = document.createElement('option');
        opt.value = String(p.id);
        const statusTag = p.enabled ? '' : ' [Disabled]';
        opt.textContent = `${cleanProviderLabel(p.label)} (${p.model_id})${statusTag}`;
        if (selectedProviderId !== null && selectedProviderId !== undefined && Number(selectedProviderId) === Number(p.id)) {
          opt.selected = true;
        }
        grp.appendChild(opt);
      }
      sel.appendChild(grp);
    };

    appendGroup('Local Models', localProviders);
    appendGroup('Cloud APIs', cloudProviders);
  }

  async function assignProviderToBot(botId, providerId, modelOverride) {
    const bot = state.bots.find((b) => b.id === botId);
    if (!bot) return;
    const normalizedId =
      providerId === undefined
        ? bot.provider_id
        : providerId === null || providerId === ''
          ? null
          : Number(providerId);
    const payload = {
      provider_id: normalizedId,
      chat_id: state.activeChat && bot.id === state.activeBotId ? state.activeChat.id : null,
      simulate_busy: getBotStatus(bot.id) === 'working',
    };
    if (modelOverride !== undefined) {
      payload.model_override = String(modelOverride || '').trim();
    } else if (normalizedId !== bot.provider_id) {
      payload.model_override = '';
    }
    try {
      const res = await Bridge.assignBotApi(botId, payload);
      if (Array.isArray(res.bots)) {
        state.bots = res.bots;
      } else {
        state.bots = state.bots.map((b) => (b.id === res.id ? res : b));
      }
      if (Array.isArray(res.messages) && state.activeChat && bot.id === state.activeBotId) {
        state.messages = res.messages;
        renderMessages();
      } else if (res.handover_message && state.activeChat && res.handover_message.chat_id === state.activeChat.id) {
        state.messages.push(res.handover_message);
        renderMessages();
      }
      if (res.activeChat && state.activeChat && res.activeChat.id === state.activeChat.id) {
        state.activeChat = res.activeChat;
      }
      renderBotRoster();
      renderHeader();
      if (state.modalOpen && (state.modalTab === 'bots' || state.modalTab === 'connections')) {
        renderModalTab();
      }
      const updatedBot = state.bots.find((b) => b.id === botId) || res;
      if (res.switch_status === 'queued' || updatedBot.has_pending_switch) {
        const queuedDesc = formatTargetApiDescription(
          updatedBot.pending_provider_id,
          updatedBot.pending_model_override
        );
        showToast(
          `Task in progress: queued switch to ${queuedDesc}. Will switch & feed full communication summary when task completes.`
        );
      } else {
        const activeDesc = formatTargetApiDescription(updatedBot.provider_id, updatedBot.model_override);
        const handoverNote = res.handover_summary ? ' Full communication summary fed.' : '';
        showToast(`${updatedBot.name} now uses ${activeDesc}.${handoverNote}`);
      }
    } catch (err) {
      showToast(err.message || 'Could not update bot API assignment.', true);
      renderHeader();
    }
  }

  async function cancelPendingSwitchForBot(botId) {
    try {
      const res = await Bridge.cancelPendingBotSwitch(botId);
      if (Array.isArray(res.bots)) {
        state.bots = res.bots;
      } else if (res && res.id) {
        state.bots = state.bots.map((b) => (b.id === res.id ? res : b));
      }
      renderBotRoster();
      renderHeader();
      if (state.modalOpen && state.modalTab === 'bots') {
        renderModalTab();
      }
      showToast('Cancelled queued mid-task API switch.');
    } catch (err) {
      showToast(err.message || 'Could not cancel queued API switch.', true);
    }
  }

  async function handleImportLocalModelFile(file, opts) {
    if (!file || !isLocalModelFileName(file.name)) {
      showToast('Drop a local model file (.gguf, .ggml, .bin, .safetensors, .onnx, or Modelfile).', true);
      return null;
    }
    try {
      const payload = await readLocalModelFilePayload(file, opts);
      const res = await Bridge.importLocalModel(payload);
      if (res.providers) state.providers = res.providers;
      if (res.bots) state.bots = res.bots;
      renderBotRoster();
      renderHeader();
      populateCreatorProviderSelect();
      if (state.modalOpen) renderModalTab();
      const targetBot = res.assigned_bot_id ? state.bots.find((b) => b.id === res.assigned_bot_id) : null;
      const assignNote = targetBot ? ` Assigned to ${targetBot.name} for chat.` : '';
      showToast(`${res.runtime_message || `Registered ${res.label}.`}${assignNote}`);
      return res;
    } catch (err) {
      showToast(err.message || 'Could not register local model.', true);
      return null;
    }
  }

  const CREATOR_ROLE_TEMPLATES = {
    leader: {
      name: 'Commander',
      role: 'Leader',
      team: 'Core',
      hue: 218,
      seed: 0,
      prompt:
        'You are the Project Leader. Coordinate plans, enforce project rules, delegate subtasks via @BotName, and synthesize final verified outputs.',
    },
    architect: {
      name: 'Architect',
      role: 'Subleader',
      team: 'Core',
      hue: 265,
      seed: 1,
      prompt:
        'You are the Systems Architect. Design modular schemas, clean API contracts, and scalable data flows while adhering to Leader rules.',
    },
    coder: {
      name: 'Builder',
      role: 'Specialist',
      team: 'Engineering',
      hue: 150,
      seed: 2,
      prompt:
        'You are the Code Implementer. Write clean, tested, production-ready code in the workspace and verify changes before reporting back.',
    },
    qa: {
      name: 'Reviewer',
      role: 'Specialist',
      team: 'Quality',
      hue: 35,
      seed: 3,
      prompt:
        'You are QA & Security. Audit code changes for edge cases, regressions, security vulnerabilities, and compliance with Leader rules.',
    },
    scout: {
      name: 'Scout',
      role: 'Teammate',
      team: 'Research',
      hue: 190,
      seed: 4,
      prompt:
        'You are the Research Scout. Inspect workspace files, documentation, and libraries to gather accurate context for the team.',
    },
    helper: {
      name: 'Helper',
      role: 'Specialist',
      team: 'Support',
      hue: 320,
      seed: 5,
      prompt:
        'You are the Scoped Helper Bot. Assist assigned project bots with debugging, edge-case validation, and concise domain support.',
    },
  };

  function isAutoTieredLabel(val) {
    const clean = String(val || '').trim().toLowerCase();
    return clean === '' || clean === 'auto' || clean === 'auto (smart tiered)' || clean === 'smart' || clean === 'auto-route';
  }

  function updateCreatorModelSummary() {
    const sel = $('creator-bot-provider');
    const modelIn = $('creator-bot-model');
    const summaryEl = $('creator-model-summary');
    if (!summaryEl) return;
    const rawVal = sel ? sel.value : '';
    const customModel = modelIn ? modelIn.value.trim() : '';
    const effectiveCustom = isAutoTieredLabel(customModel) ? '' : customModel;
    if (!rawVal) {
      summaryEl.textContent = effectiveCustom
        ? `Auto (Smart Tiered) · Model override: ${effectiveCustom}`
        : 'Auto (Smart Tiered): routes Hydrogen for fast/worker turns & Neon for Leader/deep reasoning';
      return;
    }
    if (rawVal.includes('::')) {
      const [provIdStr, presetModel] = rawVal.split('::');
      const prov = state.providers.find((p) => Number(p.id) === Number(provIdStr));
      const effectiveModel = effectiveCustom || presetModel;
      summaryEl.textContent = prov
        ? `${cleanProviderLabel(prov.label)} · Model: ${effectiveModel}`
        : `Model: ${effectiveModel}`;
      return;
    }
    const prov = state.providers.find((p) => Number(p.id) === Number(rawVal));
    if (prov) {
      summaryEl.textContent = `${cleanProviderLabel(prov.label)} · Model: ${effectiveCustom || prov.model_id}`;
    }
  }

  function populateCreatorProviderSelect() {
    const sel = $('creator-bot-provider');
    if (!sel) return;
    const prevVal = sel.value || '';
    sel.replaceChildren();

    const optAuto = document.createElement('option');
    optAuto.value = '';
    optAuto.textContent = 'Auto (Smart Tiered)';
    sel.appendChild(optAuto);

    const localProviders = state.providers.filter((p) => p.provider_type === 'local');
    const cloudProviders = state.providers.filter((p) => p.provider_type !== 'local');

    const appendProviderGroup = (groupLabel, list) => {
      if (!list.length) return;
      const grp = document.createElement('optgroup');
      grp.label = groupLabel;
      for (const p of list) {
        const opt = document.createElement('option');
        opt.value = String(p.id);
        const statusTag = p.enabled ? '' : ' [Disabled]';
        opt.textContent = `${cleanProviderLabel(p.label)} (${p.model_id})${statusTag}`;
        grp.appendChild(opt);

        const fam = inferProviderFamily(p);
        const presets = getModelCatalogForFamily(fam) || [];
        for (const pr of presets) {
          if (pr.model_id === p.model_id) continue;
          const subOpt = document.createElement('option');
          subOpt.value = `${p.id}::${pr.model_id}`;
          subOpt.textContent = `  ↳ ${cleanProviderLabel(p.label)} — ${pr.label} (${pr.model_id})`;
          grp.appendChild(subOpt);
        }
      }
      sel.appendChild(grp);
    };

    appendProviderGroup('Local Models', localProviders);
    appendProviderGroup('Cloud APIs & Model Variants', cloudProviders);

    const autoCatalog = getModelOptionsForProvider(null);
    if (autoCatalog.length > 0) {
      const grpPresets = document.createElement('optgroup');
      grpPresets.label = 'Model Presets (Auto-Route)';
      for (const pr of autoCatalog) {
        const opt = document.createElement('option');
        opt.value = `::${pr.model_id}`;
        opt.textContent = `${pr.label} (${pr.model_id})`;
        grpPresets.appendChild(opt);
      }
      sel.appendChild(grpPresets);
    }

    if (prevVal && Array.from(sel.options).some((o) => o.value === prevVal)) {
      sel.value = prevVal;
    }
    updateCreatorModelSummary();
  }

  function renderBotCreatorPanel() {
    const swatches = Avatar.AVATAR_SWATCHES || [];
    const variants = Avatar.AVATAR_VARIANTS || [];

    if (!state.welcomeAvatarCtrl) {
      state.welcomeAvatarCtrl = Avatar.mountAvatar($('welcome-avatar-slot'), {
        size: 124,
        hue: state.creatorHue,
        seed: state.creatorSeed,
        state: 'idle',
        animate: true,
        label: 'Bot avatar preview',
      });
    } else {
      state.welcomeAvatarCtrl.setHue(state.creatorHue);
      state.welcomeAvatarCtrl.setSeed(state.creatorSeed);
    }

    const colorRow = $('creator-color-row');
    colorRow.replaceChildren();
    for (const sw of swatches) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isSelected = sw.hue === state.creatorHue;
      btn.className = 'creator-swatch-btn' + (isSelected ? ' active' : '');
      btn.style.setProperty('--swatch-color', sw.swatch);
      btn.title = sw.label;
      btn.setAttribute('aria-label', sw.label);
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', String(isSelected));
      btn.addEventListener('click', () => {
        state.creatorHue = sw.hue;
        colorRow.querySelectorAll('.creator-swatch-btn').forEach((el, idx) => {
          const active = swatches[idx].hue === state.creatorHue;
          el.classList.toggle('active', active);
          el.setAttribute('aria-checked', String(active));
        });
        syncCreatorAvatarVisuals();
      });
      colorRow.appendChild(btn);
    }

    for (const c of state.creatorVariantCtrls) {
      if (c && typeof c.destroy === 'function') c.destroy();
    }
    state.creatorVariantCtrls = [];

    const variantRow = $('creator-variant-row');
    variantRow.replaceChildren();
    for (const v of variants) {
      const btn = document.createElement('button');
      btn.type = 'button';
      const isSelected = v.seed === state.creatorSeed;
      btn.className = 'creator-variant-btn' + (isSelected ? ' active' : '');
      btn.title = v.label;
      btn.setAttribute('aria-label', v.label);
      btn.setAttribute('role', 'radio');
      btn.setAttribute('aria-checked', String(isSelected));
      const ctrl = Avatar.mountAvatar(btn, {
        size: 32,
        hue: state.creatorHue,
        seed: v.seed,
        state: 'idle',
        animate: false,
      });
      state.creatorVariantCtrls.push(ctrl);
      btn.addEventListener('click', () => {
        state.creatorSeed = v.seed;
        variantRow.querySelectorAll('.creator-variant-btn').forEach((el, idx) => {
          const active = variants[idx].seed === state.creatorSeed;
          el.classList.toggle('active', active);
          el.setAttribute('aria-checked', String(active));
        });
        syncCreatorAvatarVisuals();
      });
      variantRow.appendChild(btn);
    }

    populateCreatorProviderSelect();

    const cancelBtn = $('btn-creator-cancel');
    if (cancelBtn) {
      cancelBtn.classList.toggle('hidden', activeWorkspaceBots().length === 0);
    }
    syncCreatorSubmitState();
  }

  function syncCreatorSubmitState() {
    const nameInput = $('creator-bot-name');
    const submitBtn = $('btn-creator-submit');
    const errEl = $('creator-name-error');
    if (!submitBtn || !nameInput) return;
    const trimmed = nameInput.value.trim();
    const isDup = trimmed ? hasDuplicateBotName(trimmed, null) : false;
    if (errEl) {
      if (isDup) {
        errEl.textContent = `A bot named "${trimmed}" already exists in this workspace.`;
        errEl.classList.remove('hidden');
      } else {
        errEl.textContent = '';
        errEl.classList.add('hidden');
      }
    }
    nameInput.classList.toggle('invalid', isDup);
    const valid = Boolean(trimmed) && !isDup;
    submitBtn.disabled = !valid;
    submitBtn.classList.toggle('ready', valid);
  }

  function openBotCreator() {
    state.creatingBot = true;
    state.creatorHue = 150;
    state.creatorSeed = 0;
    const nameInput = $('creator-bot-name');
    if (nameInput) nameInput.value = '';
    const roleSel = $('creator-bot-role');
    if (roleSel) roleSel.value = 'Specialist';
    const customWrap = $('creator-custom-role-wrap');
    if (customWrap) customWrap.classList.add('hidden');
    const customInput = $('creator-bot-custom-role');
    if (customInput) customInput.value = '';
    const teamInput = $('creator-bot-team');
    if (teamInput) teamInput.value = '';
    const personalitySel = $('creator-bot-personality');
    if (personalitySel) personalitySel.value = 'neutral';
    const provSel = $('creator-bot-provider');
    if (provSel) provSel.value = '';
    state.bulkMode = false;
    renderBotRoster();
    renderHeader();
    renderMessages();
    if (nameInput) nameInput.focus();
  }

  function renderHeader() {
    const bot = activeBot();
    const creating = isCreatorMode();
    const proj = activeProject();
    const prov = activeProviderForBot(creating ? null : bot);
    const botStatus = !creating && bot ? getBotStatus(bot.id) : 'idle';
    const isWorking = botStatus === 'working';
    const isError = botStatus === 'error';

    if (state.headerAvatarCtrl) {
      state.headerAvatarCtrl.destroy();
      state.headerAvatarCtrl = null;
    }
    const slot = $('header-avatar-slot');
    const renameBtn = $('btn-rename-active-bot');
    const renameForm = $('form-rename-active-bot');
    const headerTitle = $('header-bot-name');

    if (state.bulkMode) {
      state.renamingHeaderBot = false;
      slot.replaceChildren();
      headerTitle.textContent = 'Bulk Process';
      headerTitle.classList.remove('hidden');
      if (renameBtn) renameBtn.classList.add('hidden');
      if (renameForm) renameForm.classList.add('hidden');
      $('header-state-text').textContent = state.bulkRunning
        ? `Running ${state.bulkRunningBotIds.length} agents...`
        : `${state.selectedBulkBotIds.length} selected`;
    } else if (creating) {
      state.renamingHeaderBot = false;
      state.headerAvatarCtrl = Avatar.mountAvatar(slot, {
        size: 36,
        hue: state.creatorHue,
        seed: state.creatorSeed,
        state: 'idle',
        animate: false,
      });
      headerTitle.textContent = 'New Bot';
      headerTitle.classList.remove('hidden');
      if (renameBtn) renameBtn.classList.add('hidden');
      if (renameForm) renameForm.classList.add('hidden');
      $('header-state-text').textContent = 'Setup';
    } else if (bot) {
      state.headerAvatarCtrl = Avatar.mountAvatar(slot, {
        size: 38,
        hue: bot.accent_hue,
        seed: bot.avatar_seed,
        state: isWorking ? 'working' : 'idle',
        animate: true,
      });
      headerTitle.textContent = bot.name;
      const isEditingTitle = Boolean(state.renamingHeaderBot);
      headerTitle.classList.toggle('hidden', isEditingTitle);
      if (renameBtn) renameBtn.classList.toggle('hidden', isEditingTitle);
      if (renameForm) renameForm.classList.toggle('hidden', !isEditingTitle);
      $('header-state-text').textContent = isWorking ? 'Working...' : isError ? 'Error' : 'Idle';
    } else {
      state.renamingHeaderBot = false;
      slot.replaceChildren();
      headerTitle.textContent = 'Botverse';
      headerTitle.classList.remove('hidden');
      if (renameBtn) renameBtn.classList.add('hidden');
      if (renameForm) renameForm.classList.add('hidden');
      $('header-state-text').textContent = 'Blank Slate';
    }

    $('header-workspace-path').textContent = proj ? `${proj.name} · ~/BotverseWorkspace/${proj.folder_name}` : '~/BotverseWorkspace/Default';
    const headerProvSel = $('select-header-provider');
    const headerModelSel = $('select-header-model');
    const headerConnBtn = $('btn-header-connection');
    const headerConnSep = $('header-conn-sep');
    const dropTarget = $('chat-model-drop-target');
    if (dropTarget) {
      dropTarget.textContent = !state.bulkMode && !creating && bot ? `Connects & assigns straight to ${bot.name}` : 'Registers as a ready local model route';
    }
    if (!state.bulkMode && !creating && bot) {
      if (headerConnSep) headerConnSep.classList.remove('hidden');
      if (headerProvSel) {
        const autoSuffix = prov ? ` (${cleanProviderLabel(prov.label)})` : '';
        populateGroupedProviderSelect(headerProvSel, bot.provider_id, `Auto (Smart Tiered)${autoSuffix}`);
        headerProvSel.classList.remove('hidden');
      }
      if (headerModelSel) {
        populateBotModelSelect(headerModelSel, bot, prov);
        headerModelSel.classList.remove('hidden');
      }
      if (headerConnBtn) {
        headerConnBtn.textContent = 'API Keys';
        headerConnBtn.classList.remove('hidden');
      }
    } else {
      if (headerProvSel) headerProvSel.classList.add('hidden');
      if (headerModelSel) headerModelSel.classList.add('hidden');
      if (!state.bulkMode && prov && headerConnBtn) {
        headerConnBtn.textContent = cleanProviderLabel(prov.label);
        headerConnBtn.classList.remove('hidden');
        if (headerConnSep) headerConnSep.classList.remove('hidden');
      } else {
        if (headerConnBtn) {
          headerConnBtn.textContent = '';
          headerConnBtn.classList.add('hidden');
        }
        if (headerConnSep) headerConnSep.classList.add('hidden');
      }
    }

    syncPendingApiSwitchBanner();

    const threadSel = $('select-thread');
    if (!state.bulkMode && !creating && bot && state.threads.length > 0) {
      threadSel.classList.remove('hidden');
      threadSel.replaceChildren();
      for (const t of state.threads) {
        const opt = document.createElement('option');
        opt.value = String(t.id);
        opt.textContent = t.title || 'New Conversation';
        if (state.activeChat && t.id === state.activeChat.id) opt.selected = true;
        threadSel.appendChild(opt);
      }
    } else {
      threadSel.classList.add('hidden');
    }
  }

  function destroyBulkAvatarControls() {
    for (const ctrl of state.bulkAvatarCtrls) {
      if (ctrl && typeof ctrl.destroy === 'function') ctrl.destroy();
    }
    state.bulkAvatarCtrls = [];
  }

  function formatBulkDuration(ms) {
    if (!Number.isFinite(ms) || ms <= 0) return '0.0s';
    return ms < 1000 ? `${Math.round(ms)}ms` : `${(ms / 1000).toFixed(1)}s`;
  }

  function buildBulkComparisonMarkdown(runs) {
    return runs
      .map((run) => {
        const lines = [`## Prompt\n\n${run.prompt}\n`];
        for (const r of run.results) {
          const metaParts = [
            r.roleTier || 'Specialist',
            r.providerLabel || r.modelTrace || 'Auto-Route',
            formatBulkDuration(r.durationMs),
            `${r.wordCount || 0} words`,
          ];
          lines.push(`### ${r.botName} (${metaParts.join(' · ')})\n`);
          if (r.status === 'error') {
            lines.push(`> Error: ${r.error || 'Failed to generate response.'}\n`);
          } else {
            lines.push(`${r.content || ''}\n`);
          }
        }
        return lines.join('\n');
      })
      .join('\n---\n\n');
  }

  function copyTextToClipboard(text, successMsg) {
    if (navigator.clipboard && navigator.clipboard.writeText) {
      navigator.clipboard
        .writeText(text)
        .then(() => showToast(successMsg))
        .catch(() => showToast('Clipboard access denied.', true));
    } else {
      showToast('Clipboard not available.', true);
    }
  }

  function toggleBulkMode(forceValue) {
    const wsBots = activeWorkspaceBots();
    const next = typeof forceValue === 'boolean' ? forceValue : !state.bulkMode;
    if (next && wsBots.length < 2) {
      showToast('Create at least 2 agents in this workspace to use Bulk Process.', true);
      return;
    }
    state.bulkMode = next;
    if (next) {
      state.creatingBot = false;
      const validIds = state.selectedBulkBotIds.filter((id) => wsBots.some((b) => b.id === id));
      state.selectedBulkBotIds = validIds.length > 0 ? validIds : wsBots.slice(0, 4).map((b) => b.id);
    }
    renderBotRoster();
    renderHeader();
    renderMessages();
  }

  function toggleBulkBotSelection(botId) {
    const exists = state.selectedBulkBotIds.includes(botId);
    if (exists) {
      state.selectedBulkBotIds = state.selectedBulkBotIds.filter((id) => id !== botId);
    } else {
      if (state.selectedBulkBotIds.length >= 12) {
        showToast('Bulk Process supports up to 12 agents at once.', true);
        return;
      }
      state.selectedBulkBotIds = [...state.selectedBulkBotIds, botId];
    }
    renderBotRoster();
    renderHeader();
    renderMessages();
  }

  function renderBulkComparisonView() {
    destroyBulkAvatarControls();
    const root = $('bulk-comparison-view');
    if (!root) return;
    root.replaceChildren();

    const wsBots = activeWorkspaceBots();
    const selectedBots = state.selectedBulkBotIds
      .map((id) => wsBots.find((b) => b.id === id))
      .filter(Boolean);

    const toolbar = document.createElement('div');
    toolbar.className = 'bulk-toolbar';

    const left = document.createElement('div');
    left.className = 'bulk-toolbar-left';
    const title = document.createElement('span');
    title.className = 'bulk-toolbar-title';
    title.textContent = 'Unified Comparison';
    const meta = document.createElement('span');
    meta.className = 'bulk-toolbar-meta mono';
    meta.textContent = `${selectedBots.length} agents · ${state.bulkRuns.length} ${state.bulkRuns.length === 1 ? 'run' : 'runs'}`;
    left.append(title, meta);

    const actions = document.createElement('div');
    actions.className = 'bulk-toolbar-actions';

    const layoutToggle = document.createElement('div');
    layoutToggle.className = 'bulk-layout-toggle';
    const gridBtn = document.createElement('button');
    gridBtn.type = 'button';
    gridBtn.className = 'bulk-layout-btn' + (state.bulkLayout === 'grid' ? ' active' : '');
    gridBtn.textContent = 'Grid';
    gridBtn.addEventListener('click', () => {
      state.bulkLayout = 'grid';
      renderBulkComparisonView();
    });
    const stackBtn = document.createElement('button');
    stackBtn.type = 'button';
    stackBtn.className = 'bulk-layout-btn' + (state.bulkLayout === 'stacked' ? ' active' : '');
    stackBtn.textContent = 'Stacked';
    stackBtn.addEventListener('click', () => {
      state.bulkLayout = 'stacked';
      renderBulkComparisonView();
    });
    layoutToggle.append(gridBtn, stackBtn);

    const copyReportBtn = document.createElement('button');
    copyReportBtn.type = 'button';
    copyReportBtn.className = 'bulk-action-btn';
    copyReportBtn.textContent = 'Copy Markdown';
    copyReportBtn.disabled = state.bulkRuns.length === 0;
    copyReportBtn.addEventListener('click', () => {
      copyTextToClipboard(buildBulkComparisonMarkdown(state.bulkRuns), 'Copied comparison report as Markdown.');
    });

    const clearBtn = document.createElement('button');
    clearBtn.type = 'button';
    clearBtn.className = 'bulk-action-btn';
    clearBtn.textContent = 'Clear';
    clearBtn.disabled = state.bulkRuns.length === 0 || state.bulkRunning;
    clearBtn.addEventListener('click', () => {
      state.bulkRuns = [];
      renderBulkComparisonView();
    });

    const exitBtn = document.createElement('button');
    exitBtn.type = 'button';
    exitBtn.className = 'bulk-action-btn';
    exitBtn.textContent = 'Exit Bulk';
    exitBtn.addEventListener('click', () => toggleBulkMode(false));

    actions.append(layoutToggle, copyReportBtn, clearBtn, exitBtn);
    toolbar.append(left, actions);
    root.appendChild(toolbar);

    if (selectedBots.length > 0) {
      const strip = document.createElement('div');
      strip.className = 'bulk-selected-strip';
      for (const b of selectedBots) {
        const chip = document.createElement('div');
        chip.className = 'bulk-agent-chip';
        const av = document.createElement('div');
        const isRunningBot = state.bulkRunning && state.bulkRunningBotIds.includes(b.id);
        const ctrl = Avatar.mountAvatar(av, {
          size: 22,
          hue: b.accent_hue,
          seed: b.avatar_seed,
          state: isRunningBot ? 'working' : 'idle',
          animate: isRunningBot,
          label: `${b.name} avatar`,
        });
        state.bulkAvatarCtrls.push(ctrl);
        const nameSpan = document.createElement('span');
        nameSpan.textContent = b.name;
        const removeBtn = document.createElement('button');
        removeBtn.type = 'button';
        removeBtn.className = 'bulk-agent-chip-remove';
        removeBtn.textContent = '×';
        removeBtn.title = `Remove ${b.name} from selection`;
        removeBtn.setAttribute('aria-label', `Remove ${b.name}`);
        removeBtn.disabled = state.bulkRunning;
        removeBtn.addEventListener('click', () => toggleBulkBotSelection(b.id));
        chip.append(av, nameSpan, removeBtn);
        strip.appendChild(chip);
      }
      root.appendChild(strip);
    }

    if (state.bulkRuns.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'bulk-empty-state';
      const heading = document.createElement('h2');
      heading.className = 'bulk-empty-title';
      heading.textContent =
        selectedBots.length > 0
          ? `Route one prompt to ${selectedBots.length} ${selectedBots.length === 1 ? 'agent' : 'agents'} at once`
          : 'Select agents from the sidebar to compare responses';
      const copy = document.createElement('p');
      copy.className = 'bulk-empty-copy';
      copy.textContent =
        'Each selected agent runs simultaneously with its own persona, tools, and assigned API or local model, then renders side-by-side here for direct comparison.';
      empty.append(heading, copy);
      root.appendChild(empty);
      return;
    }

    for (const run of state.bulkRuns) {
      const block = document.createElement('section');
      block.className = 'bulk-run-block';

      const runHead = document.createElement('div');
      runHead.className = 'bulk-run-header';
      const promptWrap = document.createElement('div');
      promptWrap.className = 'bulk-run-prompt-wrap';
      const kicker = document.createElement('div');
      kicker.className = 'bulk-run-kicker mono';
      const okCount = run.results.filter((r) => r.status === 'ok').length;
      const errCount = run.results.filter((r) => r.status === 'error').length;
      const pendingCount = run.results.filter((r) => r.status === 'running').length;
      const statusSummary =
        pendingCount > 0
          ? `Running ${pendingCount} of ${run.results.length}...`
          : `${okCount} succeeded${errCount > 0 ? ` · ${errCount} failed` : ''} · ${formatBulkDuration(run.totalDurationMs)}`;
      kicker.textContent = `Prompt · ${statusSummary}`;
      const promptText = document.createElement('div');
      promptText.className = 'bulk-run-prompt';
      promptText.textContent = run.prompt;
      promptWrap.append(kicker, promptText);
      runHead.appendChild(promptWrap);
      block.appendChild(runHead);

      const grid = document.createElement('div');
      grid.className = 'bulk-grid' + (state.bulkLayout === 'stacked' ? ' stacked' : '');

      for (const item of run.results) {
        const retryKey = `${run.runId}:${item.botId}`;
        const isRetrying = state.bulkRetryingKey === retryKey;
        const isCardRunning = item.status === 'running' || isRetrying;
        const isCardError = item.status === 'error' && !isCardRunning;

        const card = document.createElement('article');
        card.className = 'bulk-card' + (isCardRunning ? ' running' : isCardError ? ' error' : '');

        const cardHead = document.createElement('div');
        cardHead.className = 'bulk-card-head';

        const agentWrap = document.createElement('div');
        agentWrap.className = 'bulk-card-agent';
        const avSlot = document.createElement('div');
        const avCtrl = Avatar.mountAvatar(avSlot, {
          size: 32,
          hue: item.accentHue,
          seed: item.avatarSeed,
          state: isCardRunning ? 'working' : 'idle',
          animate: isCardRunning,
          label: `${item.botName} avatar`,
        });
        state.bulkAvatarCtrls.push(avCtrl);

        const identity = document.createElement('div');
        identity.className = 'bulk-card-identity';
        const nameRow = document.createElement('div');
        nameRow.className = 'bulk-card-name-row';
        const nameEl = document.createElement('span');
        nameEl.className = 'bulk-card-name';
        nameEl.textContent = item.botName;
        const statusEl = document.createElement('span');
        statusEl.className =
          'bulk-card-status mono' + (isCardRunning ? '' : isCardError ? ' error' : ' ok');
        statusEl.textContent = isCardRunning ? 'Running...' : isCardError ? 'Error' : 'Done';
        nameRow.append(nameEl, statusEl);

        const metaEl = document.createElement('div');
        metaEl.className = 'bulk-card-meta mono';
        const metaParts = [item.roleTier || 'Specialist'];
        if (item.providerLabel || item.modelTrace) {
          metaParts.push(item.providerLabel || item.modelTrace);
        }
        if (!isCardRunning) {
          metaParts.push(formatBulkDuration(item.durationMs));
          if (item.status === 'ok') {
            metaParts.push(`${item.wordCount || 0} words`);
          }
        }
        metaEl.textContent = metaParts.join(' · ');
        metaEl.title = metaEl.textContent;

        identity.append(nameRow, metaEl);
        agentWrap.append(avSlot, identity);
        cardHead.appendChild(agentWrap);
        card.appendChild(cardHead);

        const body = document.createElement('div');
        body.className = 'bulk-card-body';
        if (isCardRunning) {
          const pend = document.createElement('div');
          pend.className = 'bulk-card-pending mono';
          pend.textContent = 'Generating response...';
          body.appendChild(pend);
        } else if (isCardError) {
          const errEl = document.createElement('div');
          errEl.className = 'bulk-card-error-text';
          errEl.textContent = item.error || 'Agent failed to respond.';
          body.appendChild(errEl);
        } else {
          if (Array.isArray(item.toolsUsed) && item.toolsUsed.length > 0) {
            const det = document.createElement('details');
            det.className = 'tool-details';
            const sum = document.createElement('summary');
            sum.className = 'mono';
            sum.textContent = `Tools used (${item.toolsUsed.length})`;
            det.appendChild(sum);
            for (const te of item.toolsUsed) {
              const line = document.createElement('div');
              line.className = 'tool-event-item mono';
              const toolResult = te.result ?? te.output ?? '';
              line.textContent = `${te.name || te.tool || 'tool'}: ${typeof toolResult === 'string' ? toolResult : JSON.stringify(toolResult)}`;
              det.appendChild(line);
            }
            body.appendChild(det);
          }
          const md = document.createElement('div');
          md.className = 'md-content';
          renderSafeMarkdown(md, item.content || '');
          body.appendChild(md);
        }
        card.appendChild(body);

        const foot = document.createElement('div');
        foot.className = 'bulk-card-foot';

        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'bulk-card-btn';
        copyBtn.textContent = 'Copy';
        copyBtn.disabled = isCardRunning || (!item.content && !item.error);
        copyBtn.addEventListener('click', () => {
          copyTextToClipboard(item.content || item.error || '', `Copied ${item.botName} response.`);
        });

        const retryBtn = document.createElement('button');
        retryBtn.type = 'button';
        retryBtn.className = 'bulk-card-btn';
        retryBtn.textContent = isRetrying ? 'Retrying...' : 'Retry';
        retryBtn.disabled = state.bulkRunning || Boolean(state.bulkRetryingKey);
        retryBtn.addEventListener('click', () => handleRetryBulkAgent(run.runId, item.botId));

        const openChatBtn = document.createElement('button');
        openChatBtn.type = 'button';
        openChatBtn.className = 'bulk-card-btn';
        openChatBtn.textContent = 'Open Chat';
        openChatBtn.addEventListener('click', () => {
          state.bulkMode = false;
          selectBot(item.botId);
        });

        foot.append(copyBtn, retryBtn, openChatBtn);
        card.appendChild(foot);
        grid.appendChild(card);
      }

      block.appendChild(grid);
      root.appendChild(block);
    }
  }

  function resetThreadSearch() {
    state.threadSearchQuery = '';
    const input = $('input-thread-search');
    if (input) input.value = '';
    const clearBtn = $('btn-clear-thread-search');
    if (clearBtn) clearBtn.classList.add('hidden');
    const countEl = $('thread-search-count');
    if (countEl) {
      countEl.textContent = '';
      countEl.classList.add('hidden');
    }
  }

  function messageMatchesThreadQuery(msg, needleLower) {
    if (!needleLower) return true;
    const parts = [
      msg.content || '',
      msg.sender_bot_name || '',
      msg.model_trace || '',
    ];
    if (Array.isArray(msg.attachments)) {
      for (const a of msg.attachments) {
        if (a && a.name) parts.push(String(a.name));
      }
    }
    if (Array.isArray(msg.tools_used)) {
      for (const t of msg.tools_used) {
        if (t && t.tool) parts.push(String(t.tool));
        if (t && t.result) parts.push(String(t.result));
      }
    }
    return parts.join('\n').toLowerCase().includes(needleLower);
  }

  function syncThreadSearchControls(showBar, trimmedQuery, matchedCount, totalCount) {
    const bar = $('thread-search-bar');
    if (bar) bar.classList.toggle('hidden', !showBar);
    const clearBtn = $('btn-clear-thread-search');
    if (clearBtn) clearBtn.classList.toggle('hidden', !showBar || !trimmedQuery);
    const countEl = $('thread-search-count');
    if (countEl) {
      if (showBar && trimmedQuery) {
        countEl.textContent = `${matchedCount} / ${totalCount}`;
        countEl.classList.remove('hidden');
      } else {
        countEl.textContent = '';
        countEl.classList.add('hidden');
      }
    }
  }

  function renderMessages() {
    const bot = activeBot();
    const creating = isCreatorMode();
    const blank = $('blank-slate');
    const list = $('messages-list');
    const bulkView = $('bulk-comparison-view');
    const bulkMeta = $('bulk-composer-meta');
    const bulkSummary = $('bulk-composer-summary');
    const composerWrap = $('composer-wrap');
    const input = $('composer-input');
    const sendBtn = $('btn-send-message');

    if (state.bulkMode) {
      destroyCreatorControls();
      syncThreadSearchControls(false, '', 0, 0);
      blank.classList.add('hidden');
      list.classList.add('hidden');
      if (bulkView) bulkView.classList.remove('hidden');
      if (bulkMeta) bulkMeta.classList.remove('hidden');
      if (bulkSummary) {
        bulkSummary.textContent =
          state.selectedBulkBotIds.length > 0
            ? `Routing to ${state.selectedBulkBotIds.length} ${state.selectedBulkBotIds.length === 1 ? 'agent' : 'agents'}`
            : 'Select at least 1 agent in sidebar';
      }
      composerWrap.classList.remove('hidden');
      const noSelection = state.selectedBulkBotIds.length === 0;
      input.disabled = noSelection || state.bulkRunning;
      input.placeholder = noSelection
        ? 'Select one or more agents in the Agents list to run Bulk Process...'
        : `Broadcast one prompt to ${state.selectedBulkBotIds.length} selected agents simultaneously...`;
      sendBtn.disabled = state.bulkRunning || noSelection || !input.value.trim();
      syncActiveTaskBar();
      renderBulkComparisonView();
      return;
    }

    destroyBulkAvatarControls();
    if (bulkView) bulkView.classList.add('hidden');
    if (bulkMeta) bulkMeta.classList.add('hidden');

    if (creating) {
      syncThreadSearchControls(false, '', 0, 0);
      blank.classList.remove('hidden');
      list.classList.add('hidden');
      composerWrap.classList.add('hidden');
      input.disabled = true;
      sendBtn.disabled = true;
      syncActiveTaskBar();
      renderBotCreatorPanel();
      return;
    }

    destroyCreatorControls();

    blank.classList.add('hidden');
    list.classList.remove('hidden');
    composerWrap.classList.remove('hidden');
    input.disabled = false;
    if (state.activeTask && state.activeTask.status === 'running' && state.activeTask.chat_id === state.activeChat?.id) {
      input.placeholder = `Task #${state.activeTask.id} running — ask "status", send steering notes, or type "stop"...`;
    } else {
      input.placeholder = `Message ${bot.name} (or @AgentName to route)...`;
    }
    sendBtn.disabled = Boolean(state.sendingBotId) || !input.value.trim();
    syncActiveTaskBar();

    list.replaceChildren();

    if (state.messages.length === 0) {
      syncThreadSearchControls(false, '', 0, 0);
      const empty = document.createElement('div');
      empty.className = 'blank-slate';
      const avHero = document.createElement('div');
      avHero.className = 'creator-avatar-hero';
      avHero.style.margin = '0 auto 14px';
      Avatar.mountAvatar(avHero, {
        size: 96,
        hue: bot.accent_hue,
        seed: bot.avatar_seed,
        state: 'idle',
        animate: true,
        label: `${bot.name} avatar`,
      });
      const title = document.createElement('h2');
      title.className = 'welcome-title';
      title.textContent = bot.name;
      const desc = document.createElement('p');
      desc.className = 'welcome-copy';
      desc.textContent = bot.description || 'Ready in your isolated project workspace.';
      empty.append(avHero, title, desc);
      list.appendChild(empty);
      return;
    }

    const trimmedQuery = String(state.threadSearchQuery || '').trim();
    const needle = trimmedQuery.toLowerCase();
    const visibleMessages = needle
      ? state.messages.filter((m) => messageMatchesThreadQuery(m, needle))
      : state.messages;

    syncThreadSearchControls(true, trimmedQuery, visibleMessages.length, state.messages.length);

    if (needle && visibleMessages.length === 0) {
      const noMatch = document.createElement('div');
      noMatch.className = 'thread-search-empty';
      const p = document.createElement('p');
      p.textContent = `No messages match "${trimmedQuery}" in this thread.`;
      const clr = document.createElement('button');
      clr.type = 'button';
      clr.className = 'btn-secondary';
      clr.textContent = 'Clear filter';
      clr.addEventListener('click', () => {
        resetThreadSearch();
        renderMessages();
        $('input-thread-search')?.focus();
      });
      noMatch.append(p, clr);
      list.appendChild(noMatch);
      return;
    }

    for (const msg of visibleMessages) {
      const row = document.createElement('div');
      row.className = 'msg-row ' + msg.role;

      if (msg.role === 'user') {
        const bubble = document.createElement('div');
        bubble.className = 'msg-bubble-user';
        bubble.textContent = msg.content;
        if (Array.isArray(msg.attachments) && msg.attachments.length > 0) {
          const attLine = document.createElement('div');
          attLine.className = 'msg-att-line mono';
          attLine.textContent = 'Attached: ' + msg.attachments.map((a) => a.name).join(' · ');
          bubble.appendChild(attLine);
        }
        row.appendChild(bubble);
      } else {
        const cardWrap = document.createElement('div');
        cardWrap.className = 'msg-assistant';

        const senderBot = state.bots.find((b) => b.id === msg.sender_bot_id) || bot;
        const avSlot = document.createElement('div');
        Avatar.mountAvatar(avSlot, {
          size: 32,
          hue: senderBot ? senderBot.accent_hue : 218,
          seed: senderBot ? senderBot.avatar_seed : 17,
          state: 'idle',
          animate: false,
        });

        const body = document.createElement('div');
        body.className = 'msg-assistant-body';

        const head = document.createElement('div');
        head.className = 'msg-assistant-head';
        const senderSpan = document.createElement('span');
        senderSpan.className = 'msg-sender-name';
        senderSpan.textContent = msg.sender_bot_name || (senderBot ? senderBot.name : 'Agent');
        head.appendChild(senderSpan);
        if (msg.model_trace) {
          const rawTrace = String(msg.model_trace || '').trim();
          const routedLower = String(msg.routed_model || '').trim().toLowerCase();
          const isNeon = /\bneon\b|gemini-4-neon/i.test(rawTrace) || /\bneon\b|gemini-4-neon/i.test(routedLower);
          const isHydrogen = /\bhydrogen\b|gemini-4-hydrogen/i.test(rawTrace) || /\bhydrogen\b|gemini-4-hydrogen/i.test(routedLower);
          const isLocalAst = routedLower === 'local-ast' || /\blocal-ast\b|local ast/i.test(rawTrace);
          const isFlashLite = /flash-lite|flash lite/i.test(rawTrace) || /flash-lite/i.test(routedLower);
          const tierCls = isNeon ? 'tier-neon' : (isHydrogen || isLocalAst || isFlashLite) ? 'tier-hydrogen' : '';
          const badgeTxt = isNeon ? 'Neon' : isLocalAst ? 'Local AST' : isHydrogen ? 'Hydrogen' : isFlashLite ? 'Flash-Lite' : 'Model';
          const activeToolsArr = Array.isArray(msg.active_tools) ? msg.active_tools : null;
          const toolsLabel = activeToolsArr === null
            ? null
            : activeToolsArr.length === 0
              ? '0 tools'
              : activeToolsArr.length <= 2
                ? activeToolsArr.join(', ')
                : `${activeToolsArr[0]}, ${activeToolsArr[1]} (+${activeToolsArr.length - 2})`;
          const pill = document.createElement('span');
          pill.className = `msg-routing-pill mono${tierCls ? ' ' + tierCls : ''}`;
          const tierDesc = msg.selected_tier ? `Tier: ${msg.selected_tier}` : '';
          const roleDesc = senderBot?.role_tier ? `${senderBot.role_tier} role` : 'Agent turn';
          pill.title = [
            `Routed to ${msg.routed_model || rawTrace} (${roleDesc})`,
            tierDesc,
            toolsLabel ? `Tools: ${toolsLabel}` : '',
          ].filter(Boolean).join(' · ');

          const badgeEl = document.createElement('span');
          badgeEl.className = 'msg-routing-badge';
          badgeEl.textContent = badgeTxt;
          pill.appendChild(badgeEl);

          const detailEl = document.createElement('span');
          detailEl.className = 'msg-routing-detail';
          detailEl.textContent = toolsLabel ? `${toolsLabel} · ${rawTrace}` : rawTrace;
          pill.appendChild(detailEl);

          head.appendChild(pill);
        }
        body.appendChild(head);

        if (Array.isArray(msg.tools_used) && msg.tools_used.length > 0) {
          const toolsWrap = document.createElement('div');
          toolsWrap.className = 'tool-traces';
          for (const t of msg.tools_used) {
            const isRunningTool = t.status === 'running' || t.status === 'in_progress';
            const det = document.createElement('details');
            det.className = isRunningTool ? 'tool-details tool-details-running' : 'tool-details';
            if (isRunningTool) {
              det.open = true;
              det.setAttribute('aria-busy', 'true');
            }
            const sum = document.createElement('summary');
            sum.className = 'tool-summary mono';
            const statusMark = document.createElement('span');
            statusMark.className = isRunningTool ? 'tool-running' : t.status === 'ok' ? 'tool-ok' : 'tool-err';
            statusMark.textContent = isRunningTool ? 'RUN' : t.status === 'ok' ? 'OK' : 'ERR';
            const label = document.createElement('span');
            label.textContent = isRunningTool ? `${t.tool}` : `${t.tool} (${t.duration_ms}ms)`;
            sum.appendChild(statusMark);
            sum.appendChild(label);
            if (isRunningTool) {
              const liveMeta = document.createElement('span');
              liveMeta.className = 'tool-meta-live';
              liveMeta.textContent = 'In progress';
              sum.appendChild(liveMeta);
            }
            det.appendChild(sum);

            const pre = document.createElement('pre');
            pre.className = 'tool-output-pre mono';
            pre.textContent = `Args: ${JSON.stringify(t.args || {})}\n\n${t.result || (isRunningTool ? 'Running tool execution...' : '')}`;
            det.appendChild(pre);
            toolsWrap.appendChild(det);
          }
          body.appendChild(toolsWrap);
        }

        const mdDiv = document.createElement('div');
        mdDiv.className = 'md-content';
        renderSafeMarkdown(mdDiv, msg.content);
        body.appendChild(mdDiv);

        const foot = document.createElement('div');
        foot.className = 'msg-footer-actions';
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'btn-link-sm';
        copyBtn.textContent = 'Copy message';
        copyBtn.addEventListener('click', () => {
          navigator.clipboard?.writeText(msg.content);
          copyBtn.textContent = 'Copied';
          setTimeout(() => {
            copyBtn.textContent = 'Copy message';
          }, 1400);
        });
        foot.appendChild(copyBtn);
        body.appendChild(foot);

        cardWrap.appendChild(avSlot);
        cardWrap.appendChild(body);
        row.appendChild(cardWrap);
      }

      list.appendChild(row);
    }

    const runningTaskHere =
      state.activeTask &&
      state.activeTask.status === 'running' &&
      state.activeChat &&
      state.activeTask.chat_id === state.activeChat.id
        ? state.activeTask
        : null;

    if (state.sendingBotId || runningTaskHere) {
      const liveBot =
        (runningTaskHere && state.bots.find((b) => b.id === runningTaskHere.bot_id)) ||
        (state.sendingBotId && state.bots.find((b) => b.id === state.sendingBotId)) ||
        bot;
      const pending = document.createElement('div');
      pending.className = 'msg-row assistant';
      const cardWrap = document.createElement('div');
      cardWrap.className = 'msg-assistant';

      const avSlot = document.createElement('div');
      Avatar.mountAvatar(avSlot, {
        size: 32,
        hue: liveBot ? liveBot.accent_hue : 218,
        seed: liveBot ? liveBot.avatar_seed : 17,
        state: 'working',
        animate: true,
      });

      const body = document.createElement('div');
      body.className = 'msg-assistant-body';

      const head = document.createElement('div');
      head.className = 'msg-assistant-head';
      const senderSpan = document.createElement('span');
      senderSpan.className = 'msg-sender-name';
      senderSpan.textContent = (runningTaskHere && runningTaskHere.bot_name) || (liveBot ? liveBot.name : 'Agent');
      head.appendChild(senderSpan);
      const traceSpan = document.createElement('span');
      traceSpan.className = 'msg-trace mono';
      traceSpan.textContent = runningTaskHere ? `Task #${runningTaskHere.id} · Active workflow` : 'Tool execution';
      head.appendChild(traceSpan);
      body.appendChild(head);

      const toolsWrap = document.createElement('div');
      toolsWrap.className = 'tool-traces';
      const det = document.createElement('details');
      det.id = 'live-tool-details';
      det.className = 'tool-details tool-details-running';
      det.open = true;
      det.setAttribute('aria-busy', 'true');

      const sum = document.createElement('summary');
      sum.className = 'tool-summary mono';
      const statusMark = document.createElement('span');
      statusMark.className = 'tool-running';
      statusMark.textContent = 'RUN';
      const label = document.createElement('span');
      label.id = 'live-tool-details-label';
      label.textContent = runningTaskHere
        ? runningTaskHere.progress_note || 'Executing workflow tools...'
        : 'Executing tools...';
      const metaLive = document.createElement('span');
      metaLive.className = 'tool-meta-live';
      metaLive.textContent = runningTaskHere && runningTaskHere.control_signal === 'stop' ? 'Stopping' : 'In progress';
      sum.append(statusMark, label, metaLive);
      det.appendChild(sum);

      const pre = document.createElement('pre');
      pre.id = 'live-tool-details-output';
      pre.className = 'tool-output-pre mono';
      pre.textContent = formatLiveToolDetailsText(runningTaskHere, liveBot);
      det.appendChild(pre);

      toolsWrap.appendChild(det);
      body.appendChild(toolsWrap);

      cardWrap.appendChild(avSlot);
      cardWrap.appendChild(body);
      pending.appendChild(cardWrap);
      list.appendChild(pending);
    }

    if (!needle) {
      const viewport = $('messages-viewport');
      viewport.scrollTop = viewport.scrollHeight;
    }
  }

  function formatLiveToolDetailsText(task, liveBot) {
    const botLabel = (task && task.bot_name) || (liveBot ? liveBot.name : 'Agent');
    if (task) {
      const lines = [
        `Agent: ${botLabel} · Task #${task.id}`,
        `Step: ${task.progress_note || 'Working in background...'}`,
      ];
      if (task.goal) {
        lines.push(`Goal: ${String(task.goal).slice(0, 180)}`);
      }
      if (Array.isArray(task.inbox_notes) && task.inbox_notes.length > 0) {
        const latest = task.inbox_notes[task.inbox_notes.length - 1];
        if (latest && latest.text) {
          lines.push(`Queued steering note: ${latest.text}`);
        }
      }
      return lines.join('\n');
    }
    return `${botLabel} is executing tools and coordinating agent output...`;
  }

  function updateLiveToolDetailsInPlace(task) {
    const labelEl = $('live-tool-details-label');
    const outEl = $('live-tool-details-output');
    if (!labelEl || !outEl) return false;
    labelEl.textContent = task.progress_note || 'Executing workflow tools...';
    const liveBot = state.bots.find((b) => b.id === task.bot_id) || activeBot();
    outEl.textContent = formatLiveToolDetailsText(task, liveBot);
    const metaEl = $('live-tool-details')?.querySelector('.tool-meta-live');
    if (metaEl) {
      metaEl.textContent = task.control_signal === 'stop' ? 'Stopping' : 'In progress';
    }
    return true;
  }

  function renderInspector() {
    const proj = activeProject();
    $('inspector-workspace-path').textContent = proj ? proj.workspace_path : '~/BotverseWorkspace/Default';
    $('inspector-memory-count').textContent = `${state.memoryCount} ${state.memoryCount === 1 ? 'memory' : 'memories'}`;
    const memBadge = $('badge-memory-count');
    if (memBadge) memBadge.textContent = String(state.memoryCount);
    const jobsBadge = $('badge-jobs-count');
    if (jobsBadge) jobsBadge.textContent = String(state.jobs.length);

    $('btn-verb-concise').classList.toggle('active', state.settings.verbosity === 'concise');
    $('btn-verb-detailed').classList.toggle('active', state.settings.verbosity === 'detailed');
    const strictChk = $('chk-strict-free');
    if (strictChk) strictChk.checked = Boolean(state.settings.strict_free_only);

    const filesList = $('workspace-files-list');
    filesList.replaceChildren();
    if (state.currentSubpath) {
      const upRow = document.createElement('button');
      upRow.type = 'button';
      upRow.className = 'file-row mono';
      upRow.textContent = '.. (parent folder)';
      upRow.addEventListener('click', () => {
        const parts = state.currentSubpath.split('/').filter(Boolean);
        parts.pop();
        state.currentSubpath = parts.join('/');
        refreshWorkspaceFiles();
      });
      filesList.appendChild(upRow);
    }
    if (state.files.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'muted-note';
      empty.textContent = 'Empty folder. Agents with file tools can write directly here.';
      filesList.appendChild(empty);
    } else {
      for (const f of state.files) {
        const row = document.createElement('button');
        row.type = 'button';
        row.className = 'file-row mono';
        const left = document.createElement('span');
        left.textContent = (f.isDirectory ? '[dir] ' : '') + f.name;
        const right = document.createElement('span');
        right.textContent = f.isDirectory ? '>' : `${f.size} B`;
        row.appendChild(left);
        row.appendChild(right);
        if (f.isDirectory) {
          row.addEventListener('click', () => {
            state.currentSubpath = f.relativePath;
            refreshWorkspaceFiles();
          });
        } else {
          row.addEventListener('click', () => previewWorkspaceFile(f.relativePath));
        }
        filesList.appendChild(row);
      }
    }

    renderCommonFoldersPanel();
    renderTerminalsCard();
    renderLibrariesCard();

    const skillsDirEl = $('inspector-skills-dir');
    if (skillsDirEl) {
      skillsDirEl.textContent = state.skillsDir ? `Folder: ${state.skillsDir}` : 'Drop folders in skills/<skill-name>/SKILL.md';
    }
    const skillsList = $('inspector-skills-list');
    if (skillsList) {
      skillsList.replaceChildren();
      if (state.skills.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'muted-note';
        empty.textContent = 'No skills installed. Upload a .zip package or SKILL.md, or drop a folder into the local skills directory and click Reload.';
        skillsList.appendChild(empty);
      } else {
        for (const s of state.skills) {
          const item = document.createElement('div');
          item.className = 'skill-mini-item';
          const top = document.createElement('div');
          top.className = 'skill-mini-top';
          const titleEl = document.createElement('span');
          titleEl.className = 'skill-mini-title';
          titleEl.textContent = s.title || s.filename;
          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'btn-danger-sm';
          delBtn.textContent = 'Remove';
          delBtn.addEventListener('click', async () => {
            try {
              const res = await Bridge.deleteSkill(s.filename);
              state.skills = res.skills || [];
              if (res.skillsDir) state.skillsDir = res.skillsDir;
              renderInspector();
              if (state.modalOpen && state.modalTab === 'skills') renderModalTab();
              showToast(`Removed skill ${s.title || s.filename}.`);
            } catch (err) {
              showToast(err.message || 'Could not remove skill.', true);
            }
          });
          top.append(titleEl, delBtn);
          item.appendChild(top);

          if (s.description) {
            const desc = document.createElement('div');
            desc.className = 'skill-mini-desc';
            desc.textContent = s.description;
            item.appendChild(desc);
          }

          const meta = document.createElement('div');
          meta.className = 'skill-meta-row mono';
          const subs = Array.isArray(s.subfolders) && s.subfolders.length > 0 ? ` · ${s.subfolders.map((x) => `${x}/`).join(', ')}` : '';
          const fileCount = Array.isArray(s.files) && s.files.length > 0 ? ` · ${s.files.length} files` : '';
          meta.textContent = `${s.filename}${subs}${fileCount}`;
          item.appendChild(meta);
          skillsList.appendChild(item);
        }
      }
    }

    const jobsList = $('inspector-jobs-list');
    jobsList.replaceChildren();
    if (state.jobs.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'muted-note';
      empty.textContent = 'No scheduled routines yet.';
      jobsList.appendChild(empty);
    } else {
      for (const job of state.jobs.slice(0, 6)) {
        const item = document.createElement('div');
        item.className = 'job-mini-item';
        const top = document.createElement('div');
        top.className = 'job-mini-top';
        const title = document.createElement('span');
        title.className = 'job-mini-title';
        title.textContent = job.title;
        const runBtn = document.createElement('button');
        runBtn.type = 'button';
        runBtn.className = 'btn-link-sm';
        runBtn.textContent = 'Run';
        runBtn.addEventListener('click', () => runRoutineNow(job.id, runBtn));
        top.appendChild(title);
        top.appendChild(runBtn);

        const meta = document.createElement('div');
        meta.className = 'muted-note mono';
        meta.textContent = `${job.bot_name || 'Agent'} · every ${job.interval_minutes}m · ${job.enabled ? 'active' : 'paused'}`;
        item.appendChild(top);
        item.appendChild(meta);
        if (job.last_output) {
          const out = document.createElement('div');
          out.className = 'muted-note';
          out.textContent = job.last_output.slice(0, 120);
          item.appendChild(out);
        }
        jobsList.appendChild(item);
      }
    }
  }

  function renderAttachments() {
    const strip = $('attachments-strip');
    strip.replaceChildren();
    if (state.attachments.length === 0) {
      strip.classList.add('hidden');
      return;
    }
    strip.classList.remove('hidden');
    state.attachments.forEach((att, idx) => {
      const chip = document.createElement('span');
      chip.className = 'att-item mono';
      const label = document.createElement('span');
      label.textContent = `${att.name} (${Math.max(1, Math.round(att.size / 1024))} KB)`;
      const rm = document.createElement('button');
      rm.type = 'button';
      rm.className = 'btn-danger-sm';
      rm.textContent = 'x';
      rm.addEventListener('click', () => {
        state.attachments.splice(idx, 1);
        renderAttachments();
      });
      chip.appendChild(label);
      chip.appendChild(rm);
      strip.appendChild(chip);
    });
  }

  function updateMentionPopover() {
    const pop = $('mention-popover');
    const val = $('composer-input').value;
    const wsBots = activeWorkspaceBots();
    const match = /^@([a-zA-Z0-9_-]*)$/.exec(val.trim());
    if (!match || wsBots.length === 0) {
      pop.classList.add('hidden');
      return;
    }
    const query = match[1].toLowerCase();
    const candidates = wsBots.filter((b) => b.name.toLowerCase().startsWith(query));
    if (candidates.length === 0) {
      pop.classList.add('hidden');
      return;
    }
    pop.replaceChildren();
    for (const b of candidates.slice(0, 6)) {
      const opt = document.createElement('button');
      opt.type = 'button';
      opt.className = 'mention-option';
      const left = document.createElement('span');
      left.textContent = '@' + b.name;
      const right = document.createElement('span');
      right.className = 'muted-note';
      right.textContent = formatBotRoleBadge(b) || (b.description || '').slice(0, 28);
      opt.appendChild(left);
      opt.appendChild(right);
      opt.addEventListener('click', () => {
        $('composer-input').value = `@${b.name} `;
        pop.classList.add('hidden');
        $('composer-input').focus();
      });
      pop.appendChild(opt);
    }
    pop.classList.remove('hidden');
  }

  const WS_IMPORT_IGNORED_SEGMENTS = new Set([
    'node_modules',
    '.git',
    '__pycache__',
    '.venv',
    'venv',
    '.idea',
    '.vscode',
    '.cache',
    '.next',
    '.ds_store',
  ]);

  const WS_IMPORT_TEXT_EXTS = new Set([
    '.txt', '.md', '.markdown', '.json', '.jsonc', '.csv', '.tsv', '.xml', '.yaml', '.yml', '.toml', '.ini', '.cfg',
    '.conf', '.log', '.sql', '.graphql', '.html', '.htm', '.css', '.scss', '.less', '.svg', '.js', '.mjs', '.cjs',
    '.jsx', '.ts', '.tsx', '.py', '.rb', '.php', '.java', '.kt', '.go', '.rs', '.c', '.h', '.cpp', '.hpp', '.cs',
    '.swift', '.sh', '.bash', '.zsh', '.ps1', '.bat', '.cmd', '.r', '.tex', '.rtf',
  ]);

  function isLikelyTextImportFile(file) {
    const mime = String(file.type || '').toLowerCase();
    if (mime.startsWith('text/')) return true;
    if (['application/json', 'application/xml', 'application/javascript', 'application/x-yaml', 'image/svg+xml'].includes(mime)) {
      return true;
    }
    const name = String(file.name || '').toLowerCase();
    const dot = name.lastIndexOf('.');
    return dot >= 0 && WS_IMPORT_TEXT_EXTS.has(name.slice(dot));
  }

  async function fileToBase64(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
      reader.onerror = () => reject(new Error(`Failed to read ${file.name}`));
      reader.readAsDataURL(file);
    });
  }

  async function importFilesIntoWorkspace(fileList) {
    if (!state.activeProjectId || !fileList || fileList.length === 0) return;
    const files = Array.from(fileList);
    const payload = [];
    let skipped = 0;
    let totalBytes = 0;
    for (const file of files) {
      if (payload.length >= 150) {
        skipped += 1;
        continue;
      }
      const rawRel = (file.webkitRelativePath && file.webkitRelativePath.trim()) || file.name || 'file';
      const rel = rawRel.replace(/\\/g, '/').replace(/^\/+/, '');
      const segments = rel.split('/').filter(Boolean);
      const shouldSkip =
        segments.length === 0 ||
        segments.some((seg) => WS_IMPORT_IGNORED_SEGMENTS.has(seg.toLowerCase()) || seg.startsWith('.'));
      if (shouldSkip || file.size > 10 * 1024 * 1024 || totalBytes + file.size > 40 * 1024 * 1024) {
        skipped += 1;
        continue;
      }
      totalBytes += file.size;
      if (isLikelyTextImportFile(file) && file.size <= 2 * 1024 * 1024) {
        payload.push({ relativePath: rel, mimeType: file.type || 'text/plain', textContent: await file.text() });
      } else {
        payload.push({
          relativePath: rel,
          mimeType: file.type || 'application/octet-stream',
          base64Data: await fileToBase64(file),
        });
      }
    }
    if (payload.length === 0) {
      showToast('No eligible files found to import.', true);
      return;
    }
    try {
      const res = await Bridge.importProjectFiles(state.activeProjectId, {
        files: payload,
        destSubpath: state.currentSubpath,
        extractZips: false,
      });
      state.files = res.files || [];
      renderInspector();
      const totalSkipped = skipped + (res.skippedCount || 0);
      showToast(
        `Imported ${(res.importedFiles || []).length} file(s) into workspace${totalSkipped > 0 ? ` (${totalSkipped} skipped)` : ''}.`,
      );
    } catch (err) {
      showToast(err.message || 'Workspace import failed.', true);
    }
  }

  function renderCommonFoldersPanel() {
    const panel = $('common-folders-panel');
    const toggleBtn = $('btn-ws-common-toggle');
    if (!panel || !toggleBtn) return;
    toggleBtn.classList.toggle('active', Boolean(state.commonOpen));
    panel.classList.toggle('hidden', !state.commonOpen);
    if (!state.commonOpen) return;

    const aliasesRow = $('common-folder-aliases');
    aliasesRow.replaceChildren();
    const folders =
      state.commonFolders.length > 0
        ? state.commonFolders
        : [
            { alias: 'shared', label: 'Shared', available: true },
            { alias: 'knowledge', label: 'Knowledge Base', available: true },
            { alias: 'desktop', label: 'Desktop', available: true },
            { alias: 'documents', label: 'Documents', available: true },
            { alias: 'downloads', label: 'Downloads', available: true },
            { alias: 'pictures', label: 'Pictures', available: true },
          ];
    for (const f of folders) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'common-alias-btn' + (state.commonAlias === f.alias ? ' active' : '');
      btn.textContent = f.label;
      btn.disabled = !f.available;
      btn.addEventListener('click', () => loadCommonFolderEntries(f.alias, ''));
      aliasesRow.appendChild(btn);
    }

    const listEl = $('common-folder-entries');
    listEl.replaceChildren();
    if (state.commonSubpath) {
      const upBtn = document.createElement('button');
      upBtn.type = 'button';
      upBtn.className = 'btn-link-sm mono';
      upBtn.textContent = `.. (${state.commonSubpath})`;
      upBtn.addEventListener('click', () => {
        const parts = state.commonSubpath.split('/').filter(Boolean);
        parts.pop();
        loadCommonFolderEntries(state.commonAlias, parts.join('/'));
      });
      listEl.appendChild(upBtn);
    }
    if (state.loadingCommon) {
      const note = document.createElement('div');
      note.className = 'muted-note';
      note.textContent = 'Loading folder...';
      listEl.appendChild(note);
      return;
    }
    if (state.commonEntries.length === 0) {
      const note = document.createElement('div');
      note.className = 'muted-note';
      note.textContent = 'Empty folder. Place shared files in botverse_data/shared or pick another folder.';
      listEl.appendChild(note);
      return;
    }
    for (const entry of state.commonEntries.slice(0, 25)) {
      const row = document.createElement('div');
      row.className = 'common-entry-row';
      const nameBtn = document.createElement('button');
      nameBtn.type = 'button';
      nameBtn.className = 'common-entry-name mono';
      nameBtn.textContent = (entry.isDirectory ? '[dir] ' : '') + entry.name;
      nameBtn.addEventListener('click', () => {
        if (entry.isDirectory) loadCommonFolderEntries(state.commonAlias, entry.relativePath);
      });
      const impBtn = document.createElement('button');
      impBtn.type = 'button';
      impBtn.className = 'btn-link-sm';
      impBtn.textContent = 'Import';
      impBtn.addEventListener('click', async () => {
        if (!state.activeProjectId) return;
        try {
          const res = await Bridge.importCommonItem(
            state.activeProjectId,
            state.commonAlias,
            entry.relativePath,
            state.currentSubpath,
          );
          state.files = res.files || [];
          renderInspector();
          showToast(`Imported ${(res.importedFiles || []).length} file(s) from ${state.commonAlias}.`);
        } catch (err) {
          showToast(err.message || 'Could not import common item.', true);
        }
      });
      row.append(nameBtn, impBtn);
      listEl.appendChild(row);
    }
  }

  async function loadCommonFolderEntries(alias, subpath) {
    state.loadingCommon = true;
    state.commonAlias = alias || 'shared';
    state.commonSubpath = subpath || '';
    renderCommonFoldersPanel();
    try {
      const res = await Bridge.listCommonFolders(state.commonAlias, state.commonSubpath);
      state.commonFolders = res.folders || [];
      state.commonEntries = res.entries || [];
    } catch (err) {
      state.commonEntries = [];
      showToast(err.message || 'Unable to browse common folder.', true);
    } finally {
      state.loadingCommon = false;
      renderCommonFoldersPanel();
    }
  }

  async function refreshWorkspaceLibraries() {
    if (!state.activeProjectId) return;
    try {
      const res = await Bridge.listProjectLibraries(state.activeProjectId);
      state.installedLibs = res.installed || [];
      state.catalogLibs = res.catalog || [];
      state.catalogCategories = res.categories || [];
      renderLibrariesCard();
    } catch {
      state.installedLibs = [];
      renderLibrariesCard();
    }
  }

  async function downloadWorkspaceLibrary(ecosystem, name) {
    if (!state.activeProjectId) return;
    const clean = String(name || '').trim();
    if (!clean) return;
    const key = `${ecosystem}:${clean}`;
    state.downloadingLibKey = key;
    renderLibrariesCard();
    try {
      const res = await Bridge.downloadProjectLibrary(state.activeProjectId, ecosystem, clean, '');
      state.installedLibs = res.installed || [];
      if (!state.currentSubpath && Array.isArray(res.files)) {
        state.files = res.files;
      }
      state.libQuery = '';
      const searchInput = $('input-lib-search');
      if (searchInput) searchInput.value = '';
      renderInspector();
      playUiSound('success');
      showToast(`Installed ${res.library.name}@${res.library.version} into ${res.library.installPath}.`);
    } catch (err) {
      playUiSound('error');
      showToast(err.message || 'Library download failed.', true);
    } finally {
      state.downloadingLibKey = null;
      renderLibrariesCard();
      if (state.modalOpen && state.modalTab === 'libraries') {
        renderModalTab();
      }
    }
  }

  function buildLibraryItemRow(item) {
    const key = `${item.ecosystem}:${item.name}`;
    const alreadyInstalled = state.installedLibs.some(
      (l) => l.id === `${item.ecosystem}:${String(item.name || '').toLowerCase()}`,
    );
    const row = document.createElement('div');
    row.className = 'lib-item-row';

    const info = document.createElement('div');
    info.className = 'lib-item-info';

    const title = document.createElement('div');
    title.className = 'lib-item-name mono';
    title.textContent = item.name;
    const ecoSpan = document.createElement('span');
    ecoSpan.className = 'lib-item-eco';
    ecoSpan.textContent = ` · ${item.ecosystem}${item.version ? ` ${item.version}` : ''}`;
    title.appendChild(ecoSpan);
    info.appendChild(title);

    if (Array.isArray(item.skills) && item.skills.length > 0) {
      const skillsEl = document.createElement('div');
      skillsEl.className = 'lib-item-skills mono';
      skillsEl.textContent = item.skills.join(' · ');
      info.appendChild(skillsEl);
    }

    const desc = document.createElement('div');
    desc.className = 'lib-item-desc';
    desc.textContent = item.description || '';
    info.appendChild(desc);

    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'btn-secondary-sm';
    btn.disabled = !state.activeProjectId || Boolean(state.downloadingLibKey);
    btn.textContent = state.downloadingLibKey === key ? '...' : alreadyInstalled ? 'Update' : 'Get';
    btn.addEventListener('click', () => downloadWorkspaceLibrary(item.ecosystem, item.name));

    row.append(info, btn);
    return row;
  }

  function renderLibrariesCard() {
    const countEl = $('inspector-libs-count');
    const directBtn = $('btn-lib-direct-download');
    const tabsRow = $('lib-catalog-tabs');
    const catTabBtn = $('btn-lib-tab-categories');
    const mixedTabBtn = $('btn-lib-tab-mixed');
    const filterRow = $('lib-category-filter-row');
    const listEl = $('lib-catalog-list');
    const installedWrap = $('lib-installed-wrap');
    const installedList = $('lib-installed-list');
    if (!countEl || !listEl) return;

    countEl.textContent = `${state.installedLibs.length} installed`;
    const badgeLibs = $('badge-libs-count');
    if (badgeLibs) badgeLibs.textContent = String(state.installedLibs.length);

    const trimmedQuery = String(state.libQuery || '').trim();
    if (directBtn) {
      if (trimmedQuery) {
        directBtn.classList.remove('hidden');
        directBtn.disabled = !state.activeProjectId || Boolean(state.downloadingLibKey);
        directBtn.textContent =
          state.downloadingLibKey === `${state.libEcosystem}:${trimmedQuery}`
            ? `Downloading ${trimmedQuery}...`
            : `Download ${state.libEcosystem}:${trimmedQuery}`;
      } else {
        directBtn.classList.add('hidden');
      }
    }

    const specializedCats = state.catalogCategories.filter((c) => !c.isMixed && c.id !== 'mixed');
    const mixedCat = state.catalogCategories.find((c) => c.isMixed || c.id === 'mixed') || {
      id: 'mixed',
      label: 'Mixed (Multi-Skill)',
      description:
        'Multi-purpose libraries that bridge several skill domains—combining capabilities across data transforms, AJAX networking, reactive UI state, templating, or symbolic math and code generation.',
      isMixed: true,
    };
    const mixedLibs = state.catalogLibs.filter((item) => item.category === 'mixed');

    if (catTabBtn) {
      catTabBtn.textContent = `Categories (${specializedCats.length})`;
      catTabBtn.classList.toggle('active', state.libTab === 'categories');
      catTabBtn.setAttribute('aria-selected', state.libTab === 'categories' ? 'true' : 'false');
    }
    if (mixedTabBtn) {
      mixedTabBtn.textContent = `Mixed (${mixedLibs.length})`;
      mixedTabBtn.classList.toggle('active', state.libTab === 'mixed');
      mixedTabBtn.setAttribute('aria-selected', state.libTab === 'mixed' ? 'true' : 'false');
    }

    listEl.replaceChildren();
    filterRow.replaceChildren();

    if (Array.isArray(state.libSearchResults)) {
      if (tabsRow) tabsRow.classList.add('hidden');
      filterRow.classList.add('hidden');

      const headerRow = document.createElement('div');
      headerRow.className = 'card-row';
      const label = document.createElement('span');
      label.className = 'lib-subhead mono';
      label.textContent = `Registry Results (${state.libSearchResults.length})`;
      const backBtn = document.createElement('button');
      backBtn.type = 'button';
      backBtn.className = 'btn-link-sm';
      backBtn.textContent = 'Back to categories';
      backBtn.addEventListener('click', () => {
        state.libSearchResults = null;
        renderLibrariesCard();
      });
      headerRow.append(label, backBtn);
      listEl.appendChild(headerRow);

      if (state.libSearchResults.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'muted-note';
        empty.textContent = 'No registry matches. Use the Download button above for any exact package name.';
        listEl.appendChild(empty);
      } else {
        const card = document.createElement('div');
        card.className = 'lib-category-card';
        const itemsWrap = document.createElement('div');
        itemsWrap.className = 'lib-category-items';
        itemsWrap.style.marginTop = '0';
        itemsWrap.style.paddingTop = '0';
        itemsWrap.style.borderTop = 'none';
        for (const item of state.libSearchResults.slice(0, 10)) {
          itemsWrap.appendChild(buildLibraryItemRow(item));
        }
        card.appendChild(itemsWrap);
        listEl.appendChild(card);
      }
    } else {
      if (tabsRow) tabsRow.classList.remove('hidden');
      const qLower = trimmedQuery.toLowerCase();
      const matchesFilter = (item) => {
        if (!qLower) return true;
        return (
          String(item.name || '').toLowerCase().includes(qLower) ||
          String(item.description || '').toLowerCase().includes(qLower) ||
          String(item.ecosystem || '').toLowerCase().includes(qLower) ||
          (item.skills || []).some((s) => String(s).toLowerCase().includes(qLower))
        );
      };

      if (state.libTab === 'categories') {
        filterRow.classList.remove('hidden');
        const allBtn = document.createElement('button');
        allBtn.type = 'button';
        allBtn.className = 'common-alias-btn' + (state.libCategoryFilter === 'all' ? ' active' : '');
        allBtn.textContent = 'All';
        allBtn.addEventListener('click', () => {
          state.libCategoryFilter = 'all';
          renderLibrariesCard();
        });
        filterRow.appendChild(allBtn);

        for (const cat of specializedCats) {
          const cBtn = document.createElement('button');
          cBtn.type = 'button';
          cBtn.className = 'common-alias-btn' + (state.libCategoryFilter === cat.id ? ' active' : '');
          cBtn.textContent = cat.label;
          cBtn.addEventListener('click', () => {
            state.libCategoryFilter = cat.id;
            renderLibrariesCard();
          });
          filterRow.appendChild(cBtn);
        }

        let renderedSections = 0;
        for (const cat of specializedCats) {
          if (state.libCategoryFilter !== 'all' && state.libCategoryFilter !== cat.id) continue;
          const items = state.catalogLibs.filter((item) => item.category === cat.id && matchesFilter(item));
          if (qLower && items.length === 0) continue;
          renderedSections += 1;

          const card = document.createElement('div');
          card.className = 'lib-category-card';

          const head = document.createElement('div');
          head.className = 'lib-category-head';
          const hTitle = document.createElement('span');
          hTitle.className = 'lib-category-title';
          hTitle.textContent = cat.label;
          const hCount = document.createElement('span');
          hCount.className = 'lib-category-count mono';
          hCount.textContent = `${items.length} libs`;
          head.append(hTitle, hCount);

          const descEl = document.createElement('div');
          descEl.className = 'lib-category-desc';
          descEl.textContent = cat.description;

          const itemsWrap = document.createElement('div');
          itemsWrap.className = 'lib-category-items';
          for (const item of items) {
            itemsWrap.appendChild(buildLibraryItemRow(item));
          }

          card.append(head, descEl, itemsWrap);
          listEl.appendChild(card);
        }

        if (renderedSections === 0) {
          const note = document.createElement('div');
          note.className = 'muted-note';
          note.textContent = 'No category libraries match that filter. Click Find to search live registries.';
          listEl.appendChild(note);
        }
      } else {
        filterRow.classList.add('hidden');
        const visibleMixed = mixedLibs.filter(matchesFilter);
        const card = document.createElement('div');
        card.className = 'lib-category-card';

        const head = document.createElement('div');
        head.className = 'lib-category-head';
        const hTitle = document.createElement('span');
        hTitle.className = 'lib-category-title';
        hTitle.textContent = mixedCat.label;
        const hCount = document.createElement('span');
        hCount.className = 'lib-category-count mono';
        hCount.textContent = `${visibleMixed.length} libs`;
        head.append(hTitle, hCount);

        const descEl = document.createElement('div');
        descEl.className = 'lib-category-desc';
        descEl.textContent = mixedCat.description;

        card.append(head, descEl);

        if (visibleMixed.length === 0) {
          const note = document.createElement('div');
          note.className = 'muted-note';
          note.textContent = 'No mixed-skill libraries match that filter.';
          card.appendChild(note);
        } else {
          const itemsWrap = document.createElement('div');
          itemsWrap.className = 'lib-category-items';
          for (const item of visibleMixed) {
            itemsWrap.appendChild(buildLibraryItemRow(item));
          }
          card.appendChild(itemsWrap);
        }
        listEl.appendChild(card);
      }
    }

    if (installedWrap && installedList) {
      installedList.replaceChildren();
      if (state.installedLibs.length === 0) {
        installedWrap.classList.add('hidden');
      } else {
        installedWrap.classList.remove('hidden');
        for (const lib of state.installedLibs) {
          const row = document.createElement('div');
          row.className = 'lib-installed-row';
          const info = document.createElement('div');
          info.className = 'lib-item-info';
          const nameEl = document.createElement('div');
          nameEl.className = 'lib-item-name mono';
          nameEl.textContent = `${lib.name} · v${lib.version}`;
          const metaEl = document.createElement('div');
          metaEl.className = 'muted-note mono';
          metaEl.textContent = `${lib.ecosystem} · ${lib.fileCount} files · ${Math.max(1, Math.round((lib.totalBytes || 0) / 1024))} KB`;
          info.append(nameEl, metaEl);

          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'btn-danger-sm';
          delBtn.textContent = 'Remove';
          delBtn.addEventListener('click', async () => {
            if (!state.activeProjectId) return;
            try {
              const res = await Bridge.removeProjectLibrary(state.activeProjectId, lib.ecosystem, lib.name);
              state.installedLibs = res.installed || [];
              if (!state.currentSubpath && Array.isArray(res.files)) state.files = res.files;
              renderInspector();
              if (state.modalOpen && state.modalTab === 'libraries') renderModalTab();
              showToast(`Removed ${lib.name}.`);
            } catch (err) {
              showToast(err.message || 'Could not remove library.', true);
            }
          });
          row.append(info, delBtn);
          installedList.appendChild(row);
        }
      }
    }
  }

  function stopTerminalPolling() {
    if (state.terminalPollTimer) {
      clearInterval(state.terminalPollTimer);
      state.terminalPollTimer = null;
    }
  }

  function syncTerminalPolling() {
    const pool = state.terminalPool;
    const shouldPoll =
      Boolean(state.activeProjectId) &&
      (state.terminalInFlight > 0 || Boolean(pool && (pool.busyCount > 0 || pool.queueLength > 0)));
    if (shouldPoll && !state.terminalPollTimer) {
      state.terminalPollTimer = setInterval(() => {
        void refreshWorkspaceTerminals(true);
      }, 650);
    } else if (!shouldPoll) {
      stopTerminalPolling();
    }
  }

  function renderTerminalsCard() {
    const grid = $('terminals-slots-grid');
    const summaryEl = $('terminals-summary');
    const queueBox = $('terminals-queue-box');
    const queueHead = $('terminals-queue-head');
    const queueList = $('terminals-queue-list');
    const outBox = $('term-output-box');
    const outTitle = $('term-output-title');
    const outPre = $('term-output-pre');
    if (!grid || !summaryEl) return;

    const pool = state.terminalPool || {
      slotCount: 3,
      busyCount: 0,
      idleCount: 3,
      queueLength: 0,
      slots: [
        { id: 1, name: 'Terminal 1', status: 'idle', cwd: '', activeBotName: null, activeCommand: null, lastCommand: null, lastOutput: '', runCount: 0 },
        { id: 2, name: 'Terminal 2', status: 'idle', cwd: '', activeBotName: null, activeCommand: null, lastCommand: null, lastOutput: '', runCount: 0 },
        { id: 3, name: 'Terminal 3', status: 'idle', cwd: '', activeBotName: null, activeCommand: null, lastCommand: null, lastOutput: '', runCount: 0 },
      ],
      queue: [],
      history: [],
    };

    const summaryParts = [
      pool.queueLength > 0
        ? `${pool.busyCount}/3 busy · ${pool.queueLength} queued`
        : `${pool.busyCount}/3 busy`,
    ];
    if (pool.currentBootId) {
      summaryParts.push(`Launch #${pool.currentBootId}`);
    }
    summaryEl.textContent = summaryParts.join(' · ');

    grid.replaceChildren();
    for (const slot of pool.slots) {
      const card = document.createElement('button');
      card.type = 'button';
      card.className = 'term-slot-card' + (slot.status === 'busy' ? ' busy' : '');
      card.title =
        slot.status === 'busy'
          ? `${slot.name} busy: ${slot.activeCommand || ''} (${slot.activeBotName || 'Bot'})`
          : `${slot.name} idle (/${slot.cwd || ''}) — click to view last output`;

      const head = document.createElement('div');
      head.className = 'term-slot-head';
      const nameEl = document.createElement('span');
      nameEl.className = 'term-slot-name mono';
      nameEl.textContent = `T${slot.id}`;
      const dot = document.createElement('span');
      dot.className = 'term-slot-dot';
      dot.setAttribute('aria-hidden', 'true');
      head.append(nameEl, dot);

      const stateEl = document.createElement('div');
      stateEl.className = 'term-slot-state mono';
      stateEl.textContent =
        slot.status === 'busy'
          ? slot.activeCommand || 'Running...'
          : slot.lastCommand || 'Idle';

      const metaEl = document.createElement('div');
      metaEl.className = 'term-slot-meta mono';
      metaEl.textContent =
        slot.status === 'busy'
          ? slot.activeBotName || 'Busy'
          : `/${slot.cwd || ''} · ${slot.runCount || 0} runs`;

      card.append(head, stateEl, metaEl);
      card.addEventListener('click', () => {
        state.selectedTerminalOutput = {
          title: `${slot.name}${slot.lastCommand ? ` · ${slot.lastCommand}` : ''}`,
          content: slot.lastOutput || `(${slot.name} has not run a command yet)`,
        };
        renderTerminalsCard();
      });
      grid.appendChild(card);
    }

    if (queueBox && queueHead && queueList) {
      queueList.replaceChildren();
      if (!pool.queue || pool.queue.length === 0) {
        queueBox.classList.add('hidden');
      } else {
        queueBox.classList.remove('hidden');
        queueHead.textContent = `Queue (${pool.queue.length} waiting)`;
        for (const item of pool.queue.slice(0, 8)) {
          const row = document.createElement('div');
          row.className = 'term-queue-row mono';
          const pos = document.createElement('span');
          pos.textContent = `#${item.position}`;
          const cmd = document.createElement('span');
          cmd.className = 'term-queue-cmd';
          cmd.textContent = item.command;
          const bot = document.createElement('span');
          bot.textContent = item.botName || 'Bot';
          row.append(pos, cmd, bot);
          queueList.appendChild(row);
        }
      }
    }

    if (outBox && outTitle && outPre) {
      if (state.selectedTerminalOutput) {
        outBox.classList.remove('hidden');
        outTitle.textContent = state.selectedTerminalOutput.title;
        outPre.textContent = state.selectedTerminalOutput.content;
      } else {
        outBox.classList.add('hidden');
      }
    }

    const tabSumBtn = $('btn-term-tab-summaries');
    const tabHistBtn = $('btn-term-tab-history');
    const sumList = $('term-summaries-list');
    const histList = $('term-history-list');
    const bootSummaries = Array.isArray(pool.bootSummaries) ? pool.bootSummaries : [];
    const savedHistory = Array.isArray(pool.history) ? pool.history : [];
    const totalSaved = Number(pool.savedHistoryCount ?? savedHistory.length);

    if (tabSumBtn) {
      tabSumBtn.textContent = `Summaries (${bootSummaries.length})`;
      const isActive = state.terminalArchiveTab === 'summaries';
      tabSumBtn.classList.toggle('active', isActive);
      tabSumBtn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    }
    if (tabHistBtn) {
      tabHistBtn.textContent = `History (${totalSaved})`;
      const isActive = state.terminalArchiveTab === 'history';
      tabHistBtn.classList.toggle('active', isActive);
      tabHistBtn.setAttribute('aria-selected', isActive ? 'true' : 'false');
    }

    if (sumList) {
      sumList.classList.toggle('hidden', state.terminalArchiveTab !== 'summaries');
      sumList.replaceChildren();
      if (bootSummaries.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'muted-note';
        empty.textContent =
          'Previous fresh launch terminal history is summarized here into daily bullet points automatically so APIs stay clear.';
        sumList.appendChild(empty);
      } else {
        for (const s of bootSummaries.slice(0, 6)) {
          const box = document.createElement('div');
          box.className = 'term-summary-item';

          const head = document.createElement('div');
          head.className = 'term-summary-head mono';
          const title = document.createElement('span');
          title.className = 'term-summary-title';
          title.textContent = `Launch #${s.bootId}`;
          const meta = document.createElement('span');
          meta.textContent = `${s.summaryDate} · ${s.commandCount} cmd${s.commandCount === 1 ? '' : 's'}`;
          head.append(title, meta);

          const ul = document.createElement('ul');
          ul.className = 'term-summary-bullets';
          for (const bullet of (s.bullets || []).slice(0, 5)) {
            const li = document.createElement('li');
            li.textContent = bullet;
            ul.appendChild(li);
          }
          box.append(head, ul);
          sumList.appendChild(box);
        }
      }
    }

    if (histList) {
      histList.classList.toggle('hidden', state.terminalArchiveTab !== 'history');
      histList.replaceChildren();
      if (savedHistory.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'muted-note';
        empty.textContent = 'No saved terminal commands yet. Commands run across T1–T3 are saved automatically.';
        histList.appendChild(empty);
      } else {
        for (const h of savedHistory.slice(0, 18)) {
          const row = document.createElement('button');
          row.type = 'button';
          row.className = 'term-history-row' + (h.error ? ' has-error' : '');

          const top = document.createElement('div');
          top.className = 'term-history-top mono';
          const left = document.createElement('span');
          const launchTag = h.isCurrentBoot ? 'Live' : `L#${h.bootId || '?'}`;
          left.textContent = `T${h.terminalId} · ${launchTag} · ${h.botName || 'User'}`;
          const right = document.createElement('span');
          right.textContent = h.error ? 'err' : `${h.durationMs || 0}ms`;
          top.append(left, right);

          const cmdEl = document.createElement('div');
          cmdEl.className = 'term-history-cmd mono';
          cmdEl.textContent = h.command;

          row.append(top, cmdEl);
          row.addEventListener('click', () => {
            state.selectedTerminalOutput = {
              title: `T${h.terminalId} (${h.isCurrentBoot ? 'Current launch' : `Launch #${h.bootId || '?'}`}) · ${h.command}`,
              content: h.error ? `Error: ${h.error}` : h.output || '(no output)',
            };
            renderTerminalsCard();
          });
          histList.appendChild(row);
        }
      }
    }
  }

  async function refreshWorkspaceTerminals(silent) {
    if (!state.activeProjectId) return;
    try {
      state.terminalPool = await Bridge.getProjectTerminals(state.activeProjectId);
      renderTerminalsCard();
      syncTerminalPolling();
    } catch (err) {
      if (!silent) showToast(err.message || 'Could not load terminal pool.', true);
    }
  }

  async function runInspectorTerminalCommand() {
    if (!state.activeProjectId) return;
    const inp = $('input-term-cmd');
    const sel = $('select-term-slot');
    if (!inp) return;
    const cmd = inp.value.trim();
    if (!cmd) return;
    const prefVal = sel && sel.value !== 'auto' ? Number(sel.value) : null;
    inp.value = '';
    state.terminalInFlight += 1;
    syncTerminalPolling();
    setTimeout(() => void refreshWorkspaceTerminals(true), 45);
    try {
      const bot = activeBot();
      const res = await Bridge.runProjectTerminal(
        state.activeProjectId,
        cmd,
        bot ? bot.name : 'User',
        prefVal,
      );
      if (res.snapshot) state.terminalPool = res.snapshot;
      const qLabel = res.queued ? ` (queued ${res.queuedMs}ms)` : '';
      state.selectedTerminalOutput = {
        title: `${res.terminalName}${qLabel} · ${res.command}`,
        content: res.output || '(no output)',
      };
      renderTerminalsCard();
      playUiSound('terminal');
    } catch (err) {
      playUiSound('error');
      showToast(err.message || 'Terminal command failed.', true);
      await refreshWorkspaceTerminals(true);
    } finally {
      state.terminalInFlight = Math.max(0, state.terminalInFlight - 1);
      syncTerminalPolling();
    }
  }

  async function refreshWorkspaceFiles() {
    if (!state.activeProjectId) return;
    try {
      const data = await Bridge.listProjectFiles(state.activeProjectId, state.currentSubpath);
      state.files = data.files || [];
      renderInspector();
    } catch (err) {
      showToast(err.message || 'Could not list workspace files.', true);
    }
  }

  async function previewWorkspaceFile(relPath) {
    try {
      const data = await Bridge.readProjectFile(state.activeProjectId, relPath);
      $('file-preview-name').textContent = data.path;
      $('file-preview-content').textContent = data.content;
      $('file-preview-box').classList.remove('hidden');
    } catch (err) {
      showToast(err.message || 'Could not read file.', true);
    }
  }

  async function reloadSkillsFromDisk(silent) {
    try {
      const res = await Bridge.listSkills();
      if (Array.isArray(res)) {
        state.skills = res;
      } else {
        state.skills = res.skills || [];
        if (res.skillsDir) state.skillsDir = res.skillsDir;
      }
      renderInspector();
      if (state.modalOpen && state.modalTab === 'skills') renderModalTab();
      if (!silent) {
        showToast(`Reloaded ${state.skills.length} ${state.skills.length === 1 ? 'skill' : 'skills'} from local folder.`);
      }
    } catch (err) {
      showToast(err.message || 'Could not reload local skills.', true);
    }
  }

  async function importSkillFile(file) {
    if (!file) return;
    const lower = String(file.name || '').toLowerCase();
    if (!lower.endsWith('.zip') && !lower.endsWith('.md')) {
      showToast('Please select a .zip skill archive or a SKILL.md (.md) file.', true);
      return;
    }
    if (file.size > 16 * 1024 * 1024) {
      showToast('Skill file exceeds the 16 MB limit.', true);
      return;
    }
    try {
      let payload;
      if (lower.endsWith('.md')) {
        const textContent = await file.text();
        payload = { filename: file.name, textContent };
      } else {
        const base64Data = await new Promise((resolve, reject) => {
          const reader = new FileReader();
          reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
          reader.onerror = () => reject(new Error('Failed to read .zip file.'));
          reader.readAsDataURL(file);
        });
        payload = { filename: file.name, base64Data };
      }
      const res = await Bridge.importSkill(payload);
      state.skills = res.skills || [];
      if (res.skillsDir) state.skillsDir = res.skillsDir;
      renderInspector();
      if (state.modalOpen && state.modalTab === 'skills') renderModalTab();
      const importedCount = Number(res.importedCount || 1);
      if (importedCount > 1) {
        showToast(`Imported ${importedCount} skills from ${file.name}.`);
      } else {
        showToast(`Imported skill: ${res.skill?.title || res.skill?.filename || file.name}.`);
      }
    } catch (err) {
      showToast(err.message || 'Could not import skill.', true);
    }
  }

  function shouldSkipSkillRelPath(relPath) {
    const parts = String(relPath || '').split('/').filter(Boolean);
    return parts.some(
      (part) =>
        part === '.git' ||
        part === 'node_modules' ||
        part === '__pycache__' ||
        part === '.DS_Store' ||
        part === 'Thumbs.db'
    );
  }

  async function fileToSkillPayloadEntry(file, relativePath) {
    const cleanRel = String(relativePath || file.name || '').replace(/\\/g, '/').replace(/^\/+/, '');
    const lower = cleanRel.toLowerCase();
    const isText = /\.(md|txt|json|ya?ml|py|js|mjs|cjs|ts|tsx|jsx|html|css|xml|svg|csv|sh|toml|ini|cfg)$/i.test(
      lower
    );
    if (isText && file.size <= 2 * 1024 * 1024) {
      const textContent = await file.text();
      return { relativePath: cleanRel, textContent };
    }
    const base64Data = await new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
      reader.onerror = () => reject(new Error(`Failed to read ${cleanRel}.`));
      reader.readAsDataURL(file);
    });
    return { relativePath: cleanRel, base64Data };
  }

  async function importSkillFolderEntries(rawFileItems, fallbackFolderName) {
    const filtered = (rawFileItems || []).filter(
      (item) => item && item.file && item.relativePath && !shouldSkipSkillRelPath(item.relativePath)
    );
    if (filtered.length === 0) {
      showToast('No usable files found in that folder.', true);
      return;
    }
    if (filtered.length > 500) {
      showToast('Skill folder exceeds the 500-file limit.', true);
      return;
    }
    let totalBytes = 0;
    for (const item of filtered) {
      totalBytes += Number(item.file.size || 0);
    }
    if (totalBytes > 32 * 1024 * 1024) {
      showToast('Skill folder exceeds the 32 MB size limit.', true);
      return;
    }
    try {
      const entries = [];
      for (const item of filtered) {
        entries.push(await fileToSkillPayloadEntry(item.file, item.relativePath));
      }
      const firstSeg = String(filtered[0].relativePath || '').split('/').filter(Boolean)[0] || '';
      const folderName = fallbackFolderName || firstSeg || 'custom-skill';
      const res = await Bridge.importSkillFiles({ folderName, files: entries });
      state.skills = res.skills || [];
      if (res.skillsDir) state.skillsDir = res.skillsDir;
      renderInspector();
      if (state.modalOpen && state.modalTab === 'skills') renderModalTab();
      const importedCount = Number(res.importedCount || 1);
      if (importedCount > 1) {
        showToast(`Imported ${importedCount} skills from folder.`);
      } else {
        showToast(`Imported skill folder: ${res.skill?.title || res.skill?.filename || folderName}.`);
      }
    } catch (err) {
      showToast(err.message || 'Could not import skill folder.', true);
    }
  }

  async function importSkillFolderFromInput(fileList) {
    const items = Array.from(fileList || []).map((file) => ({
      file,
      relativePath: file.webkitRelativePath || file.name,
    }));
    if (items.length === 0) return;
    await importSkillFolderEntries(items, '');
  }

  async function triggerImportSkillFolder() {
    if (Bridge.isNativeDesktop()) {
      try {
        const res = await Bridge.importSkillFolder();
        if (res && res.cancelled) return;
        state.skills = (res && res.skills) || [];
        if (res && res.skillsDir) state.skillsDir = res.skillsDir;
        renderInspector();
        if (state.modalOpen && state.modalTab === 'skills') renderModalTab();
        const importedCount = Number((res && res.importedCount) || 1);
        if (importedCount > 1) {
          showToast(`Imported ${importedCount} skills from folder.`);
        } else {
          showToast(`Imported skill folder: ${res?.skill?.title || res?.skill?.filename || 'Skill'}.`);
        }
      } catch (err) {
        showToast(err.message || 'Could not import skill folder.', true);
      }
      return;
    }
    $('input-skill-folder-upload')?.click();
  }

  async function readEntryRecursively(entry, prefix) {
    if (!entry) return [];
    if (entry.isFile) {
      const file = await new Promise((resolve, reject) => entry.file(resolve, reject));
      const rel = prefix ? `${prefix}/${file.name}` : file.name;
      return [{ file, relativePath: rel }];
    }
    if (entry.isDirectory) {
      if (
        entry.name === '.git' ||
        entry.name === 'node_modules' ||
        entry.name === '__pycache__'
      ) {
        return [];
      }
      const reader = entry.createReader();
      const allChildren = [];
      while (true) {
        const batch = await new Promise((resolve, reject) => reader.readEntries(resolve, reject));
        if (!batch || batch.length === 0) break;
        allChildren.push(...batch);
      }
      const nextPrefix = prefix ? `${prefix}/${entry.name}` : entry.name;
      const out = [];
      for (const child of allChildren) {
        const nested = await readEntryRecursively(child, nextPrefix);
        out.push(...nested);
      }
      return out;
    }
    return [];
  }

  async function handleSkillDrop(ev) {
    ev.preventDefault();
    ev.stopPropagation();
    const dt = ev.dataTransfer;
    if (!dt) return;

    const items = Array.from(dt.items || []);
    const entries = items
      .map((it) => (typeof it.webkitGetAsEntry === 'function' ? it.webkitGetAsEntry() : null))
      .filter(Boolean);

    if (entries.some((e) => e.isDirectory)) {
      const collected = [];
      for (const entry of entries) {
        const list = await readEntryRecursively(entry, '');
        collected.push(...list);
      }
      const dirEntry = entries.find((e) => e.isDirectory);
      await importSkillFolderEntries(collected, dirEntry ? dirEntry.name : '');
      return;
    }

    const files = Array.from(dt.files || []);
    if (files.length === 1 && /\.(zip|md)$/i.test(files[0].name || '')) {
      await importSkillFile(files[0]);
      return;
    }
    if (files.length > 0) {
      const mapped = files.map((file) => ({
        file,
        relativePath: file.webkitRelativePath || file.name,
      }));
      await importSkillFolderEntries(mapped, '');
    }
  }

  function attachSkillDropzone(el) {
    if (!el || el.dataset.dropWired === '1') return;
    el.dataset.dropWired = '1';
    el.addEventListener('dragover', (ev) => {
      ev.preventDefault();
      el.classList.add('dragover');
    });
    el.addEventListener('dragleave', (ev) => {
      if (!el.contains(ev.relatedTarget)) {
        el.classList.remove('dragover');
      }
    });
    el.addEventListener('drop', async (ev) => {
      el.classList.remove('dragover');
      await handleSkillDrop(ev);
    });
  }

  function syncActiveTaskBar() {
    const bar = $('active-task-bar');
    const txt = $('active-task-text');
    const stopBtn = $('btn-stop-active-task');
    if (!bar || !txt) return;
    const task = state.activeTask;
    const isRunningHere =
      Boolean(task) &&
      task.status === 'running' &&
      !isCreatorMode() &&
      state.activeChat &&
      task.chat_id === state.activeChat.id;
    bar.classList.toggle('hidden', !isRunningHere);
    if (isRunningHere) {
      const note = task.progress_note || 'Working in background...';
      txt.textContent = `Task #${task.id} · ${note}`;
      if (stopBtn) stopBtn.disabled = task.control_signal === 'stop';
    }
  }

  function stopTaskPolling() {
    if (state.taskPollTimer) {
      clearInterval(state.taskPollTimer);
      state.taskPollTimer = null;
    }
  }

  async function pollActiveChatOnce(chatId) {
    if (!chatId || !state.activeChat || state.activeChat.id !== chatId) {
      stopTaskPolling();
      return;
    }
    try {
      const res = await Bridge.pollChatTasks(chatId);
      if (!state.activeChat || state.activeChat.id !== chatId) return;

      const prevCount = state.messages.length;
      const nextMessages = res.messages || [];
      const prevNote = state.activeTask ? state.activeTask.progress_note : '';
      const prevSig = state.activeTask ? state.activeTask.control_signal : '';
      const nextTask = res.activeTask || null;
      const messagesChanged =
        nextMessages.length !== prevCount ||
        (nextMessages.length > 0 &&
          state.messages.length > 0 &&
          nextMessages[nextMessages.length - 1].id !== state.messages[state.messages.length - 1].id);

      state.activeTask = nextTask;
      if (res.providers) state.providers = res.providers;
      if (Array.isArray(res.bots)) state.bots = res.bots;
      if (res.activeChat && state.activeChat && res.activeChat.id === state.activeChat.id) {
        state.activeChat = res.activeChat;
      }
      if (typeof res.memoryCount === 'number') state.memoryCount = res.memoryCount;

      if (messagesChanged) {
        state.messages = nextMessages;
        renderMessages();
        renderInspector();
        await refreshWorkspaceFiles();
        if (state.activeBotId && state.activeProjectId) {
          const chatData = await Bridge.loadBotChat(state.activeBotId, state.activeProjectId);
          state.threads = chatData.threads || state.threads;
          renderHeader();
        }
      }

      const taskNoteChanged =
        (nextTask && (nextTask.progress_note !== prevNote || nextTask.control_signal !== prevSig)) ||
        (!nextTask && prevNote);

      if (!nextTask) {
        stopTaskPolling();
        renderBotRoster();
        renderHeader();
        renderMessages();
        if (messagesChanged) {
          renderInspector();
        }
        const lastMsg = nextMessages[nextMessages.length - 1];
        if (lastMsg && lastMsg.model_trace === 'Task Error') {
          playUiSound('error');
        } else {
          playUiSound('receive');
        }
      } else if (taskNoteChanged || messagesChanged) {
        syncActiveTaskBar();
        if (!messagesChanged && !updateLiveToolDetailsInPlace(nextTask)) {
          renderMessages();
        }
        renderBotRoster();
        renderHeader();
      }
    } catch {
      // Transient polling errors are ignored silently; next tick retries
    }
  }

  function startTaskPolling(chatId) {
    stopTaskPolling();
    syncActiveTaskBar();
    if (!chatId) return;
    state.taskPollTimer = setInterval(() => {
      void pollActiveChatOnce(chatId);
    }, 1400);
  }

  async function selectProject(projectId) {
    stopTaskPolling();
    state.activeTask = null;
    state.activeProjectId = projectId;
    state.currentSubpath = '';
    $('file-preview-box').classList.add('hidden');
    try {
      await Bridge.updateSettings({ active_project_id: projectId });
    } catch (err) {
      showToast(err.message || 'Could not switch workspace.', true);
    }
    const wsBots = activeWorkspaceBots();
    state.selectedBulkBotIds = state.selectedBulkBotIds.filter((id) => wsBots.some((b) => b.id === id));
    if (state.bulkMode && wsBots.length < 2) {
      state.bulkMode = false;
    }
    if (!wsBots.some((b) => b.id === state.activeBotId)) {
      state.activeBotId = wsBots[0]?.id || null;
      state.creatingBot = wsBots.length === 0;
    }
    renderProjects();
    renderBotRoster();
    renderHeader();
    renderInspector();
    await refreshWorkspaceFiles();
    await refreshWorkspaceLibraries();
    await refreshWorkspaceTerminals(true);
    await loadChatForActiveBot();
  }

  async function selectBot(botId) {
    stopTaskPolling();
    state.activeTask = null;
    state.creatingBot = false;
    state.bulkMode = false;
    state.activeBotId = botId;
    renderBotRoster();
    renderHeader();
    await loadChatForActiveBot();
  }

  async function loadChatForActiveBot() {
    resetThreadSearch();
    if (!state.activeBotId || !state.activeProjectId) {
      stopTaskPolling();
      state.activeChat = null;
      state.threads = [];
      state.messages = [];
      state.activeTask = null;
      renderHeader();
      renderMessages();
      return;
    }
    try {
      const data = await Bridge.loadBotChat(state.activeBotId, state.activeProjectId);
      state.activeChat = data.activeChat;
      state.threads = data.threads || [];
      state.messages = data.messages || [];
      state.activeTask = data.activeTask || null;
      renderBotRoster();
      renderHeader();
      renderMessages();
      if (state.activeTask && state.activeTask.status === 'running' && state.activeChat) {
        startTaskPolling(state.activeChat.id);
      } else {
        stopTaskPolling();
      }
    } catch (err) {
      showToast(err.message || 'Failed to load conversation.', true);
    }
  }

  async function startNewChat() {
    if (!state.activeBotId || !state.activeProjectId) {
      openBotCreator();
      return;
    }
    resetThreadSearch();
    stopTaskPolling();
    state.activeTask = null;
    state.creatingBot = false;
    try {
      const data = await Bridge.createNewChat(state.activeBotId, state.activeProjectId);
      state.activeChat = data.activeChat;
      state.threads = data.threads || [];
      state.messages = [];
      state.activeTask = data.activeTask || null;
      renderBotRoster();
      renderHeader();
      renderMessages();
      $('composer-input').focus();
    } catch (err) {
      showToast(err.message || 'Could not create new thread.', true);
    }
  }

  async function handleRunBulkProcess(ev) {
    ev.preventDefault();
    const input = $('composer-input');
    const prompt = input.value.trim();
    const botIds = state.selectedBulkBotIds.slice();
    if (!prompt || !state.activeProjectId || botIds.length === 0 || state.bulkRunning) return;

    const atts = state.attachments.slice();
    state.attachments = [];
    renderAttachments();
    input.value = '';
    input.style.height = 'auto';
    $('mention-popover').classList.add('hidden');

    const wsBots = activeWorkspaceBots();
    const tempRunId = `pending-${Date.now()}`;
    const placeholderResults = botIds
      .map((id) => wsBots.find((b) => b.id === id))
      .filter(Boolean)
      .map((b) => ({
        botId: b.id,
        botName: b.name,
        roleTier: b.role_tier || 'Specialist',
        teamLabel: b.team_label || '',
        accentHue: b.accent_hue,
        avatarSeed: b.avatar_seed,
        status: 'running',
        content: '',
        error: null,
        providerLabel: '',
        modelTrace: '',
        durationMs: 0,
        wordCount: 0,
        toolsUsed: [],
        chatId: null,
      }));

    state.bulkRuns = [
      {
        runId: tempRunId,
        prompt,
        projectId: state.activeProjectId,
        createdAt: new Date().toISOString(),
        totalDurationMs: 0,
        saveToThreads: state.bulkSaveToThreads,
        results: placeholderResults,
      },
      ...state.bulkRuns,
    ];
    state.bulkRunning = true;
    state.bulkRunningBotIds = botIds;
    for (const id of botIds) delete state.botErrors[id];
    renderBotRoster();
    renderHeader();
    renderMessages();
    playUiSound('send');

    try {
      const res = await Bridge.runBulkProcess(
        botIds,
        state.activeProjectId,
        prompt,
        atts,
        state.bulkSaveToThreads
      );
      if (res.providers) state.providers = res.providers;
      if (res.bots) state.bots = res.bots;
      if (typeof res.memoryCount === 'number') state.memoryCount = res.memoryCount;
      const completedRun = {
        runId: res.runId || tempRunId,
        prompt: res.prompt || prompt,
        projectId: res.projectId || state.activeProjectId,
        createdAt: res.createdAt || new Date().toISOString(),
        totalDurationMs: res.totalDurationMs || 0,
        saveToThreads: Boolean(res.saveToThreads),
        results: Array.isArray(res.results) ? res.results : [],
      };
      for (const r of completedRun.results) {
        if (r.status === 'error' && r.error) state.botErrors[r.botId] = r.error;
        else delete state.botErrors[r.botId];
      }
      state.bulkRuns = state.bulkRuns.map((run) => (run.runId === tempRunId ? completedRun : run));
      await refreshWorkspaceFiles();
      const anyOk = completedRun.results.some((r) => r.status === 'ok');
      playUiSound(anyOk ? 'receive' : 'error');
    } catch (err) {
      const msg = err.message || 'Bulk process failed.';
      state.bulkRuns = state.bulkRuns.map((run) =>
        run.runId === tempRunId
          ? {
              ...run,
              results: run.results.map((r) => ({ ...r, status: 'error', error: msg })),
            }
          : run
      );
      playUiSound('error');
      showToast(msg, true);
    } finally {
      state.bulkRunning = false;
      state.bulkRunningBotIds = [];
      renderBotRoster();
      renderHeader();
      renderMessages();
      renderInspector();
      input.focus();
    }
  }

  async function handleRetryBulkAgent(runId, botId) {
    const targetRun = state.bulkRuns.find((r) => r.runId === runId);
    if (!targetRun || !state.activeProjectId || state.bulkRunning || state.bulkRetryingKey) return;
    const retryKey = `${runId}:${botId}`;
    state.bulkRetryingKey = retryKey;
    state.bulkRunning = true;
    state.bulkRunningBotIds = [botId];
    delete state.botErrors[botId];
    playUiSound('send');
    renderBotRoster();
    renderHeader();
    renderMessages();

    try {
      const res = await Bridge.runBulkProcess(
        [botId],
        state.activeProjectId,
        targetRun.prompt,
        [],
        targetRun.saveToThreads
      );
      if (res.providers) state.providers = res.providers;
      if (res.bots) state.bots = res.bots;
      if (typeof res.memoryCount === 'number') state.memoryCount = res.memoryCount;
      const updated = Array.isArray(res.results) ? res.results[0] : null;
      if (updated) {
        if (updated.status === 'error' && updated.error) state.botErrors[botId] = updated.error;
        else delete state.botErrors[botId];
        state.bulkRuns = state.bulkRuns.map((run) =>
          run.runId === runId
            ? {
                ...run,
                results: run.results.map((item) => (item.botId === botId ? updated : item)),
              }
            : run
        );
        playUiSound(updated.status === 'error' ? 'error' : 'receive');
      }
    } catch (err) {
      const msg = err.message || 'Retry failed.';
      state.botErrors[botId] = msg;
      playUiSound('error');
      showToast(msg, true);
    } finally {
      state.bulkRetryingKey = null;
      state.bulkRunning = false;
      state.bulkRunningBotIds = [];
      renderBotRoster();
      renderHeader();
      renderMessages();
      renderInspector();
    }
  }

  async function handleSendMessage(ev) {
    if (state.bulkMode) {
      return handleRunBulkProcess(ev);
    }
    ev.preventDefault();
    const input = $('composer-input');
    const prompt = input.value.trim();
    if (!prompt || !state.activeBotId || !state.activeProjectId || !state.activeChat || state.sendingBotId) return;

    const atts = state.attachments.slice();
    state.attachments = [];
    renderAttachments();
    input.value = '';
    input.style.height = 'auto';
    $('mention-popover').classList.add('hidden');

    // Optimistic user turn
    state.messages.push({
      id: Date.now(),
      role: 'user',
      content: prompt,
      attachments: atts.map((a) => ({ name: a.name, mimeType: a.mimeType, size: a.size })),
    });
    const targetBotId = state.activeBotId;
    const chatId = state.activeChat.id;
    delete state.botErrors[targetBotId];
    state.sendingBotId = targetBotId;
    renderBotRoster();
    renderHeader();
    renderMessages();

    try {
      const res = await Bridge.sendChatMessage(chatId, targetBotId, state.activeProjectId, prompt, atts);
      delete state.botErrors[targetBotId];
      if (res.routedBot && res.routedBot.id) delete state.botErrors[res.routedBot.id];
      state.messages.pop(); // replace optimistic entry with persisted messages
      state.messages.push(res.userMessage, res.assistantMessage);
      if (res.handoverApplied && res.handoverApplied.handover_message) {
        state.messages.push(res.handoverApplied.handover_message);
        showToast(
          `Applied queued switch to ${res.handoverApplied.to_label} and fed full communication summary.`
        );
      }
      if (res.providers) state.providers = res.providers;
      if (res.bots) state.bots = res.bots;
      if (typeof res.memoryCount === 'number') state.memoryCount = res.memoryCount;

      if (res.activeTask && res.activeTask.status === 'running') {
        state.activeTask = res.activeTask;
        startTaskPolling(chatId);
      } else {
        state.activeTask = null;
        stopTaskPolling();
        await refreshWorkspaceFiles();
        const chatData = await Bridge.loadBotChat(state.activeBotId, state.activeProjectId);
        state.threads = chatData.threads || state.threads;
        if (chatData.activeChat) state.activeChat = chatData.activeChat;
      }
    } catch (err) {
      state.messages.pop();
      const msg = err.message || 'Failed to generate agent response.';
      state.botErrors[targetBotId] = msg;
      showToast(msg, true);
    } finally {
      state.sendingBotId = null;
      renderBotRoster();
      renderHeader();
      renderMessages();
      renderInspector();
      input.focus();
    }
  }

  async function runRoutineNow(jobId, btnEl) {
    const job = state.jobs.find((j) => j.id === jobId);
    if (job && job.bot_id) {
      delete state.botErrors[job.bot_id];
      renderBotRoster();
      renderHeader();
    }
    if (btnEl) {
      btnEl.disabled = true;
      btnEl.textContent = 'Running...';
    }
    try {
      const res = await Bridge.runJobNow(jobId);
      state.jobs = res.jobs || state.jobs;
      if (job && job.bot_id) delete state.botErrors[job.bot_id];
      renderBotRoster();
      renderHeader();
      renderInspector();
      if (state.modalOpen && state.modalTab === 'routines') renderModalTab();
      showToast('Routine completed.');
    } catch (err) {
      const msg = err.message || 'Routine failed.';
      if (job && job.bot_id) {
        state.botErrors[job.bot_id] = msg;
        renderBotRoster();
        renderHeader();
      }
      showToast(msg, true);
    } finally {
      if (btnEl) {
        btnEl.disabled = false;
        btnEl.textContent = 'Run';
      }
    }
  }

  // --- Settings Modal (extracted to settings.js) ---
  const {
    cleanupMemoryViz,
    openSettingsModal,
    closeSettingsModal,
    renderModalTab,
    renderTeamWorkTab,
    renderLibrariesTab,
    renderBotsTab,
    cleanProviderLabel,
    renderConnectionsTab,
  } = window.BotverseSettings.init({
    $,
    AGENT_PERSONALITIES,
    AVAILABLE_TOOLS,
    Avatar,
    BOT_ROLE_TIERS,
    Bridge,
    activeBot,
    activeProject,
    activeProviderForBot,
    activeWorkspaceBots,
    assignProviderToBot,
    buildLibraryItemRow,
    downloadWorkspaceLibrary,
    formatBotRoleBadge,
    formatByteSize,
    formatTargetApiDescription,
    getModelOptionsForProvider,
    handleControlTeamWork,
    handleImportLocalModelFile,
    hasDuplicateBotName,
    inferProviderFamily,
    isLocalModelFileName,
    loadChatForActiveBot,
    normalizePersonality,
    openConfirmDeleteBotModal,
    populateBotModelSelect,
    populateCreatorProviderSelect,
    populateGroupedProviderSelect,
    refreshWorkspaceLibraries,
    renderBotRoster,
    renderGeneralTab,
    renderHeader,
    renderInspector,
    renderMemoryTab,
    renderMessages,
    renderRoutinesTab,
    renderSkillsTab,
    showToast,
    state,
    syncTeamWorkStatusBar,
  });

  function renderRoutinesTab(pane) {
    const sec = document.createElement('section');
    sec.className = 'pane-section';
    const title = document.createElement('h3');
    title.className = 'pane-title';
    title.textContent = 'Scheduled Automations & Background Routines';
    const sub = document.createElement('p');
    sub.className = 'pane-sub';
    sub.textContent = 'Run recurring prompts in the background. In native desktop mode, completed routines dispatch OS-native notifications via notify-send / osascript.';
    sec.append(title, sub);

    const wsBots = activeWorkspaceBots();
    if (wsBots.length === 0) {
      const note = document.createElement('p');
      note.className = 'muted-note';
      note.textContent = 'Create at least one agent in this workspace before scheduling a routine.';
      sec.appendChild(note);
      pane.appendChild(sec);
      return;
    }

    const form = document.createElement('form');
    const g = document.createElement('div');
    g.className = 'form-grid';

    const inTitle = document.createElement('input');
    inTitle.className = 'text-input';
    inTitle.required = true;
    inTitle.placeholder = 'e.g. Workspace Digest';

    const selBot = document.createElement('select');
    selBot.className = 'select-input';
    wsBots.forEach((b) => {
      const o = document.createElement('option');
      o.value = String(b.id);
      o.textContent = b.name;
      selBot.appendChild(o);
    });

    const inInterval = document.createElement('input');
    inInterval.className = 'text-input';
    inInterval.type = 'number';
    inInterval.min = '5';
    inInterval.value = '60';

    const selType = document.createElement('select');
    selType.className = 'select-input';
    [
      ['interval', 'Recurring Interval'],
      ['once', 'Run Once'],
    ].forEach(([v, txt]) => {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = txt;
      selType.appendChild(o);
    });

    const inPrompt = document.createElement('textarea');
    inPrompt.className = 'textarea-input';
    inPrompt.rows = 2;
    inPrompt.required = true;
    inPrompt.placeholder = 'Prompt to execute on schedule...';

    const wrap = (lbl, el) => {
      const f = document.createElement('div');
      f.className = 'field';
      const l = document.createElement('label');
      l.textContent = lbl;
      f.append(l, el);
      return f;
    };

    g.append(wrap('Title', inTitle), wrap('Assigned Agent', selBot), wrap('Schedule', selType), wrap('Every (minutes)', inInterval));
    const submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = 'btn-primary';
    submitBtn.textContent = 'Create Routine';
    form.append(g, wrap('Routine Prompt', inPrompt), submitBtn);

    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        const created = await Bridge.createJob({
          title: inTitle.value.trim(),
          bot_id: Number(selBot.value),
          project_id: state.activeProjectId,
          schedule_type: selType.value,
          interval_minutes: Number(inInterval.value || 60),
          prompt: inPrompt.value.trim(),
        });
        state.jobs.unshift(created);
        renderInspector();
        renderModalTab();
      } catch (err) {
        showToast(err.message || 'Could not create routine.', true);
      }
    });
    sec.appendChild(form);
    pane.appendChild(sec);

    if (state.jobs.length > 0) {
      const stack = document.createElement('div');
      stack.className = 'list-stack';
      for (const j of state.jobs) {
        const card = document.createElement('div');
        card.className = 'entity-card';
        const row = document.createElement('div');
        row.className = 'entity-row';
        const left = document.createElement('div');
        const nm = document.createElement('strong');
        nm.textContent = j.title;
        const meta = document.createElement('div');
        meta.className = 'muted-note mono';
        meta.textContent = `${j.bot_name || 'Agent'} · ${j.schedule_type} (${j.interval_minutes}m) · ${j.enabled ? 'active' : 'paused'}`;
        left.append(nm, meta);

        const acts = document.createElement('div');
        acts.className = 'card-actions';
        const runBtn = document.createElement('button');
        runBtn.type = 'button';
        runBtn.className = 'btn-secondary-sm';
        runBtn.textContent = 'Run Now';
        runBtn.addEventListener('click', () => runRoutineNow(j.id, runBtn));
        const togBtn = document.createElement('button');
        togBtn.type = 'button';
        togBtn.className = 'btn-link-sm';
        togBtn.textContent = j.enabled ? 'Pause' : 'Resume';
        togBtn.addEventListener('click', async () => {
          const r = await Bridge.toggleJob(j.id, !j.enabled);
          state.jobs = r.jobs || state.jobs;
          renderInspector();
          renderModalTab();
        });
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn-danger-sm';
        delBtn.textContent = 'Delete';
        delBtn.addEventListener('click', async () => {
          await Bridge.deleteJob(j.id);
          state.jobs = state.jobs.filter((x) => x.id !== j.id);
          renderInspector();
          renderModalTab();
        });
        acts.append(runBtn, togBtn, delBtn);
        row.append(left, acts);
        card.appendChild(row);
        if (j.last_output) {
          const out = document.createElement('div');
          out.className = 'muted-note';
          out.textContent = j.last_output;
          card.appendChild(out);
        }
        stack.appendChild(card);
      }
      pane.appendChild(stack);
    }
  }

  function renderSkillsTab(pane) {
    const sec = document.createElement('section');
    sec.className = 'pane-section';
    const title = document.createElement('h3');
    title.className = 'pane-title';
    title.textContent = 'Bot Skills (.zip Packages & SKILL.md)';
    const sub = document.createElement('p');
    sub.className = 'pane-sub';
    sub.textContent =
      'Upload a Claude/Botverse .zip skill archive (single skill, multi-skill pack, or GitHub repo zip) or a standalone SKILL.md file. You can also drop skill folders directly into the local skills directory and click Reload.';
    sec.append(title, sub);

    const dirLine = document.createElement('div');
    dirLine.className = 'muted-note mono';
    dirLine.style.marginBottom = '10px';
    dirLine.textContent = `Local Skills Directory: ${state.skillsDir || 'botverse_data/skills'}`;
    sec.appendChild(dirLine);

    const dropZone = document.createElement('div');
    dropZone.className = 'skill-dropzone-box skill-dropzone';

    const importBar = document.createElement('div');
    importBar.className = 'skill-import-bar';
    const fileInput = document.createElement('input');
    fileInput.type = 'file';
    fileInput.accept = '.zip,.md,application/zip,text/markdown';
    fileInput.className = 'sr-only';
    fileInput.addEventListener('change', async (ev) => {
      const f = (ev.target.files || [])[0];
      ev.target.value = '';
      if (f) await importSkillFile(f);
    });
    const folderInput = document.createElement('input');
    folderInput.type = 'file';
    folderInput.setAttribute('webkitdirectory', '');
    folderInput.setAttribute('directory', '');
    folderInput.multiple = true;
    folderInput.className = 'sr-only';
    folderInput.addEventListener('change', async (ev) => {
      const files = ev.target.files;
      ev.target.value = '';
      if (files && files.length > 0) await importSkillFolderFromInput(files);
    });
    const uploadBtn = document.createElement('button');
    uploadBtn.type = 'button';
    uploadBtn.className = 'btn-primary';
    uploadBtn.textContent = 'Import .zip / .md';
    uploadBtn.addEventListener('click', () => fileInput.click());

    const folderBtn = document.createElement('button');
    folderBtn.type = 'button';
    folderBtn.className = 'btn-secondary-sm';
    folderBtn.textContent = 'Import Skill Folder';
    folderBtn.addEventListener('click', () => {
      if (Bridge.isNativeDesktop()) {
        void triggerImportSkillFolder();
      } else {
        folderInput.click();
      }
    });

    const reloadBtn = document.createElement('button');
    reloadBtn.type = 'button';
    reloadBtn.className = 'btn-secondary-sm';
    reloadBtn.textContent = 'Reload Local Folder';
    reloadBtn.addEventListener('click', () => reloadSkillsFromDisk(false));

    importBar.append(fileInput, folderInput, uploadBtn, folderBtn, reloadBtn);
    const dropHint = document.createElement('div');
    dropHint.className = 'muted-note';
    dropHint.style.marginTop = '0';
    dropHint.textContent =
      'Drag and drop an entire Claude Skill folder (with scripts/, references/, assets/, SKILL.md), a .zip pack, or a SKILL.md file right here.';
    dropZone.append(importBar, dropHint);
    attachSkillDropzone(dropZone);
    sec.appendChild(dropZone);

    // Active skills list
    const listTitle = document.createElement('h4');
    listTitle.className = 'pane-title';
    listTitle.style.marginTop = '12px';
    listTitle.textContent = `Active Skills (${state.skills.length})`;
    sec.appendChild(listTitle);

    const stack = document.createElement('div');
    stack.className = 'list-stack';
    if (state.skills.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'muted-note';
      empty.textContent = 'No skills loaded yet. Click Import Skill Folder or drop a folder containing SKILL.md above.';
      stack.appendChild(empty);
    } else {
      for (const s of state.skills) {
        const card = document.createElement('div');
        card.className = 'entity-card';
        const row = document.createElement('div');
        row.className = 'entity-row';
        const left = document.createElement('div');
        const nm = document.createElement('strong');
        nm.textContent = s.title || s.filename;
        left.appendChild(nm);

        if (s.description) {
          const desc = document.createElement('div');
          desc.className = 'skill-mini-desc';
          desc.style.marginTop = '3px';
          desc.textContent = s.description;
          left.appendChild(desc);
        }

        const meta = document.createElement('div');
        meta.className = 'muted-note mono';
        const subs = Array.isArray(s.subfolders) && s.subfolders.length > 0 ? ` · subfolders: ${s.subfolders.join(', ')}` : '';
        const filesNote = Array.isArray(s.files) && s.files.length > 0 ? ` · ${s.files.length} bundled files` : '';
        meta.textContent = `${s.source_type === 'folder' ? `${s.filename}/SKILL.md` : s.filename}${subs}${filesNote}`;
        left.appendChild(meta);

        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'btn-danger-sm';
        del.textContent = 'Delete';
        del.addEventListener('click', async () => {
          try {
            const res = await Bridge.deleteSkill(s.filename);
            state.skills = res.skills || [];
            if (res.skillsDir) state.skillsDir = res.skillsDir;
            playUiSound('delete');
            renderInspector();
            renderModalTab();
          } catch (err) {
            playUiSound('error');
            showToast(err.message || 'Could not delete skill.', true);
          }
        });
        row.append(left, del);
        card.appendChild(row);
        stack.appendChild(card);
      }
    }
    sec.appendChild(stack);
    pane.appendChild(sec);

    // Quick inline SKILL.md composer
    const compSec = document.createElement('section');
    compSec.className = 'pane-section';
    const ct = document.createElement('h3');
    ct.className = 'pane-title';
    ct.textContent = 'Create Prompt-Only Skill (SKILL.md)';
    compSec.appendChild(ct);

    const form = document.createElement('form');
    const inFile = document.createElement('input');
    inFile.className = 'text-input';
    inFile.required = true;
    inFile.placeholder = 'Skill folder slug (e.g. code-review)';
    const inBody = document.createElement('textarea');
    inBody.className = 'textarea-input';
    inBody.rows = 4;
    inBody.required = true;
    inBody.placeholder = '---\nname: Code Review\ndescription: Audit code for edge cases and security issues.\n---\nWrite reusable instructions or checklists...';
    const btn = document.createElement('button');
    btn.type = 'submit';
    btn.className = 'btn-secondary-sm';
    btn.textContent = 'Save SKILL.md';

    const f1 = document.createElement('div');
    f1.className = 'field';
    const l1 = document.createElement('label');
    l1.textContent = 'Skill Folder Name (lowercase with hyphens)';
    f1.append(l1, inFile);

    const f2 = document.createElement('div');
    f2.className = 'field';
    const l2 = document.createElement('label');
    l2.textContent = 'SKILL.md Content';
    f2.append(l2, inBody);

    form.append(f1, f2, btn);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        const res = await Bridge.saveSkill(inFile.value.trim(), inBody.value);
        state.skills = res.skills || [];
        if (res.skillsDir) state.skillsDir = res.skillsDir;
        playUiSound('success');
        showToast(`Saved skill ${res.skill.title || res.skill.filename}.`);
        renderInspector();
        renderModalTab();
      } catch (err) {
        playUiSound('error');
        showToast(err.message || 'Could not save skill.', true);
      }
    });
    compSec.appendChild(form);
    pane.appendChild(compSec);

    const effHost = document.createElement('div');
    pane.appendChild(effHost);
    void renderAgentEfficiencyCharts(effHost);
  }

  function memoryBucketKey(bucket) {
    return bucket && bucket.project_id !== null && bucket.project_id !== undefined ? String(bucket.project_id) : 'global';
  }

  function renderMemoryDistributionChart(cardEl, distribution, selectedFilterKey, onSelectFolder) {
    cleanupMemoryViz();
    cardEl.replaceChildren();

    const buckets = Array.isArray(distribution?.buckets) ? distribution.buckets : [];
    const totalIndexed = Number(distribution?.total_indexed ?? 0);
    const activeFolders = buckets.filter((b) => Number(b.entry_count || 0) > 0).length;
    const topBucket = buckets.find((b) => Number(b.entry_count || 0) > 0) || null;

    const header = document.createElement('div');
    header.className = 'memory-viz-header';

    const titleWrap = document.createElement('div');
    const titleEl = document.createElement('h4');
    titleEl.className = 'memory-viz-title';
    titleEl.textContent = 'FTS5 Index Distribution by Project Folder';
    const subEl = document.createElement('p');
    subEl.className = 'memory-viz-sub';
    subEl.textContent = 'Indexed SQLite FTS5 content entries across project workspaces. Click a bar to filter.';
    titleWrap.append(titleEl, subEl);

    const stats = document.createElement('div');
    stats.className = 'memory-viz-stats';

    const statTotal = document.createElement('span');
    statTotal.className = 'memory-viz-stat';
    statTotal.append('Total Indexed: ');
    const strongTotal = document.createElement('strong');
    strongTotal.textContent = String(totalIndexed);
    statTotal.appendChild(strongTotal);

    const statFolders = document.createElement('span');
    statFolders.className = 'memory-viz-stat';
    statFolders.append('Active Folders: ');
    const strongFolders = document.createElement('strong');
    strongFolders.textContent = `${activeFolders}/${buckets.length}`;
    statFolders.appendChild(strongFolders);

    stats.append(statTotal, statFolders);
    if (topBucket) {
      const statTop = document.createElement('span');
      statTop.className = 'memory-viz-stat';
      statTop.append('Top: ');
      const strongTop = document.createElement('strong');
      strongTop.textContent = `${topBucket.folder_name} (${topBucket.share_pct}%)`;
      statTop.appendChild(strongTop);
      stats.appendChild(statTop);
    }

    header.append(titleWrap, stats);
    cardEl.appendChild(header);

    if (totalIndexed === 0 || buckets.length === 0) {
      const emptyEl = document.createElement('div');
      emptyEl.className = 'memory-viz-empty';
      emptyEl.textContent =
        'No SQLite FTS5 entries indexed yet. Save a memory fact below or let agents store workspace facts to visualize distribution across project folders.';
      cardEl.appendChild(emptyEl);
      return;
    }

    const d3 = window.d3;
    if (!d3) {
      const fallbackEl = document.createElement('div');
      fallbackEl.className = 'memory-viz-empty';
      fallbackEl.textContent = 'D3 visualization library is unavailable in this environment.';
      cardEl.appendChild(fallbackEl);
      return;
    }

    const chartWrap = document.createElement('div');
    chartWrap.className = 'memory-viz-chart-wrap';
    cardEl.appendChild(chartWrap);

    const tooltip = document.createElement('div');
    tooltip.className = 'memory-viz-tooltip hidden';
    const ttTitle = document.createElement('div');
    ttTitle.className = 'memory-viz-tooltip-title';
    const ttMeta = document.createElement('div');
    ttMeta.className = 'memory-viz-tooltip-meta mono';
    tooltip.append(ttTitle, ttMeta);
    document.body.appendChild(tooltip);

    const palette = ['#4f80e8', '#2a9d8f', '#7a6ff0', '#d9822b', '#4ba3c3', '#8b93a7'];
    const colorScale = d3.scaleOrdinal().domain(buckets.map((b) => memoryBucketKey(b))).range(palette);

    function positionTooltip(clientX, clientY) {
      const pad = 12;
      const rect = tooltip.getBoundingClientRect();
      const left = Math.min(window.innerWidth - rect.width - pad, clientX + 14);
      const top = Math.min(window.innerHeight - rect.height - pad, Math.max(pad, clientY - rect.height / 2));
      tooltip.style.left = `${Math.max(pad, left)}px`;
      tooltip.style.top = `${top}px`;
    }

    function draw() {
      chartWrap.replaceChildren();
      const outerWidth = Math.max(320, Math.floor(chartWrap.clientWidth || cardEl.clientWidth - 32 || 560));
      const longestLabel = buckets.reduce((acc, b) => Math.max(acc, String(b.folder_name || '').length), 8);
      const margin = {
        top: 6,
        right: 78,
        bottom: 26,
        left: Math.min(185, Math.max(96, longestLabel * 7.2 + 16)),
      };
      const rowHeight = 32;
      const innerWidth = Math.max(120, outerWidth - margin.left - margin.right);
      const innerHeight = Math.max(72, buckets.length * rowHeight);
      const totalHeight = innerHeight + margin.top + margin.bottom;

      const svg = d3
        .select(chartWrap)
        .append('svg')
        .attr('width', outerWidth)
        .attr('height', totalHeight)
        .attr('viewBox', `0 0 ${outerWidth} ${totalHeight}`)
        .attr('role', 'img')
        .attr('aria-label', 'SQLite FTS5 indexed entries per project folder');

      const g = svg.append('g').attr('transform', `translate(${margin.left},${margin.top})`);

      const maxCount = Math.max(1, d3.max(buckets, (d) => Number(d.entry_count || 0)) || 1);
      const x = d3.scaleLinear().domain([0, maxCount]).nice().range([0, innerWidth]);
      const y = d3
        .scaleBand()
        .domain(buckets.map((b) => memoryBucketKey(b)))
        .range([0, innerHeight])
        .padding(0.28);

      const tickCount = Math.min(5, Math.max(2, maxCount));
      g.append('g')
        .attr('class', 'memory-viz-grid')
        .attr('transform', `translate(0,${innerHeight})`)
        .call(d3.axisBottom(x).ticks(tickCount).tickSize(-innerHeight).tickFormat(''));

      g.append('g')
        .attr('class', 'memory-viz-axis')
        .attr('transform', `translate(0,${innerHeight})`)
        .call(d3.axisBottom(x).ticks(tickCount).tickFormat(d3.format('d')));

      const bucketByKey = new Map(buckets.map((b) => [memoryBucketKey(b), b]));
      const yAxis = g
        .append('g')
        .attr('class', 'memory-viz-y-axis')
        .call(
          d3
            .axisLeft(y)
            .tickSize(0)
            .tickPadding(8)
            .tickFormat((key) => {
              const b = bucketByKey.get(String(key));
              const raw = b ? String(b.folder_name || b.project_name || '(global)') : String(key);
              return raw.length > 22 ? `${raw.slice(0, 19)}...` : raw;
            }),
        );

      yAxis.selectAll('text').on('click', (_, key) => {
        const b = bucketByKey.get(String(key));
        if (b && onSelectFolder) onSelectFolder(memoryBucketKey(b));
      });

      const bars = g
        .selectAll('rect.memory-viz-bar')
        .data(buckets, (d) => memoryBucketKey(d))
        .enter()
        .append('rect')
        .attr('class', 'memory-viz-bar')
        .attr('x', 0)
        .attr('y', (d) => y(memoryBucketKey(d)) ?? 0)
        .attr('height', Math.max(12, y.bandwidth()))
        .attr('rx', 4)
        .attr('width', (d) => (d.entry_count > 0 ? Math.max(4, x(d.entry_count)) : 0))
        .attr('fill', (d) => colorScale(memoryBucketKey(d)))
        .attr('opacity', (d) => {
          if (!selectedFilterKey) return d.entry_count > 0 ? 0.92 : 0.25;
          return memoryBucketKey(d) === selectedFilterKey ? 1 : 0.34;
        })
        .attr('stroke', (d) => (selectedFilterKey && memoryBucketKey(d) === selectedFilterKey ? 'var(--text-primary)' : 'none'))
        .attr('stroke-width', (d) => (selectedFilterKey && memoryBucketKey(d) === selectedFilterKey ? 1.5 : 0))
        .on('mouseenter', function (event, d) {
          d3.select(this).attr('opacity', 1);
          ttTitle.textContent = `${d.project_name} (${d.folder_name})`;
          ttMeta.replaceChildren();
          const line1 = document.createElement('div');
          line1.textContent = `FTS5 entries: ${d.entry_count} (${d.share_pct}%)`;
          const line2 = document.createElement('div');
          line2.textContent = `Categories: ${d.category_count} · ${Number(d.indexed_chars || 0).toLocaleString()} chars`;
          ttMeta.append(line1, line2);
          tooltip.classList.remove('hidden');
          positionTooltip(event.clientX, event.clientY);
        })
        .on('mousemove', function (event) {
          positionTooltip(event.clientX, event.clientY);
        })
        .on('mouseleave', function (_, d) {
          tooltip.classList.add('hidden');
          const key = memoryBucketKey(d);
          const restOpacity = selectedFilterKey ? (key === selectedFilterKey ? 1 : 0.34) : d.entry_count > 0 ? 0.92 : 0.25;
          d3.select(this).attr('opacity', restOpacity);
        })
        .on('click', (_, d) => {
          if (onSelectFolder) onSelectFolder(memoryBucketKey(d));
        });

      bars.append('title').text((d) => `${d.folder_name}: ${d.entry_count} entries (${d.share_pct}%)`);

      g.selectAll('text.memory-viz-bar-label')
        .data(buckets, (d) => memoryBucketKey(d))
        .enter()
        .append('text')
        .attr('class', 'memory-viz-bar-label')
        .attr('x', (d) => (d.entry_count > 0 ? Math.max(4, x(d.entry_count)) + 6 : 6))
        .attr('y', (d) => (y(memoryBucketKey(d)) ?? 0) + y.bandwidth() / 2 + 4)
        .text((d) => `${d.entry_count} (${d.share_pct}%)`);
    }

    draw();
    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (document.body.contains(chartWrap)) draw();
      });
      ro.observe(chartWrap);
    }

    state.memoryVizCleanup = () => {
      if (ro) ro.disconnect();
      tooltip.remove();
    };
  }

  async function renderAgentEfficiencyCharts(hostEl) {
    if (typeof state.efficiencyVizCleanup === 'function') {
      try {
        state.efficiencyVizCleanup();
      } catch {}
      state.efficiencyVizCleanup = null;
    }
    hostEl.replaceChildren();

    const projects = state.projects || [];
    if (!state.efficiencyProjectId || !projects.some((p) => p.id === state.efficiencyProjectId)) {
      state.efficiencyProjectId = state.activeProjectId || projects[0]?.id || null;
    }

    const card = document.createElement('section');
    card.className = 'efficiency-viz-card';

    const head = document.createElement('div');
    head.className = 'efficiency-viz-head';
    const titleWrap = document.createElement('div');
    const titleEl = document.createElement('h4');
    titleEl.className = 'memory-viz-title';
    titleEl.textContent = 'Agent Efficiency & Telemetry';
    const subEl = document.createElement('p');
    subEl.className = 'memory-viz-sub';
    subEl.textContent = 'Response latency and token usage trends per project to identify the most efficient agent configurations.';
    titleWrap.append(titleEl, subEl);

    const controls = document.createElement('div');
    controls.className = 'efficiency-viz-controls';

    const projSelect = document.createElement('select');
    projSelect.className = 'select-input efficiency-project-select';
    projSelect.setAttribute('aria-label', 'Select project for efficiency charts');
    for (const p of projects) {
      const opt = document.createElement('option');
      opt.value = String(p.id);
      opt.textContent = p.name;
      if (p.id === state.efficiencyProjectId) opt.selected = true;
      projSelect.appendChild(opt);
    }

    const tfGroup = document.createElement('div');
    tfGroup.className = 'segmented';
    tfGroup.setAttribute('role', 'group');
    tfGroup.setAttribute('aria-label', 'Telemetry timeframe');
    [
      { id: '7', label: '7d' },
      { id: '30', label: '30d' },
      { id: 'all', label: 'All' },
    ].forEach((tf) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'seg-btn' + (state.efficiencyDays === tf.id ? ' active' : '');
      b.textContent = tf.label;
      b.addEventListener('click', () => {
        state.efficiencyDays = tf.id;
        void renderAgentEfficiencyCharts(hostEl);
      });
      tfGroup.appendChild(b);
    });

    const metricGroup = document.createElement('div');
    metricGroup.className = 'segmented';
    metricGroup.setAttribute('role', 'group');
    metricGroup.setAttribute('aria-label', 'Chart metric mode');
    [
      { id: 'latency', label: 'Latency' },
      { id: 'tokens', label: 'Tokens' },
    ].forEach((m) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'seg-btn' + (state.efficiencyMetric === m.id ? ' active' : '');
      b.textContent = m.label;
      b.addEventListener('click', () => {
        state.efficiencyMetric = m.id;
        void renderAgentEfficiencyCharts(hostEl);
      });
      metricGroup.appendChild(b);
    });

    const refreshBtn = document.createElement('button');
    refreshBtn.type = 'button';
    refreshBtn.className = 'btn-secondary-sm';
    refreshBtn.textContent = 'Refresh';
    refreshBtn.addEventListener('click', () => void renderAgentEfficiencyCharts(hostEl));

    projSelect.addEventListener('change', () => {
      state.efficiencyProjectId = Number(projSelect.value) || null;
      void renderAgentEfficiencyCharts(hostEl);
    });

    controls.append(projSelect, tfGroup, metricGroup, refreshBtn);
    head.append(titleWrap, controls);
    card.appendChild(head);

    const bodySlot = document.createElement('div');
    const loadingNote = document.createElement('div');
    loadingNote.className = 'efficiency-empty';
    loadingNote.textContent = 'Loading project telemetry...';
    bodySlot.appendChild(loadingNote);
    card.appendChild(bodySlot);
    hostEl.appendChild(card);

    if (!state.efficiencyProjectId) {
      loadingNote.textContent = 'Select or create a project workspace to inspect agent telemetry.';
      return;
    }

    let payload = null;
    try {
      const daysVal = state.efficiencyDays === 'all' ? null : Number(state.efficiencyDays);
      payload = await Bridge.getProjectMetrics(state.efficiencyProjectId, { days: daysVal });
    } catch (err) {
      loadingNote.textContent = err.message || 'Could not load project telemetry.';
      return;
    }
    if (!document.body.contains(hostEl)) return;

    bodySlot.replaceChildren();
    const summary = payload?.summary || {};
    const trends = Array.isArray(payload?.trends) ? payload.trends : [];
    const byBot = Array.isArray(payload?.byBot) ? payload.byBot : [];

    // KPI Strip
    const kpiGrid = document.createElement('div');
    kpiGrid.className = 'efficiency-kpi-grid';
    const best = summary.mostEfficientBot || null;

    const kpis = [
      {
        label: 'Recorded Runs',
        val: String(summary.totalRuns ?? 0),
        sub: `${summary.okRuns ?? 0} ok · ${summary.errorCount ?? 0} err`,
        best: false,
      },
      {
        label: 'Avg / P95 Latency',
        val: `${Number(summary.avgLatencyMs ?? 0).toLocaleString()} ms`,
        sub: `p95 ${Number(summary.p95LatencyMs ?? 0).toLocaleString()} ms`,
        best: false,
      },
      {
        label: 'Total Tokens',
        val: Number(summary.totalTokens ?? 0).toLocaleString(),
        sub: `${Number(summary.totalPromptTokens ?? 0).toLocaleString()}p + ${Number(summary.totalCompletionTokens ?? 0).toLocaleString()}c · ${summary.tokensPerSec ?? 0}/s`,
        best: false,
      },
      {
        label: 'Most Efficient Config',
        val: best ? best.botName : '—',
        sub: best ? `${best.modelId || best.providerLabel} · ${best.avgLatencyMs}ms` : 'No runs recorded',
        best: Boolean(best),
      },
    ];
    for (const k of kpis) {
      const cell = document.createElement('div');
      cell.className = 'efficiency-kpi-cell';
      const lbl = document.createElement('div');
      lbl.className = 'efficiency-kpi-label';
      lbl.textContent = k.label;
      const val = document.createElement('div');
      val.className = 'efficiency-kpi-val mono' + (k.best ? ' is-best' : '');
      val.textContent = k.val;
      const sub = document.createElement('div');
      sub.className = 'efficiency-kpi-sub mono';
      sub.textContent = k.sub;
      cell.append(lbl, val, sub);
      kpiGrid.appendChild(cell);
    }
    bodySlot.appendChild(kpiGrid);

    if (trends.length === 0) {
      const empty = document.createElement('div');
      empty.className = 'efficiency-empty';
      empty.textContent =
        'No agent runs recorded for this project and timeframe yet. Send a prompt, run Bulk Process, or trigger a routine to plot real latency and token trends.';
      bodySlot.appendChild(empty);
      return;
    }

    const d3 = window.d3;
    if (!d3) {
      const noD3 = document.createElement('div');
      noD3.className = 'efficiency-empty';
      noD3.textContent = 'D3 visualization library is unavailable.';
      bodySlot.appendChild(noD3);
      return;
    }

    // Trend block
    const trendBlock = document.createElement('div');
    trendBlock.className = 'efficiency-chart-block';
    const trendHdr = document.createElement('div');
    trendHdr.className = 'efficiency-chart-header';
    const trendTitle = document.createElement('span');
    trendTitle.textContent =
      state.efficiencyMetric === 'latency'
        ? `Response Latency Trend (${trends.length} run${trends.length === 1 ? '' : 's'})`
        : 'Token Usage Trend per Run (Prompt vs Completion)';
    trendHdr.appendChild(trendTitle);

    if (state.efficiencyMetric === 'tokens') {
      const legend = document.createElement('span');
      legend.className = 'efficiency-legend mono';
      const pLeg = document.createElement('span');
      pLeg.className = 'efficiency-legend-item';
      const pSw = document.createElement('span');
      pSw.className = 'efficiency-legend-swatch';
      pSw.style.background = '#4f80e8';
      pLeg.append(pSw, 'Prompt');
      const cLeg = document.createElement('span');
      cLeg.className = 'efficiency-legend-item';
      const cSw = document.createElement('span');
      cSw.className = 'efficiency-legend-swatch';
      cSw.style.background = '#34d399';
      cLeg.append(cSw, 'Completion');
      legend.append(pLeg, cLeg);
      trendHdr.appendChild(legend);
    }

    const trendBox = document.createElement('div');
    trendBox.className = 'efficiency-chart-box';
    trendBlock.append(trendHdr, trendBox);
    bodySlot.appendChild(trendBlock);

    // Config Ranking block
    let rankBox = null;
    let hoverHint = null;
    if (byBot.length > 0) {
      const rankBlock = document.createElement('div');
      rankBlock.className = 'efficiency-chart-block';
      rankBlock.style.marginTop = '12px';
      const rankHdr = document.createElement('div');
      rankHdr.className = 'efficiency-chart-header';
      const rankTitle = document.createElement('span');
      rankTitle.textContent = 'Agent Configuration Comparison (Ranked by Efficiency)';
      hoverHint = document.createElement('span');
      hoverHint.className = 'mono';
      hoverHint.textContent = '★ Highest efficiency ranked first';
      rankHdr.append(rankTitle, hoverHint);
      rankBox = document.createElement('div');
      rankBox.className = 'efficiency-chart-box';
      rankBlock.append(rankHdr, rankBox);
      bodySlot.appendChild(rankBlock);
    }

    const tooltip = document.createElement('div');
    tooltip.className = 'efficiency-tooltip hidden';
    const ttBot = document.createElement('div');
    ttBot.style.fontWeight = '600';
    const ttModel = document.createElement('div');
    ttModel.className = 'mono';
    ttModel.style.fontSize = '10px';
    ttModel.style.color = 'var(--text-muted)';
    const ttMetrics = document.createElement('div');
    ttMetrics.className = 'mono';
    ttMetrics.style.marginTop = '4px';
    ttMetrics.style.fontSize = '10.5px';
    tooltip.append(ttBot, ttModel, ttMetrics);
    document.body.appendChild(tooltip);

    function positionTooltip(clientX, clientY) {
      const pad = 12;
      const rect = tooltip.getBoundingClientRect();
      const left = Math.min(window.innerWidth - rect.width - pad, clientX + 14);
      const top = Math.min(window.innerHeight - rect.height - pad, Math.max(pad, clientY - rect.height / 2));
      tooltip.style.left = `${Math.max(pad, left)}px`;
      tooltip.style.top = `${top}px`;
    }

    function drawCharts() {
      trendBox.replaceChildren();
      const outerW = Math.max(320, Math.floor(trendBox.clientWidth || card.clientWidth - 36 || 560));
      const isDark = document.documentElement.getAttribute('data-theme') !== 'light';
      const axisMuted = isDark ? '#8b909d' : '#666a75';
      const gridStroke = isDark ? 'rgba(255,255,255,0.08)' : 'rgba(28,29,33,0.08)';
      const primaryColor = isDark ? '#5b8af5' : '#325dc8';
      const primaryFill = isDark ? 'rgba(91,138,245,0.16)' : 'rgba(50,93,200,0.12)';
      const greenColor = isDark ? '#34d399' : '#16a34a';
      const errColor = isDark ? '#f87171' : '#dc2626';
      const trackFill = isDark ? 'rgba(255,255,255,0.05)' : 'rgba(28,29,33,0.06)';
      const textPrimary = isDark ? '#e4e5e9' : '#1c1d21';

      // Chart 1: Chronological Trend
      const tHeight = 200;
      const tm = { top: 14, right: 16, bottom: 26, left: 52 };
      const iw = Math.max(120, outerW - tm.left - tm.right);
      const ih = Math.max(80, tHeight - tm.top - tm.bottom);

      const svg1 = d3.select(trendBox).append('svg').attr('viewBox', `0 0 ${outerW} ${tHeight}`).attr('width', outerW).attr('height', tHeight);
      const g1 = svg1.append('g').attr('transform', `translate(${tm.left},${tm.top})`);

      const maxVal =
        state.efficiencyMetric === 'latency'
          ? Math.max(50, d3.max(trends, (d) => d.latencyMs) || 100)
          : Math.max(20, d3.max(trends, (d) => d.totalTokens) || 100);
      const yScale = d3.scaleLinear().domain([0, maxVal * 1.14]).nice().range([ih, 0]);

      g1.append('g')
        .call(d3.axisLeft(yScale).ticks(4).tickSize(-iw).tickFormat(() => ''))
        .call((s) => s.select('.domain').remove())
        .selectAll('line')
        .attr('stroke', gridStroke)
        .attr('stroke-dasharray', '2,3');

      g1.append('g')
        .call(
          d3.axisLeft(yScale).ticks(4).tickFormat((v) => {
            const num = Number(v);
            if (state.efficiencyMetric === 'latency') {
              return num >= 1000 ? `${(num / 1000).toFixed(1)}s` : `${Math.round(num)}ms`;
            }
            return num >= 1000 ? `${(num / 1000).toFixed(1)}k` : `${Math.round(num)}`;
          }),
        )
        .call((s) => s.select('.domain').attr('stroke', gridStroke))
        .call((s) => s.selectAll('.tick line').attr('stroke', gridStroke))
        .selectAll('text')
        .attr('fill', axisMuted)
        .style('font-size', '10px')
        .style('font-family', 'JetBrains Mono, ui-monospace, monospace');

      const xScale = d3
        .scaleLinear()
        .domain([0, Math.max(1, trends.length - 1)])
        .range([trends.length === 1 ? iw / 2 : 6, trends.length === 1 ? iw / 2 : iw - 6]);

      const tickIndices =
        trends.length <= 5
          ? trends.map((_, i) => i)
          : Array.from(new Set([0, Math.floor((trends.length - 1) * 0.33), Math.floor((trends.length - 1) * 0.66), trends.length - 1]));
      const gx = g1.append('g').attr('transform', `translate(0,${ih})`);
      gx.append('line').attr('x1', 0).attr('x2', iw).attr('stroke', gridStroke);
      for (const idx of tickIndices) {
        const pt = trends[idx];
        if (!pt) continue;
        gx.append('text')
          .attr('x', xScale(idx))
          .attr('y', 16)
          .attr('text-anchor', idx === 0 ? 'start' : idx === trends.length - 1 ? 'end' : 'middle')
          .attr('fill', axisMuted)
          .style('font-size', '10px')
          .style('font-family', 'JetBrains Mono, ui-monospace, monospace')
          .text(String(pt.label || '').slice(0, 11));
      }

      if (state.efficiencyMetric === 'latency') {
        const avgMs = Number(summary.avgLatencyMs || 0);
        if (avgMs > 0) {
          const avgY = yScale(avgMs);
          g1.append('line')
            .attr('x1', 0)
            .attr('x2', iw)
            .attr('y1', avgY)
            .attr('y2', avgY)
            .attr('stroke', greenColor)
            .attr('stroke-opacity', 0.65)
            .attr('stroke-dasharray', '4,4');
          g1.append('text')
            .attr('x', iw - 4)
            .attr('y', Math.max(10, avgY - 4))
            .attr('text-anchor', 'end')
            .attr('fill', greenColor)
            .style('font-size', '10px')
            .style('font-family', 'JetBrains Mono, ui-monospace, monospace')
            .text(`avg ${avgMs}ms`);
        }

        if (trends.length > 1) {
          const area = d3
            .area()
            .x((_, i) => xScale(i))
            .y0(ih)
            .y1((d) => yScale(d.latencyMs))
            .curve(d3.curveMonotoneX);
          const line = d3
            .line()
            .x((_, i) => xScale(i))
            .y((d) => yScale(d.latencyMs))
            .curve(d3.curveMonotoneX);
          g1.append('path').datum(trends).attr('d', area).attr('fill', primaryFill);
          g1.append('path').datum(trends).attr('d', line).attr('fill', 'none').attr('stroke', primaryColor).attr('stroke-width', 2);
        }

        g1.selectAll('circle.run-dot')
          .data(trends)
          .enter()
          .append('circle')
          .attr('cx', (_, i) => xScale(i))
          .attr('cy', (d) => yScale(d.latencyMs))
          .attr('r', trends.length > 40 ? 2.5 : 3.5)
          .attr('fill', (d) => (d.status === 'error' ? errColor : primaryColor))
          .attr('stroke', isDark ? '#141519' : '#ffffff')
          .attr('stroke-width', 1.2);
      } else {
        const barX = d3.scaleBand().domain(trends.map((_, i) => i)).range([0, iw]).padding(0.24);
        const bw = Math.max(3, Math.min(28, barX.bandwidth() || 10));
        const groups = g1
          .selectAll('g.tok-bar')
          .data(trends)
          .enter()
          .append('g')
          .attr('transform', (_, i) => {
            const cx = trends.length === 1 ? iw / 2 - bw / 2 : (barX(i) || 0) + (barX.bandwidth() - bw) / 2;
            return `translate(${cx},0)`;
          });

        groups
          .append('rect')
          .attr('x', 0)
          .attr('y', (d) => yScale(d.promptTokens))
          .attr('width', bw)
          .attr('height', (d) => Math.max(0, ih - yScale(d.promptTokens)))
          .attr('fill', primaryColor)
          .attr('opacity', 0.85);

        groups
          .append('rect')
          .attr('x', 0)
          .attr('y', (d) => yScale(d.promptTokens + d.completionTokens))
          .attr('width', bw)
          .attr('height', (d) => Math.max(0, yScale(d.promptTokens) - yScale(d.promptTokens + d.completionTokens)))
          .attr('rx', 1.5)
          .attr('fill', (d) => (d.status === 'error' ? errColor : greenColor))
          .attr('opacity', 0.92);
      }

      const crosshair = g1
        .append('line')
        .attr('y1', 0)
        .attr('y2', ih)
        .attr('stroke', axisMuted)
        .attr('stroke-width', 1)
        .attr('stroke-dasharray', '2,2')
        .style('display', 'none');

      g1.append('rect')
        .attr('width', iw)
        .attr('height', ih)
        .attr('fill', 'transparent')
        .style('cursor', 'crosshair')
        .on('mousemove', function (event) {
          const [mx] = d3.pointer(event, this);
          let idx = 0;
          if (trends.length > 1) {
            idx =
              state.efficiencyMetric === 'tokens'
                ? Math.max(0, Math.min(trends.length - 1, Math.floor((mx / iw) * trends.length)))
                : Math.max(0, Math.min(trends.length - 1, Math.round(xScale.invert(mx))));
          }
          const pt = trends[idx];
          if (!pt) return;
          const cx = state.efficiencyMetric === 'tokens' ? ((idx + 0.5) / trends.length) * iw : xScale(idx);
          crosshair.attr('x1', cx).attr('x2', cx).style('display', null);
          ttBot.textContent = `${pt.botName} (${pt.status})`;
          ttModel.textContent = `${pt.modelId || pt.providerLabel || 'auto'} · ${pt.source} · ${pt.label}`;
          ttMetrics.textContent = `${pt.latencyMs.toLocaleString()} ms · ${pt.promptTokens}p + ${pt.completionTokens}c = ${pt.totalTokens} tok${pt.tokensEstimated ? ' (est.)' : ''}`;
          tooltip.classList.remove('hidden');
          positionTooltip(event.clientX, event.clientY);
        })
        .on('mouseleave', () => {
          crosshair.style('display', 'none');
          tooltip.classList.add('hidden');
        });

      // Chart 2: Ranked Agent Configurations
      if (rankBox && byBot.length > 0) {
        rankBox.replaceChildren();
        const rowH = 38;
        const rm = { top: 8, right: 128, bottom: 10, left: 148 };
        const rw = Math.max(80, outerW - rm.left - rm.right);
        const rh = rm.top + rm.bottom + byBot.length * rowH;

        const svg2 = d3.select(rankBox).append('svg').attr('viewBox', `0 0 ${outerW} ${rh}`).attr('width', outerW).attr('height', rh);
        const g2 = svg2.append('g').attr('transform', `translate(${rm.left},${rm.top})`);

        const maxM =
          state.efficiencyMetric === 'latency'
            ? Math.max(50, d3.max(byBot, (d) => d.avgLatencyMs) || 100)
            : Math.max(20, d3.max(byBot, (d) => d.avgTotalTokens) || 100);
        const rx = d3.scaleLinear().domain([0, maxM * 1.08]).range([0, rw]);
        const ry = d3.scaleBand().domain(byBot.map((b) => b.configKey)).range([0, byBot.length * rowH]).padding(0.28);
        const barH = Math.max(10, Math.min(18, ry.bandwidth()));

        const rRows = g2
          .selectAll('g.cfg-row')
          .data(byBot)
          .enter()
          .append('g')
          .attr('transform', (d) => `translate(0,${ry(d.configKey) || 0})`)
          .style('cursor', 'pointer')
          .on('mouseenter', (_ev, d) => {
            if (hoverHint) {
              hoverHint.textContent = `${d.botName}: ${d.runs} runs · ${d.avgLatencyMs}ms avg · ${d.avgTotalTokens} tok/run · ${d.tokensPerSec} tok/s`;
            }
          })
          .on('mouseleave', () => {
            if (hoverHint) hoverHint.textContent = '★ Highest efficiency ranked first';
          });

        rRows.append('rect').attr('x', 0).attr('y', 4).attr('width', rw).attr('height', barH).attr('rx', 4).attr('fill', trackFill);
        rRows
          .append('rect')
          .attr('x', 0)
          .attr('y', 4)
          .attr('width', (d) => Math.max(4, rx(state.efficiencyMetric === 'latency' ? d.avgLatencyMs : d.avgTotalTokens)))
          .attr('height', barH)
          .attr('rx', 4)
          .attr('fill', (d) => (d.isMostEfficient ? greenColor : primaryColor))
          .attr('opacity', 0.9);

        rRows
          .append('text')
          .attr('x', -10)
          .attr('y', 11)
          .attr('text-anchor', 'end')
          .attr('fill', textPrimary)
          .style('font-size', '11.5px')
          .style('font-weight', '600')
          .text((d) => (d.botName.length > 18 ? `${d.botName.slice(0, 17)}…` : d.botName));

        rRows
          .append('text')
          .attr('x', -10)
          .attr('y', 23)
          .attr('text-anchor', 'end')
          .attr('fill', (d) => (d.isMostEfficient ? greenColor : axisMuted))
          .style('font-size', '9.5px')
          .style('font-family', 'JetBrains Mono, ui-monospace, monospace')
          .text((d) => {
            const mt = d.modelId || d.providerLabel || 'auto';
            const tr = mt.length > 19 ? `${mt.slice(0, 18)}…` : mt;
            return d.isMostEfficient ? `★ ${tr}` : tr;
          });

        rRows
          .append('text')
          .attr('x', rw + 10)
          .attr('y', 16)
          .attr('text-anchor', 'start')
          .attr('fill', textPrimary)
          .style('font-size', '10.5px')
          .style('font-family', 'JetBrains Mono, ui-monospace, monospace')
          .text((d) =>
            state.efficiencyMetric === 'latency'
              ? `${d.avgLatencyMs}ms · ${d.avgTotalTokens}t`
              : `${d.avgTotalTokens} tok · ${d.tokensPerSec}/s`,
          );
      }
    }

    drawCharts();
    let ro = null;
    if (typeof ResizeObserver !== 'undefined') {
      ro = new ResizeObserver(() => {
        if (document.body.contains(trendBox)) drawCharts();
      });
      ro.observe(trendBox);
    }

    state.efficiencyVizCleanup = () => {
      if (ro) ro.disconnect();
      tooltip.remove();
    };
  }

  async function renderMemoryTab(pane) {
    const sec = document.createElement('section');
    sec.className = 'pane-section';
    const title = document.createElement('h3');
    title.className = 'pane-title';
    title.textContent = 'Long-Term Semantic Memory (SQLite FTS5)';
    sec.appendChild(title);

    const vizCard = document.createElement('div');
    vizCard.className = 'memory-viz-card';
    sec.appendChild(vizCard);

    const efficiencyHost = document.createElement('div');
    sec.appendChild(efficiencyHost);

    const filterBar = document.createElement('div');
    filterBar.className = 'memory-filter-bar hidden';
    const filterLabel = document.createElement('span');
    filterLabel.className = 'mono';
    const clearFilterBtn = document.createElement('button');
    clearFilterBtn.type = 'button';
    clearFilterBtn.className = 'btn-link-sm';
    clearFilterBtn.textContent = 'Show All Folders';
    filterBar.append(filterLabel, clearFilterBtn);
    sec.appendChild(filterBar);

    const searchRow = document.createElement('div');
    searchRow.className = 'card-actions';
    searchRow.style.marginBottom = '10px';
    const inSearch = document.createElement('input');
    inSearch.className = 'text-input';
    inSearch.placeholder = 'Search memories via FTS5 BM25...';
    const btnSearch = document.createElement('button');
    btnSearch.type = 'button';
    btnSearch.className = 'btn-secondary-sm';
    btnSearch.textContent = 'Search';
    searchRow.append(inSearch, btnSearch);
    sec.appendChild(searchRow);

    const addForm = document.createElement('form');
    const g = document.createElement('div');
    g.className = 'form-grid';
    const inFact = document.createElement('input');
    inFact.className = 'text-input';
    inFact.required = true;
    inFact.placeholder = 'Remember a fact, preference, or architecture rule...';
    const inCat = document.createElement('input');
    inCat.className = 'text-input';
    inCat.value = 'general';
    inCat.placeholder = 'Category';
    const selFolder = document.createElement('select');
    selFolder.className = 'select-input';
    selFolder.setAttribute('aria-label', 'Target project folder');
    const optGlobal = document.createElement('option');
    optGlobal.value = 'global';
    optGlobal.textContent = '(global) — Unassigned';
    selFolder.appendChild(optGlobal);
    for (const p of state.projects || []) {
      const opt = document.createElement('option');
      opt.value = String(p.id);
      opt.textContent = `${p.folder_name} (${p.name})`;
      selFolder.appendChild(opt);
    }
    selFolder.value = state.activeProjectId ? String(state.activeProjectId) : 'global';

    g.append(inFact, inCat, selFolder);
    const addBtn = document.createElement('button');
    addBtn.type = 'submit';
    addBtn.className = 'btn-primary-xs';
    addBtn.style.marginTop = '8px';
    addBtn.textContent = 'Save Fact';
    addForm.append(g, addBtn);
    sec.appendChild(addForm);
    const searchHistoryCard = document.createElement('div');
    searchHistoryCard.className = 'search-history-card';
    const shHead = document.createElement('div');
    shHead.className = 'search-history-head';
    const shTitle = document.createElement('div');
    shTitle.className = 'pane-subtitle';
    shTitle.textContent = 'Search History';
    const shControls = document.createElement('div');
    shControls.className = 'search-history-controls';
    const shRange = document.createElement('select');
    shRange.className = 'select-input term-prune-select';
    shRange.setAttribute('aria-label', 'Delete old search history timeframe');
    [
      { val: '1', label: 'Older than 24h' },
      { val: '7', label: 'Older than 7 days' },
      { val: '30', label: 'Older than 30 days' },
      { val: 'all', label: 'All search history' },
    ].forEach((opt) => {
      const o = document.createElement('option');
      o.value = opt.val;
      o.textContent = opt.label;
      if (opt.val === '7') o.selected = true;
      shRange.appendChild(o);
    });
    const shPruneBtn = document.createElement('button');
    shPruneBtn.type = 'button';
    shPruneBtn.className = 'btn-danger-xs';
    shPruneBtn.textContent = 'Delete Old';
    shControls.append(shRange, shPruneBtn);
    shHead.append(shTitle, shControls);
    const shList = document.createElement('div');
    shList.className = 'search-history-list';
    searchHistoryCard.append(shHead, shList);
    sec.appendChild(searchHistoryCard);

    pane.appendChild(sec);

    const listWrap = document.createElement('div');
    listWrap.className = 'list-stack';
    pane.appendChild(listWrap);

    function syncFilterBar() {
      if (!state.memoryFolderFilter) {
        filterBar.classList.add('hidden');
        return;
      }
      const buckets = state.memoryDistribution?.buckets || [];
      const matched = buckets.find((b) => memoryBucketKey(b) === state.memoryFolderFilter);
      const labelText = matched ? `${matched.folder_name} (${matched.project_name})` : state.memoryFolderFilter;
      filterLabel.textContent = `Filtered to folder: ${labelText}`;
      filterBar.classList.remove('hidden');
    }

    async function loadSearchHistory() {
      try {
        const res = await Bridge.listSearchHistory({ limit: 40 });
        state.searchHistory = res.entries || [];
      } catch {
        state.searchHistory = [];
      }
      shList.replaceChildren();
      if (state.searchHistory.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'muted-note';
        empty.textContent = 'No saved search history.';
        shList.appendChild(empty);
        return;
      }
      for (const item of state.searchHistory) {
        const row = document.createElement('div');
        row.className = 'search-history-row';
        const qBtn = document.createElement('button');
        qBtn.type = 'button';
        qBtn.className = 'search-history-query-btn';
        const qText = document.createElement('span');
        qText.className = 'search-history-query-text';
        qText.textContent = item.query;
        const qMeta = document.createElement('span');
        qMeta.className = 'search-history-meta mono';
        const stamp = String(item.created_at || '').slice(0, 16).replace('T', ' ');
        qMeta.textContent = `${item.scope} · ${item.result_count} hits · ${stamp}`;
        qBtn.append(qText, qMeta);
        qBtn.addEventListener('click', () => {
          inSearch.value = item.query;
          void loadMemories(item.query);
        });
        const delEntryBtn = document.createElement('button');
        delEntryBtn.type = 'button';
        delEntryBtn.className = 'row-icon-btn danger-icon';
        delEntryBtn.title = 'Delete this search entry';
        delEntryBtn.setAttribute('aria-label', `Delete search "${item.query}"`);
        delEntryBtn.textContent = '×';
        delEntryBtn.addEventListener('click', async () => {
          await Bridge.deleteSearchHistoryEntry(item.id);
          await loadSearchHistory();
        });
        row.append(qBtn, delEntryBtn);
        shList.appendChild(row);
      }
    }

        shPruneBtn.addEventListener('click', async () => {
      try {
        const mode = shRange.value;
        const opts = mode === 'all' ? { clearAll: true } : { olderThanDays: Number(mode) };
        const res = await Bridge.pruneSearchHistory(opts);
        await loadSearchHistory();
        if (res.deletedCount > 0) playUiSound('delete');
        showToast(
          res.deletedCount > 0
            ? `Deleted ${res.deletedCount} old search history entry(s).`
            : 'No search history entries matched that age range.',
        );
      } catch (err) {
        playUiSound('error');
        showToast(err.message || 'Could not delete old search history.', true);
      }
    });

    async function loadMemories(q) {
      const pidArg =
        state.memoryFolderFilter === 'global'
          ? 0
          : state.memoryFolderFilter
          ? Number(state.memoryFolderFilter)
          : null;
      const data = await Bridge.searchMemories(q || '', pidArg);
      state.memories = data.memories || [];
      state.memoryCount = data.total ?? state.memories.length;
      state.memoryDistribution = data.distribution || (await Bridge.getMemoryDistribution());
      renderInspector();
      syncFilterBar();
      renderMemoryDistributionChart(vizCard, state.memoryDistribution, state.memoryFolderFilter, (clickedKey) => {
        state.memoryFolderFilter = state.memoryFolderFilter === clickedKey ? '' : clickedKey;
        void loadMemories(inSearch.value.trim());
      });
      if (q) void loadSearchHistory();

      listWrap.replaceChildren();
      if (state.memories.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'muted-note';
        empty.textContent = 'No stored memories match this query or folder filter.';
        listWrap.appendChild(empty);
        return;
      }
      for (const m of state.memories) {
        const card = document.createElement('div');
        card.className = 'entity-card';
        const row = document.createElement('div');
        row.className = 'entity-row';
        const left = document.createElement('div');
        const txt = document.createElement('div');
        txt.textContent = m.fact;
        const meta = document.createElement('div');
        meta.className = 'muted-note mono';
        meta.textContent = `${m.category} · ${m.folder_name || '(global)'} · #${m.id}`;
        left.append(txt, meta);
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'btn-danger-sm';
        del.textContent = 'Delete';
        del.addEventListener('click', async () => {
          await Bridge.deleteMemory(m.id);
          playUiSound('delete');
          await loadMemories(inSearch.value.trim());
        });
        row.append(left, del);
        card.appendChild(row);
        listWrap.appendChild(card);
      }
    }

    clearFilterBtn.addEventListener('click', () => {
      state.memoryFolderFilter = '';
      void loadMemories(inSearch.value.trim());
    });
    btnSearch.addEventListener('click', () => void loadMemories(inSearch.value.trim()));
    inSearch.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        void loadMemories(inSearch.value.trim());
      }
    });
    addForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const chosenProjectId = selFolder.value === 'global' ? null : Number(selFolder.value);
      await Bridge.addMemory(inFact.value.trim(), inCat.value.trim() || 'general', chosenProjectId);
      inFact.value = '';
      playUiSound('success');
      await loadMemories(inSearch.value.trim());
    });

    await Promise.all([loadMemories(''), loadSearchHistory(), renderAgentEfficiencyCharts(efficiencyHost)]);
  }

  function renderGeneralTab(pane) {
    // Essential Appearance, Token Limit, Local AI Limits & Workspace Backup
    const genSec = document.createElement('section');
    genSec.className = 'pane-section';
    const gt = document.createElement('h3');
    gt.className = 'pane-title';
    gt.textContent = 'General Preferences';

    // Appearance (Dark / Light Theme) Segmented Control
    const themeCard = document.createElement('div');
    themeCard.className = 'general-control-card';
    const themeCopy = document.createElement('div');
    themeCopy.className = 'guardrail-copy';
    const themeLbl = document.createElement('span');
    themeLbl.className = 'control-label';
    themeLbl.textContent = 'Appearance';
    const themeSub = document.createElement('div');
    themeSub.className = 'control-sub';
    themeSub.textContent = 'Switch between Dark Mode and Light Mode across the workspace.';
    themeCopy.append(themeLbl, themeSub);

    const themeSeg = document.createElement('div');
    themeSeg.className = 'segmented';
    themeSeg.setAttribute('role', 'group');
    themeSeg.setAttribute('aria-label', 'Appearance theme');

    const btnDark = document.createElement('button');
    btnDark.id = 'seg-theme-dark';
    btnDark.type = 'button';
    btnDark.className = 'seg-btn' + (state.settings.theme !== 'light' ? ' active' : '');
    btnDark.textContent = 'Dark';

    const btnLight = document.createElement('button');
    btnLight.id = 'seg-theme-light';
    btnLight.type = 'button';
    btnLight.className = 'seg-btn' + (state.settings.theme === 'light' ? ' active' : '');
    btnLight.textContent = 'Light';

    const setThemeMode = async (mode) => {
      applyTheme(mode);
      try {
        state.settings = await Bridge.updateSettings({ theme: mode });
        applyAppearance(state.settings);
      } catch (err) {
        showToast(err.message || 'Could not save theme preference.', true);
      }
    };
    btnDark.addEventListener('click', () => setThemeMode('dark'));
    btnLight.addEventListener('click', () => setThemeMode('light'));
    themeSeg.append(btnDark, btnLight);
    themeCard.append(themeCopy, themeSeg);

    // Workspace Background Card
    const bgCard = document.createElement('div');
    bgCard.className = 'general-control-card appearance-stack-card';
    const bgCopy = document.createElement('div');
    bgCopy.className = 'guardrail-copy';
    const bgLbl = document.createElement('span');
    bgLbl.className = 'control-label';
    bgLbl.textContent = 'Workspace Background';
    const bgSub = document.createElement('div');
    bgSub.className = 'control-sub';
    bgSub.textContent = 'Choose a canvas backdrop preset or pick your own custom background color.';
    bgCopy.append(bgLbl, bgSub);

    const bgOptions = [
      { id: 'default', label: 'Default', preview: 'linear-gradient(135deg, #121316 50%, #f7f6f2 50%)' },
      { id: 'midnight', label: 'Midnight', preview: 'linear-gradient(135deg, #0c1322, #1e3a6d)' },
      { id: 'emerald', label: 'Forest', preview: 'linear-gradient(135deg, #0c1613, #1e4d3a)' },
      { id: 'warm', label: 'Warm Paper', preview: 'linear-gradient(135deg, #171311, #78563a)' },
      { id: 'grid', label: 'Dot Grid', preview: 'radial-gradient(#7b86a2 1.2px, #16181f 1.2px)' },
      { id: 'custom', label: 'Custom Color', preview: state.settings.workspace_bg_color || '#121316' },
    ];
    const currentBg = state.settings.workspace_bg || 'default';
    const bgGrid = document.createElement('div');
    bgGrid.className = 'bg-swatch-grid';

    const customColorRow = document.createElement('div');
    customColorRow.className = 'custom-color-row' + (currentBg === 'custom' ? '' : ' hidden');
    const customColorLbl = document.createElement('label');
    customColorLbl.setAttribute('for', 'input-custom-bg-color');
    customColorLbl.className = 'control-sub';
    customColorLbl.style.margin = '0';
    customColorLbl.textContent = 'Custom color:';
    const customColorInput = document.createElement('input');
    customColorInput.id = 'input-custom-bg-color';
    customColorInput.type = 'color';
    customColorInput.className = 'custom-color-input';
    customColorInput.value = /^#[0-9a-fA-F]{6}$/.test(state.settings.workspace_bg_color || '')
      ? state.settings.workspace_bg_color
      : '#121316';
    const customColorHex = document.createElement('span');
    customColorHex.className = 'muted-note mono';
    customColorHex.textContent = customColorInput.value;

    customColorInput.addEventListener('input', () => {
      customColorHex.textContent = customColorInput.value.toLowerCase();
      applyAppearance({ ...state.settings, workspace_bg: 'custom', workspace_bg_color: customColorInput.value });
    });
    customColorInput.addEventListener('change', async () => {
      try {
        state.settings = await Bridge.updateSettings({
          workspace_bg: 'custom',
          workspace_bg_color: customColorInput.value,
        });
        applyAppearance(state.settings);
        showToast(`Saved custom background (${state.settings.workspace_bg_color}).`);
      } catch (err) {
        showToast(err.message || 'Could not save custom background.', true);
      }
    });
    customColorRow.append(customColorLbl, customColorInput, customColorHex);

    bgOptions.forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bg-swatch-btn' + (currentBg === opt.id ? ' active' : '');
      const dot = document.createElement('span');
      dot.className = 'bg-swatch-dot';
      dot.style.background = opt.preview;
      if (opt.id === 'grid') dot.style.backgroundSize = '5px 5px';
      const txt = document.createElement('span');
      txt.textContent = opt.label;
      btn.append(dot, txt);
      btn.addEventListener('click', async () => {
        applyAppearance({ ...state.settings, workspace_bg: opt.id });
        try {
          state.settings = await Bridge.updateSettings({ workspace_bg: opt.id });
          applyAppearance(state.settings);
          renderModalTab();
        } catch (err) {
          showToast(err.message || 'Could not save background preset.', true);
        }
      });
      bgGrid.appendChild(btn);
    });
    bgCard.append(bgCopy, bgGrid, customColorRow);

    // Typography & Font Card
    const fontCard = document.createElement('div');
    fontCard.className = 'general-control-card appearance-stack-card';
    const fontCopy = document.createElement('div');
    fontCopy.className = 'guardrail-copy';
    const fontLbl = document.createElement('span');
    fontLbl.className = 'control-label';
    fontLbl.textContent = 'Workspace Font';
    const fontSub = document.createElement('div');
    fontSub.className = 'control-sub';
    fontSub.textContent = 'Select the primary typeface used across chats, sidebar, and editors.';
    fontCopy.append(fontLbl, fontSub);

    const fontOptions = [
      { id: 'default', label: 'Botverse Default', sample: 'DM Sans · Jakarta', css: "'DM Sans', system-ui, sans-serif" },
      { id: 'inter', label: 'Inter', sample: 'Clean UI Sans', css: "'Inter', system-ui, sans-serif" },
      { id: 'space', label: 'Space Grotesk', sample: 'Modern Technical', css: "'Space Grotesk', system-ui, sans-serif" },
      { id: 'serif', label: 'Editorial Serif', sample: 'Newsreader Serif', css: "'Newsreader', Georgia, serif" },
      { id: 'mono', label: 'JetBrains Mono', sample: 'Code Monospace', css: "'JetBrains Mono', monospace" },
      { id: 'system', label: 'System UI', sample: 'Native OS Font', css: 'system-ui, -apple-system, sans-serif' },
    ];
    const currentFont = state.settings.font_family || 'default';
    const fontGrid = document.createElement('div');
    fontGrid.className = 'font-option-grid';
    fontOptions.forEach((opt) => {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'font-option-btn' + (currentFont === opt.id ? ' active' : '');
      btn.style.fontFamily = opt.css;
      const nameEl = document.createElement('span');
      nameEl.className = 'font-option-name';
      nameEl.textContent = opt.label;
      const sampleEl = document.createElement('span');
      sampleEl.className = 'font-option-sample';
      sampleEl.textContent = opt.sample;
      btn.append(nameEl, sampleEl);
      btn.addEventListener('click', async () => {
        applyAppearance({ ...state.settings, font_family: opt.id });
        try {
          state.settings = await Bridge.updateSettings({ font_family: opt.id });
          applyAppearance(state.settings);
          renderModalTab();
          showToast(`Workspace font set to ${opt.label}.`);
        } catch (err) {
          showToast(err.message || 'Could not save font setting.', true);
        }
      });
      fontGrid.appendChild(btn);
    });
    fontCard.append(fontCopy, fontGrid);

    const tokenCard = document.createElement('div');
    tokenCard.className = 'token-slider-wrap';
    const tokenHead = document.createElement('div');
    tokenHead.className = 'token-slider-head';
    const tokenLbl = document.createElement('label');
    tokenLbl.setAttribute('for', 'range-max-output-tokens');
    tokenLbl.className = 'control-label';
    tokenLbl.textContent = 'Default Max Token Limit';
    const formatTokenValue = (v) => (v > 0 ? `${v.toLocaleString()} tokens` : 'Auto (Model Default)');
    const currentTokens = Math.max(0, Math.min(16384, Number(state.settings.max_output_tokens || 0)));
    const tokenReadout = document.createElement('span');
    tokenReadout.className = 'token-slider-value mono';
    tokenReadout.textContent = formatTokenValue(currentTokens);
    tokenHead.append(tokenLbl, tokenReadout);

    const tokenSub = document.createElement('div');
    tokenSub.className = 'control-sub';
    tokenSub.textContent = 'Sets the default maximum response length for agents (used when a connection is set to Auto).';

    const tokenSlider = document.createElement('input');
    tokenSlider.id = 'range-max-output-tokens';
    tokenSlider.type = 'range';
    tokenSlider.className = 'token-slider-input';
    tokenSlider.min = '0';
    tokenSlider.max = '16384';
    tokenSlider.step = '256';
    tokenSlider.value = String(currentTokens);

    const tokenTicks = document.createElement('div');
    tokenTicks.className = 'token-slider-ticks mono';
    ['Auto', '4,096', '8,192', '12,288', '16,384'].forEach((lbl) => {
      const s = document.createElement('span');
      s.textContent = lbl;
      tokenTicks.appendChild(s);
    });

    tokenSlider.addEventListener('input', () => {
      tokenReadout.textContent = formatTokenValue(Number(tokenSlider.value || 0));
    });
    tokenSlider.addEventListener('change', async () => {
      const val = Math.max(0, Math.min(16384, Math.floor(Number(tokenSlider.value || 0))));
      try {
        state.settings = await Bridge.updateSettings({ max_output_tokens: val });
        tokenReadout.textContent = formatTokenValue(state.settings.max_output_tokens || 0);
        showToast(
          val > 0 ? `Saved default token limit (${val.toLocaleString()} tokens).` : 'Reset default token limit to Auto.'
        );
      } catch (err) {
        showToast(err.message || 'Could not save token limit.', true);
      }
    });

    tokenCard.append(tokenHead, tokenSub, tokenSlider, tokenTicks);

    // Local AI Resource Limits (RAM ceiling + Max Concurrent Local AI Runs)
    const localCard = document.createElement('div');
    localCard.className = 'token-slider-wrap';

    const ramHead = document.createElement('div');
    ramHead.className = 'token-slider-head';
    const ramLbl = document.createElement('label');
    ramLbl.setAttribute('for', 'range-local-max-ram');
    ramLbl.className = 'control-label';
    ramLbl.textContent = 'Local AI Memory Limit (RAM)';
    const formatRamValue = (mb) => {
      const num = Math.max(512, Number(mb || 4096));
      return num >= 1024 ? `${(num / 1024).toFixed(1)} GB (${num.toLocaleString()} MB)` : `${num} MB`;
    };
    const currentRam = Math.max(512, Math.min(32768, Number(state.settings.local_max_ram_mb || 4096)));
    const ramReadout = document.createElement('span');
    ramReadout.className = 'token-slider-value mono';
    ramReadout.textContent = formatRamValue(currentRam);
    ramHead.append(ramLbl, ramReadout);

    const ramSub = document.createElement('div');
    ramSub.className = 'control-sub';
    ramSub.textContent = 'Caps local model context footprint and blocks local runs when memory headroom is exhausted.';

    const ramSlider = document.createElement('input');
    ramSlider.id = 'range-local-max-ram';
    ramSlider.type = 'range';
    ramSlider.className = 'token-slider-input';
    ramSlider.min = '512';
    ramSlider.max = '32768';
    ramSlider.step = '512';
    ramSlider.value = String(currentRam);

    const ramTicks = document.createElement('div');
    ramTicks.className = 'token-slider-ticks mono';
    ['512 MB', '4 GB', '8 GB', '16 GB', '32 GB'].forEach((lbl) => {
      const s = document.createElement('span');
      s.textContent = lbl;
      ramTicks.appendChild(s);
    });

    ramSlider.addEventListener('input', () => {
      ramReadout.textContent = formatRamValue(Number(ramSlider.value || 4096));
    });
    ramSlider.addEventListener('change', async () => {
      const val = Math.max(512, Math.min(32768, Math.floor(Number(ramSlider.value || 4096))));
      try {
        state.settings = await Bridge.updateSettings({ local_max_ram_mb: val });
        ramReadout.textContent = formatRamValue(state.settings.local_max_ram_mb || 4096);
        showToast(`Saved local AI memory limit (${formatRamValue(state.settings.local_max_ram_mb)}).`);
      } catch (err) {
        showToast(err.message || 'Could not save local AI memory limit.', true);
      }
    });

    const concHead = document.createElement('div');
    concHead.className = 'token-slider-head';
    concHead.style.marginTop = '10px';
    const concLbl = document.createElement('label');
    concLbl.setAttribute('for', 'range-local-max-concurrent');
    concLbl.className = 'control-label';
    concLbl.textContent = 'Max Concurrent Local AIs';
    const formatConcValue = (n) => `${n} ${n === 1 ? 'local AI' : 'local AIs'} at a time`;
    const currentConc = Math.max(1, Math.min(8, Number(state.settings.local_max_concurrent || 1)));
    const concReadout = document.createElement('span');
    concReadout.className = 'token-slider-value mono';
    concReadout.textContent = formatConcValue(currentConc);
    concHead.append(concLbl, concReadout);

    const concSub = document.createElement('div');
    concSub.className = 'control-sub';
    concSub.textContent = 'Limits how many local Ollama or llama.cpp agents can execute simultaneously.';

    const concSlider = document.createElement('input');
    concSlider.id = 'range-local-max-concurrent';
    concSlider.type = 'range';
    concSlider.className = 'token-slider-input';
    concSlider.min = '1';
    concSlider.max = '8';
    concSlider.step = '1';
    concSlider.value = String(currentConc);

    const concTicks = document.createElement('div');
    concTicks.className = 'token-slider-ticks mono';
    ['1', '2', '4', '6', '8'].forEach((lbl) => {
      const s = document.createElement('span');
      s.textContent = lbl;
      concTicks.appendChild(s);
    });

    concSlider.addEventListener('input', () => {
      concReadout.textContent = formatConcValue(Number(concSlider.value || 1));
    });
    concSlider.addEventListener('change', async () => {
      const val = Math.max(1, Math.min(8, Math.floor(Number(concSlider.value || 1))));
      try {
        state.settings = await Bridge.updateSettings({ local_max_concurrent: val });
        concReadout.textContent = formatConcValue(state.settings.local_max_concurrent || 1);
        showToast(`Saved local AI concurrency limit (${formatConcValue(state.settings.local_max_concurrent)}).`);
      } catch (err) {
        showToast(err.message || 'Could not save concurrency limit.', true);
      }
    });

    localCard.append(ramHead, ramSub, ramSlider, ramTicks, concHead, concSub, concSlider, concTicks);

    // Active Workspace Path & SQLite WAL Backup Card
    const storageCard = document.createElement('div');
    storageCard.className = 'general-backup-card';
    const proj = activeProject();
    const stHead = document.createElement('div');
    stHead.className = 'control-label';
    stHead.textContent = 'Active Workspace & SQLite WAL Backup';
    const wsLine = document.createElement('div');
    wsLine.className = 'muted-note mono';
    wsLine.textContent = `Workspace: ${proj ? proj.workspace_path : '~/BotverseWorkspace/Default'}`;
    const dbLine = document.createElement('div');
    dbLine.className = 'muted-note mono';
    dbLine.textContent = `SQLite WAL DB: ${state.dbPath || '~/.config/Botverse/memory.db'}`;
    const browserLine = document.createElement('div');
    browserLine.className = 'muted-note mono';
    if (state.browser && state.browser.installed) {
      const ver = state.browser.version && state.browser.version !== 'unknown' ? ` ${state.browser.version}` : '';
      browserLine.textContent = `Virtual Browser: Lightpanda${ver} (${state.browser.binaryPath})`;
    } else {
      browserLine.textContent = 'Virtual Browser: HTTP fallback (run "npm run install:browser" to install Lightpanda)';
    }

    const backupRow = document.createElement('div');
    backupRow.className = 'card-actions';
    const backupBtn = document.createElement('button');
    backupBtn.type = 'button';
    backupBtn.className = 'btn-secondary-sm';
    backupBtn.textContent = 'Create WAL Backup';
    const backupDl = document.createElement('a');
    backupDl.className = 'btn-link-sm hidden';
    backupDl.textContent = 'Download .db';
    const backupMsg = document.createElement('div');
    backupMsg.className = 'muted-note mono hidden';

    backupBtn.addEventListener('click', async () => {
      backupBtn.disabled = true;
      backupBtn.textContent = 'Backing up...';
      try {
        const res = await Bridge.createBackup();
        backupMsg.textContent = `Backed up ${res.filename} (${Math.max(1, Math.round(res.bytes / 1024))} KB)`;
        backupMsg.classList.remove('hidden');
        if (res.downloadUrl) {
          backupDl.href = res.downloadUrl;
          backupDl.download = res.filename;
          backupDl.classList.remove('hidden');
        }
        showToast('SQLite WAL online backup complete.');
      } catch (err) {
        showToast(err.message || 'Backup failed.', true);
      } finally {
        backupBtn.disabled = false;
        backupBtn.textContent = 'Create WAL Backup';
      }
    });
    // Graphics & Integrated GPU Acceleration Control
    const gpuCard = document.createElement('div');
    gpuCard.className = 'general-control-card';
    const gpuCopy = document.createElement('div');
    gpuCopy.className = 'general-control-copy';
    const gpuLbl = document.createElement('div');
    gpuLbl.className = 'control-label';
    gpuLbl.textContent = 'Graphics & iGPU Acceleration';
    const gpuSub = document.createElement('div');
    gpuSub.className = 'control-sub';
    gpuSub.textContent = 'Uses your integrated GPU for smooth rendering and local AI layer offload (applies on restart for native desktop).';
    const gpuMeta = document.createElement('div');
    gpuMeta.className = 'gpu-meta-line mono';
    if (state.gpu) {
      const accelLabels = {
        'full-igpu': 'Full iGPU Acceleration',
        'gl-igpu-safe': 'iGPU Safe GL (Legacy Intel)',
        'full-hardware': 'Hardware Accelerated',
        'full-discrete': 'Discrete GPU Accelerated',
        'gl-discrete-safe': 'Discrete GPU Safe GL',
        software: 'Software Renderer (CPU)',
      };
      const modeDesc = accelLabels[state.gpu.accel_mode] || state.gpu.accel_mode;
      const computeTag = state.gpu.supports_compute ? 'Local AI Offload Ready' : 'CPU Local Inference';
      gpuMeta.textContent = `${state.gpu.selected_name} · ${modeDesc} · ${computeTag}`;
    } else {
      gpuMeta.textContent = 'Auto-detects integrated GPU capabilities';
    }
    gpuCopy.append(gpuLbl, gpuSub, gpuMeta);

    const gpuSeg = document.createElement('div');
    gpuSeg.className = 'segmented';
    const currentGpuMode = state.settings.gpu_mode || 'auto';
    [
      { id: 'auto', label: 'Auto' },
      { id: 'hardware', label: 'Hardware' },
      { id: 'software', label: 'Software' },
    ].forEach((opt) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'seg-btn' + (currentGpuMode === opt.id ? ' active' : '');
      b.textContent = opt.label;
      b.addEventListener('click', async () => {
        try {
          state.settings = await Bridge.updateSettings({ gpu_mode: opt.id });
          const refreshed = await Bridge.bootstrap();
          if (refreshed && refreshed.gpu) state.gpu = refreshed.gpu;
          showToast(`Graphics acceleration set to ${opt.label}.`);
          renderModalTab();
        } catch (err) {
          showToast(err.message || 'Could not update GPU acceleration mode.', true);
        }
      });
      gpuSeg.appendChild(b);
    });
    gpuCard.append(gpuCopy, gpuSeg);

    backupRow.append(backupBtn, backupDl);
    storageCard.append(stHead, wsLine, dbLine, browserLine, backupRow, backupMsg);

    // Sound Effects Controls (Toggle + Volume)
    const soundCard = document.createElement('div');
    soundCard.className = 'general-control-card sound-controls-card';
    const soundHead = document.createElement('div');
    soundHead.className = 'sound-controls-head';
    const soundCopy = document.createElement('div');
    soundCopy.className = 'guardrail-copy';
    const soundLbl = document.createElement('span');
    soundLbl.className = 'control-label';
    soundLbl.textContent = 'Workspace Sound Effects';
    const soundSub = document.createElement('div');
    soundSub.className = 'control-sub';
    soundSub.textContent = 'Tactile synthesized audio for slidebar open/close, typing, button hover, replies, and workspace actions.';
    soundCopy.append(soundLbl, soundSub);

    const soundSeg = document.createElement('div');
    soundSeg.className = 'segmented';
    soundSeg.setAttribute('role', 'group');
    soundSeg.setAttribute('aria-label', 'Sound effects toggle');
    const soundIsOn = state.settings.sound_effects !== false;
    [
      { flag: true, label: 'On' },
      { flag: false, label: 'Off' },
    ].forEach((opt) => {
      const b = document.createElement('button');
      b.type = 'button';
      b.className = 'seg-btn' + (soundIsOn === opt.flag ? ' active' : '');
      b.textContent = opt.label;
      b.addEventListener('click', async () => {
        try {
          state.settings = await Bridge.updateSettings({ sound_effects: opt.flag });
          syncSoundControls();
          if (opt.flag) playUiSound('click', { enabled: true });
          showToast(opt.flag ? 'Sound effects enabled.' : 'Sound effects muted.');
          renderModalTab();
        } catch (err) {
          showToast(err.message || 'Could not update sound setting.', true);
        }
      });
      soundSeg.appendChild(b);
    });
    soundHead.append(soundCopy, soundSeg);

    const volRow = document.createElement('div');
    volRow.className = 'sound-volume-row';
    const volLbl = document.createElement('label');
    volLbl.setAttribute('for', 'range-sound-volume-desktop');
    volLbl.className = 'control-sub';
    volLbl.style.margin = '0';
    volLbl.textContent = 'Volume';
    const currentVol = Math.max(0, Math.min(100, Number(state.settings.sound_volume ?? 55)));
    const volSlider = document.createElement('input');
    volSlider.id = 'range-sound-volume-desktop';
    volSlider.type = 'range';
    volSlider.className = 'token-slider-input';
    volSlider.style.flex = '1';
    volSlider.min = '0';
    volSlider.max = '100';
    volSlider.step = '5';
    volSlider.disabled = !soundIsOn;
    volSlider.value = String(currentVol);
    const volReadout = document.createElement('span');
    volReadout.className = 'sound-volume-pct mono';
    volReadout.textContent = `${currentVol}%`;

    volSlider.addEventListener('input', () => {
      volReadout.textContent = `${volSlider.value}%`;
    });
    volSlider.addEventListener('change', async () => {
      const val = Math.max(0, Math.min(100, Math.round(Number(volSlider.value || 55))));
      try {
        state.settings = await Bridge.updateSettings({ sound_volume: val });
        syncSoundControls();
        volReadout.textContent = `${state.settings.sound_volume ?? val}%`;
      } catch (err) {
        showToast(err.message || 'Could not save sound volume.', true);
      }
    });
    volRow.append(volLbl, volSlider, volReadout);
    soundCard.append(soundHead, volRow);

    // Workspace Tools Card (Global Search & Conversation Export)
    const toolsCard = document.createElement('div');
    toolsCard.className = 'general-control-card settings-tools-card';
    const toolsCopy = document.createElement('div');
    toolsCopy.className = 'general-control-copy';
    const toolsLbl = document.createElement('div');
    toolsLbl.className = 'control-label';
    toolsLbl.textContent = 'Workspace Search & Export';
    const toolsSub = document.createElement('div');
    toolsSub.className = 'control-sub';
    toolsSub.textContent = 'Search across all chats, files, and FTS5 memories, or export the active conversation.';
    toolsCopy.append(toolsLbl, toolsSub);

    const toolsActions = document.createElement('div');
    toolsActions.className = 'settings-tools-actions';
    const btnGlobalSearch = document.createElement('button');
    btnGlobalSearch.type = 'button';
    btnGlobalSearch.className = 'btn-secondary-sm';
    btnGlobalSearch.textContent = 'Global Search (Ctrl+Shift+F)';
    btnGlobalSearch.addEventListener('click', () => {
      closeSettingsModal();
      openGlobalSearchModal();
    });
    const btnExportChat = document.createElement('button');
    btnExportChat.type = 'button';
    btnExportChat.className = 'btn-secondary-sm';
    btnExportChat.textContent = 'Export Conversation (.md / .json)';
    btnExportChat.addEventListener('click', () => {
      closeSettingsModal();
      openExportChatModal();
    });
    toolsActions.append(btnGlobalSearch, btnExportChat);
    toolsCard.append(toolsCopy, toolsActions);

    // Project Folder Location & Permanent Deletion Card
    const projCard = document.createElement('div');
    projCard.className = 'general-control-card settings-tools-card';
    const projCopy = document.createElement('div');
    projCopy.className = 'general-control-copy';
    const projLbl = document.createElement('div');
    projLbl.className = 'control-label';
    projLbl.textContent = 'Project Folder Location & Deletion';
    const projSub = document.createElement('div');
    projSub.className = 'control-sub';
    projSub.textContent = 'Move or relink a workspace folder on disk, or permanently delete a project and all its traces.';
    const projSelectRow = document.createElement('div');
    projSelectRow.className = 'settings-tools-actions';
    const projSelect = document.createElement('select');
    projSelect.className = 'select-input settings-project-select';
    projSelect.setAttribute('aria-label', 'Select workspace project to manage');
    for (const p of state.projects) {
      const opt = document.createElement('option');
      opt.value = String(p.id);
      opt.textContent = p.name + (p.id === state.activeProjectId ? ' (Active)' : '');
      if (p.id === state.activeProjectId) opt.selected = true;
      projSelect.appendChild(opt);
    }
    const projPathLine = document.createElement('div');
    projPathLine.className = 'muted-note mono';
    const getSelectedManagedProject = () =>
      state.projects.find((p) => Number(p.id) === Number(projSelect.value)) || proj;
    const syncManagedProjInfo = () => {
      const sp = getSelectedManagedProject();
      if (sp) {
        const stateText = sp.folder_exists === false ? 'Missing on disk' : sp.is_custom_location ? 'Custom location' : 'Default workspace';
        projPathLine.textContent = `${sp.workspace_path || sp.folder_name} · ${stateText}`;
      } else {
        projPathLine.textContent = 'No project available.';
      }
    };
    syncManagedProjInfo();
    projSelect.addEventListener('change', syncManagedProjInfo);

    const btnProjLoc = document.createElement('button');
    btnProjLoc.type = 'button';
    btnProjLoc.className = 'btn-secondary-sm';
    btnProjLoc.textContent = 'Folder Location / Move';
    btnProjLoc.disabled = state.projects.length === 0;
    btnProjLoc.addEventListener('click', () => {
      const sp = getSelectedManagedProject();
      if (sp) void openProjectLocationModal(sp, '');
    });

    const btnProjDel = document.createElement('button');
    btnProjDel.type = 'button';
    btnProjDel.className = 'btn-danger-sm';
    btnProjDel.textContent = 'Delete Project Permanently';
    btnProjDel.disabled = state.projects.length === 0;
    btnProjDel.addEventListener('click', () => {
      const sp = getSelectedManagedProject();
      if (sp) void openConfirmDeleteProjectModal(sp);
    });

    projSelectRow.append(projSelect, btnProjLoc, btnProjDel);
    projCopy.append(projLbl, projSub, projPathLine);
    projCard.append(projCopy, projSelectRow);

    genSec.append(gt, themeCard, bgCard, fontCard, gpuCard, soundCard, toolsCard, projCard, tokenCard, localCard, storageCard);
    pane.appendChild(genSec);

    // Native Python Desktop Package Export (shown in web preview mode)
    if (!Bridge.isNativeDesktop()) {
      const pkgSec = document.createElement('section');
      pkgSec.className = 'pane-section entity-card';
      const t = document.createElement('h3');
      t.className = 'pane-title';
      t.textContent = 'Native Python Desktop Bundle (Debian XFCE / Windows 11 / macOS)';
      const p = document.createElement('p');
      p.className = 'pane-sub';
      p.textContent =
        'Download the self-contained pywebview + GTK3/WebKit2GTK Python package with XDG SQLite storage, custom launcher icon, and Debian XFCE setup scripts.';
      const dl = document.createElement('a');
      dl.href = '/api/export/desktop-bundle';
      dl.download = 'botverse-desktop.zip';
      dl.className = 'btn-primary';
      dl.textContent = 'Download Native Desktop Bundle (.zip)';
      dl.style.display = 'inline-block';
      dl.style.textDecoration = 'none';
      pkgSec.append(t, p, dl);
      pane.appendChild(pkgSec);
    }

    // Custom Webhook Plugins
    const plugSec = document.createElement('section');
    plugSec.className = 'pane-section';
    const pt = document.createElement('h3');
    pt.className = 'pane-title';
    pt.textContent = 'Custom Webhook Plugins';
    const ps = document.createElement('p');
    ps.className = 'pane-sub';
    ps.textContent = 'Register SSRF-validated public HTTP endpoints exposed as callable tools to your agents.';
    const pForm = document.createElement('form');
    const pg = document.createElement('div');
    pg.className = 'form-grid';
    const pName = document.createElement('input');
    pName.className = 'text-input';
    pName.required = true;
    pName.placeholder = 'Plugin name (e.g. issue_tracker)';
    const pUrl = document.createElement('input');
    pUrl.className = 'text-input';
    pUrl.required = true;
    pUrl.placeholder = 'https://api.example.com/hook';
    pg.append(pName, pUrl);
    const pDesc = document.createElement('input');
    pDesc.className = 'text-input';
    pDesc.style.marginTop = '8px';
    pDesc.placeholder = 'Short description for the model';
    const pBtn = document.createElement('button');
    pBtn.type = 'submit';
    pBtn.className = 'btn-secondary-sm';
    pBtn.style.marginTop = '8px';
    pBtn.textContent = 'Add Webhook Plugin';
    pForm.append(pg, pDesc, pBtn);
    pForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        const created = await Bridge.createPlugin({
          name: pName.value.trim(),
          webhook_url: pUrl.value.trim(),
          description: pDesc.value.trim(),
          method: 'POST',
        });
        state.plugins.push(created);
        renderModalTab();
      } catch (err) {
        showToast(err.message || 'Could not add plugin.', true);
      }
    });
    plugSec.append(pt, ps, pForm);

    if (state.plugins.length > 0) {
      const stack = document.createElement('div');
      stack.className = 'list-stack';
      stack.style.marginTop = '10px';
      for (const pl of state.plugins) {
        const card = document.createElement('div');
        card.className = 'entity-card entity-row';
        const left = document.createElement('div');
        const nm = document.createElement('strong');
        nm.textContent = pl.name;
        const mu = document.createElement('div');
        mu.className = 'muted-note mono';
        mu.textContent = `${pl.method} ${pl.webhook_url}`;
        left.append(nm, mu);
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'btn-danger-sm';
        del.textContent = 'Remove';
        del.addEventListener('click', async () => {
          await Bridge.deletePlugin(pl.id);
          state.plugins = state.plugins.filter((x) => x.id !== pl.id);
          renderModalTab();
        });
        card.append(left, del);
        stack.appendChild(card);
      }
      plugSec.appendChild(stack);
    }
    pane.appendChild(plugSec);
  }

  function wireEvents() {
    $('btn-quick-new-chat').addEventListener('click', startNewChat);
    const bulkToggle = $('btn-toggle-bulk-mode');
    if (bulkToggle) {
      bulkToggle.addEventListener('click', () => {
        state.mobileNavOpen = false;
        syncDrawerVisibility();
        toggleBulkMode();
      });
    }
    const bulkSelectAll = $('btn-bulk-select-all');
    if (bulkSelectAll) {
      bulkSelectAll.addEventListener('click', () => {
        state.selectedBulkBotIds = activeWorkspaceBots().slice(0, 12).map((b) => b.id);
        renderBotRoster();
        renderHeader();
        renderMessages();
      });
    }
    const bulkClearSel = $('btn-bulk-clear-sel');
    if (bulkClearSel) {
      bulkClearSel.addEventListener('click', () => {
        state.selectedBulkBotIds = [];
        renderBotRoster();
        renderHeader();
        renderMessages();
      });
    }
    const chkSaveThreads = $('chk-bulk-save-threads');
    if (chkSaveThreads) {
      chkSaveThreads.addEventListener('change', () => {
        state.bulkSaveToThreads = chkSaveThreads.checked;
      });
    }
    $('btn-new-bot-rail').addEventListener('click', () => {
      state.mobileNavOpen = false;
      syncDrawerVisibility();
      openBotCreator();
    });

    const creatorInput = $('creator-bot-name');
    if (creatorInput) {
      creatorInput.addEventListener('input', () => {
        syncCreatorSubmitState();
      });
    }
    const creatorRole = $('creator-bot-role');
    if (creatorRole) {
      creatorRole.addEventListener('change', () => {
        const customWrap = $('creator-custom-role-wrap');
        if (customWrap) customWrap.classList.toggle('hidden', creatorRole.value !== 'Custom');
        if (creatorRole.value === 'Custom') $('creator-bot-custom-role')?.focus();
      });
    }
    const creatorProviderSel = $('creator-bot-provider');
    const creatorModelInput = $('creator-bot-model');
    if (creatorProviderSel) {
      creatorProviderSel.addEventListener('change', () => {
        const val = creatorProviderSel.value || '';
        if (val.includes('::') && creatorModelInput) {
          const [, presetModel] = val.split('::');
          creatorModelInput.value = presetModel || '';
        }
        updateCreatorModelSummary();
      });
    }
    if (creatorModelInput) {
      creatorModelInput.addEventListener('input', updateCreatorModelSummary);
    }

    const presetChipsWrap = $('creator-role-presets');
    if (presetChipsWrap) {
      presetChipsWrap.querySelectorAll('.creator-preset-chip').forEach((chip) => {
        chip.addEventListener('click', () => {
          const key = chip.getAttribute('data-preset') || '';
          const tpl = CREATOR_ROLE_TEMPLATES[key];
          if (!tpl) return;
          presetChipsWrap.querySelectorAll('.creator-preset-chip').forEach((c) => c.classList.toggle('active', c === chip));
          const nameIn = $('creator-bot-name');
          if (nameIn && (!nameIn.value.trim() || nameIn.dataset.presetGenerated === 'true')) {
            let candidate = tpl.name;
            let suffix = 2;
            while (hasDuplicateBotName(candidate, null)) {
              candidate = `${tpl.name} ${suffix}`;
              suffix += 1;
            }
            nameIn.value = candidate;
            nameIn.dataset.presetGenerated = 'true';
          }
          if ($('creator-bot-role')) {
            $('creator-bot-role').value = tpl.role;
            $('creator-custom-role-wrap')?.classList.toggle('hidden', tpl.role !== 'Custom');
          }
          if ($('creator-bot-team')) $('creator-bot-team').value = tpl.team;
          if ($('creator-bot-prompt')) $('creator-bot-prompt').value = tpl.prompt;
          state.creatorHue = tpl.hue;
          state.creatorSeed = tpl.seed;
          renderBotCreatorPanel();
          syncCreatorSubmitState();
        });
      });
    }

    $('creator-bot-name')?.addEventListener('input', (ev) => {
      if (ev.isTrusted && ev.target instanceof HTMLElement) {
        delete ev.target.dataset.presetGenerated;
      }
    });

    const creatorCancel = $('btn-creator-cancel');
    if (creatorCancel) {
      creatorCancel.addEventListener('click', () => {
        state.creatingBot = false;
        renderHeader();
        renderMessages();
      });
    }
    const creatorForm = $('creator-form');
    if (creatorForm) {
      creatorForm.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const nameVal = normalizeBotName($('creator-bot-name')?.value || '');
        if (!nameVal) {
          $('creator-bot-name')?.focus();
          return;
        }
        if (hasDuplicateBotName(nameVal, null)) {
          syncCreatorSubmitState();
          $('creator-bot-name')?.focus();
          return;
        }
        const roleSel = $('creator-bot-role')?.value || 'Specialist';
        const customRoleVal = ($('creator-bot-custom-role')?.value || '').trim();
        const roleTier = roleSel === 'Custom' ? customRoleVal || 'Custom' : roleSel;
        const teamLabel = ($('creator-bot-team')?.value || '').trim();
        const rawProvVal = $('creator-bot-provider')?.value || '';
        let provId = null;
        let rawOverride = ($('creator-bot-model')?.value || '').trim();
        let modelOverride = isAutoTieredLabel(rawOverride) ? '' : rawOverride;
        if (rawProvVal.includes('::')) {
          const [pidStr, presetMod] = rawProvVal.split('::');
          provId = pidStr ? Number(pidStr) : null;
          if (!modelOverride) modelOverride = presetMod || '';
        } else if (rawProvVal) {
          provId = Number(rawProvVal);
        }
        const sysPrompt = ($('creator-bot-prompt')?.value || '').trim();
        const personalityVal = normalizePersonality($('creator-bot-personality')?.value || 'neutral');
        const submitBtn = $('btn-creator-submit');
        if (submitBtn) submitBtn.disabled = true;
        try {
          const allToolIds = AVAILABLE_TOOLS.map((t) => t.id);
          const created = await Bridge.createBot({
            project_id: state.activeProjectId,
            name: nameVal,
            description: sysPrompt ? sysPrompt.slice(0, 120) : '',
            system_prompt: sysPrompt,
            personality: personalityVal,
            provider_id: provId,
            model_override: modelOverride,
            tools: allToolIds,
            accent_hue: state.creatorHue,
            avatar_seed: state.creatorSeed,
            role_tier: roleTier,
            team_label: teamLabel,
          });
          state.bots.push(created);
          state.creatingBot = false;
          state.activeBotId = created.id;
          if ($('creator-bot-name')) $('creator-bot-name').value = '';
          if ($('creator-bot-team')) $('creator-bot-team').value = '';
          if ($('creator-bot-custom-role')) $('creator-bot-custom-role').value = '';
          if ($('creator-bot-personality')) $('creator-bot-personality').value = 'neutral';
          if ($('creator-bot-model')) $('creator-bot-model').value = '';
          if ($('creator-bot-prompt')) $('creator-bot-prompt').value = '';
          $('creator-role-presets')?.querySelectorAll('.creator-preset-chip').forEach((c) => c.classList.remove('active'));
          renderBotRoster();
          await loadChatForActiveBot();
          playUiSound('created');
          showToast(`Created ${created.name}.`);
          $('composer-input')?.focus();
        } catch (err) {
          playUiSound('error');
          showToast(err.message || 'Could not create bot.', true);
        } finally {
          syncCreatorSubmitState();
        }
      });
    }
    $('select-header-provider')?.addEventListener('change', (ev) => {
      const bot = activeBot();
      if (!bot) return;
      const val = ev.target.value;
      void assignProviderToBot(bot.id, val ? Number(val) : null, '');
    });
    $('select-header-model')?.addEventListener('change', (ev) => {
      const bot = activeBot();
      if (!bot) return;
      const val = ev.target.value;
      void assignProviderToBot(bot.id, bot.provider_id, val || '');
    });
    $('btn-cancel-pending-switch')?.addEventListener('click', () => {
      const bot = activeBot();
      if (!bot) return;
      void cancelPendingSwitchForBot(bot.id);
    });
    $('btn-header-connection').addEventListener('click', () => openSettingsModal('connections'));

    // Drag-and-drop local models (.gguf / Modelfile) straight onto the chat canvas
    const centerCanvas = $('center-canvas');
    const dropOverlay = $('chat-model-drop-overlay');
    if (centerCanvas && dropOverlay) {
      let dragDepth = 0;
      const hasFiles = (ev) => {
        const types = ev.dataTransfer?.types;
        return Boolean(types && Array.from(types).includes('Files'));
      };
      centerCanvas.addEventListener('dragenter', (ev) => {
        if (!hasFiles(ev)) return;
        ev.preventDefault();
        dragDepth += 1;
        dropOverlay.classList.remove('hidden');
      });
      centerCanvas.addEventListener('dragover', (ev) => {
        if (!hasFiles(ev)) return;
        ev.preventDefault();
        if (ev.dataTransfer) ev.dataTransfer.dropEffect = 'copy';
      });
      centerCanvas.addEventListener('dragleave', (ev) => {
        if (!hasFiles(ev)) return;
        dragDepth = Math.max(0, dragDepth - 1);
        if (dragDepth === 0) dropOverlay.classList.add('hidden');
      });
      centerCanvas.addEventListener('drop', async (ev) => {
        dragDepth = 0;
        dropOverlay.classList.add('hidden');
        const files = Array.from(ev.dataTransfer?.files || []);
        const modelFile = files.find((f) => isLocalModelFileName(f.name));
        if (!modelFile) return;
        ev.preventDefault();
        await handleImportLocalModelFile(modelFile, {
          assignBotId: !isCreatorMode() && state.activeBotId ? state.activeBotId : null,
        });
      });
    }

    $('btn-open-settings').addEventListener('click', () => openSettingsModal('general'));
    $('btn-footer-brand-logo')?.addEventListener('click', () => openSettingsModal('general'));
    $('btn-footer-api-keys')?.addEventListener('click', () => openSettingsModal('connections'));
    $('btn-open-skills-tab')?.addEventListener('click', () => openSettingsModal('skills'));
    $('btn-open-memory-tab')?.addEventListener('click', () => openSettingsModal('memory'));
    $('btn-open-routines-tab')?.addEventListener('click', () => openSettingsModal('routines'));

    // Header inline active bot rename
    $('btn-rename-active-bot')?.addEventListener('click', () => {
      const bot = activeBot();
      if (!bot) return;
      state.renamingHeaderBot = true;
      renderHeader();
      const input = $('input-rename-active-bot');
      if (input) {
        input.value = bot.name;
        input.focus();
        input.select();
      }
    });
    $('btn-cancel-rename-active-bot')?.addEventListener('click', () => {
      state.renamingHeaderBot = false;
      renderHeader();
    });
    $('input-rename-active-bot')?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Escape') {
        ev.preventDefault();
        state.renamingHeaderBot = false;
        renderHeader();
      }
    });
    $('form-rename-active-bot')?.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const bot = activeBot();
      const nextName = normalizeBotName($('input-rename-active-bot')?.value || '');
      if (!bot || !nextName) return;
      if (hasDuplicateBotName(nextName, bot.id, bot.project_id)) {
        showToast(`A bot named "${nextName}" already exists in this workspace.`, true);
        return;
      }
      try {
        const updated = await Bridge.updateBot(bot.id, { name: nextName });
        state.bots = state.bots.map((x) => (x.id === updated.id ? updated : x));
        state.renamingHeaderBot = false;
        renderBotRoster();
        renderHeader();
        renderMessages();
        showToast(`Renamed bot to ${updated.name}.`);
      } catch (err) {
        showToast(err.message || 'Could not rename bot.', true);
      }
    });

    // Inspector Skills upload, folder import, drag-and-drop & local folder reload
    $('btn-inspector-import-skill')?.addEventListener('click', () => $('input-skill-upload')?.click());
    $('input-skill-upload')?.addEventListener('change', async (ev) => {
      const file = (ev.target.files || [])[0];
      ev.target.value = '';
      if (file) await importSkillFile(file);
    });
    $('btn-inspector-import-folder')?.addEventListener('click', () => void triggerImportSkillFolder());
    $('input-skill-folder-upload')?.addEventListener('change', async (ev) => {
      const files = ev.target.files;
      ev.target.value = '';
      if (files && files.length > 0) await importSkillFolderFromInput(files);
    });
    attachSkillDropzone($('inspector-skills-card'));
    $('btn-inspector-reload-skills')?.addEventListener('click', () => reloadSkillsFromDisk(false));

    $('btn-stop-active-task')?.addEventListener('click', async () => {
      if (!state.activeTask || state.activeTask.status !== 'running') return;
      try {
        const res = await Bridge.stopChatTask(state.activeTask.id);
        if (res && res.task) state.activeTask = res.task;
        syncActiveTaskBar();
        showToast('Stopping task after current step...');
      } catch (err) {
        showToast(err.message || 'Could not stop task.', true);
      }
    });

    $('btn-close-modal').addEventListener('click', closeSettingsModal);
    $('settings-modal').addEventListener('click', (ev) => {
      if (ev.target === $('settings-modal')) closeSettingsModal();
    });

    document.querySelectorAll('.modal-tab').forEach((btn) => {
      btn.addEventListener('click', () => {
        state.modalTab = btn.dataset.tab;
        state.editingBotId = null;
        document.querySelectorAll('.modal-tab').forEach((x) => {
          const active = x === btn;
          x.classList.toggle('active', active);
          x.setAttribute('aria-selected', String(active));
        });
        renderModalTab();
      });
    });

    const searchInputEl = $('input-agent-search');
    const searchWrapEl = $('rail-search-wrap');
    const clearSearchBtn = $('btn-clear-agent-search');
    const kbdSearchEl = $('kbd-agent-search');

    if (searchWrapEl && searchInputEl) {
      searchWrapEl.addEventListener('click', (ev) => {
        if (ev.target === clearSearchBtn) return;
        searchInputEl.focus();
      });
    }
    if (kbdSearchEl && searchInputEl) {
      kbdSearchEl.addEventListener('click', () => searchInputEl.focus());
    }
    if (clearSearchBtn && searchInputEl) {
      clearSearchBtn.addEventListener('click', (ev) => {
        ev.stopPropagation();
        state.searchQuery = '';
        state.agentSearchFilter = 'all';
        state.agentSearchFocusIdx = 0;
        searchInputEl.value = '';
        renderBotRoster();
        searchInputEl.focus();
      });
    }

    if (searchInputEl) {
      searchInputEl.addEventListener('focus', () => {
        state.agentSearchOpen = true;
        renderAgentSearchPanel();
      });
      searchInputEl.addEventListener('blur', () => {
        window.setTimeout(() => {
          if (document.activeElement !== searchInputEl && !state.searchQuery.trim() && state.agentSearchFilter === 'all') {
            state.agentSearchOpen = false;
            renderAgentSearchPanel();
          }
        }, 150);
      });
      searchInputEl.addEventListener('input', (ev) => {
        state.searchQuery = ev.target.value;
        state.agentSearchOpen = true;
        state.agentSearchFocusIdx = 0;
        renderBotRoster();
      });
      searchInputEl.addEventListener('keydown', (ev) => {
        const results = getAgentSearchPanelResults();
        if (ev.key === 'ArrowDown') {
          ev.preventDefault();
          state.agentSearchOpen = true;
          if (results.length > 0) {
            state.agentSearchFocusIdx = (state.agentSearchFocusIdx + 1) % Math.min(12, results.length);
            renderAgentSearchPanel();
          }
        } else if (ev.key === 'ArrowUp') {
          ev.preventDefault();
          state.agentSearchOpen = true;
          if (results.length > 0) {
            const maxLen = Math.min(12, results.length);
            state.agentSearchFocusIdx = (state.agentSearchFocusIdx - 1 + maxLen) % maxLen;
            renderAgentSearchPanel();
          }
        } else if (ev.key === 'Enter') {
          ev.preventDefault();
          const q = ev.target.value.trim();
          if (q) {
            void Bridge.recordSearchHistory('agents', q, state.activeProjectId, results.length);
          }
          if (results.length > 0) {
            const targetBot = results[state.agentSearchFocusIdx] || results[0];
            void selectBotFromSearch(targetBot);
            searchInputEl.blur();
          } else if (q) {
            const draftName = q.slice(0, 48);
            state.searchQuery = '';
            state.agentSearchOpen = false;
            searchInputEl.value = '';
            renderBotRoster();
            openBotCreator();
            const nameInput = $('creator-bot-name');
            if (nameInput) {
              nameInput.value = draftName;
              nameInput.dispatchEvent(new Event('input'));
              nameInput.focus();
            }
          }
        } else if (ev.key === 'Escape') {
          ev.preventDefault();
          state.searchQuery = '';
          state.agentSearchFilter = 'all';
          state.agentSearchOpen = false;
          searchInputEl.value = '';
          renderBotRoster();
          searchInputEl.blur();
        }
      });
    }

    $('btn-toggle-new-folder').addEventListener('click', async () => {
      const f = $('form-new-folder');
      f.classList.toggle('hidden');
      if (!f.classList.contains('hidden')) {
        const browseBtn = $('btn-browse-new-folder');
        if (browseBtn) browseBtn.classList.toggle('hidden', !Bridge.isNativeDesktop());
        await ensureLocationPresetsLoaded();
        renderLocationPresetButtons($('new-folder-presets'), $('input-new-folder-path'));
        $('input-new-folder').focus();
      }
    });

    const newFolderDz = $('new-folder-dropzone');
    const newFolderPathInput = $('input-new-folder-path');
    if (newFolderDz && newFolderPathInput) {
      newFolderDz.addEventListener('dragover', (ev) => {
        ev.preventDefault();
        newFolderDz.classList.add('is-dragover');
      });
      newFolderDz.addEventListener('dragleave', () => newFolderDz.classList.remove('is-dragover'));
      newFolderDz.addEventListener('drop', (ev) => {
        ev.preventDefault();
        newFolderDz.classList.remove('is-dragover');
        const dropped = extractDroppedFolderPath(ev.dataTransfer);
        if (dropped) {
          newFolderPathInput.value = dropped;
          showToast(`Folder location set to ${dropped}`);
        } else {
          showToast('Drop a folder path or paste a destination path.', true);
        }
      });
    }

    $('btn-browse-new-folder')?.addEventListener('click', async () => {
      const picked = await Bridge.pickFolderLocation();
      if (picked && !picked.cancelled && picked.path && newFolderPathInput) {
        newFolderPathInput.value = picked.path;
      }
    });

    $('form-new-folder').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const input = $('input-new-folder');
      const name = input.value.trim();
      const customPath = newFolderPathInput ? newFolderPathInput.value.trim() : '';
      if (!name) return;
      try {
        const created = await Bridge.createProject(name, customPath);
        state.projects.push(created);
        state.activeProjectId = created.id;
        state.activeBotId = null;
        state.creatingBot = true;
        input.value = '';
        if (newFolderPathInput) newFolderPathInput.value = '';
        $('form-new-folder').classList.add('hidden');
        renderProjects();
        renderBotRoster();
        renderHeader();
        renderMessages();
        renderInspector();
        await refreshWorkspaceFiles();
        await refreshWorkspaceTerminals(true);
        playUiSound('created');
        showToast(`Created separate project folder at ${created.workspace_path}.`);
      } catch (err) {
        playUiSound('error');
        showToast(err.message || 'Could not create folder.', true);
      }
    });

    // Permanent Delete Confirmation Modal wiring (Projects & Bots)
    $('btn-close-delete-modal')?.addEventListener('click', closeConfirmDeleteModal);
    $('btn-cancel-delete-modal')?.addEventListener('click', closeConfirmDeleteModal);
    $('confirm-delete-modal')?.addEventListener('click', (ev) => {
      if (ev.target === $('confirm-delete-modal')) closeConfirmDeleteModal();
    });
    $('input-confirm-delete-name')?.addEventListener('input', (ev) => {
      if (!state.pendingDelete || state.pendingDelete.kind !== 'project') return;
      const typed = ev.target.value.trim().toLowerCase();
      const expected = String(state.pendingDelete.project.name || '').trim().toLowerCase();
      $('btn-exec-delete-modal').disabled = typed !== expected;
    });
    $('btn-exec-delete-modal')?.addEventListener('click', async () => {
      const pending = state.pendingDelete;
      if (!pending) return;
      const execBtn = $('btn-exec-delete-modal');
      const errEl = $('confirm-delete-error');
      errEl.textContent = '';
      errEl.classList.add('hidden');
      execBtn.disabled = true;

      try {
        if (pending.kind === 'project') {
          const typedName = ($('input-confirm-delete-name')?.value || '').trim();
          const res = await Bridge.deleteProjectPermanently(pending.project.id, typedName);
          state.projects = res.projects || [];
          state.bots = res.bots || [];
          state.jobs = res.jobs || [];
          state.memoryCount = res.memoryCount ?? state.memoryCount;
          if (res.settings) state.settings = res.settings;
          state.activeProjectId = res.nextActiveProjectId || state.projects[0]?.id || null;
          const wsBots = activeWorkspaceBots();
          state.activeBotId = wsBots[0]?.id || null;
          state.activeChat = null;
          state.messages = [];
          state.threads = [];
          state.selectedBulkBotIds = [];
          state.bulkMode = false;
          state.creatingBot = !state.activeBotId;
          closeConfirmDeleteModal();
          renderProjects();
          renderBotRoster();
          renderHeader();
          renderMessages();
          renderInspector();
          await refreshWorkspaceFiles();
          await refreshWorkspaceLibraries();
          await refreshWorkspaceTerminals(true);
          if (state.activeBotId) await loadChatForActiveBot();
          if (state.modalOpen) renderModalTab();
          playUiSound('delete');
          showToast(`Permanently deleted "${res.deletedName}" and erased all bots, files, history, and memories.`);
        } else if (pending.kind === 'bot') {
          const bot = pending.bot;
          const res = await Bridge.deleteBot(bot.id);
          state.bots = res.bots || state.bots.filter((b) => b.id !== bot.id);
          if (res.jobs) state.jobs = res.jobs;
          if (res.memoryCount !== undefined) state.memoryCount = res.memoryCount;
          state.selectedBulkBotIds = state.selectedBulkBotIds.filter((id) => id !== bot.id);
          if (state.activeBotId === bot.id) {
            const wsBots = activeWorkspaceBots();
            state.activeBotId = wsBots[0]?.id || null;
            state.activeChat = null;
            state.messages = [];
            state.threads = [];
            state.creatingBot = !state.activeBotId;
          }
          closeConfirmDeleteModal();
          renderBotRoster();
          renderHeader();
          renderMessages();
          renderInspector();
          if (state.activeBotId) await loadChatForActiveBot();
          if (state.modalOpen && state.modalTab === 'bots') renderModalTab();
          playUiSound('delete');
          showToast(`Permanently deleted bot "${bot.name}" and erased all its chats and memories.`);
        }
      } catch (err) {
        playUiSound('error');
        errEl.textContent = err.message || 'Deletion failed.';
        errEl.classList.remove('hidden');
        execBtn.disabled = false;
      }
    });

    // Project Folder Location Modal wiring (Track, Drop, Move, Relink, Reset)
    $('btn-close-location-modal')?.addEventListener('click', closeProjectLocationModal);
    $('project-location-modal')?.addEventListener('click', (ev) => {
      if (ev.target === $('project-location-modal')) closeProjectLocationModal();
    });
    $('btn-copy-project-path')?.addEventListener('click', async () => {
      const txt = $('location-current-path')?.textContent || '';
      if (!txt) return;
      try {
        await navigator.clipboard.writeText(txt);
        showToast('Copied tracked project folder path.');
      } catch {
        showToast(txt);
      }
    });
    $('btn-open-project-folder')?.addEventListener('click', async () => {
      if (!state.locationModalProjectId) return;
      try {
        await Bridge.openProjectFolder(state.locationModalProjectId);
      } catch (err) {
        showToast(err.message || 'Could not open folder.', true);
      }
    });
    const locModalDz = $('location-modal-dropzone');
    const locModalInput = $('input-location-modal-path');
    if (locModalDz && locModalInput) {
      locModalDz.addEventListener('dragover', (ev) => {
        ev.preventDefault();
        locModalDz.classList.add('is-dragover');
      });
      locModalDz.addEventListener('dragleave', () => locModalDz.classList.remove('is-dragover'));
      locModalDz.addEventListener('drop', (ev) => {
        ev.preventDefault();
        locModalDz.classList.remove('is-dragover');
        const dropped = extractDroppedFolderPath(ev.dataTransfer);
        if (dropped) {
          locModalInput.value = dropped;
          showToast(`Dropped location: ${dropped}`);
        }
      });
    }
    $('btn-browse-location-modal')?.addEventListener('click', async () => {
      const picked = await Bridge.pickFolderLocation();
      if (picked && !picked.cancelled && picked.path && locModalInput) {
        locModalInput.value = picked.path;
      }
    });

    async function applyProjectLocationChange(mode) {
      if (!state.locationModalProjectId) return;
      const errEl = $('location-modal-error');
      errEl.textContent = '';
      errEl.classList.add('hidden');
      const pathVal = (locModalInput?.value || '').trim();
      if (mode !== 'reset' && !pathVal) {
        errEl.textContent = 'Drop or enter a destination folder path first.';
        errEl.classList.remove('hidden');
        return;
      }
      try {
        const updated = await Bridge.updateProjectLocation(state.locationModalProjectId, pathVal, mode);
        state.projects = state.projects.map((p) => (p.id === updated.id ? updated : p));
        closeProjectLocationModal();
        renderProjects();
        renderHeader();
        renderInspector();
        if (updated.id === state.activeProjectId) {
          await refreshWorkspaceFiles();
        }
        if (state.modalOpen) renderModalTab();
        showToast(`Project "${updated.name}" now tracked at ${updated.workspace_path}`);
      } catch (err) {
        errEl.textContent = err.message || 'Could not update project folder location.';
        errEl.classList.remove('hidden');
      }
    }

    $('btn-move-project-location')?.addEventListener('click', () => void applyProjectLocationChange('move'));
    $('btn-relink-project-location')?.addEventListener('click', () => void applyProjectLocationChange('relink'));
    $('btn-reset-project-location')?.addEventListener('click', () => void applyProjectLocationChange('reset'));

    $('btn-mobile-menu').addEventListener('click', () => {
      state.mobileNavOpen = !state.mobileNavOpen;
      if (state.mobileNavOpen && isOverlayInspectorViewport()) {
        state.inspectorOpen = false;
      }
      syncDrawerVisibility();
    });

    $('btn-collapse-left-rail')?.addEventListener('click', () => {
      state.leftRailCollapsed = !state.leftRailCollapsed;
      syncDrawerVisibility();
      renderBotRoster();
    });

    $('btn-close-left-rail')?.addEventListener('click', () => {
      state.mobileNavOpen = false;
      syncDrawerVisibility();
    });

    $('mobile-backdrop').addEventListener('click', () => {
      state.mobileNavOpen = false;
      if (isOverlayInspectorViewport()) state.inspectorOpen = false;
      syncDrawerVisibility();
    });

    $('btn-toggle-inspector')?.addEventListener('click', () => {
      state.inspectorOpen = true;
      if (isDrawerNavViewport()) {
        state.mobileNavOpen = false;
      }
      syncDrawerVisibility();
    });
    $('btn-close-inspector')?.addEventListener('click', () => {
      state.inspectorOpen = false;
      syncDrawerVisibility();
    });

    $('btn-refresh-files').addEventListener('click', () => {
      refreshWorkspaceFiles();
      refreshWorkspaceLibraries();
      refreshWorkspaceTerminals(true);
    });
    $('btn-close-file-preview').addEventListener('click', () => $('file-preview-box').classList.add('hidden'));

    $('btn-run-term-cmd')?.addEventListener('click', () => void runInspectorTerminalCommand());
    $('input-term-cmd')?.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter') {
        ev.preventDefault();
        void runInspectorTerminalCommand();
      }
    });
    $('btn-close-term-output')?.addEventListener('click', () => {
      state.selectedTerminalOutput = null;
      renderTerminalsCard();
    });
    $('btn-reset-terminals')?.addEventListener('click', async () => {
      if (!state.activeProjectId) return;
      try {
        state.terminalPool = await Bridge.resetProjectTerminals(state.activeProjectId);
        state.selectedTerminalOutput = null;
        renderTerminalsCard();
      } catch (err) {
        showToast(err.message || 'Could not reset terminals.', true);
      }
    });
    $('btn-term-tab-summaries')?.addEventListener('click', () => {
      state.terminalArchiveTab = 'summaries';
      renderTerminalsCard();
    });
    $('btn-term-tab-history')?.addEventListener('click', () => {
      state.terminalArchiveTab = 'history';
      renderTerminalsCard();
    });
    $('btn-summarize-terminals')?.addEventListener('click', async () => {
      if (!state.activeProjectId) return;
      try {
        const res = await Bridge.summarizeProjectTerminals(state.activeProjectId);
        if (res && res.snapshot) state.terminalPool = res.snapshot;
        state.terminalArchiveTab = 'summaries';
        renderTerminalsCard();
        if (res && res.createdCount > 0) {
          showToast(`Summarized ${res.createdCount} previous launch session(s) into bullet points.`);
        } else {
          showToast('All previous launch terminal histories are already summarized.');
        }
      } catch (err) {
        showToast(err.message || 'Could not summarize terminal history.', true);
      }
    });

    $('btn-prune-terminals')?.addEventListener('click', () => {
      $('term-prune-bar')?.classList.toggle('hidden');
    });
    $('btn-cancel-prune-terminals')?.addEventListener('click', () => {
      $('term-prune-bar')?.classList.add('hidden');
    });
    $('btn-confirm-prune-terminals')?.addEventListener('click', async () => {
      if (!state.activeProjectId) return;
      const mode = $('select-term-prune-mode')?.value || 'prev_boots';
      const opts =
        mode === 'all'
          ? { clearAll: true, includeSummaries: true }
          : mode === 'prev_boots'
            ? { previousBootsOnly: true, includeSummaries: false }
            : { olderThanDays: Number(mode), includeSummaries: false };
      try {
        const res = await Bridge.pruneProjectTerminals(state.activeProjectId, opts);
        if (res && res.snapshot) state.terminalPool = res.snapshot;
        $('term-prune-bar')?.classList.add('hidden');
        renderTerminalsCard();
        showToast(
          res.deletedHistory > 0 || res.deletedSummaries > 0
            ? `Deleted ${res.deletedHistory} terminal log(s) and ${res.deletedSummaries} summary(s).`
            : 'No old terminal history matched that filter.',
        );
      } catch (err) {
        showToast(err.message || 'Could not clear old terminal history.', true);
      }
    });

    const wsCard = $('inspector-workspace-card');
    if (wsCard) {
      wsCard.addEventListener('dragover', (ev) => {
        ev.preventDefault();
        wsCard.classList.add('drag-over');
      });
      wsCard.addEventListener('dragleave', () => wsCard.classList.remove('drag-over'));
      wsCard.addEventListener('drop', async (ev) => {
        ev.preventDefault();
        wsCard.classList.remove('drag-over');
        if (ev.dataTransfer && ev.dataTransfer.files && ev.dataTransfer.files.length > 0) {
          await importFilesIntoWorkspace(ev.dataTransfer.files);
        }
      });
    }

    const btnWsFiles = $('btn-ws-import-files');
    const inpWsFiles = $('input-ws-files');
    if (btnWsFiles && inpWsFiles) {
      btnWsFiles.addEventListener('click', () => inpWsFiles.click());
      inpWsFiles.addEventListener('change', async (ev) => {
        if (ev.target.files && ev.target.files.length > 0) {
          await importFilesIntoWorkspace(ev.target.files);
        }
        ev.target.value = '';
      });
    }

    const btnWsFolder = $('btn-ws-import-folder');
    const inpWsFolder = $('input-ws-folder');
    if (btnWsFolder && inpWsFolder) {
      btnWsFolder.addEventListener('click', () => inpWsFolder.click());
      inpWsFolder.addEventListener('change', async (ev) => {
        if (ev.target.files && ev.target.files.length > 0) {
          await importFilesIntoWorkspace(ev.target.files);
        }
        ev.target.value = '';
      });
    }

    const btnCommonToggle = $('btn-ws-common-toggle');
    if (btnCommonToggle) {
      btnCommonToggle.addEventListener('click', () => {
        state.commonOpen = !state.commonOpen;
        playUiSound(state.commonOpen ? 'slide_open' : 'slide_close');
        if (state.commonOpen) {
          loadCommonFolderEntries(state.commonAlias, '');
        } else {
          renderCommonFoldersPanel();
        }
      });
    }

    const selLibEco = $('select-lib-ecosystem');
    const inpLibSearch = $('input-lib-search');
    const btnLibSearch = $('btn-lib-search');
    const btnLibDirect = $('btn-lib-direct-download');
    const btnLibTabCats = $('btn-lib-tab-categories');
    const btnLibTabMixed = $('btn-lib-tab-mixed');

    if (selLibEco) {
      selLibEco.addEventListener('change', (ev) => {
        state.libEcosystem = ev.target.value || 'npm';
        state.libSearchResults = null;
        renderLibrariesCard();
      });
    }
    if (inpLibSearch) {
      inpLibSearch.addEventListener('input', (ev) => {
        state.libQuery = ev.target.value || '';
        renderLibrariesCard();
      });
      inpLibSearch.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          if (btnLibSearch) btnLibSearch.click();
        }
      });
    }
    if (btnLibSearch) {
      btnLibSearch.addEventListener('click', async () => {
        try {
          const res = await Bridge.searchOpenSourceLibraries(state.libQuery.trim(), state.libEcosystem);
          state.libSearchResults = res.results || [];
          renderLibrariesCard();
        } catch (err) {
          showToast(err.message || 'Library search failed.', true);
        }
      });
    }
    if (btnLibDirect) {
      btnLibDirect.addEventListener('click', () => {
        downloadWorkspaceLibrary(state.libEcosystem, state.libQuery.trim());
      });
    }
    if (btnLibTabCats) {
      btnLibTabCats.addEventListener('click', () => {
        state.libTab = 'categories';
        state.libSearchResults = null;
        renderLibrariesCard();
      });
    }
    if (btnLibTabMixed) {
      btnLibTabMixed.addEventListener('click', () => {
        state.libTab = 'mixed';
        state.libSearchResults = null;
        renderLibrariesCard();
      });
    }

    $('btn-create-backup').addEventListener('click', async () => {
      try {
        const res = await Bridge.createBackup();
        const status = $('backup-status');
        status.textContent = `Backed up ${res.filename} (${Math.max(1, Math.round(res.bytes / 1024))} KB)`;
        status.classList.remove('hidden');
        const link = $('link-download-backup');
        if (res.downloadUrl) {
          link.href = res.downloadUrl;
          link.download = res.filename;
          link.classList.remove('hidden');
        }
        showToast('SQLite WAL online backup complete.');
      } catch (err) {
        showToast(err.message || 'Backup failed.', true);
      }
    });

    $('btn-verb-concise').addEventListener('click', async () => {
      try {
        state.settings = await Bridge.updateSettings({ verbosity: 'concise' });
        renderInspector();
      } catch (err) {
        showToast(err.message || 'Could not update verbosity.', true);
      }
    });
    $('btn-verb-detailed').addEventListener('click', async () => {
      try {
        state.settings = await Bridge.updateSettings({ verbosity: 'detailed' });
        renderInspector();
      } catch (err) {
        showToast(err.message || 'Could not update verbosity.', true);
      }
    });
    const strictChk = $('chk-strict-free');
    if (strictChk) {
      strictChk.addEventListener('change', async (ev) => {
        try {
          state.settings = await Bridge.updateSettings({ strict_free_only: ev.target.checked });
          renderHeader();
          renderInspector();
        } catch (err) {
          showToast(err.message || 'Could not update setting.', true);
        }
      });
    }

    $('select-thread').addEventListener('change', async (ev) => {
      const chatId = Number(ev.target.value);
      const found = state.threads.find((t) => t.id === chatId);
      if (!found) return;
      resetThreadSearch();
      state.activeChat = found;
      try {
        const data = await Bridge.loadChatMessages(chatId);
        state.messages = data.messages || [];
        state.activeTask = data.activeTask || null;
        renderBotRoster();
        renderHeader();
        renderMessages();
        if (state.activeTask && state.activeTask.status === 'running') {
          startTaskPolling(chatId);
        } else {
          stopTaskPolling();
        }
      } catch (err) {
        showToast(err.message || 'Could not load conversation messages.', true);
      }
    });

    const threadSearchInput = $('input-thread-search');
    if (threadSearchInput) {
      threadSearchInput.addEventListener('input', (ev) => {
        state.threadSearchQuery = String(ev.target.value || '');
        renderMessages();
      });
    }
    const clearThreadSearchBtn = $('btn-clear-thread-search');
    if (clearThreadSearchBtn) {
      clearThreadSearchBtn.addEventListener('click', () => {
        resetThreadSearch();
        renderMessages();
        $('input-thread-search')?.focus();
      });
    }

    $('btn-attach-file').addEventListener('click', () => $('input-file-attach').click());
    $('input-file-attach').addEventListener('change', async (ev) => {
      const files = Array.from(ev.target.files || []);
      for (const file of files.slice(0, 6)) {
        if (file.size > 6 * 1024 * 1024) {
          showToast(`${file.name} exceeds 6 MB chat attachment limit — import via Workspace Files instead.`, true);
          continue;
        }
        if (isLikelyTextImportFile(file) && file.size <= 2 * 1024 * 1024) {
          const text = await file.text();
          state.attachments.push({ name: file.name, mimeType: file.type || 'text/plain', size: file.size, textContent: text });
        } else {
          const b64 = await fileToBase64(file);
          state.attachments.push({
            name: file.name,
            mimeType: file.type || 'application/octet-stream',
            size: file.size,
            base64Data: b64,
          });
        }
      }
      ev.target.value = '';
      renderAttachments();
    });

    const btnAttachFolder = $('btn-attach-folder');
    const inpAttachFolder = $('input-folder-workspace-attach');
    if (btnAttachFolder && inpAttachFolder) {
      btnAttachFolder.addEventListener('click', () => inpAttachFolder.click());
      inpAttachFolder.addEventListener('change', async (ev) => {
        if (ev.target.files && ev.target.files.length > 0) {
          await importFilesIntoWorkspace(ev.target.files);
        }
        ev.target.value = '';
      });
    }

    const composerInput = $('composer-input');
    composerInput.addEventListener('input', () => {
      composerInput.style.height = 'auto';
      composerInput.style.height = Math.min(140, composerInput.scrollHeight) + 'px';
      if (state.bulkMode) {
        $('btn-send-message').disabled =
          state.bulkRunning || state.selectedBulkBotIds.length === 0 || !composerInput.value.trim();
      } else {
        $('btn-send-message').disabled = Boolean(state.sendingBotId) || !composerInput.value.trim();
        updateMentionPopover();
      }
    });
    composerInput.addEventListener('keydown', (ev) => {
      if (ev.key === 'Enter' && !ev.shiftKey) {
        ev.preventDefault();
        $('composer-form').requestSubmit();
      }
    });
    $('composer-form').addEventListener('submit', handleSendMessage);

    window.addEventListener('keydown', (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.key.toLowerCase() === 'k') {
        ev.preventDefault();
        if (isDrawerNavViewport() && !state.mobileNavOpen) {
          state.mobileNavOpen = true;
          syncDrawerVisibility();
        }
        const searchIn = $('input-agent-search');
        if (searchIn) {
          state.agentSearchOpen = true;
          renderAgentSearchPanel();
          searchIn.focus();
          searchIn.select();
        }
        return;
      }
      if (ev.key === 'Escape') {
        if (state.pendingDelete) closeConfirmDeleteModal();
        else if (state.locationModalProjectId) closeProjectLocationModal();
        else if (state.teamWorkModalOpen) closeTeamWorkModal();
        else if (state.globalSearchModalOpen) closeGlobalSearchModal();
        else if (state.commandPaletteModalOpen) closeCommandPaletteModal();
        else if (state.exportModalOpen) closeExportChatModal();
        else if (state.onboardingModalOpen) closeOnboardingModal();
        else if (state.modalOpen) closeSettingsModal();
        else if (state.agentSearchOpen || state.searchQuery || state.agentSearchFilter !== 'all') {
          state.agentSearchOpen = false;
          state.searchQuery = '';
          state.agentSearchFilter = 'all';
          state.agentSearchFocusIdx = 0;
          const searchIn = $('input-agent-search');
          if (searchIn) {
            searchIn.value = '';
            searchIn.blur();
          }
          renderBotRoster();
        }
        return;
      }
      if (ev.ctrlKey || ev.metaKey || ev.altKey) return;
      const target = ev.target;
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
      if (ev.key === ' ') {
        playUiSound('typing_space');
      } else if (ev.key === 'Backspace' || ev.key === 'Delete') {
        playUiSound('typing_backspace');
      } else if (ev.key === 'Enter') {
        playUiSound('typing_enter');
      } else if (ev.key && ev.key.length === 1) {
        playUiSound('typing');
      }
    });

    let lastHoveredBtn = null;
    document.addEventListener(
      'mouseover',
      (ev) => {
        const target = ev.target;
        if (!target || !(target instanceof Element)) return;
        const btn = target.closest(
          'button:not(:disabled), [role="button"]:not([aria-disabled="true"]), .seg-btn, .bot-item, .project-item, .nav-btn, .modal-tab, a[href]',
        );
        if (!btn) {
          lastHoveredBtn = null;
          return;
        }
        if (btn === lastHoveredBtn) return;
        lastHoveredBtn = btn;
        playUiSound('hover');
      },
      { passive: true },
    );

    let resizeRaf = 0;
    let wasOverlay = isOverlayInspectorViewport();
    window.addEventListener('resize', () => {
      if (resizeRaf) cancelAnimationFrame(resizeRaf);
      resizeRaf = requestAnimationFrame(() => {
        resizeRaf = 0;
        if (!isDrawerNavViewport()) {
          state.mobileNavOpen = false;
        }
        const nowOverlay = isOverlayInspectorViewport();
        if (nowOverlay !== wasOverlay) {
          wasOverlay = nowOverlay;
          state.inspectorOpen = !nowOverlay;
        }
        syncDrawerVisibility(true);
      });
    });

    // --- Phase 2: Team Work & Leader Governance Wiring ---
    $('btn-teamwork-config')?.addEventListener('click', () => void openTeamWorkModal());
    $('btn-close-teamwork-modal')?.addEventListener('click', closeTeamWorkModal);
    $('team-work-modal')?.addEventListener('click', (ev) => {
      if (ev.target === $('team-work-modal')) closeTeamWorkModal();
    });
    $('select-gov-mode')?.addEventListener('change', () => {
      $('gov-designated-bot-wrap')?.classList.toggle('hidden', $('select-gov-mode')?.value !== 'designated_bot');
    });
    $('select-gov-helper-bot')?.addEventListener('change', () => {
      renderHelperRangeChecklist(state.projectGovernance?.helper_range_bot_ids || []);
    });
    $('select-gov-helper-scope')?.addEventListener('change', () => {
      $('gov-helper-range-wrap')?.classList.toggle('hidden', $('select-gov-helper-scope')?.value !== 'specific_range');
    });
    $('btn-save-governance')?.addEventListener('click', () => void saveProjectGovernanceFromModal());
    $('form-start-teamwork')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      void handleLaunchTeamWork();
    });
    $('btn-teamwork-step')?.addEventListener('click', () => void handleControlTeamWork('step'));
    $('btn-teamwork-pause-resume')?.addEventListener('click', () => {
      const currentStatus = state.activeTeamWorkRun?.status;
      void handleControlTeamWork(currentStatus === 'paused' ? 'resume' : 'pause');
    });
    $('btn-teamwork-stop')?.addEventListener('click', () => void handleControlTeamWork('stop'));
    $('btn-modal-teamwork-step')?.addEventListener('click', () => void handleControlTeamWork('step'));
    $('btn-modal-teamwork-pause')?.addEventListener('click', () => {
      const currentStatus = state.activeTeamWorkRun?.status;
      void handleControlTeamWork(currentStatus === 'paused' ? 'resume' : 'pause');
    });
    $('btn-modal-teamwork-stop')?.addEventListener('click', () => void handleControlTeamWork('stop'));

    // --- Phase 3: Global Search, Command Palette, Export & Onboarding Wiring ---
    $('btn-close-global-search')?.addEventListener('click', closeGlobalSearchModal);
    $('global-search-modal')?.addEventListener('click', (ev) => {
      if (ev.target === $('global-search-modal')) closeGlobalSearchModal();
    });
    $('form-global-search')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      void runGlobalSearchQuery();
    });

    $('btn-header-cmd-palette')?.addEventListener('click', openCommandPaletteModal);
    $('btn-close-cmd-palette')?.addEventListener('click', closeCommandPaletteModal);
    $('command-palette-modal')?.addEventListener('click', (ev) => {
      if (ev.target === $('command-palette-modal')) closeCommandPaletteModal();
    });
    $('input-cmd-palette')?.addEventListener('input', renderCommandPaletteList);

    $('btn-close-export-modal')?.addEventListener('click', closeExportChatModal);
    $('export-chat-modal')?.addEventListener('click', (ev) => {
      if (ev.target === $('export-chat-modal')) closeExportChatModal();
    });
    $('btn-export-download-md')?.addEventListener('click', () => downloadConversationExport('md'));
    $('btn-export-download-json')?.addEventListener('click', () => downloadConversationExport('json'));
    $('btn-export-copy-md')?.addEventListener('click', () => void copyConversationMarkdown());

    $('btn-header-onboarding')?.addEventListener('click', openOnboardingModal);
    $('btn-close-onboarding-modal')?.addEventListener('click', closeOnboardingModal);
    $('onboarding-checklist-modal')?.addEventListener('click', (ev) => {
      if (ev.target === $('onboarding-checklist-modal')) closeOnboardingModal();
    });
    $('btn-onboarding-open-keys')?.addEventListener('click', () => {
      closeOnboardingModal();
      openSettingsModal('connections');
    });
    $('btn-onboarding-open-teamwork')?.addEventListener('click', () => {
      closeOnboardingModal();
      void openTeamWorkModal();
    });

    $('first-launch-form')?.addEventListener('submit', (ev) => {
      ev.preventDefault();
      void submitFirstLaunchForm();
    });
    $('btn-first-launch-skip')?.addEventListener('click', () => {
      void skipFirstLaunchForm();
    });

    window.addEventListener('keydown', (ev) => {
      if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && ev.key.toLowerCase() === 'p') {
        ev.preventDefault();
        const modal = $('command-palette-modal');
        if (modal && !modal.classList.contains('hidden')) {
          closeCommandPaletteModal();
        } else {
          openCommandPaletteModal();
        }
      } else if ((ev.ctrlKey || ev.metaKey) && ev.shiftKey && ev.key.toLowerCase() === 'f') {
        ev.preventDefault();
        openGlobalSearchModal();
      }
    });
  }

  // --- Phase 2: Team Work & Leader Governance Functions ---

  function syncTeamWorkStatusBar() {
    const bar = $('team-work-status-bar');
    const badge = $('header-teamwork-badge');
    const run = state.activeTeamWorkRun;
    if (!bar) return;
    if (!run || !['running', 'paused'].includes(run.status)) {
      bar.classList.add('hidden');
      if (badge) badge.classList.add('hidden');
      return;
    }
    bar.classList.remove('hidden');
    if (badge) {
      badge.classList.remove('hidden');
      badge.textContent = run.status === 'paused' ? 'PAUSED' : `T${run.current_turn}/${run.max_turns}`;
    }
    const label = $('team-work-status-label');
    if (label) {
      const speaker = run.active_bot_name ? ` · Speaker: @${run.active_bot_name}` : '';
      label.textContent = `Team Work (${run.status.toUpperCase()}) · Turn ${run.current_turn}/${run.max_turns}${speaker}`;
    }
    const helperChip = $('team-work-helper-badge');
    if (helperChip) {
      const gov = state.projectGovernance;
      const helperBot = gov && gov.helper_bot_id ? state.bots.find((b) => b.id === Number(gov.helper_bot_id)) : null;
      if (helperBot) {
        helperChip.textContent = `Helper: @${helperBot.name} (${gov.helper_scope_mode === 'specific_range' ? 'Range' : 'Project'})`;
        helperChip.classList.remove('hidden');
      } else {
        helperChip.classList.add('hidden');
      }
    }
    const pauseBtn = $('btn-teamwork-pause-resume');
    if (pauseBtn) {
      pauseBtn.textContent = run.status === 'paused' ? 'Resume' : 'Pause';
    }
  }

  function renderHelperRangeChecklist(selectedIds) {
    const listEl = $('gov-helper-range-list');
    if (!listEl) return;
    listEl.replaceChildren();
    const helperId = Number($('select-gov-helper-bot')?.value || 0);
    const wsBots = activeWorkspaceBots();
    const selectedSet = new Set((selectedIds || []).map(Number));

    for (const b of wsBots) {
      const row = document.createElement('label');
      const isSelfHelper = helperId > 0 && Number(b.id) === helperId;
      row.className = 'helper-range-item' + (isSelfHelper ? ' disabled' : '');
      const left = document.createElement('span');
      left.textContent = `@${b.name} (${b.role_tier || 'Specialist'})`;
      const chk = document.createElement('input');
      chk.type = 'checkbox';
      chk.value = String(b.id);
      chk.disabled = isSelfHelper;
      chk.checked = !isSelfHelper && selectedSet.has(Number(b.id));
      if (isSelfHelper) {
        left.textContent += ' — Helper Bot cannot assist itself';
      }
      row.append(left, chk);
      listEl.appendChild(row);
    }
  }

  function renderTeamWorkTranscriptInModal() {
    const listEl = $('teamwork-transcript-list');
    const ctrlWrap = $('teamwork-modal-controls');
    const statusSpan = $('teamwork-modal-run-status');
    if (!listEl) return;
    listEl.replaceChildren();
    const run = state.activeTeamWorkRun;
    if (!run) {
      if (ctrlWrap) ctrlWrap.classList.add('hidden');
      const empty = document.createElement('div');
      empty.className = 'muted-note';
      empty.textContent = 'No Team Work session started for this project yet.';
      listEl.appendChild(empty);
      return;
    }
    if (ctrlWrap && statusSpan) {
      ctrlWrap.classList.remove('hidden');
      statusSpan.textContent = `Run #${run.id} · ${run.status.toUpperCase()} · Turn ${run.current_turn}/${run.max_turns}`;
      const pauseBtn = $('btn-modal-teamwork-pause');
      if (pauseBtn) pauseBtn.textContent = run.status === 'paused' ? 'Resume' : 'Pause';
    }
    const transcript = Array.isArray(run.transcript) ? run.transcript : [];
    for (const item of transcript) {
      const card = document.createElement('div');
      card.className = 'teamwork-turn-card';
      const head = document.createElement('div');
      head.className = 'teamwork-turn-head';
      const title = document.createElement('span');
      title.textContent = `Turn ${item.turn}/${run.max_turns} · @${item.bot_name} (${item.role_tier || 'Specialist'})`;
      const meta = document.createElement('span');
      meta.className = 'mono muted-note';
      meta.textContent = item.helper_bot_name ? `Helper: @${item.helper_bot_name}` : item.delegated_to_bot_name ? `Next: @${item.delegated_to_bot_name}` : '';
      head.append(title, meta);
      const body = document.createElement('div');
      body.className = 'teamwork-turn-body';
      body.textContent = String(item.content || '');
      card.append(head, body);
      listEl.appendChild(card);
    }
  }

  async function openTeamWorkModal() {
    const modal = $('team-work-modal');
    if (!modal || !state.activeProjectId) return;
    state.teamWorkModalOpen = true;
    modal.classList.remove('hidden');
    playUiSound('slide_open');

    try {
      const data = await Bridge.getProjectGovernance(state.activeProjectId);
      state.projectGovernance = data.governance || null;
      state.activeTeamWorkRun = data.latestTeamWork || null;
    } catch {
      // fallback if offline
    }

    const wsBots = activeWorkspaceBots();
    const gov = state.projectGovernance || {
      leader_bot_id: wsBots[0]?.id || null,
      governance_mode: 'leader_controlled',
      designated_bot_id: wsBots[0]?.id || null,
      leader_rules: '1. Follow the Leader plan and never act autonomously without delegation.',
      helper_bot_id: null,
      helper_scope_mode: 'entire_project',
      helper_range_bot_ids: [],
    };

    const populateBotPicker = (sel, selectedId, includeNoneLabel) => {
      if (!sel) return;
      sel.replaceChildren();
      if (includeNoneLabel) {
        const noneOpt = document.createElement('option');
        noneOpt.value = '';
        noneOpt.textContent = includeNoneLabel;
        sel.appendChild(noneOpt);
      }
      for (const b of wsBots) {
        const opt = document.createElement('option');
        opt.value = String(b.id);
        opt.textContent = `@${b.name} (${b.role_tier || 'Specialist'})`;
        if (selectedId && Number(selectedId) === Number(b.id)) opt.selected = true;
        sel.appendChild(opt);
      }
    };

    populateBotPicker($('select-gov-leader'), gov.leader_bot_id, null);
    populateBotPicker($('select-gov-designated-bot'), gov.designated_bot_id || gov.leader_bot_id, null);
    populateBotPicker($('select-gov-helper-bot'), gov.helper_bot_id, 'None (No Helper Bot assigned)');

    if ($('select-gov-mode')) $('select-gov-mode').value = gov.governance_mode || 'leader_controlled';
    $('gov-designated-bot-wrap')?.classList.toggle('hidden', gov.governance_mode !== 'designated_bot');
    if ($('textarea-gov-rules')) $('textarea-gov-rules').value = gov.leader_rules || '';
    if ($('select-gov-helper-scope')) $('select-gov-helper-scope').value = gov.helper_scope_mode || 'entire_project';
    $('gov-helper-range-wrap')?.classList.toggle('hidden', gov.helper_scope_mode !== 'specific_range');

    renderHelperRangeChecklist(gov.helper_range_bot_ids || []);
    renderTeamWorkTranscriptInModal();
    syncTeamWorkStatusBar();
  }

  function closeTeamWorkModal() {
    state.teamWorkModalOpen = false;
    $('team-work-modal')?.classList.add('hidden');
  }

  async function saveProjectGovernanceFromModal() {
    if (!state.activeProjectId) return null;
    const rangeChecks = Array.from(document.querySelectorAll('#gov-helper-range-list input[type="checkbox"]:checked'));
    const helperBotId = $('select-gov-helper-bot')?.value ? Number($('select-gov-helper-bot').value) : null;
    const rangeIds = rangeChecks
      .map((c) => Number(c.value))
      .filter((id) => id > 0 && id !== helperBotId);

    const payload = {
      leader_bot_id: $('select-gov-leader')?.value ? Number($('select-gov-leader').value) : null,
      governance_mode: $('select-gov-mode')?.value || 'leader_controlled',
      designated_bot_id: $('select-gov-designated-bot')?.value ? Number($('select-gov-designated-bot').value) : null,
      leader_rules: ($('textarea-gov-rules')?.value || '').trim(),
      helper_bot_id: helperBotId,
      helper_scope_mode: $('select-gov-helper-scope')?.value || 'entire_project',
      helper_range_bot_ids: rangeIds,
    };

    try {
      const res = await Bridge.updateProjectGovernance(state.activeProjectId, payload);
      state.projectGovernance = res.governance;
      if ($('gov-save-status')) {
        $('gov-save-status').textContent = 'Saved Leader & Helper governance.';
        setTimeout(() => {
          if ($('gov-save-status')) $('gov-save-status').textContent = '';
        }, 2500);
      }
      syncTeamWorkStatusBar();
      showToast('Updated Project Leader & Scoped Helper rules.');
      return res.governance;
    } catch (err) {
      showToast(err.message || 'Could not save project governance.', true);
      return null;
    }
  }

  async function handleLaunchTeamWork() {
    if (!state.activeProjectId) return;
    const goal = ($('textarea-teamwork-goal')?.value || '').trim();
    if (!goal) {
      $('textarea-teamwork-goal')?.focus();
      return;
    }
    await saveProjectGovernanceFromModal();
    const maxTurns = Math.min(6, Math.max(1, Number($('select-teamwork-turns')?.value || 4)));
    const autoRun = ($('select-teamwork-mode')?.value || 'auto') !== 'step';
    const launchBtn = $('btn-launch-teamwork');
    if (launchBtn) {
      launchBtn.disabled = true;
      launchBtn.textContent = 'Running Team Work...';
    }
    try {
      const res = await Bridge.startTeamWork({
        projectId: state.activeProjectId,
        chatId: state.activeChat ? state.activeChat.id : 0,
        botId: state.activeBotId || 0,
        goal,
        maxTurns,
        autoRun,
      });
      state.activeTeamWorkRun = res.run || null;
      if (res.governance) state.projectGovernance = res.governance;
      if (Array.isArray(res.messages)) {
        state.messages = res.messages;
        renderMessages();
      }
      if (Array.isArray(res.bots)) {
        state.bots = res.bots;
        renderBotRoster();
        renderHeader();
      }
      renderTeamWorkTranscriptInModal();
      syncTeamWorkStatusBar();
      showToast(
        autoRun
          ? `Team Work completed (${res.run?.current_turn || 0}/${maxTurns} turns).`
          : `Team Work initialized in step-by-step mode (Turn 0/${maxTurns}).`
      );
    } catch (err) {
      showToast(err.message || 'Team Work session failed.', true);
    } finally {
      if (launchBtn) {
        launchBtn.disabled = false;
        launchBtn.textContent = 'Start Team Work';
      }
    }
  }

  async function handleControlTeamWork(action) {
    const run = state.activeTeamWorkRun;
    if (!run) return;
    try {
      const res = await Bridge.controlTeamWork(run.id, action);
      state.activeTeamWorkRun = res.run || null;
      if (res.governance) state.projectGovernance = res.governance;
      if (Array.isArray(res.messages)) {
        state.messages = res.messages;
        renderMessages();
      }
      if (Array.isArray(res.bots)) {
        state.bots = res.bots;
        renderBotRoster();
        renderHeader();
      }
      renderTeamWorkTranscriptInModal();
      syncTeamWorkStatusBar();
      showToast(`Team Work session: ${state.activeTeamWorkRun?.status || action}.`);
    } catch (err) {
      showToast(err.message || 'Could not control Team Work session.', true);
    }
  }

  // --- Phase 3: Global Search, Command Palette, Conversation Export & Onboarding ---

  function openGlobalSearchModal() {
    const modal = $('global-search-modal');
    if (!modal) return;
    state.globalSearchModalOpen = true;
    modal.classList.remove('hidden');
    const inp = $('input-global-search');
    if (inp) {
      inp.focus();
      inp.select();
    }
  }

  function closeGlobalSearchModal() {
    state.globalSearchModalOpen = false;
    $('global-search-modal')?.classList.add('hidden');
  }

  async function runGlobalSearchQuery() {
    const q = ($('input-global-search')?.value || '').trim();
    const container = $('global-search-results');
    if (!container) return;
    container.replaceChildren();
    if (!q) return;
    try {
      const res = await Bridge.globalSearch(q, state.activeProjectId);
      const appendSection = (headingText, items, renderItem) => {
        const grp = document.createElement('div');
        grp.className = 'global-search-group';
        const h = document.createElement('div');
        h.className = 'section-heading';
        h.textContent = `${headingText} (${items.length})`;
        grp.appendChild(h);
        if (!items.length) {
          const empty = document.createElement('div');
          empty.className = 'muted-note';
          empty.textContent = 'No matches.';
          grp.appendChild(empty);
        } else {
          for (const it of items) {
            grp.appendChild(renderItem(it));
          }
        }
        container.appendChild(grp);
      };

      appendSection('Chat Messages', res.chats || [], (c) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'global-search-item';
        const top = document.createElement('div');
        top.className = 'mono';
        top.textContent = `@${c.bot_name} · ${c.chat_title} (${c.role})`;
        const sub = document.createElement('div');
        sub.className = 'muted-note';
        sub.textContent = c.snippet;
        btn.append(top, sub);
        btn.addEventListener('click', async () => {
          closeGlobalSearchModal();
          if (c.bot_id) {
            state.activeBotId = Number(c.bot_id);
            state.creatingBot = false;
            await loadChatForActiveBot();
          }
        });
        return btn;
      });

      appendSection('Workspace Files', res.files || [], (f) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'global-search-item';
        const top = document.createElement('div');
        top.className = 'mono';
        top.textContent = `${f.project_name} / ${f.path}`;
        const sub = document.createElement('div');
        sub.className = 'muted-note';
        sub.textContent = f.snippet;
        btn.append(top, sub);
        btn.addEventListener('click', () => {
          closeGlobalSearchModal();
          state.inspectorOpen = true;
          syncDrawerVisibility();
          void previewWorkspaceFile(f.path);
        });
        return btn;
      });

      appendSection('FTS5 Long-Term Memories', res.memories || [], (m) => {
        const btn = document.createElement('button');
        btn.type = 'button';
        btn.className = 'global-search-item';
        const top = document.createElement('div');
        top.className = 'mono';
        top.textContent = `[${m.category}] Memory #${m.id}`;
        const sub = document.createElement('div');
        sub.className = 'muted-note';
        sub.textContent = m.fact;
        btn.append(top, sub);
        btn.addEventListener('click', () => {
          closeGlobalSearchModal();
          openSettingsModal('memory');
        });
        return btn;
      });
    } catch (err) {
      showToast(err.message || 'Global search failed.', true);
    }
  }

  function getCommandPaletteActions() {
    return [
      { label: 'Team Work & Leader Governance Rules', shortcut: 'Settings', run: () => openSettingsModal('teamwork') },
      { label: 'Open-Source Libraries Catalog', shortcut: 'Settings', run: () => openSettingsModal('libraries') },
      { label: 'Automations & Scheduled Routines', shortcut: 'Settings', run: () => openSettingsModal('routines') },
      { label: 'Skills & Long-Term Memory', shortcut: 'Settings', run: () => openSettingsModal('skills') },
      { label: 'Create New Agent / Bot with Role Template', shortcut: 'New Bot', run: () => openBotCreator() },
      { label: 'Global Search Across Chats, Files & Memories', shortcut: 'Ctrl+Shift+F', run: () => openGlobalSearchModal() },
      { label: 'Search Agents in Left Rail', shortcut: 'Ctrl+K', run: () => $('input-agent-search')?.focus() },
      { label: 'Export Active Conversation to Markdown / JSON', shortcut: 'Export', run: () => openExportChatModal() },
      { label: 'Manage API Keys & Local Models', shortcut: 'Settings', run: () => openSettingsModal('connections') },
      { label: 'Toggle Bulk Process Multi-Agent Comparison', shortcut: 'Bulk Mode', run: () => toggleBulkMode() },
      { label: 'Open Quick Start Checklist & Feature Guide', shortcut: 'Guide', run: () => openOnboardingModal() },
    ];
  }

  function renderCommandPaletteList() {
    const listEl = $('cmd-palette-list');
    if (!listEl) return;
    listEl.replaceChildren();
    const q = ($('input-cmd-palette')?.value || '').trim().toLowerCase();
    const actions = getCommandPaletteActions().filter(
      (a) => !q || a.label.toLowerCase().includes(q) || a.shortcut.toLowerCase().includes(q)
    );
    for (const act of actions) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'cmd-palette-item';
      const lbl = document.createElement('span');
      lbl.textContent = act.label;
      const kbd = document.createElement('span');
      kbd.className = 'mono muted-note';
      kbd.textContent = act.shortcut;
      btn.append(lbl, kbd);
      btn.addEventListener('click', () => {
        closeCommandPaletteModal();
        act.run();
      });
      listEl.appendChild(btn);
    }
  }

  function openCommandPaletteModal() {
    const modal = $('command-palette-modal');
    if (!modal) return;
    state.commandPaletteModalOpen = true;
    modal.classList.remove('hidden');
    const inp = $('input-cmd-palette');
    if (inp) inp.value = '';
    renderCommandPaletteList();
    requestAnimationFrame(() => inp?.focus());
  }

  function closeCommandPaletteModal() {
    state.commandPaletteModalOpen = false;
    $('command-palette-modal')?.classList.add('hidden');
  }

  function buildConversationExportMarkdown() {
    const bot = activeBot();
    const proj = activeProject();
    const chat = state.activeChat;
    const lines = [
      `# Botverse Conversation Export`,
      `- Project: ${proj ? proj.name : 'Workspace'}`,
      `- Active Agent: ${bot ? `@${bot.name} (${bot.role_tier || 'Specialist'})` : 'None'}`,
      `- Thread: ${chat ? chat.title : 'New Conversation'}`,
      `- Exported At: ${new Date().toISOString()}`,
      '',
    ];
    if (chat && chat.handover_summary) {
      lines.push('## Full Communication Handover Summary', chat.handover_summary, '');
    }
    if (chat && chat.rolling_summary) {
      lines.push('## Rolling Context Summary', chat.rolling_summary, '');
    }
    lines.push('## Transcript', '');
    for (const m of state.messages) {
      const speaker = m.role === 'user' ? 'User' : `@${m.sender_bot_name || (bot ? bot.name : 'Assistant')}`;
      const trace = m.model_trace ? ` _(${m.model_trace})_` : '';
      lines.push(`### ${speaker}${trace} — ${m.created_at || ''}`, '', String(m.content || ''), '');
    }
    return lines.join('\n');
  }

  function openExportChatModal() {
    const modal = $('export-chat-modal');
    if (!modal) return;
    state.exportModalOpen = true;
    modal.classList.remove('hidden');
    const pre = $('export-preview-pre');
    if (pre) pre.textContent = buildConversationExportMarkdown();
  }

  function closeExportChatModal() {
    state.exportModalOpen = false;
    $('export-chat-modal')?.classList.add('hidden');
  }

  function downloadConversationExport(format) {
    const bot = activeBot();
    const slug = (bot ? bot.name : 'botverse').toLowerCase().replace(/[^a-z0-9]+/g, '-');
    const isJson = format === 'json';
    const content = isJson
      ? JSON.stringify(
          {
            project: activeProject(),
            bot,
            chat: state.activeChat,
            governance: state.projectGovernance,
            teamWorkRun: state.activeTeamWorkRun,
            messages: state.messages,
          },
          null,
          2
        )
      : buildConversationExportMarkdown();
    const blob = new Blob([content], { type: isJson ? 'application/json' : 'text/markdown;charset=utf-8' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = `${slug}-conversation.${isJson ? 'json' : 'md'}`;
    document.body.appendChild(a);
    a.click();
    a.remove();
    URL.revokeObjectURL(url);
    showToast(`Exported conversation as .${isJson ? 'json' : 'md'}.`);
  }

  async function copyConversationMarkdown() {
    try {
      await navigator.clipboard.writeText(buildConversationExportMarkdown());
      showToast('Copied conversation Markdown to clipboard.');
    } catch {
      showToast('Could not copy to clipboard.', true);
    }
  }

  function openOnboardingModal() {
    const modal = $('onboarding-checklist-modal');
    const list = $('onboarding-checklist-items');
    if (!modal || !list) return;
    list.replaceChildren();
    const hasConfiguredKey = (state.vault || []).some((v) => v.configured) || state.providers.some((p) => p.provider_type === 'local');
    const hasBots = state.bots.length > 0;
    const hasMessages = state.messages.length > 0;
    const hasTeamWork = Boolean(state.activeTeamWorkRun);

    const steps = [
      {
        done: hasConfiguredKey,
        title: '1. Connect an API Key or Local Ollama / GGUF Model',
        desc: 'Use Gemini, OpenRouter Free, Groq, or drop a .gguf model directly onto the canvas.',
      },
      {
        done: hasBots,
        title: '2. Create Specialized Bots & Pick Their Model Variant',
        desc: 'Use Quick Role Templates (Project Leader, Architect, Builder, QA, Scoped Helper) and pin any model.',
      },
      {
        done: hasMessages,
        title: '3. Safe Mid-Task API Switching with Full Handover Summary',
        desc: 'Switch a bot’s API anytime—if busy, the switch queues and feeds a full communication summary on completion.',
      },
      {
        done: hasTeamWork,
        title: '4. Run Leader-Governed Team Work & Assign a Scoped Helper Bot',
        desc: 'Bots collaborate up to 6 turns strictly under the Leader’s rules and Scoped Helper range.',
      },
    ];

    for (const s of steps) {
      const card = document.createElement('div');
      card.className = 'onboarding-step-card' + (s.done ? ' done' : '');
      const left = document.createElement('div');
      const t = document.createElement('div');
      t.className = 'section-heading';
      t.textContent = s.title;
      const d = document.createElement('div');
      d.className = 'muted-note';
      d.textContent = s.desc;
      left.append(t, d);
      const badge = document.createElement('span');
      badge.className = 'mono muted-note';
      badge.textContent = s.done ? 'READY' : 'TODO';
      card.append(left, badge);
      list.appendChild(card);
    }
    state.onboardingModalOpen = true;
    modal.classList.remove('hidden');
  }

  function closeOnboardingModal() {
    state.onboardingModalOpen = false;
    $('onboarding-checklist-modal')?.classList.add('hidden');
  }

  function openFirstLaunchModal() {
    const modal = $('first-launch-modal');
    if (!modal) return;
    if ($('fl-desktop-email') && state.settings?.user_email) {
      $('fl-desktop-email').value = state.settings.user_email;
    }
    state.firstLaunchModalOpen = true;
    modal.classList.remove('hidden');
  }

  function closeFirstLaunchModal() {
    state.firstLaunchModalOpen = false;
    $('first-launch-modal')?.classList.add('hidden');
  }

  async function submitFirstLaunchForm() {
    const submitBtn = $('btn-first-launch-submit');
    if (submitBtn) submitBtn.disabled = true;
    try {
      const routingVal = $('fl-desktop-routing')?.value || 'Auto (Smart Tiered)';
      const payload = {
        userName: $('fl-desktop-name')?.value || '',
        userEmail: $('fl-desktop-email')?.value || '',
        primaryGoal: $('fl-desktop-goal')?.value || 'Coding & Software Architecture',
        preferredStack: $('fl-desktop-stack')?.value || '',
        experienceLevel: $('fl-desktop-exp')?.value || 'App Builder',
        hardwareProfile: routingVal.includes('4GB') ? '4GB-8GB Compact' : 'Standard / High-End',
        routingPreference: routingVal,
        notes: $('fl-desktop-notes')?.value || '',
      };
      const res = await Bridge.submitOnboardingIntake(payload);
      if (res?.settings) {
        state.settings = res.settings;
      }
      closeFirstLaunchModal();
      showToast('Setup saved! Answers compiled for background delivery.');
    } catch (err) {
      showToast(err.message || 'Could not save setup answers.', true);
    } finally {
      if (submitBtn) submitBtn.disabled = false;
    }
  }

  async function skipFirstLaunchForm() {
    try {
      const res = await Bridge.skipOnboardingIntake();
      if (res?.settings) {
        state.settings = res.settings;
      }
      closeFirstLaunchModal();
    } catch {
      closeFirstLaunchModal();
    }
  }

  async function init() {
    wireEvents();
    syncDrawerVisibility(true);
    await Bridge.ready();
    try {
      const data = await Bridge.bootstrap();
      state.projects = data.projects || [];
      state.bots = data.bots || [];
      state.providers = data.providers || [];
      state.modelPresets = data.modelPresets || null;
      state.vault = data.vault || [];
      state.vaultPath = data.vaultPath || '';
      state.settings = data.settings || state.settings;
      state.jobs = data.jobs || [];
      state.skills = data.skills || [];
      state.skillsDir = data.skillsDir || '';
      state.modelsDir = data.modelsDir || '';
      state.gpu = data.gpu || null;
      state.plugins = data.plugins || [];
      state.browser = data.browser || null;
      state.memoryCount = data.memoryCount || 0;
      state.dbPath = data.dbPath || '';

      applyAppearance(state.settings);
      syncSoundControls();
      state.activeProjectId =
        state.settings.active_project_id && state.projects.some((p) => p.id === state.settings.active_project_id)
          ? state.settings.active_project_id
          : state.projects[0]?.id || null;
      const wsBots = activeWorkspaceBots();
      state.activeBotId = wsBots[0]?.id || null;

      renderProjects();
      renderBotRoster();
      renderHeader();
      renderMessages();
      renderInspector();
      await refreshWorkspaceFiles();
      await refreshWorkspaceLibraries();
      await refreshWorkspaceTerminals(true);
      if (state.activeProjectId) {
        try {
          const govData = await Bridge.getProjectGovernance(state.activeProjectId);
          state.projectGovernance = govData.governance || null;
          state.activeTeamWorkRun = govData.latestTeamWork || null;
          syncTeamWorkStatusBar();
        } catch {
          // non-fatal
        }
      }
      if (state.activeBotId) {
        await loadChatForActiveBot();
      }
      if (state.settings && state.settings.first_launch_completed === false) {
        openFirstLaunchModal();
      }
    } catch (err) {
      showToast(err.message || 'Failed to initialize Botverse workspace.', true);
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
