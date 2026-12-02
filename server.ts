import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import {
  addMemory,
  clearLocalVaultCredential,
  controlTeamWorkRun,
  countMemories,
  createBot,
  createDatabaseBackup,
  createJob,
  createPlugin,
  createProject,
  createProvider,
  DB_PATH,
  deleteBot,
  deleteJob,
  deleteMemory,
  deletePlugin,
  deleteProjectPermanently,
  deleteProvider,
  deleteSearchHistoryEntry,
  getChatById,
  getDb,
  getLatestProjectTeamWorkRun,
  getLocalVaultPath,
  getLocalVaultStatus,
  getMemoryFtsDistribution,
  getMessageTraceDetails,
  getModelPresets,
  getOrCreateChat,
  getProjectAgentMetrics,
  getProjectById,
  getProjectDeletionPreview,
  getProjectGovernance,
  getRunningTaskForChat,
  getSettings,
  getTeamWorkRun,
  globalSearchWorkspace,
  listActiveTasks,
  listBots,
  listChatsForBot,
  listJobs,
  listMemories,
  listMessages,
  listOnboardingSubmissions,
  listPlugins,
  listProjects,
  listProviders,
  listSearchHistory,
  pruneOldSearchHistory,
  recordSearchHistory,
  renameProject,
  requestTaskStop,
  runDailyTerminalSummarySweep,
  saveLocalVaultCredential,
  searchMemoriesFts,
  serializeTranscriptMessages,
  toggleJob,
  updateBot,
  updateJobRun,
  updateProjectGovernance,
  updateProjectLocation,
  updateProvider,
  updateSettings,
} from './server/db';
import {
  getIntakeRecipient,
  retryQueuedOnboardingEmailsInBackground,
  submitFirstLaunchOnboarding,
} from './server/mailer';
import {
  BACKUPS_ROOT,
  deleteSkillFile,
  getSuggestedLocationPresets,
  importSkillFilesPayload,
  importSkillPackages,
  KNOWLEDGE_ROOT,
  listSkillFiles,
  listWorkspaceFiles,
  MODELS_ROOT,
  readWorkspaceFile,
  resolveSandboxedPath,
  saveSkillFile,
  SKILLS_ROOT,
  writeWorkspaceFile,
} from './server/sandbox';
import { getBrowserStatus } from './server/browser';
import { detectGpuProfile } from './server/gpu';
import { ensureKnowledgeBases } from './server/knowledge';
import {
  createWorkspaceFolder,
  CURATED_OPEN_SOURCE_LIBRARIES,
  OPEN_SOURCE_LIBRARY_CATEGORIES,
  downloadOpenSourceLibrary,
  importFromCommonFolder,
  importWorkspaceFilesPayload,
  listCommonFolderFiles,
  listCommonFolders,
  listWorkspaceLibraries,
  removeWorkspaceLibrary,
  searchOpenSourceLibraries,
} from './server/libraries';
import {
  getTerminalPoolSnapshot,
  pruneProjectTerminalHistory,
  purgeTerminalPool,
  resetTerminalPool,
  runInTerminalPool,
  summarizeProjectTerminalHistory,
} from './server/terminals';
import { discoverLocalModels, importLocalModel } from './server/localModels';
import {
  executeTeamWorkSteps,
  handleChatTurn,
  runBulkProcess,
  runScheduledRoutinePrompt,
  startTeamWorkSession,
  testProviderConnection,
} from './server/orchestrator';
import { buildZipFromDirectory } from './server/zip';
import { validatePublicUrl } from './src/lib/routing';

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';
const DESKTOP_BUNDLE_DIR = path.resolve(process.cwd(), 'botverse_desktop');
const SHARED_UI_DIR = path.join(DESKTOP_BUNDLE_DIR, 'ui');

