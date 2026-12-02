(() => {
  'use strict';

  let settingsApi = null;

  function ensureInitialized(name) {
    if (!settingsApi || typeof settingsApi[name] !== 'function') {
      throw new Error(`BotverseSettings not initialized before calling ${name}.`);
    }
    return settingsApi[name];
  }

  function init(ctx) {
    const {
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
    } = ctx;

    // --- Settings Modal ---
    function cleanupMemoryViz() {
      if (typeof state.memoryVizCleanup === 'function') {
        try {
          state.memoryVizCleanup();
        } catch {}
      }
      state.memoryVizCleanup = null;
    }

    function openSettingsModal(tab) {
      state.modalTab = tab || 'general';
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
      cleanupMemoryViz();
      if (state.previewAvatarCtrl) {
        state.previewAvatarCtrl.destroy();
        state.previewAvatarCtrl = null;
      }
      state.modalOpen = false;
      state.editingBotId = null;
      $('settings-modal').classList.add('hidden');
    }

    function renderModalTab() {
      cleanupMemoryViz();
      if (state.previewAvatarCtrl) {
        state.previewAvatarCtrl.destroy();
        state.previewAvatarCtrl = null;
      }
      const pane = $('modal-tab-content');
      pane.replaceChildren();

      if (state.modalTab === 'general') renderGeneralTab(pane);
      else if (state.modalTab === 'connections') renderConnectionsTab(pane);
      else if (state.modalTab === 'bots') renderBotsTab(pane);
      else if (state.modalTab === 'teamwork') void renderTeamWorkTab(pane);
      else if (state.modalTab === 'libraries') void renderLibrariesTab(pane);
      else if (state.modalTab === 'skills') renderSkillsTab(pane);
      else if (state.modalTab === 'memory') void renderMemoryTab(pane);
      else if (state.modalTab === 'routines') renderRoutinesTab(pane);
    }

    async function renderTeamWorkTab(pane) {
      const sec = document.createElement('section');
      sec.className = 'pane-section';
      const title = document.createElement('h3');
      title.className = 'pane-title';
      title.textContent = 'Team Work & Leader Governance';
      const sub = document.createElement('p');
      sub.className = 'pane-sub';
      sub.textContent =
        'Configure Project Leader authority, Scoped Helper Bot assistance, and launch bot-to-bot Team Work sessions (hard cap: 6 turns).';
      sec.append(title, sub);

      if (!state.activeProjectId) {
        const empty = document.createElement('div');
        empty.className = 'muted-note';
        empty.textContent = 'Create or select a workspace project first.';
        sec.appendChild(empty);
        pane.appendChild(sec);
        return;
      }

      try {
        const data = await Bridge.getProjectGovernance(state.activeProjectId);
        if (state.modalTab !== 'teamwork') return;
        state.projectGovernance = data.governance || null;
        state.activeTeamWorkRun = data.latestTeamWork || null;
      } catch {
        // keep cached governance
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

      const grid = document.createElement('div');
      grid.className = 'teamwork-grid';

      // Left Column: Governance Rules & Scoped Helper
      const leftCol = document.createElement('div');
      leftCol.className = 'teamwork-section';

      const h1 = document.createElement('div');
      h1.className = 'section-heading';
      h1.textContent = '1. Project Leader & Execution Authority';

      const buildBotSelect = (labelText, selectedId, includeNone) => {
        const grp = document.createElement('div');
        grp.className = 'field-group';
        const lbl = document.createElement('label');
        lbl.className = 'field-label';
        lbl.textContent = labelText;
        const sel = document.createElement('select');
        sel.className = 'select-input';
        if (includeNone) {
          const noneOpt = document.createElement('option');
          noneOpt.value = '';
          noneOpt.textContent = includeNone;
          sel.appendChild(noneOpt);
        }
        for (const b of wsBots) {
          const opt = document.createElement('option');
          opt.value = String(b.id);
          opt.textContent = `@${b.name} (${b.role_tier || 'Specialist'})`;
          if (selectedId && Number(selectedId) === Number(b.id)) opt.selected = true;
          sel.appendChild(opt);
        }
        grp.append(lbl, sel);
        return { grp, sel };
      };

      const { grp: leaderGrp, sel: leaderSel } = buildBotSelect('Project Leader Bot', gov.leader_bot_id, null);

      const modeGrp = document.createElement('div');
      modeGrp.className = 'field-group';
      const modeLbl = document.createElement('label');
      modeLbl.className = 'field-label';
      modeLbl.textContent = 'Action Authorization Rule';
      const modeSel = document.createElement('select');
      modeSel.className = 'select-input';
      [
        { v: 'leader_controlled', t: 'Leader Approval & Delegation (Bots act only when Leader allows / tags @BotName)' },
        { v: 'designated_bot', t: 'Designated Single Worker (Leader assigns 1 specific bot to do all the work)' },
      ].forEach((o) => {
        const opt = document.createElement('option');
        opt.value = o.v;
        opt.textContent = o.t;
        if ((gov.governance_mode || 'leader_controlled') === o.v) opt.selected = true;
        modeSel.appendChild(opt);
      });
      modeGrp.append(modeLbl, modeSel);

      const { grp: desigGrp, sel: desigSel } = buildBotSelect(
        'Designated Bot Assigned to Do All Work',
        gov.designated_bot_id || gov.leader_bot_id,
        null,
      );
      desigGrp.classList.toggle('hidden', modeSel.value !== 'designated_bot');
      modeSel.addEventListener('change', () => {
        desigGrp.classList.toggle('hidden', modeSel.value !== 'designated_bot');
      });

      const rulesGrp = document.createElement('div');
      rulesGrp.className = 'field-group';
      const rulesLbl = document.createElement('label');
      rulesLbl.className = 'field-label';
      rulesLbl.textContent = "Leader's Mandatory Rules (Enforced on Every Turn)";
      const rulesArea = document.createElement('textarea');
      rulesArea.className = 'text-input mono';
      rulesArea.rows = 3;
      rulesArea.value = gov.leader_rules || '';
      rulesArea.placeholder = "1. Follow the Leader's plan and never take autonomous side actions...";
      rulesGrp.append(rulesLbl, rulesArea);

      const h2 = document.createElement('div');
      h2.className = 'section-heading';
      h2.style.marginTop = '10px';
      h2.textContent = '2. Scoped Helper Bot Assignment';
      const h2Note = document.createElement('div');
      h2Note.className = 'muted-note';
      h2Note.textContent =
        'The Leader can assign 1 Helper Bot to assist other bots within a specific range or across the entire project. The Helper Bot never assists itself.';

      const { grp: helperGrp, sel: helperSel } = buildBotSelect(
        'Assigned Helper Bot',
        gov.helper_bot_id,
        'None (No Helper Bot assigned)',
      );

      const scopeGrp = document.createElement('div');
      scopeGrp.className = 'field-group';
      const scopeLbl = document.createElement('label');
      scopeLbl.className = 'field-label';
      scopeLbl.textContent = 'Helper Assistance Scope';
      const scopeSel = document.createElement('select');
      scopeSel.className = 'select-input';
      [
        { v: 'entire_project', t: 'Entire Project (Assists all other bots in this project)' },
        { v: 'specific_range', t: 'Specific Range (Assists only checked bots below)' },
      ].forEach((o) => {
        const opt = document.createElement('option');
        opt.value = o.v;
        opt.textContent = o.t;
        if ((gov.helper_scope_mode || 'entire_project') === o.v) opt.selected = true;
        scopeSel.appendChild(opt);
      });
      scopeGrp.append(scopeLbl, scopeSel);

      const rangeGrp = document.createElement('div');
      rangeGrp.className = 'field-group';
      rangeGrp.classList.toggle('hidden', scopeSel.value !== 'specific_range');
      const rangeLbl = document.createElement('span');
      rangeLbl.className = 'field-label';
      rangeLbl.textContent = 'Specific Range of Bots to Assist (Helper excluded automatically)';
      const rangeList = document.createElement('div');
      rangeList.className = 'helper-range-checklist';
      rangeGrp.append(rangeLbl, rangeList);

      const renderRangeCheckboxes = (selectedIds) => {
        rangeList.replaceChildren();
        const hId = Number(helperSel.value || 0);
        const selectedSet = new Set((selectedIds || []).map(Number));
        for (const b of wsBots) {
          const row = document.createElement('label');
          const isSelf = hId > 0 && Number(b.id) === hId;
          row.className = 'helper-range-item' + (isSelf ? ' disabled' : '');
          const left = document.createElement('span');
          left.textContent = `@${b.name} (${b.role_tier || 'Specialist'})` + (isSelf ? ' — Helper Bot cannot assist itself' : '');
          const chk = document.createElement('input');
          chk.type = 'checkbox';
          chk.value = String(b.id);
          chk.disabled = isSelf;
          chk.checked = !isSelf && selectedSet.has(Number(b.id));
          row.append(left, chk);
          rangeList.appendChild(row);
        }
      };
      renderRangeCheckboxes(gov.helper_range_bot_ids || []);
      helperSel.addEventListener('change', () => {
        const checked = Array.from(rangeList.querySelectorAll('input[type="checkbox"]:checked')).map((c) => Number(c.value));
        renderRangeCheckboxes(checked);
      });
      scopeSel.addEventListener('change', () => {
        rangeGrp.classList.toggle('hidden', scopeSel.value !== 'specific_range');
      });

      const saveRow = document.createElement('div');
      saveRow.className = 'card-actions';
      saveRow.style.marginTop = '8px';
      const saveGovBtn = document.createElement('button');
      saveGovBtn.type = 'button';
      saveGovBtn.className = 'btn-secondary-sm';
      saveGovBtn.textContent = 'Save Leader & Helper Rules';
      const saveStatus = document.createElement('span');
      saveStatus.className = 'muted-note mono';
      saveRow.append(saveGovBtn, saveStatus);

      const saveGovFromTab = async () => {
        const helperId = helperSel.value ? Number(helperSel.value) : null;
        const rangeIds = Array.from(rangeList.querySelectorAll('input[type="checkbox"]:checked'))
          .map((c) => Number(c.value))
          .filter((id) => id > 0 && id !== helperId);
        const payload = {
          leader_bot_id: leaderSel.value ? Number(leaderSel.value) : null,
          governance_mode: modeSel.value || 'leader_controlled',
          designated_bot_id: desigSel.value ? Number(desigSel.value) : null,
          leader_rules: rulesArea.value.trim(),
          helper_bot_id: helperId,
          helper_scope_mode: scopeSel.value || 'entire_project',
          helper_range_bot_ids: rangeIds,
        };
        const res = await Bridge.updateProjectGovernance(state.activeProjectId, payload);
        state.projectGovernance = res.governance;
        syncTeamWorkStatusBar();
        return res.governance;
      };

      saveGovBtn.addEventListener('click', async () => {
        try {
          await saveGovFromTab();
          saveStatus.textContent = 'Saved Leader & Helper governance.';
          showToast('Updated Project Leader & Scoped Helper rules.');
        } catch (err) {
          showToast(err.message || 'Could not save project governance.', true);
        }
      });

      leftCol.append(h1, leaderGrp, modeGrp, desigGrp, rulesGrp, h2, h2Note, helperGrp, scopeGrp, rangeGrp, saveRow);

      // Right Column: Launch & Transcript
      const rightCol = document.createElement('div');
      rightCol.className = 'teamwork-section';

      const h3 = document.createElement('div');
      h3.className = 'section-heading';
      h3.textContent = '3. Start Bot-to-Bot Team Work Conversation';

      const launchForm = document.createElement('form');
      launchForm.className = 'teamwork-launch-form';

      const goalGrp = document.createElement('div');
      goalGrp.className = 'field-group';
      const goalLbl = document.createElement('label');
      goalLbl.className = 'field-label';
      goalLbl.textContent = 'Shared Team Work Objective';
      const goalArea = document.createElement('textarea');
      goalArea.className = 'text-input';
      goalArea.rows = 3;
      goalArea.required = true;
      goalArea.placeholder = 'Describe the objective for the Leader and team to solve together...';
      goalGrp.append(goalLbl, goalArea);

      const launchRow = document.createElement('div');
      launchRow.className = 'teamwork-launch-row';
      const turnsGrp = document.createElement('div');
      turnsGrp.className = 'field-group';
      turnsGrp.style.flex = '1';
      const turnsLbl = document.createElement('label');
      turnsLbl.className = 'field-label';
      turnsLbl.textContent = 'Max Turns (Hard Cap: 6)';
      const turnsSel = document.createElement('select');
      turnsSel.className = 'select-input';
      [
        { v: '2', t: '2 Turns (Leader + 1 Specialist)' },
        { v: '3', t: '3 Turns (Kickoff + Execution + Review)' },
        { v: '4', t: '4 Turns (Balanced Team Work)' },
        { v: '5', t: '5 Turns (Deep Collaboration)' },
        { v: '6', t: '6 Turns (Maximum Cap)' },
      ].forEach((o) => {
        const opt = document.createElement('option');
        opt.value = o.v;
        opt.textContent = o.t;
        if (o.v === '4') opt.selected = true;
        turnsSel.appendChild(opt);
      });
      turnsGrp.append(turnsLbl, turnsSel);

      const execGrp = document.createElement('div');
      execGrp.className = 'field-group';
      execGrp.style.flex = '1';
      const execLbl = document.createElement('label');
      execLbl.className = 'field-label';
      execLbl.textContent = 'Execution Mode';
      const execSel = document.createElement('select');
      execSel.className = 'select-input';
      [
        { v: 'auto', t: 'Auto-Run All Turns' },
        { v: 'step', t: 'Step-by-Step (Start Paused)' },
      ].forEach((o) => {
        const opt = document.createElement('option');
        opt.value = o.v;
        opt.textContent = o.t;
        execSel.appendChild(opt);
      });
      execGrp.append(execLbl, execSel);
      launchRow.append(turnsGrp, execGrp);

      const startRow = document.createElement('div');
      startRow.className = 'card-actions';
      startRow.style.marginTop = '8px';
      const startBtn = document.createElement('button');
      startBtn.type = 'submit';
      startBtn.className = 'btn-primary-sm';
      startBtn.textContent = 'Start Team Work';
      startRow.appendChild(startBtn);
      launchForm.append(goalGrp, launchRow, startRow);

      const h4 = document.createElement('div');
      h4.className = 'section-heading';
      h4.style.marginTop = '12px';
      h4.textContent = 'Live Team Work Transcript & Controls';

      const ctrlBar = document.createElement('div');
      ctrlBar.className = 'teamwork-modal-controls hidden';
      const ctrlStatus = document.createElement('span');
      ctrlStatus.className = 'mono';
      const ctrlBtns = document.createElement('div');
      ctrlBtns.className = 'card-actions';
      const stepBtn = document.createElement('button');
      stepBtn.type = 'button';
      stepBtn.className = 'btn-secondary-xs';
      stepBtn.textContent = 'Next Turn';
      const pauseBtn = document.createElement('button');
      pauseBtn.type = 'button';
      pauseBtn.className = 'btn-secondary-xs';
      pauseBtn.textContent = 'Pause';
      const stopBtn = document.createElement('button');
      stopBtn.type = 'button';
      stopBtn.className = 'btn-danger-xs';
      stopBtn.textContent = 'Stop';
      ctrlBtns.append(stepBtn, pauseBtn, stopBtn);
      ctrlBar.append(ctrlStatus, ctrlBtns);

      const transcriptEl = document.createElement('div');
      transcriptEl.className = 'teamwork-transcript-list';

      const renderTabTranscript = () => {
        transcriptEl.replaceChildren();
        const run = state.activeTeamWorkRun;
        if (!run) {
          ctrlBar.classList.add('hidden');
          const empty = document.createElement('div');
          empty.className = 'muted-note';
          empty.textContent = 'No Team Work session started for this project yet.';
          transcriptEl.appendChild(empty);
          return;
        }
        ctrlBar.classList.remove('hidden');
        ctrlStatus.textContent = `Run #${run.id} · ${run.status.toUpperCase()} · Turn ${run.current_turn}/${run.max_turns}`;
        pauseBtn.textContent = run.status === 'paused' ? 'Resume' : 'Pause';
        const transcript = Array.isArray(run.transcript) ? run.transcript : [];
        for (const item of transcript) {
          const card = document.createElement('div');
          card.className = 'teamwork-turn-card';
          const head = document.createElement('div');
          head.className = 'teamwork-turn-head';
          const tSpan = document.createElement('span');
          tSpan.textContent = `Turn ${item.turn}/${run.max_turns} · @${item.bot_name} (${item.role_tier || 'Specialist'})`;
          const mSpan = document.createElement('span');
          mSpan.className = 'mono muted-note';
          mSpan.textContent = item.helper_bot_name
            ? `Helper: @${item.helper_bot_name}`
            : item.delegated_to_bot_name
              ? `Next: @${item.delegated_to_bot_name}`
              : '';
          head.append(tSpan, mSpan);
          const body = document.createElement('div');
          body.className = 'teamwork-turn-body';
          body.textContent = String(item.content || '');
          card.append(head, body);
          transcriptEl.appendChild(card);
        }
      };

      const runTabControl = async (action) => {
        await handleControlTeamWork(action);
        renderTabTranscript();
      };
      stepBtn.addEventListener('click', () => void runTabControl('step'));
      pauseBtn.addEventListener('click', () => {
        const st = state.activeTeamWorkRun?.status;
        void runTabControl(st === 'paused' ? 'resume' : 'pause');
      });
      stopBtn.addEventListener('click', () => void runTabControl('stop'));

      launchForm.addEventListener('submit', async (ev) => {
        ev.preventDefault();
        const goal = goalArea.value.trim();
        if (!goal) {
          goalArea.focus();
          return;
        }
        startBtn.disabled = true;
        startBtn.textContent = 'Running Team Work...';
        try {
          await saveGovFromTab();
          const maxTurns = Math.min(6, Math.max(1, Number(turnsSel.value || 4)));
          const autoRun = execSel.value !== 'step';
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
          renderTabTranscript();
          syncTeamWorkStatusBar();
          showToast(
            autoRun
              ? `Team Work completed (${res.run?.current_turn || 0}/${maxTurns} turns).`
              : `Team Work initialized in step-by-step mode (Turn 0/${maxTurns}).`,
          );
        } catch (err) {
          showToast(err.message || 'Team Work session failed.', true);
        } finally {
          startBtn.disabled = false;
          startBtn.textContent = 'Start Team Work';
        }
      });

      renderTabTranscript();
      rightCol.append(h3, launchForm, h4, ctrlBar, transcriptEl);
      grid.append(leftCol, rightCol);
      sec.appendChild(grid);
      pane.appendChild(sec);
    }

    async function renderLibrariesTab(pane) {
      const sec = document.createElement('section');
      sec.className = 'pane-section';

      const headRow = document.createElement('div');
      headRow.className = 'card-row';
      const title = document.createElement('h3');
      title.className = 'pane-title';
      title.textContent = 'Open-Source Libraries';
      const countBadge = document.createElement('span');
      countBadge.className = 'muted-note mono';
      countBadge.textContent = `${state.installedLibs.length} installed`;
      headRow.append(title, countBadge);

      const sub = document.createElement('p');
      sub.className = 'pane-sub';
      sub.textContent =
        'Browse categorized npm, PyPI, and CDN open-source packages or download any library directly into your active workspace libs/ directory.';

      if (!state.activeProjectId) {
        sec.append(headRow, sub);
        const empty = document.createElement('div');
        empty.className = 'muted-note';
        empty.textContent = 'Select or create a workspace project first.';
        sec.appendChild(empty);
        pane.appendChild(sec);
        return;
      }

      if (state.catalogLibs.length === 0) {
        await refreshWorkspaceLibraries();
        if (state.modalTab !== 'libraries') return;
      }
      countBadge.textContent = `${state.installedLibs.length} installed`;

      const toolbar = document.createElement('div');
      toolbar.className = 'settings-lib-toolbar';
      const ecoSel = document.createElement('select');
      ecoSel.className = 'select-input lib-eco-select';
      ecoSel.setAttribute('aria-label', 'Library ecosystem');
      [
        { v: 'npm', t: 'npm' },
        { v: 'pypi', t: 'PyPI' },
        { v: 'cdn', t: 'CDN' },
      ].forEach((o) => {
        const opt = document.createElement('option');
        opt.value = o.v;
        opt.textContent = o.t;
        if (state.libEcosystem === o.v) opt.selected = true;
        ecoSel.appendChild(opt);
      });

      const searchIn = document.createElement('input');
      searchIn.type = 'text';
      searchIn.className = 'text-input-sm lib-search-input';
      searchIn.placeholder = 'Search or package name...';
      searchIn.value = state.libQuery || '';

      const findBtn = document.createElement('button');
      findBtn.type = 'button';
      findBtn.className = 'btn-secondary-sm';
      findBtn.textContent = 'Find';
      toolbar.append(ecoSel, searchIn, findBtn);

      const directBtn = document.createElement('button');
      directBtn.type = 'button';
      directBtn.className = 'btn-primary-sm lib-direct-btn hidden';

      const tabsRow = document.createElement('div');
      tabsRow.className = 'segmented-control lib-tabs-row';
      const catTabBtn = document.createElement('button');
      catTabBtn.type = 'button';
      catTabBtn.className = 'seg-btn';
      const mixedTabBtn = document.createElement('button');
      mixedTabBtn.type = 'button';
      mixedTabBtn.className = 'seg-btn';
      tabsRow.append(catTabBtn, mixedTabBtn);

      const filterRow = document.createElement('div');
      filterRow.className = 'lib-filter-row';
      const listEl = document.createElement('div');
      listEl.className = 'lib-catalog-list';
      const installedWrap = document.createElement('div');
      installedWrap.className = 'lib-installed-wrap';
      const installedSub = document.createElement('div');
      installedSub.className = 'lib-subhead mono';
      installedSub.textContent = 'Installed in libs/';
      const installedList = document.createElement('div');
      installedList.className = 'lib-installed-list';
      installedWrap.append(installedSub, installedList);

      const drawLibs = () => {
        countBadge.textContent = `${state.installedLibs.length} installed`;
        const trimmedQuery = String(state.libQuery || '').trim();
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

        const specializedCats = state.catalogCategories.filter((c) => !c.isMixed && c.id !== 'mixed');
        const mixedCat = state.catalogCategories.find((c) => c.isMixed || c.id === 'mixed') || {
          id: 'mixed',
          label: 'Mixed (Multi-Skill)',
          description:
            'Multi-purpose libraries that bridge several skill domains across data transforms, AJAX networking, reactive UI state, or code generation.',
          isMixed: true,
        };
        const mixedLibs = state.catalogLibs.filter((item) => item.category === 'mixed');

        catTabBtn.textContent = `Categories (${specializedCats.length})`;
        catTabBtn.classList.toggle('active', state.libTab === 'categories');
        mixedTabBtn.textContent = `Mixed (${mixedLibs.length})`;
        mixedTabBtn.classList.toggle('active', state.libTab === 'mixed');

        listEl.replaceChildren();
        filterRow.replaceChildren();

        if (Array.isArray(state.libSearchResults)) {
          tabsRow.classList.add('hidden');
          filterRow.classList.add('hidden');
          const hRow = document.createElement('div');
          hRow.className = 'card-row';
          const lbl = document.createElement('span');
          lbl.className = 'lib-subhead mono';
          lbl.textContent = `Registry Results (${state.libSearchResults.length})`;
          const backBtn = document.createElement('button');
          backBtn.type = 'button';
          backBtn.className = 'btn-link-sm';
          backBtn.textContent = 'Back to categories';
          backBtn.addEventListener('click', () => {
            state.libSearchResults = null;
            drawLibs();
          });
          hRow.append(lbl, backBtn);
          listEl.appendChild(hRow);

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
            for (const item of state.libSearchResults.slice(0, 12)) {
              itemsWrap.appendChild(buildLibraryItemRow(item));
            }
            card.appendChild(itemsWrap);
            listEl.appendChild(card);
          }
        } else {
          tabsRow.classList.remove('hidden');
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
              drawLibs();
            });
            filterRow.appendChild(allBtn);

            for (const cat of specializedCats) {
              const cBtn = document.createElement('button');
              cBtn.type = 'button';
              cBtn.className = 'common-alias-btn' + (state.libCategoryFilter === cat.id ? ' active' : '');
              cBtn.textContent = cat.label;
              cBtn.addEventListener('click', () => {
                state.libCategoryFilter = cat.id;
                drawLibs();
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
                drawLibs();
                showToast(`Removed ${lib.name}.`);
              } catch (err) {
                showToast(err.message || 'Could not remove library.', true);
              }
            });
            row.append(info, delBtn);
            installedList.appendChild(row);
          }
        }
      };

      ecoSel.addEventListener('change', (ev) => {
        state.libEcosystem = ev.target.value || 'npm';
        state.libSearchResults = null;
        drawLibs();
      });
      searchIn.addEventListener('input', (ev) => {
        state.libQuery = ev.target.value || '';
        drawLibs();
      });
      searchIn.addEventListener('keydown', (ev) => {
        if (ev.key === 'Enter') {
          ev.preventDefault();
          findBtn.click();
        }
      });
      findBtn.addEventListener('click', async () => {
        try {
          const res = await Bridge.searchOpenSourceLibraries(state.libQuery.trim(), state.libEcosystem);
          state.libSearchResults = res.results || [];
          drawLibs();
        } catch (err) {
          showToast(err.message || 'Library search failed.', true);
        }
      });
      directBtn.addEventListener('click', () => downloadWorkspaceLibrary(state.libEcosystem, state.libQuery.trim()));
      catTabBtn.addEventListener('click', () => {
        state.libTab = 'categories';
        state.libSearchResults = null;
        drawLibs();
      });
      mixedTabBtn.addEventListener('click', () => {
        state.libTab = 'mixed';
        state.libSearchResults = null;
        drawLibs();
      });

      drawLibs();
      sec.append(headRow, sub, toolbar, directBtn, tabsRow, filterRow, listEl, installedWrap);
      pane.appendChild(sec);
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
      lProv.textContent = 'API Route Assignment';
      const selProv = document.createElement('select');
      selProv.className = 'select-input';
      populateGroupedProviderSelect(
        selProv,
        editing ? editing.provider_id : null,
        'Auto-Route (Highest-priority eligible)'
      );
      const selBotModel = document.createElement('select');
      selBotModel.className = 'select-input';
      selBotModel.style.marginTop = '6px';
      const syncFormModelSelect = (preserveOverride) => {
        const selectedProv = selProv.value
          ? state.providers.find((p) => Number(p.id) === Number(selProv.value))
          : activeProviderForBot(editing);
        const mockBot = { model_override: preserveOverride ? (editing ? editing.model_override : '') : '' };
        populateBotModelSelect(selBotModel, mockBot, selectedProv);
      };
      syncFormModelSelect(true);
      selProv.addEventListener('change', () => syncFormModelSelect(false));
      fProv.append(lProv, selProv, selBotModel);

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

      const fPersonality = document.createElement('div');
      fPersonality.className = 'field';
      const lPersonality = document.createElement('label');
      lPersonality.textContent = 'Personality Tone';
      const selPersonality = document.createElement('select');
      selPersonality.className = 'select-input';
      const currentPersonality = normalizePersonality(editing ? editing.personality : 'neutral');
      for (const p of AGENT_PERSONALITIES) {
        const opt = document.createElement('option');
        opt.value = p.id;
        opt.textContent = p.label;
        if (p.id === currentPersonality) opt.selected = true;
        selPersonality.appendChild(opt);
      }
      fPersonality.append(lPersonality, selPersonality);

      grid.append(fName, fProv, fRole, fTeam, fPersonality);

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
          personality: normalizePersonality(selPersonality.value),
          provider_id: selProv.value ? Number(selProv.value) : null,
          model_override: selBotModel.value || '',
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
            if (updated.switch_status === 'queued' || updated.has_pending_switch) {
              showToast(`Updated ${updated.name}. API switch queued until active task completes.`);
            } else {
              showToast(`Updated agent ${updated.name}.`);
            }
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

          const meta = document.createElement('div');
          meta.className = 'muted-note mono';
          const activeApiTxt = formatTargetApiDescription(b.provider_id, b.model_override);
          const pendingTxt = b.has_pending_switch
            ? ` · Queued -> ${formatTargetApiDescription(b.pending_provider_id, b.pending_model_override)}`
            : '';
          meta.textContent = `${b.tools.length} tools · ${activeApiTxt}${pendingTxt}`;
          textWrap.append(headLine, meta);
          left.append(avSlot, textWrap);

          const acts = document.createElement('div');
          acts.className = 'card-actions';

          const inlineProvSel = document.createElement('select');
          inlineProvSel.className = 'bot-row-provider-select mono';
          inlineProvSel.setAttribute('aria-label', `API or local model for ${b.name}`);
          inlineProvSel.title = 'Pin this specialist bot to a specific API or local model';
          populateGroupedProviderSelect(inlineProvSel, b.provider_id, 'Auto-Route');
          inlineProvSel.addEventListener('change', () => {
            void assignProviderToBot(b.id, inlineProvSel.value ? Number(inlineProvSel.value) : null, '');
          });
          acts.appendChild(inlineProvSel);

          const inlineModelSel = document.createElement('select');
          inlineModelSel.className = 'bot-row-provider-select mono';
          inlineModelSel.setAttribute('aria-label', `Model ID for ${b.name}`);
          inlineModelSel.title = 'Select specific model ID for this bot';
          populateBotModelSelect(inlineModelSel, b, activeProviderForBot(b));
          inlineModelSel.addEventListener('change', () => {
            void assignProviderToBot(b.id, b.provider_id, inlineModelSel.value || '');
          });
          acts.appendChild(inlineModelSel);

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
          delBtn.addEventListener('click', () => {
            openConfirmDeleteBotModal(b);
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

      const localDivider = document.createElement('hr');
      localDivider.className = 'settings-divider';
      pane.appendChild(localDivider);

      // 1.5 Drag-and-Drop Local Models (.gguf / Modelfile) & Runtime Discovery
      const localSec = document.createElement('section');
      localSec.className = 'pane-section';
      const localTitle = document.createElement('h3');
      localTitle.className = 'pane-title';
      localTitle.textContent = 'Local Models (Drag & Drop)';
      const localSub = document.createElement('p');
      localSub.className = 'pane-sub';
      localSub.textContent =
        'Drag and drop .gguf, .ggml, .bin, .safetensors, .onnx, or Ollama Modelfile files here — or straight onto the chat canvas — to register them with iGPU-tuned offload and chat immediately.';
      localSec.append(localTitle, localSub);

      const dropzone = document.createElement('div');
      dropzone.className = 'local-model-dropzone';
      const dzTitle = document.createElement('div');
      dzTitle.className = 'local-model-dropzone-title';
      dzTitle.textContent = 'Drop local model weights or Modelfile here';
      const dzSub = document.createElement('div');
      dzSub.className = 'local-model-dropzone-sub mono';
      dzSub.textContent = '.gguf · .ggml · .bin · .safetensors · .onnx · Modelfile';

      const localControls = document.createElement('div');
      localControls.className = 'local-model-controls-row';

      const ollamaVault = vaultEntries.find((e) => e.provider === 'ollama');
      const localEndpointInput = document.createElement('input');
      localEndpointInput.type = 'url';
      localEndpointInput.className = 'text-input-sm local-model-url-input mono';
      localEndpointInput.placeholder = 'http://127.0.0.1:11434/v1';
      localEndpointInput.value = (ollamaVault && ollamaVault.base_url) || 'http://127.0.0.1:11434/v1';
      localEndpointInput.setAttribute('aria-label', 'Local runtime endpoint URL');

      const assignLabel = document.createElement('label');
      assignLabel.className = 'local-model-assign-label';
      const assignChk = document.createElement('input');
      assignChk.type = 'checkbox';
      const curBot = activeBot();
      assignChk.checked = Boolean(curBot);
      const assignSpan = document.createElement('span');
      assignSpan.textContent = curBot ? `Use in chat (${curBot.name})` : 'Assign to active bot';
      assignLabel.append(assignChk, assignSpan);

      const hiddenModelInput = document.createElement('input');
      hiddenModelInput.type = 'file';
      hiddenModelInput.className = 'sr-only';
      hiddenModelInput.accept = '.gguf,.ggml,.bin,.safetensors,.onnx,.modelfile,Modelfile';
      hiddenModelInput.addEventListener('change', async () => {
        const f = hiddenModelInput.files && hiddenModelInput.files[0];
        hiddenModelInput.value = '';
        if (!f) return;
        await handleImportLocalModelFile(f, {
          baseUrl: localEndpointInput.value.trim(),
          assignBotId: assignChk.checked && state.activeBotId ? state.activeBotId : null,
        });
      });

      const browseModelBtn = document.createElement('button');
      browseModelBtn.type = 'button';
      browseModelBtn.className = 'btn-primary-xs';
      browseModelBtn.textContent = 'Browse Model File';
      browseModelBtn.addEventListener('click', async () => {
        if (Bridge.isNativeDesktop()) {
          browseModelBtn.disabled = true;
          try {
            const res = await Bridge.pickLocalModelFile(
              assignChk.checked && state.activeBotId ? state.activeBotId : null,
              localEndpointInput.value.trim()
            );
            if (!res || res.cancelled) return;
            if (res.providers) state.providers = res.providers;
            if (res.bots) state.bots = res.bots;
            renderBotRoster();
            renderHeader();
            populateCreatorProviderSelect();
            renderModalTab();
            const targetBot = res.assigned_bot_id ? state.bots.find((b) => b.id === res.assigned_bot_id) : null;
            showToast(`${res.runtime_message || `Registered ${res.label}.`}${targetBot ? ` Assigned to ${targetBot.name}.` : ''}`);
          } catch (err) {
            showToast(err.message || 'Could not import local model file.', true);
          } finally {
            browseModelBtn.disabled = false;
          }
        } else {
          hiddenModelInput.click();
        }
      });

      const scanBtn = document.createElement('button');
      scanBtn.type = 'button';
      scanBtn.className = 'btn-secondary-sm';
      scanBtn.textContent = state.scanningLocalModels ? 'Scanning...' : 'Scan Local Runtime';
      scanBtn.disabled = Boolean(state.scanningLocalModels);
      scanBtn.addEventListener('click', async () => {
        state.scanningLocalModels = true;
        scanBtn.disabled = true;
        scanBtn.textContent = 'Scanning...';
        try {
          state.discoveredLocalModels = await Bridge.discoverLocalModels();
          renderModalTab();
        } catch (err) {
          showToast(err.message || 'Could not scan local model runtimes.', true);
        } finally {
          state.scanningLocalModels = false;
        }
      });

      localControls.append(localEndpointInput, browseModelBtn, scanBtn, assignLabel, hiddenModelInput);
      dropzone.append(dzTitle, dzSub, localControls);

      dropzone.addEventListener('dragover', (ev) => {
        ev.preventDefault();
        dropzone.classList.add('drag-active');
      });
      dropzone.addEventListener('dragleave', () => {
        dropzone.classList.remove('drag-active');
      });
      dropzone.addEventListener('drop', async (ev) => {
        ev.preventDefault();
        dropzone.classList.remove('drag-active');
        const dropped = Array.from(ev.dataTransfer?.files || []);
        const modelFile = dropped.find((f) => isLocalModelFileName(f.name)) || dropped[0];
        if (!modelFile) return;
        await handleImportLocalModelFile(modelFile, {
          baseUrl: localEndpointInput.value.trim(),
          assignBotId: assignChk.checked && state.activeBotId ? state.activeBotId : null,
        });
      });

      localSec.appendChild(dropzone);

      if (state.discoveredLocalModels) {
        const scanInfo = state.discoveredLocalModels;
        const runtimeMeta = document.createElement('div');
        runtimeMeta.className = 'muted-note mono';
        runtimeMeta.style.marginTop = '8px';
        const statusParts = [
          `Ollama: ${scanInfo.ollamaOnline ? 'Online' : 'Offline'}`,
          `llama-server: ${scanInfo.llamaServerOnline ? 'Online' : 'Offline'}`,
          `llama-cli: ${scanInfo.llamaCliAvailable ? 'Ready' : 'Not on PATH'}`,
        ];
        runtimeMeta.textContent = statusParts.join(' · ');
        localSec.appendChild(runtimeMeta);

        const discList = document.createElement('div');
        discList.className = 'local-model-discovered-list';
        const models = Array.isArray(scanInfo.models) ? scanInfo.models : [];
        if (models.length === 0) {
          const emptyDisc = document.createElement('div');
          emptyDisc.className = 'muted-note';
          emptyDisc.textContent = 'No models detected yet. Start Ollama / llama-server or drop a .gguf file above.';
          discList.appendChild(emptyDisc);
        } else {
          for (const dm of models) {
            const item = document.createElement('div');
            item.className = 'entity-card';
            const row = document.createElement('div');
            row.className = 'entity-row';
            const left = document.createElement('div');
            const nm = document.createElement('strong');
            nm.textContent = dm.label || dm.model_id;
            const mMeta = document.createElement('div');
            mMeta.className = 'muted-note mono';
            const metaParts = [dm.runtime, dm.model_id];
            if (dm.parameter_size) metaParts.push(dm.parameter_size);
            if (dm.quantization) metaParts.push(dm.quantization);
            if (dm.size_bytes) metaParts.push(formatByteSize(dm.size_bytes));
            mMeta.textContent = metaParts.join(' · ');
            left.append(nm, mMeta);

            const useBtn = document.createElement('button');
            useBtn.type = 'button';
            useBtn.className = 'btn-secondary-sm';
            useBtn.textContent = curBot ? `Use with ${curBot.name}` : 'Add Route';
            useBtn.addEventListener('click', async () => {
              useBtn.disabled = true;
              try {
                const res = await Bridge.importLocalModel({
                  filename: `${dm.model_id}.gguf`,
                  model_id: dm.model_id,
                  label: dm.label || dm.model_id,
                  base_url: dm.base_url || localEndpointInput.value.trim(),
                  source_path: dm.source_path || '',
                  file_size: dm.size_bytes || 0,
                  assign_bot_id: state.activeBotId || null,
                });
                if (res.providers) state.providers = res.providers;
                if (res.bots) state.bots = res.bots;
                renderBotRoster();
                renderHeader();
                populateCreatorProviderSelect();
                renderModalTab();
                showToast(`Connected ${dm.model_id}${curBot ? ` to ${curBot.name}` : ''}.`);
              } catch (err) {
                showToast(err.message || 'Could not add local model.', true);
              } finally {
                useBtn.disabled = false;
              }
            });
            row.append(left, useBtn);
            item.appendChild(row);
            discList.appendChild(item);
          }
        }
        localSec.appendChild(discList);
      }

      pane.appendChild(localSec);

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

      const currentActiveBot = activeBot();
      const secondaryBuiltInPresets = {
        gemini: new Set(['gemini flash-lite', 'gemini neon']),
        openrouter: new Set(['nemotron 3 ultra 550b', 'nemotron 3.5 lightning', 'recursive flint v1.0']),
      };
      const isSecondaryPreset = (prov) => {
        const fam = inferProviderFamily(prov);
        const set = secondaryBuiltInPresets[fam];
        if (!set) return false;
        return set.has(cleanProviderLabel(prov.label).toLowerCase());
      };
      const fallbackFamilyKept = new Set();
      const visibleProviders = state.providers.filter((prov) => {
        if (!isSecondaryPreset(prov)) return true;
        if (currentActiveBot && Number(currentActiveBot.provider_id) === Number(prov.id)) return true;
        const fam = inferProviderFamily(prov);
        const hasPrimary = state.providers.some((other) => inferProviderFamily(other) === fam && !isSecondaryPreset(other));
        if (hasPrimary) return false;
        if (!fallbackFamilyKept.has(fam)) {
          fallbackFamilyKept.add(fam);
          return true;
        }
        return false;
      });

      const stack = document.createElement('div');
      stack.className = 'list-stack';
      for (const p of visibleProviders) {
        const card = document.createElement('div');
        card.className = 'entity-card';
        const row = document.createElement('div');
        row.className = 'entity-row';

        const rawCleanLabel = cleanProviderLabel(p.label);
        const displayLabel =
          rawCleanLabel === 'Gemini Hydrogen'
            ? 'Google Gemini'
            : rawCleanLabel === 'OpenRouter Auto'
            ? 'OpenRouter'
            : rawCleanLabel;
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

        // Inline Model Picker directly on the provider card
        const modelRow = document.createElement('div');
        modelRow.className = 'route-model-row';
        const routeModelSel = document.createElement('select');
        routeModelSel.className = 'bot-row-provider-select route-model-select mono';
        routeModelSel.setAttribute('aria-label', `Model ID for ${displayLabel}`);
        routeModelSel.title = `Switch model for ${displayLabel}`;
        const familyModels = getModelOptionsForProvider(p);
        for (const fm of familyModels) {
          const opt = document.createElement('option');
          opt.value = fm.model_id;
          opt.textContent = fm.model_id;
          if (fm.model_id === p.model_id) opt.selected = true;
          routeModelSel.appendChild(opt);
        }
        routeModelSel.addEventListener('change', async () => {
          const nextMid = routeModelSel.value;
          if (!nextMid || nextMid === p.model_id) return;
          try {
            const updated = await Bridge.updateProvider(p.id, { model_id: nextMid });
            state.providers = state.providers.map((x) => (x.id === updated.id ? updated : x));
            renderHeader();
            populateCreatorProviderSelect();
            renderModalTab();
            showToast(`Updated ${cleanProviderLabel(updated.label)} model to ${updated.model_id}.`);
          } catch (err) {
            showToast(err.message || 'Could not update route model.', true);
            renderModalTab();
          }
        });
        modelRow.appendChild(routeModelSel);
        info.append(nm, meta, modelRow);

        const acts = document.createElement('div');
        acts.className = 'card-actions';

        const routeEditForm = document.createElement('form');
        routeEditForm.className = 'inline-key-form hidden';

        const modelIdInput = document.createElement('input');
        modelIdInput.type = 'text';
        modelIdInput.className = 'text-input-sm mono';
        modelIdInput.placeholder = 'Custom Model ID';
        modelIdInput.title = 'Enter any model ID supported by this provider';
        modelIdInput.value = p.model_id || '';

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

        routeEditForm.append(modelIdInput, tokensInput, saveBtn);
        routeEditForm.addEventListener('submit', async (ev) => {
          ev.preventDefault();
          try {
            const nextModelId = modelIdInput.value.trim() || p.model_id;
            const updated = await Bridge.updateProvider(p.id, {
              model_id: nextModelId,
              max_tokens: Math.max(0, Math.floor(Number(tokensInput.value || 0)) || 0),
            });
            state.providers = state.providers.map((x) => (x.id === updated.id ? updated : x));
            renderHeader();
            populateCreatorProviderSelect();
            showToast(`Saved model (${updated.model_id}) & limits for ${cleanProviderLabel(updated.label)}.`);
            renderModalTab();
          } catch (err) {
            showToast(err.message || 'Could not save route settings.', true);
          }
        });

        const cfgBtn = document.createElement('button');
        cfgBtn.type = 'button';
        cfgBtn.className = 'btn-secondary-sm';
        cfgBtn.textContent = 'Model / Limits';
        cfgBtn.addEventListener('click', () => {
          routeEditForm.classList.toggle('hidden');
          if (!routeEditForm.classList.contains('hidden')) modelIdInput.focus();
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

        if (currentActiveBot && p.enabled) {
          const isPinned = Number(currentActiveBot.provider_id) === Number(p.id);
          const useChatBtn = document.createElement('button');
          useChatBtn.type = 'button';
          useChatBtn.className = isPinned ? 'btn-link-sm' : 'btn-primary-xs';
          useChatBtn.textContent = isPinned ? `Active (${currentActiveBot.name})` : 'Use in Chat';
          useChatBtn.disabled = isPinned;
          useChatBtn.addEventListener('click', () => {
            void assignProviderToBot(currentActiveBot.id, p.id);
          });
          acts.appendChild(useChatBtn);
        }

        acts.append(testBtn, toggleBtn);
        if (visibleProviders.length > 1) {
          const delBtn = document.createElement('button');
          delBtn.type = 'button';
          delBtn.className = 'btn-danger-sm';
          delBtn.textContent = 'Remove';
          delBtn.addEventListener('click', async () => {
            await Bridge.deleteProvider(p.id);
            state.providers = state.providers.filter((x) => x.id !== p.id);
            populateCreatorProviderSelect();
            renderHeader();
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

    settingsApi = {
      cleanupMemoryViz,
      openSettingsModal,
      closeSettingsModal,
      renderModalTab,
      renderTeamWorkTab,
      renderLibrariesTab,
      renderBotsTab,
      cleanProviderLabel,
      renderConnectionsTab,
    };

    window.cleanupMemoryViz = cleanupMemoryViz;
    window.openSettingsModal = openSettingsModal;
    window.closeSettingsModal = closeSettingsModal;
    window.renderModalTab = renderModalTab;
    window.renderTeamWorkTab = renderTeamWorkTab;
    window.renderLibrariesTab = renderLibrariesTab;
    window.renderBotsTab = renderBotsTab;
    window.cleanProviderLabel = cleanProviderLabel;
    window.renderConnectionsTab = renderConnectionsTab;

    return settingsApi;
  }

  // Expose global entry points on window immediately so callers can reference them before init().
  window.openSettingsModal = (...args) => ensureInitialized('openSettingsModal')(...args);
  window.closeSettingsModal = (...args) => ensureInitialized('closeSettingsModal')(...args);
  window.renderConnectionsTab = (...args) => ensureInitialized('renderConnectionsTab')(...args);
  window.renderModalTab = (...args) => ensureInitialized('renderModalTab')(...args);
  window.cleanupMemoryViz = (...args) => ensureInitialized('cleanupMemoryViz')(...args);
  window.renderTeamWorkTab = (...args) => ensureInitialized('renderTeamWorkTab')(...args);
  window.renderLibrariesTab = (...args) => ensureInitialized('renderLibrariesTab')(...args);
  window.renderBotsTab = (...args) => ensureInitialized('renderBotsTab')(...args);
  window.cleanProviderLabel = (rawLabel) => {
    if (settingsApi && typeof settingsApi.cleanProviderLabel === 'function') {
      return settingsApi.cleanProviderLabel(rawLabel);
    }
    return String(rawLabel || '').trim();
  };

  window.BotverseSettings = { init };
})();
