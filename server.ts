import 'dotenv/config';
import express from 'express';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { createServer as createViteServer } from 'vite';
import {
  addMemory,
  clearLocalVaultCredential,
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
  deleteProvider,
  getDb,
  getLocalVaultPath,
  getLocalVaultStatus,
  getOrCreateChat,
  getProjectById,
  getRunningTaskForChat,
  getSettings,
  listActiveTasks,
  listBots,
  listChatsForBot,
  listJobs,
  listMemories,
  listMessages,
  listPlugins,
  listProjects,
  listProviders,
  renameProject,
  requestTaskStop,
  saveLocalVaultCredential,
  searchMemoriesFts,
  toggleJob,
  updateBot,
  updateJobRun,
  updateProvider,
  updateSettings,
} from './server/db';
import {
  BACKUPS_ROOT,
  deleteSkillFile,
  importSkillFilesPayload,
  importSkillPackages,
  listSkillFiles,
  listWorkspaceFiles,
  readWorkspaceFile,
  resolveSandboxedPath,
  saveSkillFile,
  SKILLS_ROOT,
  writeWorkspaceFile,
} from './server/sandbox';
import { getBrowserStatus } from './server/browser';
import { handleChatTurn, runScheduledRoutinePrompt, testProviderConnection } from './server/orchestrator';
import { buildZipFromDirectory } from './server/zip';
import { validatePublicUrl } from './src/lib/routing';

const PORT = Number(process.env.PORT || 3000);
const isProduction = process.env.NODE_ENV === 'production';
const DESKTOP_BUNDLE_DIR = path.resolve(process.cwd(), 'botverse_desktop');
const SHARED_UI_DIR = path.join(DESKTOP_BUNDLE_DIR, 'ui');

async function startServer() {
  // Initialize SQLite WAL database & FTS5 tables on boot
  getDb();

  const app = express();
  app.use(express.json({ limit: '48mb' }));

  // --- Bootstrap ---
  app.get('/api/bootstrap', (_req, res) => {
    try {
      res.json({
        projects: listProjects(),
        bots: listBots(),
        providers: listProviders(),
        vault: getLocalVaultStatus(),
        vaultPath: getLocalVaultPath(),
        settings: getSettings(),
        jobs: listJobs(),
        skills: listSkillFiles(),
        skillsDir: SKILLS_ROOT,
        plugins: listPlugins(),
        browser: getBrowserStatus(),
        memoryCount: countMemories(),
        dbPath: DB_PATH,
      });
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to load workspace state.' });
    }
  });

  app.get('/api/browser/status', (_req, res) => {
    try {
      res.json(getBrowserStatus());
    } catch (err) {
      res.status(500).json({ error: err instanceof Error ? err.message : 'Failed to check virtual browser status.' });
    }
  });

  // --- Settings ---
  app.patch('/api/settings', (req, res) => {
    try {
      const updated = updateSettings(req.body ?? {});
      res.json(updated);
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to update settings.' });
    }
  });

  // --- Projects & Sandboxed Workspace Files ---
  app.get('/api/projects', (_req, res) => {
    res.json(listProjects());
  });

  app.post('/api/projects', (req, res) => {
    try {
      const project = createProject(String(req.body?.name ?? ''));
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
      deleteBot(Number(req.params.id));
      res.json({ ok: true });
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

  // --- Chats & Messages ---
  app.get('/api/chats', (req, res) => {
    try {
      const botId = Number(req.query.botId);
      const projectId = Number(req.query.projectId);
      if (!botId || !projectId) return res.status(400).json({ error: 'botId and projectId are required.' });
      const activeChat = getOrCreateChat(botId, projectId, false);
      const threads = listChatsForBot(botId, projectId);
      const messages = listMessages(activeChat.id);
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
      res.json({ messages: listMessages(chatId), activeTask: getRunningTaskForChat(chatId) });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to fetch messages.' });
    }
  });

  app.get('/api/chats/:chatId/tasks', (req, res) => {
    try {
      const chatId = Number(req.params.chatId);
      res.json({
        messages: listMessages(chatId),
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

  // --- Long-Term Semantic Memory (SQLite FTS5) ---
  app.get('/api/memories', (req, res) => {
    try {
      const q = typeof req.query.q === 'string' ? req.query.q.trim() : '';
      const items = q ? searchMemoriesFts(q, 30) : listMemories(50);
      res.json({ memories: items, total: countMemories() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to search memories.' });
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
      res.status(201).json({ memory: item, total: countMemories() });
    } catch (err) {
      res.status(400).json({ error: err instanceof Error ? err.message : 'Failed to save memory.' });
    }
  });

  app.delete('/api/memories/:id', (req, res) => {
    try {
      deleteMemory(Number(req.params.id));
      res.json({ ok: true, total: countMemories() });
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

  // Lightweight background scheduler loop (checks due jobs every 60s)
  const schedulerInterval = setInterval(async () => {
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
