/**
 * Botverse Unified Transport Bridge & XSS-Safe DOM Markdown Renderer
 * Automatically binds to window.pywebview.api inside native Python pywebview
 * or falls back to /api/* HTTP endpoints when served by the live Express web preview.
 */
(function (global) {
  'use strict';

  function hasPywebview() {
    return Boolean(global.pywebview && global.pywebview.api);
  }

  async function waitForBridgeReady() {
    if (hasPywebview() || (global.location && global.location.protocol.startsWith('http'))) {
      return;
    }
    await new Promise((resolve) => {
      const done = () => resolve();
      global.addEventListener('pywebviewready', done, { once: true });
      setTimeout(done, 1200);
    });
  }

  async function httpJson(url, opts) {
    const res = await fetch(url, {
      headers: { 'Content-Type': 'application/json' },
      ...opts,
    });
    const text = await res.text();
    let data = {};
    try {
      data = text ? JSON.parse(text) : {};
    } catch {
      data = { error: text || `HTTP ${res.status}` };
    }
    if (!res.ok) {
      throw new Error(data.error || `Request failed (${res.status})`);
    }
    return data;
  }

  const Bridge = {
    isNativeDesktop() {
      return hasPywebview();
    },

    async ready() {
      await waitForBridgeReady();
    },

    async bootstrap() {
      if (hasPywebview()) return global.pywebview.api.bootstrap();
      return httpJson('/api/bootstrap');
    },

    async updateSettings(partial) {
      if (hasPywebview()) return global.pywebview.api.update_settings(partial);
      return httpJson('/api/settings', { method: 'PATCH', body: JSON.stringify(partial) });
    },

    async getOnboardingStatus() {
      if (hasPywebview()) return global.pywebview.api.get_onboarding_status();
      return httpJson('/api/onboarding/status');
    },

    async submitOnboardingIntake(answers) {
      if (hasPywebview()) return global.pywebview.api.submit_onboarding_intake(answers);
      return httpJson('/api/onboarding/submit', { method: 'POST', body: JSON.stringify(answers || {}) });
    },

    async skipOnboardingIntake() {
      if (hasPywebview()) return global.pywebview.api.skip_onboarding_intake();
      return httpJson('/api/onboarding/skip', { method: 'POST', body: JSON.stringify({}) });
    },

    async getProjectLocationPresets() {
      if (hasPywebview()) return global.pywebview.api.get_project_location_presets();
      return httpJson('/api/project-location-presets');
    },

    async pickFolderLocation() {
      if (hasPywebview() && typeof global.pywebview.api.pick_folder_location === 'function') {
        return global.pywebview.api.pick_folder_location();
      }
      return { cancelled: true, path: '' };
    },

    async openProjectFolder(projectId) {
      if (hasPywebview() && typeof global.pywebview.api.open_project_folder === 'function') {
        return global.pywebview.api.open_project_folder(projectId);
      }
      return { ok: false };
    },

    async createProject(name, customPath) {
      if (hasPywebview()) return global.pywebview.api.create_project(name, customPath || '');
      return httpJson('/api/projects', {
        method: 'POST',
        body: JSON.stringify({ name, customPath: customPath || '' }),
      });
    },

    async renameProject(projectId, name) {
      if (hasPywebview()) return global.pywebview.api.rename_project(projectId, name);
      return httpJson(`/api/projects/${projectId}`, { method: 'PATCH', body: JSON.stringify({ name }) });
    },

    async updateProjectLocation(projectId, customPath, mode) {
      if (hasPywebview()) return global.pywebview.api.update_project_location(projectId, customPath || '', mode || 'move');
      return httpJson(`/api/projects/${projectId}/location`, {
        method: 'PATCH',
        body: JSON.stringify({ customPath: customPath || '', mode: mode || 'move' }),
      });
    },

    async getProjectDeletePreview(projectId) {
      if (hasPywebview()) return global.pywebview.api.get_project_delete_preview(projectId);
      return httpJson(`/api/projects/${projectId}/delete-preview`);
    },

    async deleteProjectPermanently(projectId, confirmName) {
      if (hasPywebview()) {
        return global.pywebview.api.delete_project_permanently(projectId, true, confirmName || '');
      }
      return httpJson(`/api/projects/${projectId}`, {
        method: 'DELETE',
        body: JSON.stringify({ confirmPermanent: true, confirmName: confirmName || '' }),
      });
    },

    async listProjectFiles(projectId, subpath) {
      if (hasPywebview()) return global.pywebview.api.list_project_files(projectId, subpath || '');
      const qs = subpath ? `?subpath=${encodeURIComponent(subpath)}` : '';
      return httpJson(`/api/projects/${projectId}/files${qs}`);
    },

    async readProjectFile(projectId, relPath) {
      if (hasPywebview()) return global.pywebview.api.read_project_file(projectId, relPath);
      return httpJson(`/api/projects/${projectId}/file?path=${encodeURIComponent(relPath)}`);
    },

    async createProjectFolder(projectId, relPath) {
      if (hasPywebview()) return global.pywebview.api.create_project_folder(projectId, relPath);
      return httpJson(`/api/projects/${projectId}/folders`, {
        method: 'POST',
        body: JSON.stringify({ path: relPath }),
      });
    },

    async importProjectFiles(projectId, payload) {
      if (hasPywebview()) return global.pywebview.api.import_project_files(projectId, payload || {});
      return httpJson(`/api/projects/${projectId}/import-files`, {
        method: 'POST',
        body: JSON.stringify(payload || {}),
      });
    },

    async listCommonFolders(alias, subpath) {
      if (hasPywebview()) return global.pywebview.api.list_common_folders(alias || '', subpath || '');
      const params = new URLSearchParams();
      if (alias) params.set('alias', alias);
      if (subpath) params.set('subpath', subpath);
      const qs = params.toString();
      return httpJson(`/api/common-folders${qs ? `?${qs}` : ''}`);
    },

    async importCommonItem(projectId, alias, relPath, destSubpath) {
      if (hasPywebview()) {
        return global.pywebview.api.import_common_item(projectId, alias, relPath, destSubpath || '');
      }
      return httpJson(`/api/projects/${projectId}/import-common`, {
        method: 'POST',
        body: JSON.stringify({ alias, path: relPath, destSubpath: destSubpath || '' }),
      });
    },

    async listProjectLibraries(projectId) {
      if (hasPywebview()) return global.pywebview.api.list_project_libraries(projectId);
      return httpJson(`/api/projects/${projectId}/libraries`);
    },

    async searchOpenSourceLibraries(query, ecosystem) {
      if (hasPywebview()) return global.pywebview.api.search_open_source_libraries(query || '', ecosystem || 'all');
      return httpJson(
        `/api/libraries/search?q=${encodeURIComponent(query || '')}&ecosystem=${encodeURIComponent(ecosystem || 'all')}`,
      );
    },

    async downloadProjectLibrary(projectId, ecosystem, name, version) {
      if (hasPywebview()) {
        return global.pywebview.api.download_project_library(projectId, ecosystem, name, version || '');
      }
      return httpJson(`/api/projects/${projectId}/libraries/download`, {
        method: 'POST',
        body: JSON.stringify({ ecosystem, name, version: version || '' }),
      });
    },

    async removeProjectLibrary(projectId, ecosystem, name) {
      if (hasPywebview()) return global.pywebview.api.remove_project_library(projectId, ecosystem, name);
      return httpJson(`/api/projects/${projectId}/libraries`, {
        method: 'DELETE',
        body: JSON.stringify({ ecosystem, name }),
      });
    },

    async getProjectTerminals(projectId) {
      if (hasPywebview()) return global.pywebview.api.get_project_terminals(projectId);
      return httpJson(`/api/projects/${projectId}/terminals`);
    },

    async runProjectTerminal(projectId, command, botName, preferredTerminal) {
      if (hasPywebview()) {
        return global.pywebview.api.run_project_terminal(
          projectId,
          command,
          botName || 'User',
          preferredTerminal == null ? null : Number(preferredTerminal),
        );
      }
      return httpJson(`/api/projects/${projectId}/terminals/run`, {
        method: 'POST',
        body: JSON.stringify({
          command,
          botName: botName || 'User',
          preferredTerminal: preferredTerminal == null ? null : Number(preferredTerminal),
        }),
      });
    },

    async resetProjectTerminals(projectId) {
      if (hasPywebview()) return global.pywebview.api.reset_project_terminals(projectId);
      return httpJson(`/api/projects/${projectId}/terminals/reset`, { method: 'POST' });
    },

    async summarizeProjectTerminals(projectId) {
      if (hasPywebview()) return global.pywebview.api.summarize_project_terminals(projectId);
      return httpJson(`/api/projects/${projectId}/terminals/summarize`, { method: 'POST' });
    },

    async pruneProjectTerminals(projectId, options) {
      if (hasPywebview()) return global.pywebview.api.prune_project_terminals(projectId, options || {});
      return httpJson(`/api/projects/${projectId}/terminals/prune`, {
        method: 'POST',
        body: JSON.stringify(options || {}),
      });
    },

    async createBot(payload) {
      if (hasPywebview()) return global.pywebview.api.create_bot(payload);
      return httpJson('/api/bots', { method: 'POST', body: JSON.stringify(payload) });
    },

    async updateBot(botId, payload) {
      if (hasPywebview()) return global.pywebview.api.update_bot(botId, payload);
      return httpJson(`/api/bots/${botId}`, { method: 'PATCH', body: JSON.stringify(payload) });
    },

    async assignBotApi(botId, payload) {
      if (hasPywebview() && typeof global.pywebview.api.assign_bot_api === 'function') {
        return global.pywebview.api.assign_bot_api(botId, payload || {});
      }
      return httpJson(`/api/bots/${botId}`, { method: 'PATCH', body: JSON.stringify(payload || {}) });
    },

    async cancelPendingBotSwitch(botId) {
      if (hasPywebview() && typeof global.pywebview.api.cancel_pending_bot_switch === 'function') {
        return global.pywebview.api.cancel_pending_bot_switch(botId);
      }
      return httpJson(`/api/bots/${botId}`, {
        method: 'PATCH',
        body: JSON.stringify({ has_pending_switch: false }),
      });
    },

    async getModelPresets() {
      if (hasPywebview() && typeof global.pywebview.api.get_model_presets === 'function') {
        return global.pywebview.api.get_model_presets();
      }
      return httpJson('/api/model-presets');
    },

    async getProjectGovernance(projectId) {
      if (hasPywebview() && typeof global.pywebview.api.get_project_governance === 'function') {
        return global.pywebview.api.get_project_governance(projectId);
      }
      return httpJson(`/api/projects/${projectId}/governance`);
    },

    async updateProjectGovernance(projectId, payload) {
      if (hasPywebview() && typeof global.pywebview.api.update_project_governance === 'function') {
        return global.pywebview.api.update_project_governance(projectId, payload || {});
      }
      return httpJson(`/api/projects/${projectId}/governance`, {
        method: 'PUT',
        body: JSON.stringify(payload || {}),
      });
    },

    async getProjectTeamWork(projectId) {
      if (hasPywebview() && typeof global.pywebview.api.get_project_team_work === 'function') {
        return global.pywebview.api.get_project_team_work(projectId);
      }
      return httpJson(`/api/projects/${projectId}/team-work`);
    },

    async startTeamWork(payload) {
      if (hasPywebview() && typeof global.pywebview.api.start_team_work === 'function') {
        return global.pywebview.api.start_team_work(payload || {});
      }
      return httpJson('/api/team-work/start', {
        method: 'POST',
        body: JSON.stringify(payload || {}),
      });
    },

    async controlTeamWork(runId, action) {
      if (hasPywebview() && typeof global.pywebview.api.control_team_work === 'function') {
        return global.pywebview.api.control_team_work(runId, action);
      }
      return httpJson(`/api/team-work/${runId}/control`, {
        method: 'POST',
        body: JSON.stringify({ action }),
      });
    },

    async globalSearch(query, projectId) {
      if (hasPywebview() && typeof global.pywebview.api.global_search === 'function') {
        return global.pywebview.api.global_search(query || '', projectId ?? null);
      }
      const params = new URLSearchParams();
      if (query) params.set('q', query);
      if (projectId) params.set('projectId', String(projectId));
      return httpJson(`/api/global-search?${params.toString()}`);
    },

    async deleteBot(botId) {
      if (hasPywebview()) return global.pywebview.api.delete_bot(botId);
      return httpJson(`/api/bots/${botId}`, { method: 'DELETE' });
    },

    async createProvider(payload) {
      if (hasPywebview()) return global.pywebview.api.create_provider(payload);
      return httpJson('/api/providers', { method: 'POST', body: JSON.stringify(payload) });
    },

    async updateProvider(providerId, updates) {
      if (hasPywebview()) return global.pywebview.api.update_provider(providerId, updates);
      return httpJson(`/api/providers/${providerId}`, { method: 'PATCH', body: JSON.stringify(updates) });
    },

    async deleteProvider(providerId) {
      if (hasPywebview()) return global.pywebview.api.delete_provider(providerId);
      return httpJson(`/api/providers/${providerId}`, { method: 'DELETE' });
    },

    async testProvider(providerId) {
      if (hasPywebview()) return global.pywebview.api.test_provider(providerId);
      return httpJson(`/api/providers/${providerId}/test`, { method: 'POST' });
    },

    async getVaultStatus() {
      if (hasPywebview()) return global.pywebview.api.get_vault_status();
      return httpJson('/api/vault');
    },

    async saveVaultCredential(provider, payload) {
      if (hasPywebview()) return global.pywebview.api.save_vault_credential(provider, payload || {});
      return httpJson(`/api/vault/${encodeURIComponent(provider)}`, {
        method: 'PUT',
        body: JSON.stringify(payload || {}),
      });
    },

    async clearVaultCredential(provider) {
      if (hasPywebview()) return global.pywebview.api.clear_vault_credential(provider);
      return httpJson(`/api/vault/${encodeURIComponent(provider)}`, { method: 'DELETE' });
    },

    async discoverLocalModels() {
      if (hasPywebview()) return global.pywebview.api.discover_local_models();
      return httpJson('/api/local-models/discover');
    },

    async importLocalModel(payload) {
      if (hasPywebview()) return global.pywebview.api.import_local_model(payload || {});
      return httpJson('/api/local-models/import', {
        method: 'POST',
        body: JSON.stringify(payload || {}),
      });
    },

    async pickLocalModelFile(assignBotId, baseUrl) {
      if (hasPywebview()) {
        return global.pywebview.api.pick_local_model_file(assignBotId ?? null, baseUrl || '');
      }
      throw new Error('Native model file dialog is only available on desktop.');
    },

    async loadBotChat(botId, projectId) {
      if (hasPywebview()) return global.pywebview.api.load_bot_chat(botId, projectId);
      return httpJson(`/api/chats?botId=${botId}&projectId=${projectId}`);
    },

    async createNewChat(botId, projectId) {
      if (hasPywebview()) return global.pywebview.api.create_new_chat(botId, projectId);
      return httpJson('/api/chats', { method: 'POST', body: JSON.stringify({ botId, projectId }) });
    },

    async loadChatMessages(chatId) {
      if (hasPywebview()) return global.pywebview.api.load_chat_messages(chatId);
      return httpJson(`/api/chats/${chatId}/messages`);
    },

    async sendChatMessage(chatId, botId, projectId, prompt, attachments) {
      if (hasPywebview()) {
        return global.pywebview.api.send_chat_message(chatId, botId, projectId, prompt, attachments || []);
      }
      return httpJson(`/api/chats/${chatId}/send`, {
        method: 'POST',
        body: JSON.stringify({ botId, projectId, prompt, attachments: attachments || [] }),
      });
    },

    async runBulkProcess(botIds, projectId, prompt, attachments, saveToThreads) {
      const saveFlag = saveToThreads !== false;
      if (hasPywebview()) {
        return global.pywebview.api.run_bulk_process(botIds || [], projectId, prompt, attachments || [], saveFlag);
      }
      return httpJson('/api/bulk-process', {
        method: 'POST',
        body: JSON.stringify({
          botIds: botIds || [],
          projectId,
          prompt,
          attachments: attachments || [],
          saveToThreads: saveFlag,
        }),
      });
    },

    async pollChatTasks(chatId) {
      if (hasPywebview()) {
        return global.pywebview.api.poll_chat_tasks(chatId);
      }
      return httpJson(`/api/chats/${chatId}/tasks`);
    },

    async stopChatTask(taskId) {
      if (hasPywebview()) {
        return global.pywebview.api.stop_chat_task(taskId);
      }
      return httpJson(`/api/tasks/${taskId}/stop`, { method: 'POST' });
    },

    async getMemoryDistribution() {
      if (hasPywebview()) return global.pywebview.api.get_memory_distribution();
      return httpJson('/api/memories/distribution');
    },

    async searchMemories(query, projectId) {
      if (hasPywebview()) return global.pywebview.api.search_memories(query || '', projectId ?? null);
      const params = new URLSearchParams();
      if (query) params.set('q', query);
      if (projectId !== undefined && projectId !== null && projectId !== '') {
        params.set('projectId', String(projectId));
      }
      const qs = params.toString();
      return httpJson(`/api/memories${qs ? `?${qs}` : ''}`);
    },

    async addMemory(fact, category, projectId) {
      if (hasPywebview()) return global.pywebview.api.add_memory(fact, category || 'general', projectId || null);
      return httpJson('/api/memories', {
        method: 'POST',
        body: JSON.stringify({ fact, category: category || 'general', project_id: projectId || null }),
      });
    },

    async deleteMemory(memoryId) {
      if (hasPywebview()) return global.pywebview.api.delete_memory(memoryId);
      return httpJson(`/api/memories/${memoryId}`, { method: 'DELETE' });
    },

    async listSearchHistory(options) {
      const opts = options || {};
      if (hasPywebview()) {
        return global.pywebview.api.list_search_history(opts.scope || null, opts.projectId || null, opts.limit || 60);
      }
      const params = new URLSearchParams();
      if (opts.scope) params.set('scope', opts.scope);
      if (opts.projectId) params.set('projectId', String(opts.projectId));
      if (opts.limit) params.set('limit', String(opts.limit));
      const qs = params.toString();
      return httpJson(`/api/search-history${qs ? `?${qs}` : ''}`);
    },

    async recordSearchHistory(scope, query, projectId, resultCount) {
      if (hasPywebview()) {
        return global.pywebview.api.record_search_history(scope || 'memory', query || '', projectId || null, resultCount || 0);
      }
      return httpJson('/api/search-history', {
        method: 'POST',
        body: JSON.stringify({ scope: scope || 'memory', query: query || '', projectId: projectId || null, resultCount: resultCount || 0 }),
      });
    },

    async deleteSearchHistoryEntry(entryId) {
      if (hasPywebview()) return global.pywebview.api.delete_search_history_entry(entryId);
      return httpJson(`/api/search-history/${entryId}`, { method: 'DELETE' });
    },

    async pruneSearchHistory(options) {
      if (hasPywebview()) return global.pywebview.api.prune_search_history(options || {});
      return httpJson('/api/search-history/prune', {
        method: 'POST',
        body: JSON.stringify(options || {}),
      });
    },

    async getProjectMetrics(projectId, options) {
      const opts = options || {};
      const daysArg = opts.days === null ? 'all' : opts.days !== undefined ? opts.days : 30;
      const botIdArg = opts.botId ? Number(opts.botId) : null;
      if (hasPywebview()) {
        return global.pywebview.api.get_project_metrics(Number(projectId), daysArg, botIdArg);
      }
      const qs = new URLSearchParams();
      qs.set('days', String(daysArg));
      if (botIdArg) qs.set('botId', String(botIdArg));
      return httpJson(`/api/projects/${Number(projectId)}/metrics?${qs.toString()}`);
    },

    async createJob(payload) {
      if (hasPywebview()) return global.pywebview.api.create_job(payload);
      return httpJson('/api/jobs', { method: 'POST', body: JSON.stringify(payload) });
    },

    async toggleJob(jobId, enabled) {
      if (hasPywebview()) return global.pywebview.api.toggle_job(jobId, enabled);
      return httpJson(`/api/jobs/${jobId}`, { method: 'PATCH', body: JSON.stringify({ enabled }) });
    },

    async runJobNow(jobId) {
      if (hasPywebview()) return global.pywebview.api.run_job_now(jobId);
      return httpJson(`/api/jobs/${jobId}/run`, { method: 'POST' });
    },

    async deleteJob(jobId) {
      if (hasPywebview()) return global.pywebview.api.delete_job(jobId);
      return httpJson(`/api/jobs/${jobId}`, { method: 'DELETE' });
    },

    async listSkills() {
      if (hasPywebview()) return global.pywebview.api.list_skills();
      return httpJson('/api/skills');
    },

    async saveSkill(filename, content) {
      if (hasPywebview()) return global.pywebview.api.save_skill(filename, content);
      return httpJson('/api/skills', { method: 'POST', body: JSON.stringify({ filename, content }) });
    },

    async importSkill(payload) {
      if (hasPywebview()) return global.pywebview.api.import_skill(payload);
      return httpJson('/api/skills/import', { method: 'POST', body: JSON.stringify(payload) });
    },

    async importSkillFiles(payload) {
      if (hasPywebview()) return global.pywebview.api.import_skill_files(payload);
      return httpJson('/api/skills/import-files', { method: 'POST', body: JSON.stringify(payload) });
    },

    async importSkillFolder() {
      if (hasPywebview()) return global.pywebview.api.import_skill_folder();
      throw new Error('Native folder dialog is only available on desktop.');
    },

    async deleteSkill(filename) {
      if (hasPywebview()) return global.pywebview.api.delete_skill(filename);
      return httpJson(`/api/skills/${encodeURIComponent(filename)}`, { method: 'DELETE' });
    },

    async createPlugin(payload) {
      if (hasPywebview()) return global.pywebview.api.create_plugin(payload);
      return httpJson('/api/plugins', { method: 'POST', body: JSON.stringify(payload) });
    },

    async deletePlugin(pluginId) {
      if (hasPywebview()) return global.pywebview.api.delete_plugin(pluginId);
      return httpJson(`/api/plugins/${pluginId}`, { method: 'DELETE' });
    },

    async createBackup() {
      if (hasPywebview()) return global.pywebview.api.create_backup();
      return httpJson('/api/backup', { method: 'POST' });
    },
  };

  function detectProviderConfig(inputStr) {
    const raw = String(inputStr || '').trim();
    const lower = raw.toLowerCase();
    if (raw.startsWith('AIza') || lower.includes('gemini') || lower.includes('generativelanguage')) {
      return {
        provider_type: 'gemini',
        label: 'Gemini Hydrogen',
        env_var_name: 'GEMINI_API_KEY',
        base_url: 'https://generativelanguage.googleapis.com',
        model_id: 'gemini-4-hydrogen',
        daily_cap: 250,
        is_free: true,
      };
    }
    if (raw.startsWith('gsk_') || lower.includes('groq')) {
      return {
        provider_type: 'openai_compat',
        label: 'Groq Llama 3.3',
        env_var_name: 'GROQ_API_KEY',
        base_url: 'https://api.groq.com/openai/v1',
        model_id: 'llama-3.3-70b-versatile',
        daily_cap: 300,
        is_free: true,
      };
    }
    if (raw.startsWith('sk-or-') || lower.includes('openrouter')) {
      return {
        provider_type: 'openai_compat',
        label: 'OpenRouter Auto',
        env_var_name: 'OPENROUTER_API_KEY',
        base_url: 'https://openrouter.ai/api/v1',
        model_id: 'openrouter/free',
        daily_cap: 200,
        is_free: true,
      };
    }
    if (lower.includes('11434') || lower.includes('ollama')) {
      return {
        provider_type: 'local',
        label: 'Ollama Local',
        env_var_name: '',
        base_url: raw.startsWith('http') ? raw : 'http://127.0.0.1:11434/v1',
        model_id: 'llama3.2:3b',
        daily_cap: 10000,
        is_free: true,
      };
    }
    if (raw.startsWith('http://') || raw.startsWith('https://') || lower.includes('8080') || lower.includes('llama')) {
      return {
        provider_type: 'local',
        label: 'Local llama.cpp',
        env_var_name: '',
        base_url: raw.startsWith('http') ? raw : 'http://127.0.0.1:8080/v1',
        model_id: 'local-model',
        daily_cap: 10000,
        is_free: true,
      };
    }
    return {
      provider_type: 'openai_compat',
      label: 'Custom OpenAI Endpoint',
      env_var_name: 'CUSTOM_API_KEY',
      base_url: 'https://api.openai.com/v1',
      model_id: 'gpt-4o-mini',
      daily_cap: 200,
      is_free: false,
    };
  }

  function isSafeHref(rawUrl) {
    try {
      const parsed = new URL(rawUrl);
      return parsed.protocol === 'http:' || parsed.protocol === 'https:' || parsed.protocol === 'mailto:';
    } catch {
      return false;
    }
  }

  function appendInlineNodes(parent, text) {
    // Parse inline code, bold, and safe markdown links purely via DOM nodes (zero innerHTML)
    const tokenRe = /(`[^`]+`|\*\*[^*]+\*\*|\[[^\]]+\]\([^)]+\))/g;
    let lastIdx = 0;
    let match;
    while ((match = tokenRe.exec(text)) !== null) {
      if (match.index > lastIdx) {
        parent.appendChild(document.createTextNode(text.slice(lastIdx, match.index)));
      }
      const token = match[0];
      if (token.startsWith('`') && token.endsWith('`')) {
        const code = document.createElement('code');
        code.textContent = token.slice(1, -1);
        parent.appendChild(code);
      } else if (token.startsWith('**') && token.endsWith('**')) {
        const strong = document.createElement('strong');
        strong.textContent = token.slice(2, -2);
        parent.appendChild(strong);
      } else {
        const linkMatch = /^\[([^\]]+)\]\(([^)]+)\)$/.exec(token);
        if (linkMatch && isSafeHref(linkMatch[2])) {
          const a = document.createElement('a');
          a.href = linkMatch[2];
          a.target = '_blank';
          a.rel = 'noopener noreferrer';
          a.textContent = linkMatch[1];
          parent.appendChild(a);
        } else {
          parent.appendChild(document.createTextNode(token));
        }
      }
      lastIdx = tokenRe.lastIndex;
    }
    if (lastIdx < text.length) {
      parent.appendChild(document.createTextNode(text.slice(lastIdx)));
    }
  }

  function renderSafeMarkdown(container, markdown) {
    container.replaceChildren();
    const lines = String(markdown || '').replace(/\r\n/g, '\n').split('\n');
    let i = 0;

    while (i < lines.length) {
      const line = lines[i];

      // Fenced code block
      if (line.trim().startsWith('```')) {
        const lang = line.trim().slice(3).trim() || 'code';
        const codeLines = [];
        i++;
        while (i < lines.length && !lines[i].trim().startsWith('```')) {
          codeLines.push(lines[i]);
          i++;
        }
        i++; // skip closing fence
        const codeText = codeLines.join('\n');

        const wrap = document.createElement('div');
        wrap.className = 'code-block-wrap';

        const head = document.createElement('div');
        head.className = 'code-block-head mono';
        const langSpan = document.createElement('span');
        langSpan.textContent = lang;
        const copyBtn = document.createElement('button');
        copyBtn.type = 'button';
        copyBtn.className = 'btn-link-sm';
        copyBtn.textContent = 'Copy';
        copyBtn.addEventListener('click', () => {
          navigator.clipboard?.writeText(codeText);
          copyBtn.textContent = 'Copied';
          setTimeout(() => {
            copyBtn.textContent = 'Copy';
          }, 1400);
        });
        head.appendChild(langSpan);
        head.appendChild(copyBtn);

        const pre = document.createElement('pre');
        pre.className = 'code-block-pre';
        const codeEl = document.createElement('code');
        codeEl.textContent = codeText;
        pre.appendChild(codeEl);

        wrap.appendChild(head);
        wrap.appendChild(pre);
        container.appendChild(wrap);
        continue;
      }

      // Headings
      const hMatch = /^(#{1,3})\s+(.+)$/.exec(line);
      if (hMatch) {
        const level = hMatch[1].length;
        const h = document.createElement(`h${level}`);
        appendInlineNodes(h, hMatch[2]);
        container.appendChild(h);
        i++;
        continue;
      }

      // Unordered list
      if (/^\s*[-*]\s+/.test(line)) {
        const ul = document.createElement('ul');
        while (i < lines.length && /^\s*[-*]\s+/.test(lines[i])) {
          const li = document.createElement('li');
          appendInlineNodes(li, lines[i].replace(/^\s*[-*]\s+/, ''));
          ul.appendChild(li);
          i++;
        }
        container.appendChild(ul);
        continue;
      }

      // Ordered list
      if (/^\s*\d+\.\s+/.test(line)) {
        const ol = document.createElement('ol');
        while (i < lines.length && /^\s*\d+\.\s+/.test(lines[i])) {
          const li = document.createElement('li');
          appendInlineNodes(li, lines[i].replace(/^\s*\d+\.\s+/, ''));
          ol.appendChild(li);
          i++;
        }
        container.appendChild(ol);
        continue;
      }

      if (!line.trim()) {
        i++;
        continue;
      }

      // Paragraph
      const pLines = [];
      while (
        i < lines.length &&
        lines[i].trim() &&
        !lines[i].trim().startsWith('```') &&
        !/^(#{1,3})\s+/.test(lines[i]) &&
        !/^\s*[-*]\s+/.test(lines[i]) &&
        !/^\s*\d+\.\s+/.test(lines[i])
      ) {
        pLines.push(lines[i]);
        i++;
      }
      const p = document.createElement('p');
      appendInlineNodes(p, pLines.join(' '));
      container.appendChild(p);
    }
  }

  const OPENROUTER_FREE_PRESETS = [
    { label: 'OpenRouter Auto', model_id: 'openrouter/free' },
    { label: 'Nemotron 3 Ultra 550B', model_id: 'nvidia/nemotron-3-ultra-550b-a55b:free' },
    { label: 'Nemotron 3.5 Lightning', model_id: 'nvidia/nemotron-3.5-lightning:free' },
    { label: 'Recursive Flint v1.0', model_id: 'recursive/flint-v1.0:free' },
  ];

  global.BotverseBridge = Bridge;
  global.BotverseUtils = {
    detectProviderConfig,
    renderSafeMarkdown,
    OPENROUTER_FREE_PRESETS,
  };
})(window);
