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
    { id: 'terminal', label: 'Allowlisted Workspace Terminal' },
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

  const state = {
    projects: [],
    bots: [],
    providers: [],
    vault: [],
    vaultPath: '',
    settings: {
      theme: 'dark',
      verbosity: 'concise',
      strict_free_only: false,
      active_project_id: null,
      max_output_tokens: 0,
      local_max_ram_mb: 4096,
      local_max_concurrent: 1,
    },
    jobs: [],
    skills: [],
    skillsDir: '',
    plugins: [],
    browser: null,
    memories: [],
    memoryCount: 0,
    dbPath: '',
    activeProjectId: null,
    activeBotId: null,
    activeChat: null,
    threads: [],
    messages: [],
    files: [],
    currentSubpath: '',
    attachments: [],
    sendingBotId: null,
    activeTask: null,
    taskPollTimer: null,
    botErrors: {},
    searchQuery: '',
    inspectorOpen: !isOverlayInspectorViewport(),
    mobileNavOpen: false,
    modalOpen: false,
    modalTab: 'general',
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

  function hasDuplicateBotName(name, excludeBotId) {
    const target = String(name || '').trim().toLowerCase();
    if (!target) return false;
    return activeWorkspaceBots().some(
      (b) => b.id !== excludeBotId && String(b.name || '').trim().toLowerCase() === target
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
    if (state.activeTask && state.activeTask.status === 'running' && state.activeTask.bot_id === botId) {
      return 'working';
    }
    if (state.botErrors[botId]) return 'error';
    return 'idle';
  }

  function activeBot() {
    const wsBots = activeWorkspaceBots();
    return wsBots.find((b) => b.id === state.activeBotId) || null;
  }

  function activeProviderForBot(bot) {
    if (bot && bot.provider_id) {
      const found = state.providers.find((p) => p.id === bot.provider_id && p.configured_on_server);
      if (found) return found;
    }
    return state.providers.find((p) => p.enabled && p.configured_on_server) || null;
  }

  function applyTheme(theme) {
    const mode = theme === 'light' ? 'light' : 'dark';
    document.documentElement.setAttribute('data-theme', mode);
    const darkBtn = $('seg-theme-dark');
    const lightBtn = $('seg-theme-light');
    if (darkBtn) darkBtn.classList.toggle('active', mode === 'dark');
    if (lightBtn) lightBtn.classList.toggle('active', mode === 'light');
  }

  function syncDrawerVisibility() {
    syncAspectDataset();
    const inspector = $('right-inspector');
    inspector.classList.toggle('collapsed', !state.inspectorOpen);
    const rail = $('left-rail');
    rail.classList.toggle('mobile-open', state.mobileNavOpen);
    const backdrop = $('mobile-backdrop');
    const needBackdrop = state.mobileNavOpen || (state.inspectorOpen && isOverlayInspectorViewport());
    backdrop.classList.toggle('hidden', !needBackdrop);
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
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'project-item' + (p.id === state.activeProjectId ? ' active' : '');
      const nameSpan = document.createElement('span');
      nameSpan.textContent = p.name;
      const pathSpan = document.createElement('span');
      pathSpan.className = 'project-item-path mono';
      pathSpan.textContent = p.folder_name;
      btn.appendChild(nameSpan);
      btn.appendChild(pathSpan);
      btn.addEventListener('click', () => selectProject(p.id));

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

      row.append(btn, renBtn);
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
    const q = state.searchQuery.trim().toLowerCase();
    const filtered = q
      ? wsBots.filter(
          (b) =>
            b.name.toLowerCase().includes(q) ||
            (b.description || '').toLowerCase().includes(q) ||
            (b.role_tier || '').toLowerCase().includes(q) ||
            (b.team_label || '').toLowerCase().includes(q)
        )
      : wsBots;

    if (filtered.length === 0) {
      if (wsBots.length === 0) {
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
        empty.textContent = 'No matching agents found.';
        list.appendChild(empty);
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
          const nextName = input.value.trim();
          if (!nextName) return;
          if (hasDuplicateBotName(nextName, bot.id)) {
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

      const isActive = bot.id === state.activeBotId;
      const botStatus = getBotStatus(bot.id);
      const isWorking = botStatus === 'working';
      const isError = botStatus === 'error';

      const wrap = document.createElement('div');
      wrap.className = 'bot-row-wrap';

      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'bot-item' + (isActive ? ' active' : '');

      const avWrap = document.createElement('div');
      avWrap.className = 'bot-avatar-wrap';

      const avSlot = document.createElement('div');
      avSlot.className = 'bot-avatar-slot' + (isWorking ? ' working' : isError ? ' error' : '');
      avSlot.style.setProperty('--bot-hue', String(bot.accent_hue < 0 ? 210 : bot.accent_hue));
      const ctrl = Avatar.mountAvatar(avSlot, {
        size: 36,
        hue: bot.accent_hue,
        seed: bot.avatar_seed,
        state: isWorking ? 'working' : 'idle',
        animate: isWorking || isActive,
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

      wrap.append(btn, renBtn);
      list.appendChild(wrap);
    }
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

  function populateCreatorProviderSelect() {
    const sel = $('creator-bot-provider');
    if (!sel) return;
    const prevVal = sel.value;
    sel.replaceChildren();
    const optAuto = document.createElement('option');
    optAuto.value = '';
    optAuto.textContent = 'Auto-Route (Highest-priority eligible)';
    sel.appendChild(optAuto);
    for (const p of state.providers) {
      const opt = document.createElement('option');
      opt.value = String(p.id);
      opt.textContent = `${cleanProviderLabel(p.label)} (${p.model_id})`;
      sel.appendChild(opt);
    }
    if (prevVal && Array.from(sel.options).some((o) => o.value === prevVal)) {
      sel.value = prevVal;
    }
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
    const provSel = $('creator-bot-provider');
    if (provSel) provSel.value = '';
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

    if (creating) {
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
    const headerConnBtn = $('btn-header-connection');
    const headerConnSep = $('header-conn-sep');
    if (prov) {
      if (headerConnBtn) {
        headerConnBtn.textContent = cleanProviderLabel(prov.label);
        headerConnBtn.classList.remove('hidden');
      }
      if (headerConnSep) headerConnSep.classList.remove('hidden');
    } else {
      if (headerConnBtn) {
        headerConnBtn.textContent = '';
        headerConnBtn.classList.add('hidden');
      }
      if (headerConnSep) headerConnSep.classList.add('hidden');
    }

    const threadSel = $('select-thread');
    if (!creating && bot && state.threads.length > 0) {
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

  function renderMessages() {
    const bot = activeBot();
    const creating = isCreatorMode();
    const blank = $('blank-slate');
    const list = $('messages-list');
    const composerWrap = $('composer-wrap');
    const input = $('composer-input');
    const sendBtn = $('btn-send-message');

    if (creating) {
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

    for (const msg of state.messages) {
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
          const traceSpan = document.createElement('span');
          traceSpan.className = 'msg-trace mono';
          traceSpan.textContent = msg.model_trace;
          head.appendChild(traceSpan);
        }
        body.appendChild(head);

        if (Array.isArray(msg.tools_used) && msg.tools_used.length > 0) {
          const toolsWrap = document.createElement('div');
          toolsWrap.className = 'tool-traces';
          for (const t of msg.tools_used) {
            const det = document.createElement('details');
            det.className = 'tool-details';
            const sum = document.createElement('summary');
            sum.className = 'tool-summary mono';
            const statusMark = document.createElement('span');
            statusMark.className = t.status === 'ok' ? 'tool-ok' : 'tool-err';
            statusMark.textContent = t.status === 'ok' ? 'OK' : 'ERR';
            const label = document.createElement('span');
            label.textContent = `${t.tool} (${t.duration_ms}ms)`;
            sum.appendChild(statusMark);
            sum.appendChild(label);
            det.appendChild(sum);

            const pre = document.createElement('pre');
            pre.className = 'tool-output-pre mono';
            pre.textContent = `Args: ${JSON.stringify(t.args || {})}\n\n${t.result || ''}`;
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

    if (state.sendingBotId) {
      const pending = document.createElement('div');
      pending.className = 'msg-assistant';
      const avSlot = document.createElement('div');
      Avatar.mountAvatar(avSlot, {
        size: 32,
        hue: bot.accent_hue,
        seed: bot.avatar_seed,
        state: 'working',
        animate: true,
      });
      const body = document.createElement('div');
      body.className = 'msg-assistant-body';
      body.textContent = `${bot.name} is thinking and executing tools...`;
      pending.appendChild(avSlot);
      pending.appendChild(body);
      list.appendChild(pending);
    }

    const viewport = $('messages-viewport');
    viewport.scrollTop = viewport.scrollHeight;
  }

  function renderInspector() {
    const proj = activeProject();
    $('inspector-workspace-path').textContent = proj ? proj.workspace_path : '~/BotverseWorkspace/Default';
    $('inspector-memory-count').textContent = `${state.memoryCount} ${state.memoryCount === 1 ? 'memory' : 'memories'}`;
    $('badge-memory-count').textContent = String(state.memoryCount);
    $('badge-jobs-count').textContent = String(state.jobs.length);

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
      } else if (taskNoteChanged || messagesChanged) {
        syncActiveTaskBar();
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
    if (!wsBots.some((b) => b.id === state.activeBotId)) {
      state.activeBotId = wsBots[0]?.id || null;
      state.creatingBot = wsBots.length === 0;
    }
    renderProjects();
    renderBotRoster();
    renderHeader();
    renderInspector();
    await refreshWorkspaceFiles();
    await loadChatForActiveBot();
  }

  async function selectBot(botId) {
    stopTaskPolling();
    state.activeTask = null;
    state.creatingBot = false;
    state.activeBotId = botId;
    renderBotRoster();
    renderHeader();
    await loadChatForActiveBot();
  }

  async function loadChatForActiveBot() {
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

  async function handleSendMessage(ev) {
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

  // --- Settings Modal ---
  function openSettingsModal(tab) {
    const normalized = tab === 'memory' ? 'skills' : tab || 'general';
    state.modalTab = normalized;
    state.modalOpen = true;
    $('settings-modal').classList.remove('hidden');
    document.querySelectorAll('.modal-tab').forEach((btn) => {
      const isActive = btn.dataset.tab === state.modalTab;
      btn.classList.toggle('active', isActive);
      btn.setAttribute('aria-selected', String(isActive));
    });
    renderModalTab();
  }

  function closeSettingsModal() {
    if (state.previewAvatarCtrl) {
      state.previewAvatarCtrl.destroy();
      state.previewAvatarCtrl = null;
    }
    state.modalOpen = false;
    state.editingBotId = null;
    $('settings-modal').classList.add('hidden');
  }

  function renderModalTab() {
    if (state.previewAvatarCtrl) {
      state.previewAvatarCtrl.destroy();
      state.previewAvatarCtrl = null;
    }
    const pane = $('modal-tab-content');
    pane.replaceChildren();

    if (state.modalTab === 'general') renderGeneralTab(pane);
    else if (state.modalTab === 'connections') renderConnectionsTab(pane);
    else if (state.modalTab === 'bots') renderBotsTab(pane);
    else if (state.modalTab === 'skills') renderSkillsAndMemoryTab(pane);
    else if (state.modalTab === 'routines') renderRoutinesTab(pane);
  }

  function renderBotsTab(pane) {
    const wsBots = activeWorkspaceBots();
    const editing = state.editingBotId ? wsBots.find((b) => b.id === state.editingBotId) : null;
    let currentHue = editing ? editing.accent_hue : 150;
    let currentSeed = editing ? editing.avatar_seed : 0;
    const swatches = Avatar.AVATAR_SWATCHES || [];
    const variants = Avatar.AVATAR_VARIANTS || [];

    const sec = document.createElement('section');
    sec.className = 'pane-section';
    const title = document.createElement('h3');
    title.className = 'pane-title';
    const proj = activeProject();
    title.textContent = editing
      ? `Edit Agent: ${editing.name}`
      : `Create Agent in ${proj ? proj.name : 'Workspace'}`;
    sec.appendChild(title);

    // Live Retro-Robot Preview Strip with Color Swatches + Style Presets
    const strip = document.createElement('div');
    strip.className = 'avatar-preview-strip';
    const avSlot = document.createElement('div');
    state.previewAvatarCtrl = Avatar.mountAvatar(avSlot, {
      size: 76,
      hue: currentHue,
      seed: currentSeed,
      state: 'idle',
      animate: true,
    });
    const prevControls = document.createElement('div');
    prevControls.className = 'preview-pickers';

    const swatchRow = document.createElement('div');
    swatchRow.className = 'creator-swatch-row compact';
    const miniCtrls = [];

    for (const sw of swatches) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'creator-swatch-btn sm' + (sw.hue === currentHue ? ' active' : '');
      btn.style.setProperty('--swatch-color', sw.swatch);
      btn.title = sw.label;
      btn.setAttribute('aria-label', sw.label);
      btn.addEventListener('click', () => {
        currentHue = sw.hue;
        swatchRow.querySelectorAll('.creator-swatch-btn').forEach((el, idx) => {
          el.classList.toggle('active', swatches[idx].hue === currentHue);
        });
        if (state.previewAvatarCtrl) state.previewAvatarCtrl.setHue(currentHue);
        miniCtrls.forEach((c) => c && c.setHue && c.setHue(currentHue));
      });
      swatchRow.appendChild(btn);
    }

    const variantRow = document.createElement('div');
    variantRow.className = 'creator-variant-row compact';
    for (const v of variants) {
      const btn = document.createElement('button');
      btn.type = 'button';
      btn.className = 'creator-variant-btn sm' + (v.seed === (currentSeed % variants.length) ? ' active' : '');
      btn.title = v.label;
      btn.setAttribute('aria-label', v.label);
      const ctrl = Avatar.mountAvatar(btn, {
        size: 26,
        hue: currentHue,
        seed: v.seed,
        state: 'idle',
        animate: false,
      });
      miniCtrls.push(ctrl);
      btn.addEventListener('click', () => {
        currentSeed = v.seed;
        variantRow.querySelectorAll('.creator-variant-btn').forEach((el, idx) => {
          el.classList.toggle('active', variants[idx].seed === currentSeed);
        });
        if (state.previewAvatarCtrl) state.previewAvatarCtrl.setSeed(currentSeed);
      });
      variantRow.appendChild(btn);
    }

    const stateBar = document.createElement('div');
    stateBar.className = 'preview-state-bar';
    const stateLabel = document.createElement('span');
    stateLabel.className = 'control-sub';
    stateLabel.textContent = 'Preview animation';
    const stateSeg = document.createElement('div');
    stateSeg.className = 'segmented';
    const previewStates = [
      { id: 'idle', label: 'Idle' },
      { id: 'working', label: 'Working' },
      { id: 'waiting', label: 'Waiting' },
    ];
    previewStates.forEach((st, idx) => {
      const sb = document.createElement('button');
      sb.type = 'button';
      sb.className = 'seg-btn' + (idx === 0 ? ' active' : '');
      sb.textContent = st.label;
      sb.addEventListener('click', () => {
        stateSeg.querySelectorAll('.seg-btn').forEach((x) => x.classList.toggle('active', x === sb));
        if (state.previewAvatarCtrl) state.previewAvatarCtrl.setState(st.id);
      });
      stateSeg.appendChild(sb);
    });
    stateBar.append(stateLabel, stateSeg);

    prevControls.append(swatchRow, variantRow, stateBar);
    strip.append(avSlot, prevControls);
    sec.appendChild(strip);

    const form = document.createElement('form');
    const grid = document.createElement('div');
    grid.className = 'form-grid';

    const fName = document.createElement('div');
    fName.className = 'field';
    const lName = document.createElement('label');
    lName.textContent = 'Agent Name (Unique in Workspace)';
    const inName = document.createElement('input');
    inName.className = 'text-input';
    inName.maxLength = 48;
    inName.required = true;
    inName.placeholder = 'e.g. Commander, Analyst, Builder';
    inName.value = editing ? editing.name : '';
    const nameErr = document.createElement('div');
    nameErr.className = 'field-error hidden';
    nameErr.setAttribute('role', 'alert');
    fName.append(lName, inName, nameErr);

    const fProv = document.createElement('div');
    fProv.className = 'field';
    const lProv = document.createElement('label');
    lProv.textContent = 'Model Connection (Shareable)';
    const selProv = document.createElement('select');
    selProv.className = 'select-input';
    const optAuto = document.createElement('option');
    optAuto.value = '';
    optAuto.textContent = 'Auto-Route (Highest-priority eligible)';
    selProv.appendChild(optAuto);
    for (const p of state.providers) {
      const opt = document.createElement('option');
      opt.value = String(p.id);
      opt.textContent = `${cleanProviderLabel(p.label)} (${p.model_id})`;
      if (editing && editing.provider_id === p.id) opt.selected = true;
      selProv.appendChild(opt);
    }
    fProv.append(lProv, selProv);

    // Compact Team Hierarchy & Role Selector
    const fRole = document.createElement('div');
    fRole.className = 'field';
    const lRole = document.createElement('label');
    lRole.textContent = 'Role Tier';
    const selRole = document.createElement('select');
    selRole.className = 'select-input';
    const existingRole = editing ? String(editing.role_tier || 'Specialist') : 'Specialist';
    const isBuiltInRole = BOT_ROLE_TIERS.includes(existingRole) && existingRole !== 'Custom';
    for (const r of BOT_ROLE_TIERS) {
      const opt = document.createElement('option');
      opt.value = r;
      opt.textContent = r;
      if ((isBuiltInRole && existingRole === r) || (!isBuiltInRole && r === 'Custom')) {
        opt.selected = true;
      }
      selRole.appendChild(opt);
    }
    const inCustomRole = document.createElement('input');
    inCustomRole.className = 'text-input' + (selRole.value === 'Custom' ? '' : ' hidden');
    inCustomRole.maxLength = 24;
    inCustomRole.style.marginTop = '6px';
    inCustomRole.placeholder = 'Custom role label (e.g. QA Lead)';
    inCustomRole.value = !isBuiltInRole && existingRole !== 'Custom' ? existingRole : '';
    selRole.addEventListener('change', () => {
      inCustomRole.classList.toggle('hidden', selRole.value !== 'Custom');
      if (selRole.value === 'Custom') inCustomRole.focus();
    });
    fRole.append(lRole, selRole, inCustomRole);

    const fTeam = document.createElement('div');
    fTeam.className = 'field';
    const lTeam = document.createElement('label');
    lTeam.textContent = 'Team / Squad Tag (Optional)';
    const inTeam = document.createElement('input');
    inTeam.className = 'text-input';
    inTeam.maxLength = 32;
    inTeam.placeholder = 'e.g. Team 1, Alpha, Core';
    inTeam.value = editing ? String(editing.team_label || '') : '';
    fTeam.append(lTeam, inTeam);

    grid.append(fName, fProv, fRole, fTeam);

    // System Instructions (Optional)
    const fSys = document.createElement('div');
    fSys.className = 'field';
    fSys.style.marginTop = '8px';
    const lSys = document.createElement('label');
    lSys.textContent = 'System Instructions (Optional)';
    const inSys = document.createElement('textarea');
    inSys.className = 'textarea-input';
    inSys.rows = 2;
    inSys.placeholder = 'Define how this agent should reason, collaborate, or specialize...';
    inSys.value = editing ? String(editing.system_prompt || '') : '';
    fSys.append(lSys, inSys);

    const btnRow = document.createElement('div');
    btnRow.className = 'card-actions';
    btnRow.style.marginTop = '12px';
    const submitBtn = document.createElement('button');
    submitBtn.type = 'submit';
    submitBtn.className = 'btn-primary';
    submitBtn.textContent = editing ? 'Save Changes' : 'Create Agent';
    btnRow.appendChild(submitBtn);
    if (editing) {
      const cancelBtn = document.createElement('button');
      cancelBtn.type = 'button';
      cancelBtn.className = 'btn-secondary';
      cancelBtn.textContent = 'Cancel';
      cancelBtn.addEventListener('click', () => {
        state.editingBotId = null;
        renderModalTab();
      });
      btnRow.appendChild(cancelBtn);
    }

    function validateModalBotName() {
      const trimmed = inName.value.trim();
      const dup = trimmed ? hasDuplicateBotName(trimmed, editing ? editing.id : null) : false;
      if (dup) {
        nameErr.textContent = `A bot named "${trimmed}" already exists in this workspace.`;
        nameErr.classList.remove('hidden');
      } else {
        nameErr.textContent = '';
        nameErr.classList.add('hidden');
      }
      inName.classList.toggle('invalid', dup);
      submitBtn.disabled = !trimmed || dup;
    }
    inName.addEventListener('input', validateModalBotName);
    validateModalBotName();

    form.append(grid, fSys, btnRow);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const trimmed = inName.value.trim();
      if (!trimmed || hasDuplicateBotName(trimmed, editing ? editing.id : null)) {
        validateModalBotName();
        return;
      }
      const chosenRole =
        selRole.value === 'Custom'
          ? inCustomRole.value.trim() || 'Custom'
          : selRole.value;
      const chosenTools =
        editing && Array.isArray(editing.tools) ? editing.tools : AVAILABLE_TOOLS.map((t) => t.id);
      const payload = {
        project_id: editing ? editing.project_id : state.activeProjectId,
        name: trimmed,
        description: editing ? editing.description : '',
        system_prompt: inSys.value.trim(),
        provider_id: selProv.value ? Number(selProv.value) : null,
        tools: chosenTools,
        accent_hue: currentHue,
        avatar_seed: currentSeed,
        role_tier: chosenRole,
        team_label: inTeam.value.trim(),
      };
      try {
        if (editing) {
          const updated = await Bridge.updateBot(editing.id, payload);
          state.bots = state.bots.map((b) => (b.id === updated.id ? updated : b));
          state.editingBotId = null;
          showToast(`Updated agent ${updated.name}.`);
        } else {
          const created = await Bridge.createBot(payload);
          state.bots.push(created);
          state.creatingBot = false;
          state.activeBotId = created.id;
          await loadChatForActiveBot();
          showToast(`Created agent ${created.name}.`);
        }
        renderBotRoster();
        renderHeader();
        renderMessages();
        renderModalTab();
      } catch (err) {
        showToast(err.message || 'Could not save agent.', true);
      }
    });
    sec.appendChild(form);
    pane.appendChild(sec);

    // Existing Workspace Roster List
    if (wsBots.length > 0) {
      const listSec = document.createElement('section');
      listSec.className = 'pane-section';
      const lt = document.createElement('h3');
      lt.className = 'pane-title';
      lt.textContent = `Workspace Roster (${wsBots.length})`;
      const stack = document.createElement('div');
      stack.className = 'list-stack';
      for (const b of wsBots) {
        const card = document.createElement('div');
        card.className = 'entity-card';
        const row = document.createElement('div');
        row.className = 'entity-row';
        const left = document.createElement('div');
        left.className = 'entity-bot-identity';
        const avSlot = document.createElement('div');
        avSlot.className = 'bot-avatar-slot sm';
        avSlot.style.setProperty('--bot-hue', String(b.accent_hue));
        Avatar.mountAvatar(avSlot, {
          size: 32,
          hue: b.accent_hue,
          seed: b.avatar_seed,
          state: 'idle',
          animate: false,
          label: `${b.name} avatar`,
        });
        const textWrap = document.createElement('div');
        const headLine = document.createElement('div');
        headLine.style.display = 'flex';
        headLine.style.alignItems = 'center';
        headLine.style.gap = '6px';
        const nm = document.createElement('strong');
        nm.textContent = b.name;
        headLine.appendChild(nm);
        const badgeTxt = formatBotRoleBadge(b) || b.role_tier || 'Specialist';
        const badge = document.createElement('span');
        const tierKey = String(b.role_tier || '').toLowerCase();
        badge.className =
          'bot-role-badge' +
          (tierKey === 'leader' ? ' tier-leader' : tierKey === 'subleader' ? ' tier-subleader' : '');
        badge.textContent = badgeTxt;
        headLine.appendChild(badge);

        const assignedProv = b.provider_id ? state.providers.find((p) => p.id === b.provider_id) : null;
        const provText = assignedProv ? cleanProviderLabel(assignedProv.label) : 'Auto-Route';
        const meta = document.createElement('div');
        meta.className = 'muted-note mono';
        meta.textContent = `${provText} · ${b.tools.length} tools`;
        textWrap.append(headLine, meta);
        left.append(avSlot, textWrap);

        const acts = document.createElement('div');
        acts.className = 'card-actions';
        const editBtn = document.createElement('button');
        editBtn.type = 'button';
        editBtn.className = 'btn-link-sm';
        editBtn.textContent = 'Edit';
        editBtn.addEventListener('click', () => {
          state.editingBotId = b.id;
          renderModalTab();
        });
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn-danger-sm';
        delBtn.textContent = 'Delete';
        delBtn.addEventListener('click', async () => {
          await Bridge.deleteBot(b.id);
          state.bots = state.bots.filter((x) => x.id !== b.id);
          const remaining = activeWorkspaceBots();
          if (state.activeBotId === b.id) {
            state.activeBotId = remaining[0] ? remaining[0].id : null;
            await loadChatForActiveBot();
          }
          renderBotRoster();
          renderHeader();
          renderMessages();
          renderModalTab();
        });
        acts.append(editBtn, delBtn);
        row.append(left, acts);
        card.appendChild(row);
        stack.appendChild(card);
      }
      listSec.append(lt, stack);
      pane.appendChild(listSec);
    }
  }

  function cleanProviderLabel(rawLabel) {
    const raw = String(rawLabel || '').trim();
    if (!raw) return 'Connection';
    if (/^OpenRouter Free Router$/i.test(raw)) return 'OpenRouter Auto';
    const cleaned = raw
      .replace(/\s*\((?:Free|Paid|Pro Tier|Failover|Subagent\s*\/\s*Failover)\)\s*/gi, ' ')
      .replace(/\s{2,}/g, ' ')
      .trim();
    return cleaned || raw;
  }

  function renderConnectionsTab(pane) {
    // 1. Dedicated Local Markdown API Key Store (api_keys.md — Gemini, OpenRouter, Groq, Ollama)
    const vaultSec = document.createElement('section');
    vaultSec.className = 'pane-section';
    const vaultTitle = document.createElement('h3');
    vaultTitle.className = 'pane-title';
    vaultTitle.textContent = 'API Keys (api_keys.md)';
    const vaultSub = document.createElement('p');
    vaultSub.className = 'pane-sub';
    vaultSub.textContent =
      'Keys for Gemini, OpenRouter, Groq, and local Ollama are saved locally in api_keys.md (outside SQLite backups) and read strictly inside provider routing. Save them here or edit api_keys.md directly.';

    const fileBar = document.createElement('div');
    fileBar.className = 'vault-file-bar';
    const filePathEl = document.createElement('code');
    filePathEl.className = 'vault-file-path mono';
    filePathEl.textContent = state.vaultPath || 'api_keys.md';
    const reloadVaultBtn = document.createElement('button');
    reloadVaultBtn.type = 'button';
    reloadVaultBtn.className = 'btn-secondary-sm';
    reloadVaultBtn.textContent = 'Reload .md';
    reloadVaultBtn.addEventListener('click', async () => {
      reloadVaultBtn.disabled = true;
      try {
        const res = await Bridge.getVaultStatus();
        if (res.vault) state.vault = res.vault;
        if (res.vaultPath) state.vaultPath = res.vaultPath;
        if (res.providers) state.providers = res.providers;
        renderHeader();
        populateCreatorProviderSelect();
        renderModalTab();
        showToast('Reloaded keys from api_keys.md.');
      } catch (err) {
        showToast(err.message || 'Could not reload api_keys.md.', true);
      } finally {
        reloadVaultBtn.disabled = false;
      }
    });
    fileBar.append(filePathEl, reloadVaultBtn);
    vaultSec.append(vaultTitle, vaultSub, fileBar);

    const defaultVaultEntries = [
      {
        provider: 'gemini',
        label: 'Google Gemini',
        description: 'Powers all Gemini models (Hydrogen, Flash-Lite, Neon, and custom Gemini routes).',
        is_local: false,
        configured: false,
        masked_hint: '',
        base_url: '',
        default_base_url: '',
      },
      {
        provider: 'openrouter',
        label: 'OpenRouter',
        description: 'Powers OpenRouter Auto, Nemotron 3 Ultra 550B, Lightning, and Flint routes.',
        is_local: false,
        configured: false,
        masked_hint: '',
        base_url: '',
        default_base_url: '',
      },
      {
        provider: 'groq',
        label: 'Groq',
        description: 'Powers Groq ultra-fast inference routes (Llama 3.3, Mixtral, Qwen).',
        is_local: false,
        configured: false,
        masked_hint: '',
        base_url: '',
        default_base_url: '',
      },
      {
        provider: 'ollama',
        label: 'Ollama (Local)',
        description: 'Local Ollama or llama.cpp OpenAI-compatible endpoint URL and optional bearer token.',
        is_local: true,
        configured: false,
        masked_hint: '',
        base_url: '',
        default_base_url: 'http://127.0.0.1:11434/v1',
      },
    ];
    const vaultEntries = state.vault && state.vault.length > 0 ? state.vault : defaultVaultEntries;

    const placeholders = {
      gemini: 'Paste Gemini API key (AIza...)',
      openrouter: 'Paste OpenRouter API key (sk-or-v1-...)',
      groq: 'Paste Groq API key (gsk_...)',
      ollama: 'Optional local bearer token',
    };

    const vaultGrid = document.createElement('div');
    vaultGrid.className = 'vault-grid';

    for (const entry of vaultEntries) {
      const card = document.createElement('form');
      card.className = 'vault-card';
      card.dataset.provider = entry.provider;

      const head = document.createElement('div');
      head.className = 'vault-card-head';
      const lbl = document.createElement('strong');
      lbl.textContent = entry.label;
      const badge = document.createElement('span');
      badge.className = 'vault-status-badge mono' + (entry.configured ? ' configured' : '');
      if (entry.is_local) {
        badge.textContent = entry.configured ? 'Configured' : 'Not set';
      } else {
        badge.textContent = entry.configured ? `Stored (${entry.masked_hint || '••••'})` : 'Not set';
      }
      head.append(lbl, badge);

      const desc = document.createElement('div');
      desc.className = 'muted-note';
      desc.textContent = entry.description;

      const fieldsWrap = document.createElement('div');
      fieldsWrap.className = 'vault-fields';

      let urlInput = null;
      if (entry.is_local) {
        urlInput = document.createElement('input');
        urlInput.id = `vault-url-${entry.provider}`;
        urlInput.type = 'url';
        urlInput.className = 'text-input-sm';
        urlInput.placeholder = entry.default_base_url || 'http://127.0.0.1:11434/v1';
        urlInput.value = entry.base_url || '';
        urlInput.setAttribute('aria-label', `${entry.label} endpoint URL`);
        fieldsWrap.appendChild(urlInput);
      }

      const secretInput = document.createElement('input');
      secretInput.id = `vault-key-${entry.provider}`;
      secretInput.type = 'password';
      secretInput.autocomplete = 'off';
      secretInput.className = 'text-input-sm';
      secretInput.placeholder = entry.configured && !entry.is_local
        ? `Replace key (${entry.masked_hint || '••••'})`
        : placeholders[entry.provider] || 'Paste API key';
      secretInput.setAttribute('aria-label', `${entry.label} API key`);
      fieldsWrap.appendChild(secretInput);

      const actions = document.createElement('div');
      actions.className = 'vault-actions';

      const saveBtn = document.createElement('button');
      saveBtn.type = 'submit';
      saveBtn.className = 'btn-primary-xs';
      saveBtn.textContent = entry.configured ? 'Update' : 'Save';
      actions.appendChild(saveBtn);

      if (entry.configured) {
        const clearBtn = document.createElement('button');
        clearBtn.type = 'button';
        clearBtn.className = 'btn-danger-sm';
        clearBtn.textContent = 'Clear';
        clearBtn.addEventListener('click', async () => {
          try {
            const res = await Bridge.clearVaultCredential(entry.provider);
            if (res.vault) state.vault = res.vault;
            if (res.vaultPath) state.vaultPath = res.vaultPath;
            if (res.providers) state.providers = res.providers;
            showToast(`Cleared ${entry.label} from api_keys.md.`);
            renderHeader();
            populateCreatorProviderSelect();
            renderModalTab();
          } catch (err) {
            showToast(err.message || `Could not clear ${entry.label}.`, true);
          }
        });
        actions.appendChild(clearBtn);
      }

      card.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        try {
          const payload = {};
          if (entry.is_local) {
            const urlVal = (urlInput ? urlInput.value.trim() : '') || entry.default_base_url || 'http://127.0.0.1:11434/v1';
            payload.base_url = urlVal;
            const tokVal = secretInput.value.trim();
            if (tokVal) payload.api_key = tokVal;
          } else {
            const keyVal = secretInput.value.trim();
            if (!keyVal) {
              showToast(`Enter an API key for ${entry.label} first.`, true);
              secretInput.focus();
              return;
            }
            payload.api_key = keyVal;
          }
          saveBtn.disabled = true;
          const res = await Bridge.saveVaultCredential(entry.provider, payload);
          if (res.vault) state.vault = res.vault;
          if (res.vaultPath) state.vaultPath = res.vaultPath;
          if (res.providers) state.providers = res.providers;
          secretInput.value = '';
          showToast(`Saved ${entry.label} to api_keys.md.`);
          renderHeader();
          populateCreatorProviderSelect();
          renderModalTab();
        } catch (err) {
          showToast(err.message || `Could not save ${entry.label}.`, true);
        } finally {
          saveBtn.disabled = false;
        }
      });

      card.append(head, desc, fieldsWrap, actions);
      vaultGrid.appendChild(card);
    }

    vaultSec.appendChild(vaultGrid);
    pane.appendChild(vaultSec);

    const divider = document.createElement('hr');
    divider.className = 'settings-divider';
    pane.appendChild(divider);

    // 2. Routing Guardrail & Saved Model Routes
    const sec = document.createElement('section');
    sec.className = 'pane-section';
    const title = document.createElement('h3');
    title.className = 'pane-title';
    title.textContent = 'Model Routes & Routing Guardrail';
    const sub = document.createElement('p');
    sub.className = 'pane-sub';
    sub.textContent =
      'Routes automatically inherit credentials from your local vault above. Multiple bots can freely share any route.';
    sec.append(title, sub);

    // Strict Free-Only Routing Guardrail
    const guardCard = document.createElement('div');
    guardCard.className = 'guardrail-card';
    const guardCopy = document.createElement('div');
    guardCopy.className = 'guardrail-copy';
    const guardTitle = document.createElement('strong');
    guardTitle.textContent = 'Strict Free-Only Guardrail';
    const guardSub = document.createElement('div');
    guardSub.className = 'muted-note';
    guardSub.textContent =
      'Blocks paid model endpoints during automatic routing and failover. Persists across restarts.';
    guardCopy.append(guardTitle, guardSub);

    const guardSwitch = document.createElement('label');
    guardSwitch.className = 'guardrail-switch';
    const guardChk = document.createElement('input');
    guardChk.id = 'chk-settings-strict-free';
    guardChk.type = 'checkbox';
    guardChk.checked = Boolean(state.settings.strict_free_only);
    const guardTxt = document.createElement('span');
    guardTxt.textContent = guardChk.checked ? 'Enabled' : 'Off';
    guardChk.addEventListener('change', async () => {
      try {
        state.settings = await Bridge.updateSettings({ strict_free_only: guardChk.checked });
        guardTxt.textContent = state.settings.strict_free_only ? 'Enabled' : 'Off';
        renderHeader();
        showToast(
          state.settings.strict_free_only
            ? 'Strict Free-Only guardrail enabled.'
            : 'Strict Free-Only guardrail disabled.'
        );
      } catch (err) {
        guardChk.checked = Boolean(state.settings.strict_free_only);
        showToast(err.message || 'Could not update Strict Free-Only setting.', true);
      }
    });
    guardSwitch.append(guardChk, guardTxt);
    guardCard.append(guardCopy, guardSwitch);
    sec.appendChild(guardCard);

    const stack = document.createElement('div');
    stack.className = 'list-stack';
    for (const p of state.providers) {
      const card = document.createElement('div');
      card.className = 'entity-card';
      const row = document.createElement('div');
      row.className = 'entity-row';

      const displayLabel = cleanProviderLabel(p.label);
      const info = document.createElement('div');
      const nm = document.createElement('strong');
      nm.textContent = displayLabel;
      const meta = document.createElement('div');
      meta.className = 'muted-note mono';
      const statusText = p.configured_on_server
        ? p.provider_type === 'local'
          ? 'Ready (Local)'
          : `Ready (${p.key_hint || '••••'})`
        : 'Needs key in api_keys.md';
      const tokenText = p.max_tokens > 0 ? `${p.max_tokens} max tokens` : 'Auto tokens';
      meta.textContent = `${p.model_id} · ${tokenText} · ${statusText}`;
      info.append(nm, meta);

      const acts = document.createElement('div');
      acts.className = 'card-actions';

      const routeEditForm = document.createElement('form');
      routeEditForm.className = 'inline-key-form hidden';

      const tokensInput = document.createElement('input');
      tokensInput.type = 'number';
      tokensInput.min = '0';
      tokensInput.step = '1';
      tokensInput.className = 'text-input-sm inline-tokens-input';
      tokensInput.placeholder = 'Token limit (0 = Auto)';
      tokensInput.title = 'Max output tokens per response (0 or blank = Auto)';
      tokensInput.value = p.max_tokens > 0 ? String(p.max_tokens) : '';

      const saveBtn = document.createElement('button');
      saveBtn.type = 'submit';
      saveBtn.className = 'btn-primary-xs';
      saveBtn.textContent = 'Save';

      routeEditForm.append(tokensInput, saveBtn);
      routeEditForm.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        try {
          const updated = await Bridge.updateProvider(p.id, {
            max_tokens: Math.max(0, Math.floor(Number(tokensInput.value || 0)) || 0),
          });
          state.providers = state.providers.map((x) => (x.id === updated.id ? updated : x));
          showToast(`Saved route limits for ${cleanProviderLabel(updated.label)}.`);
          renderModalTab();
        } catch (err) {
          showToast(err.message || 'Could not save route settings.', true);
        }
      });

      const cfgBtn = document.createElement('button');
      cfgBtn.type = 'button';
      cfgBtn.className = 'btn-secondary-sm';
      cfgBtn.textContent = 'Limits';
      cfgBtn.addEventListener('click', () => {
        routeEditForm.classList.toggle('hidden');
        if (!routeEditForm.classList.contains('hidden')) tokensInput.focus();
      });
      acts.appendChild(cfgBtn);

      const testBtn = document.createElement('button');
      testBtn.type = 'button';
      testBtn.className = 'btn-secondary-sm';
      testBtn.textContent = 'Test';
      const testOut = document.createElement('div');
      testOut.className = 'muted-note mono hidden';
      testBtn.addEventListener('click', async () => {
        testBtn.disabled = true;
        testBtn.textContent = 'Testing...';
        try {
          const r = await Bridge.testProvider(p.id);
          testOut.textContent = `${r.ok ? 'OK' : 'FAIL'} (${r.latencyMs}ms): ${r.message}`;
          testOut.classList.remove('hidden');
        } catch (err) {
          testOut.textContent = `FAIL: ${err.message}`;
          testOut.classList.remove('hidden');
        } finally {
          testBtn.disabled = false;
          testBtn.textContent = 'Test';
        }
      });

      const toggleBtn = document.createElement('button');
      toggleBtn.type = 'button';
      toggleBtn.className = 'btn-link-sm';
      toggleBtn.textContent = p.enabled ? 'Disable' : 'Enable';
      toggleBtn.addEventListener('click', async () => {
        const updated = await Bridge.updateProvider(p.id, { enabled: !p.enabled });
        state.providers = state.providers.map((x) => (x.id === updated.id ? updated : x));
        renderHeader();
        renderModalTab();
      });

      acts.append(testBtn, toggleBtn);
      if (state.providers.length > 1) {
        const delBtn = document.createElement('button');
        delBtn.type = 'button';
        delBtn.className = 'btn-danger-sm';
        delBtn.textContent = 'Remove';
        delBtn.addEventListener('click', async () => {
          await Bridge.deleteProvider(p.id);
          state.providers = state.providers.filter((x) => x.id !== p.id);
          populateCreatorProviderSelect();
          renderModalTab();
        });
        acts.appendChild(delBtn);
      }

      row.append(info, acts);
      card.append(row, routeEditForm, testOut);
      stack.appendChild(card);
    }
    sec.appendChild(stack);
    pane.appendChild(sec);

    const divider2 = document.createElement('hr');
    divider2.className = 'settings-divider';
    pane.appendChild(divider2);

    // 3. Add Custom Model Route (inherits vault key automatically — no extra API key field required)
    const addSec = document.createElement('section');
    addSec.className = 'pane-section';
    const addTitle = document.createElement('h3');
    addTitle.className = 'pane-title';
    addTitle.textContent = 'Add Custom Model Route';
    const addSub = document.createElement('p');
    addSub.className = 'pane-sub';
    addSub.textContent =
      'Register an additional model ID for Gemini, OpenRouter, Groq, or Ollama. It automatically uses the matching key from your local vault.';

    const form = document.createElement('form');
    const g = document.createElement('div');
    g.className = 'form-grid';

    const inLabel = document.createElement('input');
    inLabel.className = 'text-input';
    inLabel.required = true;
    inLabel.placeholder = 'Label (e.g. Ollama Qwen 2.5)';
    const inModel = document.createElement('input');
    inModel.className = 'text-input';
    inModel.required = true;
    inModel.placeholder = 'Model ID (e.g. qwen2.5:7b or openrouter/free)';
    const selFamily = document.createElement('select');
    selFamily.className = 'select-input';
    [
      ['gemini', 'Google Gemini (uses Gemini vault key)'],
      ['openrouter', 'OpenRouter (uses OpenRouter vault key)'],
      ['groq', 'Groq (uses Groq vault key)'],
      ['ollama', 'Ollama Local (uses Ollama vault URL)'],
    ].forEach(([v, txt]) => {
      const o = document.createElement('option');
      o.value = v;
      o.textContent = txt;
      selFamily.appendChild(o);
    });
    const inMaxTokens = document.createElement('input');
    inMaxTokens.className = 'text-input';
    inMaxTokens.type = 'number';
    inMaxTokens.min = '0';
    inMaxTokens.step = '1';
    inMaxTokens.placeholder = 'Auto (0 = model default, e.g. 4096)';

    const wrapField = (lblText, el) => {
      const f = document.createElement('div');
      f.className = 'field';
      const l = document.createElement('label');
      l.textContent = lblText;
      f.append(l, el);
      return f;
    };

    g.append(
      wrapField('Provider', selFamily),
      wrapField('Label', inLabel),
      wrapField('Model ID', inModel),
      wrapField('Token Limit (0 = Auto)', inMaxTokens)
    );

    const addBtn = document.createElement('button');
    addBtn.type = 'submit';
    addBtn.className = 'btn-secondary-sm';
    addBtn.textContent = 'Add Model Route';

    form.append(g, addBtn);
    form.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      try {
        const family = selFamily.value;
        const ollamaVault = (state.vault || []).find((v) => v.provider === 'ollama');
        const mapping = {
          gemini: { provider_type: 'gemini', base_url: 'https://generativelanguage.googleapis.com', env_var_name: 'GEMINI_API_KEY' },
          openrouter: { provider_type: 'openai_compat', base_url: 'https://openrouter.ai/api/v1', env_var_name: 'OPENROUTER_API_KEY' },
          groq: { provider_type: 'openai_compat', base_url: 'https://api.groq.com/openai/v1', env_var_name: 'GROQ_API_KEY' },
          ollama: {
            provider_type: 'local',
            base_url: (ollamaVault && ollamaVault.base_url) || 'http://127.0.0.1:11434/v1',
            env_var_name: '',
          },
        }[family];

        const created = await Bridge.createProvider({
          label: inLabel.value.trim(),
          model_id: inModel.value.trim(),
          provider_type: mapping.provider_type,
          base_url: mapping.base_url,
          env_var_name: mapping.env_var_name,
          max_tokens: Math.max(0, Math.floor(Number(inMaxTokens.value || 0)) || 0),
          daily_cap: family === 'ollama' ? 10000 : 250,
          is_free: true,
          priority: state.providers.length + 1,
        });
        state.providers.push(created);
        showToast(`Added model route ${cleanProviderLabel(created.label)}.`);
        renderHeader();
        populateCreatorProviderSelect();
        renderModalTab();
      } catch (err) {
        showToast(err.message || 'Could not add model route.', true);
      }
    });

    addSec.append(addTitle, addSub, form);
    pane.appendChild(addSec);
  }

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
            renderInspector();
            renderModalTab();
          } catch (err) {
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
        showToast(`Saved skill ${res.skill.title || res.skill.filename}.`);
        renderInspector();
        renderModalTab();
      } catch (err) {
        showToast(err.message || 'Could not save skill.', true);
      }
    });
    compSec.appendChild(form);
    pane.appendChild(compSec);
  }

  async function renderSkillsAndMemoryTab(pane) {
    renderSkillsTab(pane);
    const divider = document.createElement('hr');
    divider.className = 'settings-divider';
    pane.appendChild(divider);
    await renderMemoryTab(pane);
  }

  async function renderMemoryTab(pane) {
    const sec = document.createElement('section');
    sec.className = 'pane-section';
    const title = document.createElement('h3');
    title.className = 'pane-title';
    title.textContent = 'Long-Term Semantic Memory (SQLite FTS5)';
    sec.appendChild(title);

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
    g.append(inFact, inCat);
    const addBtn = document.createElement('button');
    addBtn.type = 'submit';
    addBtn.className = 'btn-primary-xs';
    addBtn.style.marginTop = '8px';
    addBtn.textContent = 'Save Fact';
    addForm.append(g, addBtn);
    sec.appendChild(addForm);
    pane.appendChild(sec);

    const listWrap = document.createElement('div');
    listWrap.className = 'list-stack';
    pane.appendChild(listWrap);

    async function loadMemories(q) {
      const data = await Bridge.searchMemories(q || '');
      state.memories = data.memories || [];
      state.memoryCount = data.total ?? state.memories.length;
      renderInspector();
      listWrap.replaceChildren();
      if (state.memories.length === 0) {
        const empty = document.createElement('div');
        empty.className = 'muted-note';
        empty.textContent = 'No stored memories match this query.';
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
        meta.textContent = `${m.category} · #${m.id}`;
        left.append(txt, meta);
        const del = document.createElement('button');
        del.type = 'button';
        del.className = 'btn-danger-sm';
        del.textContent = 'Delete';
        del.addEventListener('click', async () => {
          await Bridge.deleteMemory(m.id);
          await loadMemories(inSearch.value.trim());
        });
        row.append(left, del);
        card.appendChild(row);
        listWrap.appendChild(card);
      }
    }

    btnSearch.addEventListener('click', () => loadMemories(inSearch.value.trim()));
    addForm.addEventListener('submit', async (ev) => {
      ev.preventDefault();
      await Bridge.addMemory(inFact.value.trim(), inCat.value.trim() || 'general', state.activeProjectId);
      inFact.value = '';
      await loadMemories(inSearch.value.trim());
    });

    await loadMemories('');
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
        applyTheme(state.settings.theme);
      } catch (err) {
        showToast(err.message || 'Could not save theme preference.', true);
      }
    };
    btnDark.addEventListener('click', () => setThemeMode('dark'));
    btnLight.addEventListener('click', () => setThemeMode('light'));
    themeSeg.append(btnDark, btnLight);
    themeCard.append(themeCopy, themeSeg);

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
    backupRow.append(backupBtn, backupDl);
    storageCard.append(stHead, wsLine, dbLine, browserLine, backupRow, backupMsg);

    genSec.append(gt, themeCard, tokenCard, localCard, storageCard);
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
        const nameVal = ($('creator-bot-name')?.value || '').trim();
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
        const provVal = $('creator-bot-provider')?.value || '';
        const submitBtn = $('btn-creator-submit');
        if (submitBtn) submitBtn.disabled = true;
        try {
          const allToolIds = AVAILABLE_TOOLS.map((t) => t.id);
          const created = await Bridge.createBot({
            project_id: state.activeProjectId,
            name: nameVal,
            description: '',
            system_prompt: '',
            provider_id: provVal ? Number(provVal) : null,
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
          renderBotRoster();
          await loadChatForActiveBot();
          showToast(`Created ${created.name}.`);
          $('composer-input')?.focus();
        } catch (err) {
          showToast(err.message || 'Could not create bot.', true);
        } finally {
          syncCreatorSubmitState();
        }
      });
    }
    $('btn-header-connection').addEventListener('click', () => openSettingsModal('connections'));
    $('btn-open-settings').addEventListener('click', () => openSettingsModal('general'));
    $('btn-nav-automations').addEventListener('click', () => openSettingsModal('routines'));
    $('btn-nav-skills').addEventListener('click', () => openSettingsModal('skills'));
    $('btn-open-skills-tab')?.addEventListener('click', () => openSettingsModal('skills'));
    $('btn-open-memory-tab').addEventListener('click', () => openSettingsModal('skills'));
    $('btn-open-routines-tab').addEventListener('click', () => openSettingsModal('routines'));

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
      const nextName = ($('input-rename-active-bot')?.value || '').trim();
      if (!bot || !nextName) return;
      if (hasDuplicateBotName(nextName, bot.id)) {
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

    $('input-agent-search').addEventListener('input', (ev) => {
      state.searchQuery = ev.target.value;
      renderBotRoster();
    });

    $('btn-toggle-new-folder').addEventListener('click', () => {
      const f = $('form-new-folder');
      f.classList.toggle('hidden');
      if (!f.classList.contains('hidden')) $('input-new-folder').focus();
    });

    $('form-new-folder').addEventListener('submit', async (ev) => {
      ev.preventDefault();
      const input = $('input-new-folder');
      const name = input.value.trim();
      if (!name) return;
      try {
        const created = await Bridge.createProject(name);
        state.projects.push(created);
        state.activeProjectId = created.id;
        state.activeBotId = null;
        state.creatingBot = true;
        input.value = '';
        $('form-new-folder').classList.add('hidden');
        renderProjects();
        renderBotRoster();
        renderHeader();
        renderMessages();
        renderInspector();
        await refreshWorkspaceFiles();
        showToast(`Created workspace folder ${created.folder_name}.`);
      } catch (err) {
        showToast(err.message || 'Could not create folder.', true);
      }
    });

    $('btn-mobile-menu').addEventListener('click', () => {
      state.mobileNavOpen = !state.mobileNavOpen;
      if (state.mobileNavOpen && isOverlayInspectorViewport()) {
        state.inspectorOpen = false;
      }
      syncDrawerVisibility();
    });

    $('mobile-backdrop').addEventListener('click', () => {
      state.mobileNavOpen = false;
      if (isOverlayInspectorViewport()) state.inspectorOpen = false;
      syncDrawerVisibility();
    });

    $('btn-toggle-inspector').addEventListener('click', () => {
      state.inspectorOpen = !state.inspectorOpen;
      if (state.inspectorOpen && isDrawerNavViewport()) {
        state.mobileNavOpen = false;
      }
      syncDrawerVisibility();
    });
    $('btn-close-inspector').addEventListener('click', () => {
      state.inspectorOpen = false;
      syncDrawerVisibility();
    });

    $('btn-refresh-files').addEventListener('click', refreshWorkspaceFiles);
    $('btn-close-file-preview').addEventListener('click', () => $('file-preview-box').classList.add('hidden'));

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

    $('btn-attach-file').addEventListener('click', () => $('input-file-attach').click());
    $('input-file-attach').addEventListener('change', async (ev) => {
      const files = Array.from(ev.target.files || []);
      for (const file of files.slice(0, 4)) {
        if (file.size > 4 * 1024 * 1024) {
          showToast(`${file.name} exceeds 4 MB limit.`, true);
          continue;
        }
        if (file.type === 'application/pdf' || file.name.toLowerCase().endsWith('.pdf')) {
          const b64 = await new Promise((resolve) => {
            const reader = new FileReader();
            reader.onload = () => resolve(String(reader.result || '').split(',')[1] || '');
            reader.readAsDataURL(file);
          });
          state.attachments.push({ name: file.name, mimeType: 'application/pdf', size: file.size, base64Data: b64 });
        } else {
          const text = await file.text();
          state.attachments.push({ name: file.name, mimeType: file.type || 'text/plain', size: file.size, textContent: text });
        }
      }
      ev.target.value = '';
      renderAttachments();
    });

    const composerInput = $('composer-input');
    composerInput.addEventListener('input', () => {
      composerInput.style.height = 'auto';
      composerInput.style.height = Math.min(140, composerInput.scrollHeight) + 'px';
      $('btn-send-message').disabled = Boolean(state.sendingBotId) || !composerInput.value.trim();
      updateMentionPopover();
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
        startNewChat();
      } else if (ev.key === 'Escape' && state.modalOpen) {
        closeSettingsModal();
      }
    });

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
        syncDrawerVisibility();
      });
    });
  }

  async function init() {
    wireEvents();
    syncDrawerVisibility();
    await Bridge.ready();
    try {
      const data = await Bridge.bootstrap();
      state.projects = data.projects || [];
      state.bots = data.bots || [];
      state.providers = data.providers || [];
      state.vault = data.vault || [];
      state.vaultPath = data.vaultPath || '';
      state.settings = data.settings || state.settings;
      state.jobs = data.jobs || [];
      state.skills = data.skills || [];
      state.skillsDir = data.skillsDir || '';
      state.plugins = data.plugins || [];
      state.browser = data.browser || null;
      state.memoryCount = data.memoryCount || 0;
      state.dbPath = data.dbPath || '';

      applyTheme(state.settings.theme);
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
      if (state.activeBotId) {
        await loadChatForActiveBot();
      }
    } catch (err) {
      showToast(err.message || 'Failed to initialize Botverse workspace.', true);
    }
  }

  document.addEventListener('DOMContentLoaded', init);
})();