async function startServer() {
  // Initialize SQLite WAL database & FTS5 tables on boot
  getDb();
  ensureKnowledgeBases(true);
  retryQueuedOnboardingEmailsInBackground();

  const app = express();
  app.use(express.json({ limit: '48mb' }));

  // --- Bootstrap ---
  app.get('/api/bootstrap', (_req, res) => {
    try {
      const settings = getSettings();
      res.json({
        projects: listProjects(),
        bots: listBots(),
        providers: listProviders(),
        modelPresets: getModelPresets(),
        vault: getLocalVaultStatus(),
        vaultPath: getLocalVaultPath(),
        settings,
        jobs: listJobs(),
        skills: listSkillFiles(),
        skillsDir: SKILLS_ROOT,
        modelsDir: MODELS_ROOT,
        knowledgeDir: KNOWLEDGE_ROOT,
        gpu: detectGpuProfile({ gpuMode: settings.gpu_mode }),
        plugins: listPlugins(),
        browser: getBrowserStatus(),
        memoryCount: countMemories(),
        dbPath: DB_PATH,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load workspace state.' });
    }
  });

  app.get('/api/model-presets', (_req, res) => {
    try {
      res.json({ presets: getModelPresets() });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load model presets.' });
    }
  });

  app.get('/api/browser/status', (_req, res) => {
    try {
      res.json(getBrowserStatus());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to check virtual browser status.' });
    }
  });

  // --- Settings & First-Launch Onboarding ---
  app.patch('/api/settings', (req, res) => {
    try {
      const updated = updateSettings(req.body ?? {});
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update settings.' });
    }
  });

  app.get('/api/onboarding/status', (_req, res) => {
    try {
      const settings = getSettings();
      res.json({
        first_launch_completed: Boolean(settings.first_launch_completed),
        recipient: getIntakeRecipient(),
        submissions: listOnboardingSubmissions(10),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to check onboarding status.' });
    }
  });

  app.post('/api/onboarding/submit', (req, res) => {
    try {
      const { submission } = submitFirstLaunchOnboarding(req.body ?? {}, { background: true });
      const settings = getSettings();
      res.status(201).json({ ok: true, submission, settings });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save onboarding answers.' });
    }
  });

  app.post('/api/onboarding/skip', (_req, res) => {
    try {
      const settings = updateSettings({
        first_launch_completed: true,
        first_launch_completed_at: new Date().toISOString(),
      });
      res.json({ ok: true, settings });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to skip onboarding.' });
    }
  });

  // --- Projects & Sandboxed Workspace Files ---
  app.get('/api/projects', (_req, res) => {
    res.json(listProjects());
  });

  app.get('/api/project-location-presets', (_req, res) => {
    res.json({ presets: getSuggestedLocationPresets() });
  });

  app.post('/api/projects', (req, res) => {
    try {
      const customPath = typeof req.body?.customPath === 'string' ? req.body.customPath : '';
      const project = createProject(String(req.body?.name ?? ''), customPath);
      res.status(201).json(project);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not create project folder.' });
    }
  });

  app.patch('/api/projects/:id', (req, res) => {
    try {
      const updated = renameProject(Number(req.params.id), String(req.body?.name ?? ''));
      if (!updated) return res.status(404).json({ error: 'Project not found.' });
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not rename project.' });
    }
  });

  app.patch('/api/projects/:id/location', (req, res) => {
    try {
      const id = Number(req.params.id);
      const customPath = String(req.body?.customPath ?? '');
      const rawMode = String(req.body?.mode ?? 'move').trim().toLowerCase();
      const mode: 'move' | 'relink' | 'reset' =
        rawMode === 'relink' ? 'relink' : rawMode === 'reset' ? 'reset' : 'move';
      const updated = updateProjectLocation(id, customPath, mode);
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Could not update project folder location.' });
    }
  });

  app.get('/api/projects/:id/delete-preview', (req, res) => {
    try {
      const preview = getProjectDeletionPreview(Number(req.params.id));
      if (!preview) return res.status(404).json({ error: 'Project not found.' });
      res.json(preview);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to inspect project.' });
    }
  });

  app.delete('/api/projects/:id', (req, res) => {
    try {
      const id = Number(req.params.id);
      const confirmPermanent = Boolean(req.body?.confirmPermanent);
      const confirmName = typeof req.body?.confirmName === 'string' ? req.body.confirmName : '';
      purgeTerminalPool(id);
      const result = deleteProjectPermanently(id, { confirmPermanent, confirmName });
      res.json({
        ok: true,
        ...result,
        bots: listBots(),
        jobs: listJobs(),
        memoryCount: countMemories(),
        settings: getSettings(),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete project permanently.' });
    }
  });

  app.get('/api/projects/:id/files', (req, res) => {
    try {
      const project = getProjectById(Number(req.params.id));
      if (!project) return res.status(404).json({ error: 'Project not found.' });
      const subpath = typeof req.query.subpath === 'string' ? req.query.subpath : '';
      res.json({ files: listWorkspaceFiles(project.workspace_path, subpath), workspacePath: project.workspace_path });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to list workspace files.' });
    }
  });

  app.get('/api/projects/:id/file', (req, res) => {
    try {
      const project = getProjectById(Number(req.params.id));
      if (!project) return res.status(404).json({ error: 'Project not found.' });
      const relPath = typeof req.query.path === 'string' ? req.query.path : '';
      const content = readWorkspaceFile(project.workspace_path, relPath);
      res.json({ path: relPath, content });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to read file.' });
    }
  });

  app.post('/api/projects/:id/file', (req, res) => {
    try {
      const project = getProjectById(Number(req.params.id));
      if (!project) return res.status(404).json({ error: 'Project not found.' });
      const out = writeWorkspaceFile(project.workspace_path, String(req.body?.path ?? ''), String(req.body?.content ?? ''));
      res.status(201).json(out);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to write file.' });
    }
  });

  app.post('/api/projects/:id/folders', (req, res) => {
    try {
      const project = getProjectById(Number(req.params.id));
      if (!project) return res.status(404).json({ error: 'Project not found.' });
      const out = createWorkspaceFolder(project.workspace_path, String(req.body?.path ?? ''));
      res.status(201).json({ ...out, files: listWorkspaceFiles(project.workspace_path) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create folder.' });
    }
  });

  app.post('/api/projects/:id/import-files', (req, res) => {
    try {
      const project = getProjectById(Number(req.params.id));
      if (!project) return res.status(404).json({ error: 'Project not found.' });
      const files = Array.isArray(req.body?.files) ? req.body.files : [];
      const destSubpath = typeof req.body?.destSubpath === 'string' ? req.body.destSubpath : '';
      const extractZips = Boolean(req.body?.extractZips);
      const out = importWorkspaceFilesPayload(project.workspace_path, files, { destSubpath, extractZips });
      res.status(201).json({ ...out, files: listWorkspaceFiles(project.workspace_path, destSubpath) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to import files.' });
    }
  });

  app.get('/api/common-folders', (req, res) => {
    try {
      const alias = typeof req.query.alias === 'string' ? req.query.alias.trim() : '';
      const subpath = typeof req.query.subpath === 'string' ? req.query.subpath : '';
      const folders = listCommonFolders();
      if (!alias) {
        return res.json({ folders });
      }
      const entries = listCommonFolderFiles(alias, subpath);
      res.json({ folders, alias, subpath, entries });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to read common folder.' });
    }
  });

  app.post('/api/projects/:id/import-common', (req, res) => {
    try {
      const project = getProjectById(Number(req.params.id));
      if (!project) return res.status(404).json({ error: 'Project not found.' });
      const alias = String(req.body?.alias ?? '');
      const relPath = String(req.body?.path ?? '');
      const destSubpath = typeof req.body?.destSubpath === 'string' ? req.body.destSubpath : '';
      const out = importFromCommonFolder(project.workspace_path, alias, relPath, destSubpath);
      res.status(201).json({ ...out, files: listWorkspaceFiles(project.workspace_path, destSubpath) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to import from common folder.' });
    }
  });

  // --- Built-in Open-Source Library Manager ---
  app.get('/api/libraries/search', async (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q : '';
      const ecoRaw = typeof req.query.ecosystem === 'string' ? req.query.ecosystem.toLowerCase() : 'all';
      const eco = ecoRaw === 'npm' || ecoRaw === 'pypi' || ecoRaw === 'cdn' ? ecoRaw : 'all';
      const results = await searchOpenSourceLibraries(q, eco);
      res.json({ results });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Library search failed.' });
    }
  });

  app.get('/api/projects/:id/libraries', (req, res) => {
    try {
      const project = getProjectById(Number(req.params.id));
      if (!project) return res.status(404).json({ error: 'Project not found.' });
      res.json({
        installed: listWorkspaceLibraries(project.workspace_path),
        catalog: CURATED_OPEN_SOURCE_LIBRARIES,
        categories: OPEN_SOURCE_LIBRARY_CATEGORIES,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load workspace libraries.' });
    }
  });

  app.post('/api/projects/:id/libraries/download', async (req, res) => {
    try {
      const project = getProjectById(Number(req.params.id));
      if (!project) return res.status(404).json({ error: 'Project not found.' });
      const ecoRaw = String(req.body?.ecosystem ?? 'npm').trim().toLowerCase();
      const ecosystem = ecoRaw === 'pypi' || ecoRaw === 'cdn' ? ecoRaw : 'npm';
      const name = String(req.body?.name ?? '').trim();
      const version = typeof req.body?.version === 'string' ? req.body.version.trim() : '';
      const library = await downloadOpenSourceLibrary(project.workspace_path, { ecosystem, name, version });
      res.status(201).json({
        library,
        installed: listWorkspaceLibraries(project.workspace_path),
        files: listWorkspaceFiles(project.workspace_path),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to download open-source library.' });
    }
  });

  app.delete('/api/projects/:id/libraries', (req, res) => {
    try {
      const project = getProjectById(Number(req.params.id));
      if (!project) return res.status(404).json({ error: 'Project not found.' });
      const ecoRaw = String(req.body?.ecosystem ?? req.query.ecosystem ?? 'npm').trim().toLowerCase();
      const ecosystem = ecoRaw === 'pypi' || ecoRaw === 'cdn' ? ecoRaw : 'npm';
      const name = String(req.body?.name ?? req.query.name ?? '').trim();
      const installed = removeWorkspaceLibrary(project.workspace_path, ecosystem, name);
      res.json({ ok: true, installed, files: listWorkspaceFiles(project.workspace_path) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to remove library.' });
    }
  });

  // --- Bot 3-Terminal Pool & FIFO Queue ---
  app.get('/api/projects/:id/terminals', (req, res) => {
    try {
      const project = getProjectById(Number(req.params.id));
      if (!project) return res.status(404).json({ error: 'Project not found.' });
      res.json(getTerminalPoolSnapshot(project.id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load terminal pool.' });
    }
  });

  app.post('/api/projects/:id/terminals/run', async (req, res) => {
    try {
      const project = getProjectById(Number(req.params.id));
      if (!project) return res.status(404).json({ error: 'Project not found.' });
      const command = String(req.body?.command ?? '').trim();
      const botName = typeof req.body?.botName === 'string' && req.body.botName.trim() ? req.body.botName.trim() : 'User';
      const prefRaw = req.body?.preferredTerminal != null ? Number(req.body.preferredTerminal) : null;
      const result = await runInTerminalPool({
        projectId: project.id,
        workspaceDir: project.workspace_path,
        command,
        botName,
        preferredTerminal: prefRaw && Number.isFinite(prefRaw) ? prefRaw : null,
      });
      res.json(result);
    } catch (err) {
      const project = getProjectById(Number(req.params.id));
      res.status(400).json({
        error: err instanceof Error ? err.message : 'Terminal command failed.',
        snapshot: project ? getTerminalPoolSnapshot(project.id) : undefined,
      });
    }
  });

  app.post('/api/projects/:id/terminals/reset', (req, res) => {
    try {
      const project = getProjectById(Number(req.params.id));
      if (!project) return res.status(404).json({ error: 'Project not found.' });
      res.json(resetTerminalPool(project.id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to reset terminals.' });
    }
  });

  app.post('/api/projects/:id/terminals/summarize', (req, res) => {
    try {
      const project = getProjectById(Number(req.params.id));
      if (!project) return res.status(404).json({ error: 'Project not found.' });
      res.json(summarizeProjectTerminalHistory(project.id));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to summarize terminal history.' });
    }
  });

  app.post('/api/projects/:id/terminals/prune', (req, res) => {
    try {
      const project = getProjectById(Number(req.params.id));
      if (!project) return res.status(404).json({ error: 'Project not found.' });
      const resPrune = pruneProjectTerminalHistory(project.id, {
        olderThanDays: req.body?.olderThanDays !== undefined ? Number(req.body.olderThanDays) : 7,
        previousBootsOnly: Boolean(req.body?.previousBootsOnly),
        includeSummaries: Boolean(req.body?.includeSummaries),
        clearAll: Boolean(req.body?.clearAll),
      });
      res.json(resPrune);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete old terminal history.' });
    }
  });

  // --- Bots ---
  app.get('/api/bots', (_req, res) => {
    res.json(listBots());
  });

  app.post('/api/bots', (req, res) => {
    try {
      const bot = createBot(req.body ?? {});
      res.status(201).json(bot);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create agent.' });
    }
  });

  app.patch('/api/bots/:id', (req, res) => {
    try {
      const updated = updateBot(Number(req.params.id), req.body ?? {});
      if (!updated) return res.status(404).json({ error: 'Agent not found.' });
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update agent.' });
    }
  });

  app.delete('/api/bots/:id', (req, res) => {
    try {
      const stats = deleteBot(Number(req.params.id));
      res.json({
        ok: true,
        ...stats,
        bots: listBots(),
        jobs: listJobs(),
        memoryCount: countMemories(),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete agent.' });
    }
  });

  // --- Connections / Provider Profiles ---
  app.get('/api/providers', (_req, res) => {
    res.json(listProviders());
  });

  app.post('/api/providers', (req, res) => {
    try {
      const provider = createProvider(req.body ?? {});
      res.status(201).json(provider);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create connection.' });
    }
  });

  app.patch('/api/providers/:id', (req, res) => {
    try {
      const updated = updateProvider(Number(req.params.id), req.body ?? {});
      if (!updated) return res.status(404).json({ error: 'Connection not found.' });
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update connection.' });
    }
  });

  app.delete('/api/providers/:id', (req, res) => {
    try {
      deleteProvider(Number(req.params.id));
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete connection.' });
    }
  });

  // --- Local Markdown API Key Store (api_keys.md; write-only for secrets, returns masked status only) ---
  app.get('/api/vault', (_req, res) => {
    try {
      res.json({
        vault: getLocalVaultStatus(),
        vaultPath: getLocalVaultPath(),
        providers: listProviders(),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to read api_keys.md status.' });
    }
  });

  app.put('/api/vault/:provider', (req, res) => {
    try {
      const result = saveLocalVaultCredential(String(req.params.provider || ''), {
        api_key: req.body?.api_key !== undefined ? String(req.body.api_key) : undefined,
        base_url: req.body?.base_url !== undefined ? String(req.body.base_url) : undefined,
      });
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save API key.' });
    }
  });

  app.delete('/api/vault/:provider', (req, res) => {
    try {
      const result = clearLocalVaultCredential(String(req.params.provider || ''));
      res.json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to clear API key.' });
    }
  });

  app.post('/api/providers/:id/test', async (req, res) => {
    try {
      const provider = listProviders().find((p) => p.id === Number(req.params.id));
      if (!provider) return res.status(404).json({ error: 'Connection not found.' });
      const result = await testProviderConnection(provider);
      res.json(result);
    } catch (err) {
      res.status(500).json({ ok: false, latencyMs: 0, message: err instanceof Error ? err.message : 'Test failed.' });
    }
  });

  // --- Local Models (Drag-and-Drop GGUF / Modelfile + Runtime Discovery) ---
  app.get('/api/local-models/discover', async (_req, res) => {
    try {
      const data = await discoverLocalModels();
      res.json(data);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to scan local runtimes.' });
    }
  });

  app.post('/api/local-models/import', async (req, res) => {
    try {
      const result = await importLocalModel(req.body ?? {});
      res.status(201).json(result);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to register local model.' });
    }
  });

  // --- Chats & Messages ---
  app.get('/api/chats', (req, res) => {
    try {
      const botId = Number(req.query.botId);
      const projectId = Number(req.query.projectId);
      if (!botId || !projectId) return res.status(400).json({ error: 'botId and projectId are required.' });
      const activeChat = getOrCreateChat(botId, projectId, false);
      const threads = listChatsForBot(botId, projectId);
      const messages = serializeTranscriptMessages(listMessages(activeChat.id), botId);
      const activeTask = getRunningTaskForChat(activeChat.id);
      res.json({ activeChat, threads, messages, activeTask });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load chat.' });
    }
  });

  app.post('/api/chats', (req, res) => {
    try {
      const botId = Number(req.body?.botId);
      const projectId = Number(req.body?.projectId);
      if (!botId || !projectId) return res.status(400).json({ error: 'botId and projectId are required.' });
      const chat = getOrCreateChat(botId, projectId, true);
      res.status(201).json({ activeChat: chat, threads: listChatsForBot(botId, projectId), messages: [], activeTask: null });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create new chat.' });
    }
  });

  app.get('/api/chats/:chatId/messages', (req, res) => {
    try {
      const chatId = Number(req.params.chatId);
      const chat = getChatById(chatId);
      res.json({
        messages: serializeTranscriptMessages(listMessages(chatId), chat?.bot_id ?? null),
        activeTask: getRunningTaskForChat(chatId),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to fetch messages.' });
    }
  });

  app.get('/api/messages/:messageId/trace', (req, res) => {
    try {
      const messageId = Number(req.params.messageId);
      if (!Number.isInteger(messageId) || messageId <= 0) {
        return res.status(400).json({ error: 'Invalid messageId.' });
      }
      const peer = typeof req.query.peer === 'string' ? req.query.peer.trim() : null;
      const details = getMessageTraceDetails(messageId, peer);
      if (!details) {
        return res.status(404).json({ error: 'Message not found.' });
      }
      res.json(details);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load conversation trace.' });
    }
  });

  app.get('/api/chats/:chatId/tasks', (req, res) => {
    try {
      const chatId = Number(req.params.chatId);
      const chat = getChatById(chatId);
      res.json({
        messages: serializeTranscriptMessages(listMessages(chatId), chat?.bot_id ?? null),
        activeTask: getRunningTaskForChat(chatId),
        tasks: listActiveTasks(chatId, 10),
        providers: listProviders(),
        memoryCount: countMemories(),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to poll chat tasks.' });
    }
  });

  app.post('/api/tasks/:taskId/stop', (req, res) => {
    try {
      const taskId = Number(req.params.taskId);
      const task = requestTaskStop(taskId);
      const activeTask = task ? getRunningTaskForChat(task.chat_id) : null;
      res.json({ task, activeTask });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to stop task.' });
    }
  });

  app.post('/api/chats/:chatId/send', async (req, res) => {
    try {
      const chatId = Number(req.params.chatId);
      const activeBotId = Number(req.body?.botId);
      const projectId = Number(req.body?.projectId);
      const prompt = String(req.body?.prompt ?? '').trim();
      if (!prompt) return res.status(400).json({ error: 'Message prompt cannot be empty.' });

      const result = await handleChatTurn({
        chatId,
        activeBotId,
        projectId,
        prompt,
        attachments: Array.isArray(req.body?.attachments) ? req.body.attachments : [],
      });

      res.json({
        ...result,
        providers: listProviders(),
        bots: listBots(),
        memoryCount: countMemories(),
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to generate agent response.' });
    }
  });

  app.post('/api/bulk-process', async (req, res) => {
    try {
      const botIds = Array.isArray(req.body?.botIds) ? req.body.botIds.map(Number) : [];
      const projectId = Number(req.body?.projectId);
      const prompt = String(req.body?.prompt ?? '').trim();
      const attachments = Array.isArray(req.body?.attachments) ? req.body.attachments : [];
      const saveToThreads = req.body?.saveToThreads !== false;
      if (!projectId) return res.status(400).json({ error: 'projectId is required.' });
      if (!prompt) return res.status(400).json({ error: 'Prompt cannot be empty.' });
      if (botIds.length === 0) return res.status(400).json({ error: 'Select at least one agent for Bulk Process.' });

      const result = await runBulkProcess({
        botIds,
        projectId,
        prompt,
        attachments,
        saveToThreads,
      });

      res.json({
        ...result,
        providers: listProviders(),
        bots: listBots(),
        memoryCount: countMemories(),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Bulk Process run failed.' });
    }
  });

  // --- Phase 2: Project Leader Governance, Scoped Helper & Team Work (Bot-to-Bot Conversations) ---
  app.get('/api/projects/:id/governance', (req, res) => {
    try {
      const projectId = Number(req.params.id);
      if (!projectId) return res.status(400).json({ error: 'Invalid project ID.' });
      res.json({
        governance: getProjectGovernance(projectId),
        latestTeamWork: getLatestProjectTeamWorkRun(projectId),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load project governance.' });
    }
  });

  app.put('/api/projects/:id/governance', (req, res) => {
    try {
      const projectId = Number(req.params.id);
      if (!projectId) return res.status(400).json({ error: 'Invalid project ID.' });
      const governance = updateProjectGovernance(projectId, req.body ?? {});
      res.json({
        governance,
        latestTeamWork: getLatestProjectTeamWorkRun(projectId),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update project governance.' });
    }
  });

  app.get('/api/projects/:id/team-work', (req, res) => {
    try {
      const projectId = Number(req.params.id);
      if (!projectId) return res.status(400).json({ error: 'Invalid project ID.' });
      const latest = getLatestProjectTeamWorkRun(projectId);
      const chatId = latest ? latest.chat_id : null;
      const chat = chatId ? getChatById(chatId) : null;
      res.json({
        run: latest,
        governance: getProjectGovernance(projectId),
        messages: chatId ? serializeTranscriptMessages(listMessages(chatId), chat?.bot_id ?? null) : [],
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load Team Work session.' });
    }
  });

  app.post('/api/team-work/start', async (req, res) => {
    try {
      const projectId = Number(req.body?.projectId);
      const chatId = Number(req.body?.chatId || 0);
      const activeBotId = Number(req.body?.botId || 0);
      const goal = String(req.body?.goal ?? '').trim();
      const maxTurns = Number(req.body?.maxTurns ?? 4);
      const autoRun = req.body?.autoRun !== false;
      if (!projectId) return res.status(400).json({ error: 'projectId is required.' });
      if (!goal) return res.status(400).json({ error: 'Team Work goal cannot be empty.' });

      const targetChat = chatId > 0
        ? { id: chatId }
        : getOrCreateChat(activeBotId || listBots()[0]?.id || 1, projectId, false);

      const result = await startTeamWorkSession({
        projectId,
        chatId: targetChat.id,
        goal,
        maxTurns,
        stepByStep: !autoRun,
      });

      res.json({
        ...result,
        bots: listBots(),
        providers: listProviders(),
        memoryCount: countMemories(),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to start Team Work session.' });
    }
  });

  app.post('/api/team-work/:runId/control', async (req, res) => {
    try {
      const runId = Number(req.params.runId);
      const rawAction = String(req.body?.action ?? '').trim().toLowerCase();
      if (!runId) return res.status(400).json({ error: 'Invalid runId.' });

      if (rawAction === 'step') {
        const current = getTeamWorkRun(runId);
        if (!current) return res.status(404).json({ error: 'Team Work run not found.' });
        if (current.status === 'paused') {
          controlTeamWorkRun(runId, 'resume');
        }
        const out = await executeTeamWorkSteps(runId, { maxStepsToRun: 1 });
        const pausedAfterStep = out.run.status === 'running' ? controlTeamWorkRun(runId, 'pause') || out.run : out.run;
        return res.json({
          run: pausedAfterStep,
          messages: out.messages,
          governance: out.governance,
          bots: listBots(),
        });
      }

      const action: 'pause' | 'resume' | 'stop' =
        rawAction === 'pause' ? 'pause' : rawAction === 'resume' ? 'resume' : 'stop';
      const updated = controlTeamWorkRun(runId, action);
      if (!updated) return res.status(404).json({ error: 'Team Work run not found.' });

      if (action === 'resume' && updated.status === 'running') {
        const out = await executeTeamWorkSteps(runId, { maxStepsToRun: 6 });
        return res.json({
          ...out,
          bots: listBots(),
        });
      }

      res.json({
        run: updated,
        messages: listMessages(updated.chat_id),
        governance: getProjectGovernance(updated.project_id),
        bots: listBots(),
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to control Team Work session.' });
    }
  });

  // --- Phase 3: Global Workspace Search (Chats, Files, FTS5 Memories) ---
  app.get('/api/global-search', (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const rawPid = typeof req.query.projectId === 'string' ? req.query.projectId.trim() : '';
      const projectId = rawPid && Number.isFinite(Number(rawPid)) ? Number(rawPid) : null;
      res.json(globalSearchWorkspace(q, projectId));
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Global search failed.' });
    }
  });

  // --- Long-Term Semantic Memory (SQLite FTS5) ---
  app.get('/api/memories/distribution', (_req, res) => {
    try {
      res.json(getMemoryFtsDistribution());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to compute memory distribution.' });
    }
  });

  app.get('/api/projects/:id/metrics', (req, res) => {
    try {
      const projectId = Number(req.params.id);
      if (!Number.isInteger(projectId) || projectId <= 0) {
        return res.status(400).json({ error: 'Invalid project ID.' });
      }
      const daysParam = typeof req.query.days === 'string' ? req.query.days.trim().toLowerCase() : '30';
      const days = daysParam === 'all' || daysParam === '0' ? null : Math.max(1, Math.min(365, Number(daysParam) || 30));
      const rawBotId = typeof req.query.botId === 'string' ? req.query.botId.trim() : '';
      const botId = rawBotId && Number.isFinite(Number(rawBotId)) && Number(rawBotId) > 0 ? Number(rawBotId) : null;
      return res.json(getProjectAgentMetrics(projectId, { days, botId }));
    } catch (err) {
      return res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load agent metrics.' });
    }
  });

  app.get('/api/memories', (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const rawPid = typeof req.query.projectId === 'string' ? req.query.projectId.trim() : '';
      let projectId: number | undefined;
      if (rawPid === 'global' || rawPid === '0') {
        projectId = 0;
      } else if (rawPid && Number.isFinite(Number(rawPid))) {
        projectId = Number(rawPid);
      }
      const items = q ? searchMemoriesFts(q, 30, projectId) : listMemories(50, projectId);
      if (q && req.query.record !== '0' && req.query.record !== 'false') {
        try {
          recordSearchHistory('memory', q, {
            projectId: projectId && projectId > 0 ? projectId : null,
            resultCount: items.length,
          });
        } catch {
          // non-fatal
        }
      }
      res.json({ memories: items, total: countMemories(), distribution: getMemoryFtsDistribution() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to search memories.' });
    }
  });

  // --- Search History (View & Delete Old Search History) ---
  app.get('/api/search-history', (req, res) => {
    try {
      const scope = typeof req.query.scope === 'string' ? req.query.scope.trim() : null;
      const rawPid = typeof req.query.projectId === 'string' ? req.query.projectId.trim() : '';
      const projectId = rawPid && Number.isFinite(Number(rawPid)) ? Number(rawPid) : null;
      const limit = req.query.limit ? Number(req.query.limit) : 60;
      res.json({ entries: listSearchHistory({ scope, projectId, limit }) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to load search history.' });
    }
  });

  app.post('/api/search-history', (req, res) => {
    try {
      const scope = String(req.body?.scope ?? 'memory');
      const query = String(req.body?.query ?? '');
      const projectId = req.body?.projectId ? Number(req.body.projectId) : null;
      const resultCount = req.body?.resultCount !== undefined ? Number(req.body.resultCount) : 0;
      const entry = recordSearchHistory(scope, query, { projectId, resultCount });
      res.status(201).json({ entry });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to record search history.' });
    }
  });

  app.delete('/api/search-history/:id', (req, res) => {
    try {
      const deleted = deleteSearchHistoryEntry(Number(req.params.id));
      res.json({ ok: true, deleted });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete search entry.' });
    }
  });

  app.post('/api/search-history/prune', (req, res) => {
    try {
      const olderThanDays = req.body?.olderThanDays !== undefined ? Number(req.body.olderThanDays) : 7;
      const scope = typeof req.body?.scope === 'string' ? req.body.scope : null;
      const projectId = req.body?.projectId ? Number(req.body.projectId) : null;
      const clearAll = Boolean(req.body?.clearAll);
      const out = pruneOldSearchHistory({ olderThanDays, scope, projectId, clearAll });
      res.json({ ok: true, ...out, entries: listSearchHistory({ scope, projectId, limit: 60 }) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete old search history.' });
    }
  });

  app.post('/api/memories', (req, res) => {
    try {
      const item = addMemory(
        String(req.body?.fact ?? ''),
        String(req.body?.category ?? 'general'),
        req.body?.project_id ? Number(req.body.project_id) : null,
        req.body?.bot_id ? Number(req.body.bot_id) : null,
      );
      res.status(201).json({ memory: item, total: countMemories(), distribution: getMemoryFtsDistribution() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save memory.' });
    }
  });

  app.delete('/api/memories/:id', (req, res) => {
    try {
      deleteMemory(Number(req.params.id));
      res.json({ ok: true, total: countMemories(), distribution: getMemoryFtsDistribution() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete memory.' });
    }
  });

  // --- Routines (Scheduled Jobs) ---
  app.get('/api/jobs', (_req, res) => {
    res.json(listJobs());
  });

  app.post('/api/jobs', (req, res) => {
    try {
      const job = createJob({
        bot_id: Number(req.body?.bot_id),
        project_id: Number(req.body?.project_id),
        title: String(req.body?.title ?? ''),
        prompt: String(req.body?.prompt ?? ''),
        schedule_type: req.body?.schedule_type === 'once' ? 'once' : 'interval',
        interval_minutes: Number(req.body?.interval_minutes ?? 60),
      });
      res.status(201).json(job);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to create routine.' });
    }
  });

  app.patch('/api/jobs/:id', (req, res) => {
    try {
      toggleJob(Number(req.params.id), Boolean(req.body?.enabled));
      res.json({ jobs: listJobs() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to toggle routine.' });
    }
  });

  app.post('/api/jobs/:id/run', async (req, res) => {
    try {
      const job = listJobs().find((j) => j.id === Number(req.params.id));
      if (!job) return res.status(404).json({ error: 'Routine not found.' });
      const output = await runScheduledRoutinePrompt(job.bot_id, job.project_id, job.prompt);
      const nextRun = new Date(Date.now() + job.interval_minutes * 60_000).toISOString();
      updateJobRun(job.id, output, nextRun, job.schedule_type === 'once');
      res.json({ jobs: listJobs(), output });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Routine execution failed.' });
    }
  });

  app.delete('/api/jobs/:id', (req, res) => {
    try {
      deleteJob(Number(req.params.id));
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete routine.' });
    }
  });

  // --- Drop-In Skills (.zip & SKILL.md + Local Folder Auto-Discovery) ---
  app.get('/api/skills', (_req, res) => {
    res.json({ skills: listSkillFiles(), skillsDir: SKILLS_ROOT });
  });

  app.post('/api/skills', (req, res) => {
    try {
      const saved = saveSkillFile(String(req.body?.filename ?? ''), String(req.body?.content ?? ''));
      res.status(201).json({ skill: saved, skills: listSkillFiles(), skillsDir: SKILLS_ROOT });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save skill markdown file.' });
    }
  });

  app.post('/api/skills/import', (req, res) => {
    try {
      const importedList = importSkillPackages({
        filename: String(req.body?.filename ?? ''),
        base64Data: typeof req.body?.base64Data === 'string' ? req.body.base64Data : undefined,
        textContent: typeof req.body?.textContent === 'string' ? req.body.textContent : undefined,
      });
      res.status(201).json({
        skill: importedList[0],
        importedCount: importedList.length,
        skills: listSkillFiles(),
        skillsDir: SKILLS_ROOT,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to import skill package.' });
    }
  });

  app.post('/api/skills/import-files', (req, res) => {
    try {
      const files = Array.isArray(req.body?.files) ? req.body.files : [];
      const importedList = importSkillFilesPayload({
        folderName: typeof req.body?.folderName === 'string' ? req.body.folderName : undefined,
        files: files.map((f: Record<string, unknown>) => ({
          relativePath: String(f?.relativePath ?? ''),
          base64Data: typeof f?.base64Data === 'string' ? f.base64Data : undefined,
          textContent: typeof f?.textContent === 'string' ? f.textContent : undefined,
        })),
      });
      res.status(201).json({
        skill: importedList[0],
        importedCount: importedList.length,
        skills: listSkillFiles(),
        skillsDir: SKILLS_ROOT,
      });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to import skill folder.' });
    }
  });

  app.delete('/api/skills/:filename', (req, res) => {
    try {
      deleteSkillFile(req.params.filename);
      res.json({ ok: true, skills: listSkillFiles(), skillsDir: SKILLS_ROOT });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to delete skill file.' });
    }
  });

  // --- Webhook Plugins ---
  app.get('/api/plugins', (_req, res) => {
    res.json(listPlugins());
  });

  app.post('/api/plugins', (req, res) => {
    try {
      const safeUrl = validatePublicUrl(String(req.body?.webhook_url ?? ''));
      const plugin = createPlugin({
        name: String(req.body?.name ?? ''),
        description: String(req.body?.description ?? ''),
        webhook_url: safeUrl.toString(),
        method: req.body?.method === 'GET' ? 'GET' : 'POST',
      });
      res.status(201).json(plugin);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to register plugin.' });
    }
  });

  app.delete('/api/plugins/:id', (req, res) => {
    try {
      deletePlugin(Number(req.params.id));
      res.json({ ok: true });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to remove plugin.' });
    }
  });

  // --- One-Click SQLite Native Backup ---
  app.post('/api/backup', async (_req, res) => {
    try {
      const result = await createDatabaseBackup();
      res.status(201).json({
        ...result,
        downloadUrl: `/api/backup/download/${encodeURIComponent(result.filename)}`,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Backup failed.' });
    }
  });

  app.get('/api/backup/download/:filename', (req, res) => {
    try {
      const rawName = path.basename(req.params.filename);
      if (!rawName.endsWith('.db')) return res.status(400).json({ error: 'Invalid backup file.' });
      const resolved = resolveSandboxedPath(BACKUPS_ROOT, rawName);
      if (!fs.existsSync(resolved)) return res.status(404).json({ error: 'Backup file not found.' });
      res.download(resolved, rawName);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Invalid backup path.' });
    }
  });

  // --- Native Python Desktop Bundle Exporter (.zip) ---
  app.get('/api/export/desktop-bundle', (_req, res) => {
    try {
      if (!fs.existsSync(DESKTOP_BUNDLE_DIR)) {
        return res.status(404).json({ error: 'Desktop bundle directory not found.' });
      }
      const zipBuffer = buildZipFromDirectory(DESKTOP_BUNDLE_DIR, 'botverse-desktop');
      res.setHeader('Content-Type', 'application/zip');
      res.setHeader('Content-Disposition', 'attachment; filename="botverse-desktop.zip"');
      res.setHeader('Content-Length', String(zipBuffer.length));
      res.send(zipBuffer);
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to build desktop ZIP bundle.' });
    }
  });

  // Summarize previous app launch terminal history into bullet points on every fresh launch & daily rollover
  let lastTerminalSweepDay = new Date().toISOString().slice(0, 10);
  try {
    runDailyTerminalSummarySweep(lastTerminalSweepDay);
  } catch {
    // Non-fatal on boot
  }

  // Lightweight background scheduler loop (checks due jobs + daily terminal summary rollover every 60s)
  const schedulerInterval = setInterval(async () => {
    const today = new Date().toISOString().slice(0, 10);
    if (today !== lastTerminalSweepDay) {
      lastTerminalSweepDay = today;
      try {
        runDailyTerminalSummarySweep(today);
      } catch {
        // Retry next tick if DB busy
      }
    }
    const now = Date.now();
    const dueJobs = listJobs().filter((j) => j.enabled && Date.parse(j.next_run_at) <= now);
    for (const job of dueJobs) {
      try {
        const output = await runScheduledRoutinePrompt(job.bot_id, job.project_id, job.prompt);
        const nextRun = new Date(Date.now() + job.interval_minutes * 60_000).toISOString();
        updateJobRun(job.id, output, nextRun, job.schedule_type === 'once');
      } catch (err) {
        const nextRun = new Date(Date.now() + job.interval_minutes * 60_000).toISOString();
        updateJobRun(job.id, `Error: ${err instanceof Error ? err.message : String(err)}`, nextRun, false);
      }
    }
  }, 60_000);
  schedulerInterval.unref();

  // Serve brand assets (botverse.svg) and the unified zero-dependency vanilla UI
  const SHARED_ASSETS_DIR = path.join(DESKTOP_BUNDLE_DIR, 'assets');
  if (fs.existsSync(SHARED_ASSETS_DIR)) {
    app.use('/assets', express.static(SHARED_ASSETS_DIR));
  }
  if (fs.existsSync(SHARED_UI_DIR)) {
    app.use(express.static(SHARED_UI_DIR));
    app.get('/', (_req, res) => {
      res.sendFile(path.join(SHARED_UI_DIR, 'index.html'));
    });
  }

  // Keep Vite middleware mounted in dev for compatibility and fallback routes
  if (!isProduction) {
    const vite = await createViteServer({
      server: { middlewareMode: true },
      appType: 'spa',
    });
    app.use(vite.middlewares);
  } else {
    const distDir = path.resolve(process.cwd(), 'dist');
    app.use(express.static(distDir));
    app.get('*', (_req, res) => {
      const target = fs.existsSync(path.join(SHARED_UI_DIR, 'index.html'))
        ? path.join(SHARED_UI_DIR, 'index.html')
        : path.join(distDir, 'index.html');
      res.sendFile(target);
    });
  }

  const httpServer = http.createServer(app);

  httpServer.listen(PORT, '0.0.0.0', () => {
    console.log(`Botverse server running at http://localhost:${PORT}`);
  });
}

startServer().catch((err) => {
  console.error('Failed to start Botverse server:', err);
  process.exit(1);
});
