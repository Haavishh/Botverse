import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { DatabaseSync } from 'node:sqlite';
import {
  addKnowledgeEntry,
  ensureKnowledgeBases,
  formatLocalInfoBrief,
  readLocalInfo,
  searchKnowledge,
} from './knowledge';
import { assembleSystemInstruction } from './orchestrator';
import { classifyRequest } from './selector';
import { getIntakeRecipient, submitFirstLaunchOnboarding } from './mailer';
import {
  KNOWLEDGE_ROOT,
  PROJECT_MANIFEST_FILE,
  deleteSkillFile,
  importSkillFilesPayload,
  importSkillPackage,
  importSkillPackages,
  isForbiddenProjectDir,
  listSkillFiles,
  listSkillFolderEntries,
  normalizeSkillSlug,
  parseSkillFrontmatter,
  readProjectManifest,
  readSkillFolderFile,
} from './sandbox';
import {
  CURATED_OPEN_SOURCE_LIBRARIES,
  OPEN_SOURCE_LIBRARY_CATEGORIES,
  SHARED_COMMON_ROOT,
  extractTarGzEntries,
  importFromCommonFolder,
  importWorkspaceFilesPayload,
  listCommonFolderFiles,
  listCommonFolders,
  validateLibraryName,
  validateLibraryVersion,
} from './libraries';
import {
  buildTerminalPromptContext,
  getTerminalPoolSnapshot,
  resetTerminalPool,
  runInTerminalPool,
  summarizeProjectTerminalHistory,
} from './terminals';
import zlib from 'node:zlib';
import {
  addMemory,
  appendTaskInboxNote,
  createActiveTask,
  createBot,
  createJob,
  createProject,
  deleteBot,
  deleteMemory,
  deleteProjectPermanently,
  deleteProvider,
  deleteSearchHistoryEntry,
  drainTaskInbox,
  finishActiveTask,
  getActiveTask,
  getCurrentAppBoot,
  getDb,
  getMemoryFtsDistribution,
  getOrCreateChat,
  getProjectAgentMetrics,
  getProjectById,
  getProjectDeletionPreview,
  getRunningTaskForChat,
  getSettings,
  insertMessage,
  listBots,
  listMemories,
  listProjects,
  listProviders,
  listSearchHistory,
  listTerminalBootSummaries,
  listTerminalHistory,
  pruneOldSearchHistory,
  recordAgentMetric,
  recordSearchHistory,
  requestTaskStop,
  runDailyTerminalSummarySweep,
  searchMemoriesFts,
  startFreshAppBoot,
  updateBot,
  updateProjectLocation,
  updateSettings,
  updateTaskProgress,
} from './db';
import { buildZipFromEntries } from './zip';
import { computeLocalNumCtx, evaluateLocalAiGuard, isBackgroundWorthy, runBulkProcess } from './orchestrator';
import { buildLocalAiGpuOptions, detectGpuProfile } from './gpu';
import {
  importLocalModel,
  loadLocalModelManifest,
  parseLocalModelFilename,
  sanitizeModelFilename,
  saveLocalModelManifest,
  validateLocalEndpointUrl,
} from './localModels';
import { selectEligibleProvider } from '../src/lib/routing';
import type { ProviderProfile } from '../src/types/botverse';

function makeTempSkillsDir(): string {
  return fs.mkdtempSync(path.join(os.tmpdir(), 'botverse-skills-test-'));
}

test('parseSkillFrontmatter parses YAML single-line, quoted, and folded descriptions', () => {
  const md = [
    '---',
    'name: "AMV Beat Sync"',
    'description: >-',
    '  Aligns video cuts cleanly to audio drum',
    '  transients and beat markers.',
    '---',
    '',
    '# Ignored Heading',
    'Body instructions here.',
  ].join('\n');

  const meta = parseSkillFrontmatter(md);
  assert.equal(meta.name, 'AMV Beat Sync');
  assert.equal(meta.description, 'Aligns video cuts cleanly to audio drum transients and beat markers.');
});

test('parseSkillFrontmatter falls back to first markdown heading and first prose line', () => {
  const md = [
    '# Code Reviewer',
    '',
    'Audits TypeScript modules for safety and clarity.',
    '',
    '- Check error boundaries',
  ].join('\n');

  const meta = parseSkillFrontmatter(md);
  assert.equal(meta.name, 'Code Reviewer');
  assert.equal(meta.description, 'Audits TypeScript modules for safety and clarity.');
});

test('importSkillPackage imports standalone SKILL.md into normalized skill folder', () => {
  const tmpDir = makeTempSkillsDir();
  try {
    const md = [
      '---',
      'name: Release Notes Writer',
      'description: Summarizes git commits into crisp release notes.',
      '---',
      '',
      'Always group entries into Added, Changed, and Fixed.',
    ].join('\n');

    const imported = importSkillPackage({ filename: 'SKILL.md', textContent: md }, tmpDir);
    assert.equal(imported.slug, 'release-notes-writer');
    assert.equal(imported.title, 'Release Notes Writer');
    assert.equal(imported.description, 'Summarizes git commits into crisp release notes.');
    assert.equal(imported.source_type, 'folder');
    assert.deepEqual(imported.subfolders, []);
    assert.equal(fs.existsSync(path.join(tmpDir, 'release-notes-writer', 'SKILL.md')), true);

    const listed = listSkillFiles(tmpDir);
    assert.equal(listed.length, 1);
    assert.equal(listed[0].slug, 'release-notes-writer');

    deleteSkillFile('release-notes-writer', tmpDir);
    assert.equal(listSkillFiles(tmpDir).length, 0);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('importSkillPackage extracts valid .zip package with optional scripts/ and references/ subfolders', () => {
  const tmpDir = makeTempSkillsDir();
  try {
    const skillMd = [
      '---',
      'name: amv-beat-sync',
      'description: Syncs AMV timeline cuts to detected BPM peaks.',
      '---',
      '',
      'Use scripts/beat.py to compute timestamps.',
    ].join('\n');

    const zipBuf = buildZipFromEntries([
      { relPath: 'amv-beat-sync/SKILL.md', data: Buffer.from(skillMd, 'utf8') },
      { relPath: 'amv-beat-sync/scripts/beat.py', data: Buffer.from('print("bpm")\n', 'utf8'), isExec: true },
      { relPath: 'amv-beat-sync/references/guide.md', data: Buffer.from('# Timing Guide\n', 'utf8') },
    ]);

    const imported = importSkillPackage(
      { filename: 'amv-beat-sync.zip', base64Data: zipBuf.toString('base64') },
      tmpDir,
    );

    assert.equal(imported.filename, 'amv-beat-sync');
    assert.equal(imported.slug, 'amv-beat-sync');
    assert.equal(imported.title, 'amv-beat-sync');
    assert.equal(imported.description, 'Syncs AMV timeline cuts to detected BPM peaks.');
    assert.deepEqual(imported.subfolders, ['references', 'scripts']);
    assert.equal(fs.existsSync(path.join(tmpDir, 'amv-beat-sync', 'scripts', 'beat.py')), true);
    assert.equal(fs.existsSync(path.join(tmpDir, 'amv-beat-sync', 'references', 'guide.md')), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('importSkillPackages supports root SKILL.md, normalized folders, helper files, and multi-skill GitHub archives', () => {
  const tmpDir = makeTempSkillsDir();
  try {
    // 1. Loose root SKILL.md
    const looseRoot = buildZipFromEntries([
      {
        relPath: 'SKILL.md',
        data: Buffer.from('---\nname: Claude Root Skill\ndescription: Works directly from archive root.\n---\n# Root\n', 'utf8'),
      },
      { relPath: 'templates/checklist.md', data: Buffer.from('- [ ] Done\n', 'utf8') },
    ]);
    const looseImported = importSkillPackage(
      { filename: 'loose.zip', base64Data: looseRoot.toString('base64') },
      tmpDir,
    );
    assert.equal(looseImported.slug, 'claude-root-skill');
    assert.deepEqual(looseImported.subfolders, ['templates']);

    // 2. Uppercase / underscore folder + extra Claude skill root files & subfolders
    const claudeSkill = buildZipFromEntries([
      {
        relPath: 'Frontend_Design/SKILL.md',
        data: Buffer.from('\uFEFF---\nname: Frontend Design\ndescription: Builds crisp interfaces.\n---\n# Guide\n', 'utf8'),
      },
      { relPath: 'Frontend_Design/LICENSE.txt', data: Buffer.from('Apache-2.0\n', 'utf8') },
      { relPath: 'Frontend_Design/FORMS.md', data: Buffer.from('# Forms\n', 'utf8') },
      { relPath: 'Frontend_Design/examples/card.html', data: Buffer.from('<div>Card</div>\n', 'utf8') },
    ]);
    const normalizedImported = importSkillPackage(
      { filename: 'Frontend_Design.zip', base64Data: claudeSkill.toString('base64') },
      tmpDir,
    );
    assert.equal(normalizedImported.slug, 'frontend-design');
    assert.equal(normalizedImported.title, 'Frontend Design');
    assert.deepEqual(normalizedImported.subfolders, ['examples']);
    assert.equal(fs.existsSync(path.join(tmpDir, 'frontend-design', 'LICENSE.txt')), true);
    assert.equal(fs.existsSync(path.join(tmpDir, 'frontend-design', 'FORMS.md')), true);

    // 3. Multi-skill GitHub repository archive (e.g. anthropics/skills-main.zip)
    const repoZip = buildZipFromEntries([
      { relPath: 'skills-main/README.md', data: Buffer.from('# Skills Repo\n', 'utf8') },
      { relPath: 'skills-main/.git/HEAD', data: Buffer.from('ref: refs/heads/main\n', 'utf8') },
      {
        relPath: 'skills-main/skills/docx/SKILL.md',
        data: Buffer.from('---\nname: docx\ndescription: Create and edit Word documents.\n---\n', 'utf8'),
      },
      { relPath: 'skills-main/skills/docx/ooxml/schema.xml', data: Buffer.from('<root/>\n', 'utf8') },
      {
        relPath: 'skills-main/skills/pdf/SKILL.md',
        data: Buffer.from('---\nname: pdf\ndescription: Extract and fill PDF forms.\n---\n', 'utf8'),
      },
    ]);
    const multiImported = importSkillPackages(
      { filename: 'skills-main.zip', base64Data: repoZip.toString('base64') },
      tmpDir,
    );
    assert.equal(multiImported.length, 2);
    assert.deepEqual(
      multiImported.map((s) => s.slug).sort(),
      ['docx', 'pdf'],
    );
    assert.equal(fs.existsSync(path.join(tmpDir, 'docx', 'ooxml', 'schema.xml')), true);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('importSkillPackage still rejects zip-slip traversal, absolute paths, and archives without SKILL.md', () => {
  const tmpDir = makeTempSkillsDir();
  try {
    // 1. Zip-slip traversal
    const zipSlip = buildZipFromEntries([
      { relPath: '../escape.txt', data: Buffer.from('evil', 'utf8') },
    ]);
    assert.throws(
      () => importSkillPackage({ filename: 'evil.zip', base64Data: zipSlip.toString('base64') }, tmpDir),
      /traversal|unsafe|invalid/i,
    );

    // 2. Absolute path
    const absPath = buildZipFromEntries([
      { relPath: '/etc/passwd', data: Buffer.from('evil', 'utf8') },
    ]);
    assert.throws(
      () => importSkillPackage({ filename: 'abs.zip', base64Data: absPath.toString('base64') }, tmpDir),
      /absolute|unsafe|invalid/i,
    );

    // 3. Archive without any SKILL.md
    const missingSkillMd = buildZipFromEntries([
      { relPath: 'my-skill/scripts/run.py', data: Buffer.from('print(1)\n', 'utf8') },
    ]);
    assert.throws(
      () => importSkillPackage({ filename: 'missing.zip', base64Data: missingSkillMd.toString('base64') }, tmpDir),
      /must include at least one SKILL\.md/i,
    );
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('local folder drop auto-discovers skills without zipping', () => {
  const tmpDir = makeTempSkillsDir();
  try {
    const skillDir = path.join(tmpDir, 'my-local-skill');
    fs.mkdirSync(path.join(skillDir, 'assets'), { recursive: true });
    fs.writeFileSync(
      path.join(skillDir, 'SKILL.md'),
      [
        '---',
        'name: Local Folder Skill',
        'description: Loaded directly from the local skills folder without zipping.',
        '---',
        '',
        'Follow local workspace conventions.',
      ].join('\n'),
      'utf8',
    );

    const discovered = listSkillFiles(tmpDir);
    assert.equal(discovered.length, 1);
    assert.equal(discovered[0].slug, 'my-local-skill');
    assert.equal(discovered[0].title, 'Local Folder Skill');
    assert.equal(discovered[0].description, 'Loaded directly from the local skills folder without zipping.');
    assert.deepEqual(discovered[0].subfolders, ['assets']);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('normalizeSkillSlug normalizes arbitrary names cleanly', () => {
  assert.equal(normalizeSkillSlug('AMV Beat Sync.md'), 'amv-beat-sync');
  assert.equal(normalizeSkillSlug('  ___  '), 'custom-skill');
});

test('computeLocalNumCtx and evaluateLocalAiGuard enforce concurrency and RAM limits', () => {
  assert.equal(computeLocalNumCtx(1024), 2048);
  assert.equal(computeLocalNumCtx(4096), 4096);
  assert.equal(computeLocalNumCtx(8192), 8192);
  assert.equal(computeLocalNumCtx(16384), 16384);

  const ok = evaluateLocalAiGuard({
    activeRuns: 0,
    maxConcurrent: 2,
    maxRamMb: 4096,
    processRssMb: 512,
    freeMemMb: 2048,
  });
  assert.equal(ok.allowed, true);

  const blockedConcurrency = evaluateLocalAiGuard({
    activeRuns: 2,
    maxConcurrent: 2,
    maxRamMb: 4096,
    processRssMb: 512,
    freeMemMb: 2048,
  });
  assert.equal(blockedConcurrency.allowed, false);
  assert.match(blockedConcurrency.reason || '', /concurrency limit/i);

  const blockedRss = evaluateLocalAiGuard({
    activeRuns: 0,
    maxConcurrent: 2,
    maxRamMb: 2048,
    processRssMb: 2400,
    freeMemMb: 2048,
  });
  assert.equal(blockedRss.allowed, false);
  assert.match(blockedRss.reason || '', /memory limit exceeded/i);

  const blockedHeadroom = evaluateLocalAiGuard({
    activeRuns: 0,
    maxConcurrent: 2,
    maxRamMb: 4096,
    processRssMb: 512,
    freeMemMb: 100,
  });
  assert.equal(blockedHeadroom.allowed, false);
  assert.match(blockedHeadroom.reason || '', /Insufficient free system memory/i);
});

test('importSkillFilesPayload preserves nested skill folders and sandboxed skill reading works', () => {
  const tmpDir = makeTempSkillsDir();
  try {
    const imported = importSkillFilesPayload(
      {
        folderName: 'claude-docx',
        files: [
          {
            relativePath: 'claude-docx/SKILL.md',
            textContent: '---\nname: claude-docx\ndescription: Builds Word docs.\n---\nCheck references/xml.md.',
          },
          {
            relativePath: 'claude-docx/references/xml.md',
            textContent: '# XML Spec\nPreserve namespaces.\n',
          },
          {
            relativePath: 'claude-docx/scripts/pack.py',
            textContent: 'print("ok")\n',
          },
        ],
      },
      tmpDir,
    );
    assert.equal(imported.length, 1);
    assert.equal(imported[0].slug, 'claude-docx');
    assert.ok(imported[0].files?.includes('references/xml.md'));
    assert.ok(imported[0].files?.includes('scripts/pack.py'));

    const entries = listSkillFolderEntries('claude-docx', '', tmpDir);
    assert.ok(entries.some((e) => e.relativePath === 'references' && e.isDirectory));

    const content = readSkillFolderFile('claude-docx', 'references/xml.md', 65536, tmpDir);
    assert.match(content, /Preserve namespaces/);

    assert.throws(() => readSkillFolderFile('claude-docx', '../../etc/passwd', 65536, tmpDir), /escape|traversal|invalid/i);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('isBackgroundWorthy and active_tasks DB inbox/stop lifecycle work cleanly', () => {
  assert.equal(isBackgroundWorthy('hi'), false);
  assert.equal(isBackgroundWorthy('thanks!'), false);
  assert.equal(isBackgroundWorthy('Build a dark dashboard using the frontend-design skill'), true);

  const project = listProjects()[0];
  const uniqueName = `TaskTestBot_${Date.now()}`;
  const bot = createBot({ name: uniqueName, project_id: project.id });
  try {
    const chat = getOrCreateChat(bot.id, project.id, true);
    const task = createActiveTask(bot.id, chat.id, project.id, 'Analyze repo');
    assert.equal(task.status, 'running');
    assert.equal(getRunningTaskForChat(chat.id)?.id, task.id);

    updateTaskProgress(task.id, 'Step 1: list_workspace_files');
    appendTaskInboxNote(task.id, 'Focus on tests');
    const drained = drainTaskInbox(task.id);
    assert.equal(drained.controlSignal, 'run');
    assert.deepEqual(drained.notes, ['Focus on tests']);
    assert.deepEqual(drainTaskInbox(task.id).notes, []);

    requestTaskStop(task.id);
    assert.equal(drainTaskInbox(task.id).controlSignal, 'stop');

    const stopped = finishActiveTask(task.id, 'stopped', 'Stopped cleanly', 'Task Stopped');
    assert.equal(stopped?.status, 'stopped');
    assert.equal(getRunningTaskForChat(chat.id), null);
    assert.equal(getActiveTask(task.id)?.status, 'stopped');
  } finally {
    deleteBot(bot.id);
  }
});

test('getMemoryFtsDistribution aggregates FTS5 rows per project folder and supports scoped filtering', () => {
  const project = listProjects()[0];
  const before = getMemoryFtsDistribution();
  const beforeProjCount =
    before.buckets.find((b) => b.project_id === project.id)?.entry_count ?? 0;
  const beforeGlobalCount =
    before.buckets.find((b) => b.project_id === null)?.entry_count ?? 0;

  const uniqueToken = `DistToken${Date.now()}`;
  const m1 = addMemory(`${uniqueToken} rule one`, 'architecture', project.id);
  const m2 = addMemory(`${uniqueToken} rule two`, 'tooling', project.id);
  const m3 = addMemory(`${uniqueToken} global rule`, 'general', null);

  try {
    const during = getMemoryFtsDistribution();
    assert.equal(during.total_indexed, before.total_indexed + 3);

    const projBucket = during.buckets.find((b) => b.project_id === project.id);
    assert.ok(projBucket);
    assert.equal(projBucket.folder_name, project.folder_name);
    assert.equal(projBucket.entry_count, beforeProjCount + 2);

    const globalBucket = during.buckets.find((b) => b.project_id === null);
    assert.ok(globalBucket);
    assert.equal(globalBucket.folder_name, '(global)');
    assert.equal(globalBucket.entry_count, beforeGlobalCount + 1);

    const projSearch = searchMemoriesFts(uniqueToken, 20, project.id);
    assert.deepEqual(
      projSearch.map((m) => m.id).sort((a, b) => a - b),
      [m1.id, m2.id].sort((a, b) => a - b),
    );

    const globalSearch = searchMemoriesFts(uniqueToken, 20, 0);
    assert.deepEqual(
      globalSearch.map((m) => m.id),
      [m3.id],
    );

    const listedGlobal = listMemories(20, 0);
    assert.ok(listedGlobal.some((m) => m.id === m3.id && m.folder_name === '(global)'));
  } finally {
    deleteMemory(m1.id);
    deleteMemory(m2.id);
    deleteMemory(m3.id);
  }
});

test('detectGpuProfile and buildLocalAiGpuOptions tune iGPU acceleration and local AI offload', () => {
  const tmpRoot = fs.mkdtempSync(path.join(os.tmpdir(), 'botverse-gpu-test-'));
  try {
    const driDir = path.join(tmpRoot, 'dri');
    fs.mkdirSync(driDir, { recursive: true });
    fs.writeFileSync(path.join(driDir, 'renderD128'), '', 'utf8');

    const makeCard = (drmDir: string, name: string, vendor: string, device: string, driver: string, bootVga = '1') => {
      const dev = path.join(drmDir, name, 'device');
      fs.mkdirSync(dev, { recursive: true });
      fs.writeFileSync(path.join(dev, 'vendor'), `${vendor}\n`, 'utf8');
      fs.writeFileSync(path.join(dev, 'device'), `${device}\n`, 'utf8');
      fs.writeFileSync(path.join(dev, 'uevent'), `DRIVER=${driver}\n`, 'utf8');
      fs.writeFileSync(path.join(dev, 'boot_vga'), `${bootVga}\n`, 'utf8');
    };

    const drmModern = path.join(tmpRoot, 'drm-modern');
    makeCard(drmModern, 'card0', '0x8086', '0x9a49', 'i915', '1');
    const modern = detectGpuProfile({ drmRoot: drmModern, driRoot: driDir, gpuMode: 'auto', platformName: 'linux' });
    assert.equal(modern.has_integrated_gpu, true);
    assert.equal(modern.accel_mode, 'full-igpu');
    assert.equal(modern.supports_compute, true);
    const opts4g = buildLocalAiGpuOptions(4096, 4096, modern);
    assert.equal(opts4g.num_gpu, 99);
    assert.equal(opts4g.low_vram, true);
    assert.equal(opts4g.use_mmap, true);

    const drmLegacy = path.join(tmpRoot, 'drm-legacy');
    makeCard(drmLegacy, 'card0', '0x8086', '0x0166', 'i915', '1');
    const legacy = detectGpuProfile({ drmRoot: drmLegacy, driRoot: driDir, gpuMode: 'auto', platformName: 'linux' });
    assert.equal(legacy.legacy_igpu, true);
    assert.equal(legacy.accel_mode, 'gl-igpu-safe');

    const drmHybrid = path.join(tmpRoot, 'drm-hybrid');
    makeCard(drmHybrid, 'card0', '0x8086', '0x46a6', 'i915', '1');
    makeCard(drmHybrid, 'card1', '0x10de', '0x25a0', 'nvidia', '0');
    const hybrid = detectGpuProfile({ drmRoot: drmHybrid, driRoot: driDir, gpuMode: 'auto', platformName: 'linux' });
    assert.equal(hybrid.selected_vendor, 'intel');
    assert.equal(hybrid.has_integrated_gpu, true);
    assert.equal(hybrid.has_discrete_gpu, true);

    const software = detectGpuProfile({ drmRoot: drmModern, driRoot: driDir, gpuMode: 'software', platformName: 'linux' });
    assert.equal(software.accel_mode, 'software');
    assert.equal(buildLocalAiGpuOptions(4096, 4096, software).num_gpu, 0);

    const prevMode = getSettings().gpu_mode;
    try {
      updateSettings({ gpu_mode: 'hardware' });
      assert.equal(getSettings().gpu_mode, 'hardware');
    } finally {
      updateSettings({ gpu_mode: prevMode });
    }
  } finally {
    fs.rmSync(tmpRoot, { recursive: true, force: true });
  }
});

test('local model filename parsing, validation, import + bot assignment, and pinned API precedence', async () => {
  assert.equal(sanitizeModelFilename('../../tmp/Llama-3.1-8B-Instruct-Q4_K_M.gguf'), 'Llama-3.1-8B-Instruct-Q4_K_M.gguf');
  const parsed = parseLocalModelFilename({
    filename: 'Llama-3.1-8B-Instruct-Q4_K_M.gguf',
    fileSize: 4_800_000_000,
    headerBytes: Buffer.from('GGUF\x03\x00\x00\x00', 'binary'),
  });
  assert.equal(parsed.format, 'gguf');
  assert.equal(parsed.quantization, 'Q4_K_M');
  assert.equal(parsed.parameter_size, '8B');
  assert.equal(parsed.gguf_valid, true);

  assert.throws(() => validateLocalEndpointUrl('file:///etc/passwd'), /http/i);
  assert.throws(() => validateLocalEndpointUrl('http://169.254.169.254/latest'), /metadata/i);

  await assert.rejects(
    () =>
      importLocalModel({
        filename: 'corrupt.gguf',
        header_b64: Buffer.from('BADMAGIC').toString('base64'),
      }),
    /valid GGUF/i,
  );

  const project = listProjects()[0];
  const bot = createBot({ name: `LocalModelBot_${Date.now()}`, project_id: project.id });
  const uniqueSlug = `test-local-qwen-${Date.now()}`;
  let createdProviderId: number | null = null;
  let createdModelId = '';
  let modelfilePath = '';
  try {
    const imported = await importLocalModel({
      filename: `${uniqueSlug}-Q4_K_M.gguf`,
      file_size: 4_100_000_000,
      header_b64: Buffer.from('GGUF\x03\x00\x00\x00', 'binary').toString('base64'),
      base_url: 'http://127.0.0.1:1/v1',
      assign_bot_id: bot.id,
    });
    createdProviderId = imported.provider.id;
    createdModelId = imported.model_id;
    modelfilePath = imported.modelfile_path;
    assert.equal(imported.provider.provider_type, 'local');
    assert.equal(imported.assigned_bot_id, bot.id);
    assert.equal(listBots().find((b) => b.id === bot.id)?.provider_id, imported.provider.id);
    assert.equal(fs.existsSync(modelfilePath), true);
    assert.ok(listProviders().some((p) => p.id === imported.provider.id));
  } finally {
    deleteBot(bot.id);
    if (createdProviderId !== null) deleteProvider(createdProviderId);
    if (modelfilePath && fs.existsSync(modelfilePath)) fs.unlinkSync(modelfilePath);
    if (createdModelId) {
      const manifest = loadLocalModelManifest();
      delete manifest[createdModelId];
      saveLocalModelManifest(manifest);
    }
  }

  // Per-bot pinned API precedence over preferFastSubagent
  const mockProviders: ProviderProfile[] = [
    {
      id: 1,
      label: 'Gemini Hydrogen',
      provider_type: 'gemini',
      env_var_name: '',
      base_url: 'https://generativelanguage.googleapis.com',
      model_id: 'gemini-4-hydrogen',
      daily_cap: 1500,
      max_tokens: 0,
      used_today: 0,
      last_reset_date: '2026-01-01',
      cooldown_until: 0,
      is_free: true,
      priority: 1,
      enabled: true,
      configured_on_server: true,
      created_at: '2026-01-01T00:00:00Z',
    },
    {
      id: 2,
      label: 'Gemini Flash-Lite',
      provider_type: 'gemini',
      env_var_name: '',
      base_url: 'https://generativelanguage.googleapis.com',
      model_id: 'gemini-3.1-flash-lite',
      daily_cap: 1500,
      max_tokens: 0,
      used_today: 0,
      last_reset_date: '2026-01-01',
      cooldown_until: 0,
      is_free: true,
      priority: 2,
      enabled: true,
      configured_on_server: true,
      created_at: '2026-01-01T00:00:00Z',
    },
    {
      id: 3,
      label: 'Gemini Neon',
      provider_type: 'gemini',
      env_var_name: '',
      base_url: 'https://generativelanguage.googleapis.com',
      model_id: 'gemini-4-neon',
      daily_cap: 500,
      max_tokens: 0,
      used_today: 0,
      last_reset_date: '2026-01-01',
      cooldown_until: 0,
      is_free: false,
      priority: 3,
      enabled: true,
      configured_on_server: true,
      created_at: '2026-01-01T00:00:00Z',
    },
  ];

  // Explicit preferredId (smarter Neon API) wins even when preferFastSubagent=true
  const pinned = selectEligibleProvider(mockProviders, 3, false, Date.now(), new Set(), true);
  assert.equal(pinned.provider?.id, 3);

  // Auto-routed subagent (preferredId=null) still uses fast Flash-Lite
  const autoSub = selectEligibleProvider(mockProviders, null, true, Date.now(), new Set(), true);
  assert.equal(autoSub.provider?.model_id, 'gemini-3.1-flash-lite');
});

test('runBulkProcess validates inputs and isolates per-agent execution errors cleanly', async () => {
  const project = listProjects()[0];
  await assert.rejects(
    () => runBulkProcess({ botIds: [], projectId: project.id, prompt: 'Compare' }),
    /Select at least one agent/i,
  );
  await assert.rejects(
    () => runBulkProcess({ botIds: [1], projectId: project.id, prompt: '   ' }),
    /Prompt cannot be empty/i,
  );
  await assert.rejects(
    () =>
      runBulkProcess({
        botIds: Array.from({ length: 13 }, (_, idx) => idx + 1),
        projectId: project.id,
        prompt: 'Too many bots',
      }),
    /up to 12 agents/i,
  );

  const stamp = Date.now();
  const botA = createBot({ name: `BulkAlpha_${stamp}`, role_tier: 'Specialist', project_id: project.id });
  const botB = createBot({ name: `BulkBeta_${stamp}`, role_tier: 'Teammate', project_id: project.id });
  try {
    const res = await runBulkProcess({
      botIds: [botA.id, botB.id],
      projectId: project.id,
      prompt: 'Quick comparison check',
      saveToThreads: false,
    });
    assert.equal(res.prompt, 'Quick comparison check');
    assert.equal(res.projectId, project.id);
    assert.equal(res.saveToThreads, false);
    assert.equal(res.results.length, 2);
    assert.deepEqual(
      res.results.map((r) => r.botId),
      [botA.id, botB.id],
    );
    for (const r of res.results) {
      assert.ok(r.status === 'ok' || r.status === 'error');
      assert.equal(typeof r.durationMs, 'number');
      assert.equal(r.chatId, null);
    }
  } finally {
    deleteBot(botA.id);
    deleteBot(botB.id);
  }
});

test('universal workspace file/folder import preserves structure and skips sensitive or ignored entries', () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'botverse-ws-import-'));
  try {
    const res = importWorkspaceFilesPayload(ws, [
      { relativePath: 'notes/readme.md', textContent: '# Project Notes\n' },
      { relativePath: 'data/report.csv', textContent: 'a,b\n1,2\n' },
      { relativePath: 'assets/pixel.bin', base64Data: Buffer.from([1, 2, 3, 4]).toString('base64') },
      { relativePath: 'notes/.env', textContent: 'SECRET=nope' },
      { relativePath: 'node_modules/pkg/index.js', textContent: 'ignored' },
      { relativePath: 'certs/private.pem', textContent: '-----BEGIN PRIVATE KEY-----' },
    ]);
    assert.equal(res.importedFiles.length, 3);
    assert.equal(res.skippedCount, 3);
    assert.equal(fs.readFileSync(path.join(ws, 'notes/readme.md'), 'utf8'), '# Project Notes\n');
    assert.equal(fs.existsSync(path.join(ws, 'notes/.env')), false);
    assert.equal(fs.existsSync(path.join(ws, 'node_modules/pkg/index.js')), false);
    assert.equal(fs.existsSync(path.join(ws, 'certs/private.pem')), false);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('common folders allow safe shared import while blocking traversal, dotfiles, and credentials', () => {
  const folders = listCommonFolders();
  assert.ok(folders.some((f) => f.alias === 'shared' && f.available));

  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'botverse-common-ws-'));
  const sampleDir = path.join(SHARED_COMMON_ROOT, `unit_test_common_${Date.now()}`);
  try {
    fs.mkdirSync(sampleDir, { recursive: true });
    fs.writeFileSync(path.join(sampleDir, 'brief.txt'), 'Shared workspace file\n', 'utf8');
    fs.writeFileSync(path.join(sampleDir, '.env'), 'API_KEY=hidden\n', 'utf8');
    fs.writeFileSync(path.join(sampleDir, 'server.key'), 'KEYDATA\n', 'utf8');

    const relFolder = path.basename(sampleDir);
    const imp = importFromCommonFolder(ws, 'shared', relFolder, 'incoming');
    assert.equal(imp.importedFiles.length, 1);
    assert.equal(
      fs.readFileSync(path.join(ws, 'incoming', relFolder, 'brief.txt'), 'utf8'),
      'Shared workspace file\n',
    );
    assert.equal(fs.existsSync(path.join(ws, 'incoming', relFolder, '.env')), false);
    assert.equal(fs.existsSync(path.join(ws, 'incoming', relFolder, 'server.key')), false);

    assert.throws(() => importFromCommonFolder(ws, 'shared', '../outside.txt', ''), /escapes|unsafe|traversal/i);
    assert.throws(() => importFromCommonFolder(ws, 'shared', `${relFolder}/.env`, ''), /sensitive|hidden/i);
    assert.throws(() => importFromCommonFolder(ws, 'etc', 'passwd', ''), /Unsupported common folder/i);
  } finally {
    fs.rmSync(sampleDir, { recursive: true, force: true });
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('open-source library catalog defines described categories, >=3 libs per category, and a separate Mixed tab', () => {
  assert.ok(OPEN_SOURCE_LIBRARY_CATEGORIES.length >= 5);
  const mixedCat = OPEN_SOURCE_LIBRARY_CATEGORIES.find((c) => c.id === 'mixed' && c.isMixed);
  assert.ok(mixedCat, 'Mixed category must exist with isMixed=true');

  for (const cat of OPEN_SOURCE_LIBRARY_CATEGORIES) {
    assert.ok(cat.label.trim().length > 0, `Category ${cat.id} needs a label`);
    assert.ok(cat.description.trim().length >= 30, `Category ${cat.id} needs a clear description`);
    const libs = CURATED_OPEN_SOURCE_LIBRARIES.filter((item) => item.category === cat.id);
    assert.ok(libs.length >= 3, `Category ${cat.id} must have at least 3 libraries, got ${libs.length}`);
  }

  const mixedLibs = CURATED_OPEN_SOURCE_LIBRARIES.filter((item) => item.category === 'mixed');
  for (const lib of mixedLibs) {
    assert.ok(Array.isArray(lib.skills) && lib.skills.length >= 2, `Mixed library ${lib.name} should list multiple skills`);
  }

  // Name/version validation & tar.gz tar-slip rejection
  assert.equal(validateLibraryName('npm', 'lodash'), 'lodash');
  assert.equal(validateLibraryName('npm', '@scope/pkg-name'), '@scope/pkg-name');
  assert.throws(() => validateLibraryName('npm', '../evil'), /invalid/i);
  assert.throws(() => validateLibraryName('pypi', 'pkg; rm -rf /'), /invalid/i);
  assert.equal(validateLibraryVersion('1.2.3-beta.1'), '1.2.3-beta.1');
  assert.throws(() => validateLibraryVersion('1.0 && whoami'), /invalid/i);

  // Build minimal valid tar.gz with one normal file and verify extraction
  const makeTarHeader = (name: string, size: number) => {
    const hdr = Buffer.alloc(512, 0);
    hdr.write(name, 0, 'utf8');
    hdr.write('0000644\0', 100, 'utf8');
    hdr.write('0000000\0', 108, 'utf8');
    hdr.write('0000000\0', 116, 'utf8');
    hdr.write(size.toString(8).padStart(11, '0') + '\0', 124, 'utf8');
    hdr.write('00000000000\0', 136, 'utf8');
    hdr.fill(0x20, 148, 156);
    hdr.write('0', 156, 'utf8');
    let sum = 0;
    for (let i = 0; i < 512; i++) sum += hdr[i];
    hdr.write(sum.toString(8).padStart(6, '0') + '\0 ', 148, 'utf8');
    return hdr;
  };
  const body = Buffer.from('export const ok = true;\n', 'utf8');
  const pad = Buffer.alloc((512 - (body.length % 512)) % 512, 0);
  const tarBuf = Buffer.concat([makeTarHeader('package/index.js', body.length), body, pad, Buffer.alloc(1024, 0)]);
  const entries = extractTarGzEntries(zlib.gzipSync(tarBuf));
  assert.equal(entries.length, 1);
  assert.equal(entries[0].path, 'package/index.js');
  assert.equal(entries[0].data.toString('utf8'), 'export const ok = true;\n');
});

test('3-terminal pool routes around busy terminals, queues overflow in FIFO order, and blocks unsafe commands', async () => {
  const ws = fs.mkdtempSync(path.join(os.tmpdir(), 'botverse-term-pool-'));
  const pid = 990001;
  resetTerminalPool(pid);
  try {
    // Launch 5 commands simultaneously: 3 should occupy T1, T2, T3; 4th & 5th must queue in FIFO order
    const startOrder: string[] = [];
    const p1 = runInTerminalPool({ projectId: pid, workspaceDir: ws, command: 'sleep 0.18', botName: 'BotA', preferredTerminal: 1 });
    // Preferred terminal 1 is busy -> must automatically fail over to Terminal 2!
    const p2 = runInTerminalPool({ projectId: pid, workspaceDir: ws, command: 'sleep 0.22', botName: 'BotB', preferredTerminal: 1 });
    const p3 = runInTerminalPool({ projectId: pid, workspaceDir: ws, command: 'sleep 0.25', botName: 'BotC' });
    const p4 = runInTerminalPool({ projectId: pid, workspaceDir: ws, command: 'echo fourth', botName: 'BotD' }).then((r) => {
      startOrder.push('fourth');
      return r;
    });
    const p5 = runInTerminalPool({ projectId: pid, workspaceDir: ws, command: 'echo fifth', botName: 'BotE' }).then((r) => {
      startOrder.push('fifth');
      return r;
    });

    const midSnap = getTerminalPoolSnapshot(pid);
    assert.equal(midSnap.slotCount, 3);
    assert.equal(midSnap.busyCount, 3);
    assert.equal(midSnap.queueLength, 2);
    assert.deepEqual(
      midSnap.queue.map((q) => q.command),
      ['echo fourth', 'echo fifth'],
    );

    const [r1, r2, r3, r4, r5] = await Promise.all([p1, p2, p3, p4, p5]);
    assert.equal(r1.terminalId, 1);
    assert.equal(r2.terminalId, 2); // failed over because T1 was busy!
    assert.equal(r3.terminalId, 3);
    assert.equal(r1.queued, false);
    assert.equal(r2.queued, false);
    assert.equal(r3.queued, false);
    assert.equal(r4.queued, true);
    assert.equal(r5.queued, true);
    assert.equal(r4.output, 'fourth');
    assert.equal(r5.output, 'fifth');
    assert.deepEqual(startOrder, ['fourth', 'fifth']);

    // Unsafe shell chaining & disallowed commands must fail cleanly AND release the slot
    await assert.rejects(
      () => runInTerminalPool({ projectId: pid, workspaceDir: ws, command: 'ls; rm -rf /', botName: 'BotX' }),
      /blocked|not permitted/i,
    );
    await assert.rejects(
      () => runInTerminalPool({ projectId: pid, workspaceDir: ws, command: 'bash -c id', botName: 'BotX' }),
      /not permitted/i,
    );
    const endSnap = getTerminalPoolSnapshot(pid);
    assert.equal(endSnap.busyCount, 0);
    assert.equal(endSnap.queueLength, 0);
  } finally {
    fs.rmSync(ws, { recursive: true, force: true });
  }
});

test('saved terminal history persists across fresh launches and summarizes previous launch into daily bullet points', async () => {
  const proj = createProject(`TermHistoryTest_${Date.now()}`);
  try {
    const launch1 = getCurrentAppBoot();
    await runInTerminalPool({
      projectId: proj.id,
      workspaceDir: proj.workspace_path,
      command: 'mkdir reports',
      botName: 'Architect',
      preferredTerminal: 1,
    });
    await runInTerminalPool({
      projectId: proj.id,
      workspaceDir: proj.workspace_path,
      command: 'echo release_ready',
      botName: 'Architect',
      preferredTerminal: 2,
    });
    await assert.rejects(
      () =>
        runInTerminalPool({
          projectId: proj.id,
          workspaceDir: proj.workspace_path,
          command: 'cat missing_file.txt',
          botName: 'Tester',
        }),
      /not found|no such/i,
    );

    // History is persisted in SQLite even after live slot reset
    resetTerminalPool(proj.id);
    const savedBeforeLaunch2 = listTerminalHistory(proj.id, { limit: 20 });
    assert.equal(savedBeforeLaunch2.length, 3);
    assert.ok(savedBeforeLaunch2.every((h) => h.bootId === launch1.id && h.isCurrentBoot === true));

    // Simulate a fresh app launch the next day & run the daily sweep
    const launch2 = startFreshAppBoot('2026-11-30T08:00:00.000Z');
    assert.ok(launch2.id > launch1.id);
    const sweep1 = runDailyTerminalSummarySweep('2026-11-30');
    assert.ok(sweep1.createdCount >= 1);

    // Idempotent: second sweep or manual summarize does not duplicate the same launch summary
    const sweep2 = summarizeProjectTerminalHistory(proj.id, '2026-11-30');
    assert.equal(sweep2.createdCount, 0);

    const summaries = listTerminalBootSummaries(proj.id, 10);
    assert.equal(summaries.length, 1);
    assert.equal(summaries[0].bootId, launch1.id);
    assert.equal(summaries[0].summaryDate, '2026-11-30');
    assert.equal(summaries[0].commandCount, 3);
    assert.equal(summaries[0].errorCount, 1);
    assert.ok(summaries[0].bullets.length >= 3);
    assert.ok(summaries[0].bullets.some((b) => /Launch #/.test(b) && /3 commands/.test(b)));
    assert.ok(summaries[0].bullets.some((b) => /Errors encountered/i.test(b)));

    // Snapshot & anti-confusion prompt context cleanly separate current fresh launch from previous launch bullets
    const snap = getTerminalPoolSnapshot(proj.id);
    assert.equal(snap.currentBootId, launch2.id);
    assert.equal(snap.savedHistoryCount, 3);
    assert.equal(snap.bootSummaries.length, 1);
    assert.ok(snap.history.every((h) => h.isCurrentBoot === false));

    const promptCtx = buildTerminalPromptContext(proj.id);
    assert.ok(promptCtx.includes(`Current Fresh Launch: Launch #${launch2.id}`));
    assert.ok(promptCtx.includes('Previous Launch Bullet Summaries'));
    assert.ok(promptCtx.includes(`Launch #${launch1.id}`));

    // Mirrored into FTS5 memories under terminal_launch_summary
    const memHits = searchMemoriesFts('release_ready', 10, proj.id);
    assert.ok(memHits.some((m) => m.category === 'terminal_launch_summary'));
  } finally {
    const db = getDb();
    db.prepare('DELETE FROM projects WHERE id = ?').run(proj.id);
    fs.rmSync(proj.workspace_path, { recursive: true, force: true });
  }
});

test('search history pruning, separate custom project folders anywhere, and permanent zero-trace project & bot deletion', async () => {
  const customBase1 = fs.mkdtempSync(path.join(os.tmpdir(), 'botverse-custom-loc-a-'));
  const customBase2 = fs.mkdtempSync(path.join(os.tmpdir(), 'botverse-custom-loc-b-'));
  let projId = 0;
  let projPath = '';

  try {
    // 1. Protected system directories must be rejected
    assert.equal(isForbiddenProjectDir('/'), true);
    assert.equal(isForbiddenProjectDir('/etc'), true);
    assert.throws(() => createProject('ForbiddenProj', '/etc'), /protected|system|cannot/i);

    // 2. Create project with custom dropped folder location anywhere -> gets its own dedicated folder + manifest
    const projName = `ZeroTraceProj_${Date.now()}`;
    const proj = createProject(projName, customBase1);
    projId = proj.id;
    projPath = proj.workspace_path;
    assert.equal(proj.is_custom_location, true);
    assert.equal(proj.folder_exists, true);
    assert.ok(proj.workspace_path.startsWith(path.resolve(customBase1)));
    assert.equal(fs.existsSync(path.join(proj.workspace_path, PROJECT_MANIFEST_FILE)), true);
    const manifest = readProjectManifest(proj.workspace_path);
    assert.equal(manifest?.projectId, proj.id);

    // Cannot share the exact same folder across two projects
    assert.throws(() => createProject(`DupLoc_${Date.now()}`, proj.workspace_path), /already belongs|separate folder/i);

    // Write a file inside the custom project folder, then MOVE it to another folder and verify app tracks it
    fs.writeFileSync(path.join(proj.workspace_path, 'secret_notes.txt'), 'Confidential project work\n', 'utf8');
    const moved = updateProjectLocation(proj.id, customBase2, 'move');
    projPath = moved.workspace_path;
    assert.ok(moved.workspace_path.startsWith(path.resolve(customBase2)));
    assert.equal(fs.existsSync(path.join(moved.workspace_path, 'secret_notes.txt')), true);
    assert.equal(getProjectById(proj.id)?.workspace_path, moved.workspace_path);

    // 3. Populate traces inside this project: bots, chats, messages, memories, terminal history, jobs, search history
    const botA = createBot({ name: 'TraceBotA', project_id: proj.id, description: 'Temp bot A' });
    const botB = createBot({ name: 'TraceBotB', project_id: proj.id, description: 'Temp bot B' });
    const chatA = getOrCreateChat(botA.id, proj.id);
    const chatB = getOrCreateChat(botB.id, proj.id);
    insertMessage({ chat_id: chatA.id, role: 'user', content: 'UniqueTokenAlpha991' });
    insertMessage({
      chat_id: chatA.id,
      role: 'assistant',
      content: 'ReplyAlpha991',
      sender_bot_id: botA.id,
      sender_bot_name: botA.name,
      model_trace: 'trace',
    });
    insertMessage({ chat_id: chatB.id, role: 'user', content: 'UniqueTokenBeta992' });
    addMemory('UniqueMemAlpha991', 'notes', proj.id, botA.id);
    addMemory('UniqueMemBeta992', 'notes', proj.id, botB.id);
    createJob({
      bot_id: botA.id,
      project_id: proj.id,
      title: 'TraceJob',
      prompt: 'Ping',
      schedule_type: 'once',
      interval_minutes: 60,
    });
    await runInTerminalPool({
      projectId: proj.id,
      workspaceDir: moved.workspace_path,
      command: 'echo zero_trace_term',
      botName: 'TraceBotA',
    });

    // 4. Search history recording, single delete, and age-based pruning
    const oldEntry = recordSearchHistory('memory', 'ancient_search_token', { projectId: proj.id, resultCount: 1 });
    const freshEntry = recordSearchHistory('memory', 'fresh_search_token', { projectId: proj.id, resultCount: 2 });
    const singleDelEntry = recordSearchHistory('libraries', 'one_off_search', { projectId: proj.id, resultCount: 3 });
    assert.ok(oldEntry && freshEntry && singleDelEntry);
    // Backdate oldEntry by 45 days directly in SQLite to test olderThanDays pruning
    const db = getDb();
    db.prepare(`UPDATE search_history SET created_at = '2020-01-01 00:00:00' WHERE id = ?`).run(oldEntry.id);

    assert.equal(deleteSearchHistoryEntry(singleDelEntry.id), true);
    const pruned = pruneOldSearchHistory({ olderThanDays: 7, projectId: proj.id });
    assert.equal(pruned.deletedCount, 1);
    const remainingSearches = listSearchHistory({ projectId: proj.id, limit: 20 });
    assert.deepEqual(
      remainingSearches.map((s) => s.query),
      ['fresh_search_token'],
    );

    // 5. Zero-trace individual bot deletion (delete botB first and verify zero traces for botB)
    deleteBot(botB.id);
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS c FROM bots WHERE id = ?').get(botB.id) as { c: number }).c,
      0,
    );
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS c FROM chats WHERE bot_id = ?').get(botB.id) as { c: number }).c,
      0,
    );
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS c FROM memories WHERE bot_id = ?').get(botB.id) as { c: number }).c,
      0,
    );
    assert.equal(searchMemoriesFts('UniqueMemBeta992', 10, proj.id).length, 0);

    // 6. Preview counts before permanent project deletion
    const preview = getProjectDeletionPreview(proj.id);
    assert.ok(preview);
    assert.equal(preview.projectId, proj.id);
    assert.equal(preview.botCount, 1);
    assert.equal(preview.messageCount, 2);
    assert.equal(preview.memoryCount, 1);
    assert.equal(preview.terminalHistoryCount, 1);
    assert.equal(preview.searchHistoryCount, 1);
    assert.ok(preview.diskFileCount >= 1);

    // Must reject without explicit confirmation or wrong project name
    assert.throws(
      () => deleteProjectPermanently(proj.id, { confirmPermanent: false }),
      /explicit confirmation|permanent deletion requires/i,
    );
    assert.throws(
      () => deleteProjectPermanently(proj.id, { confirmPermanent: true, confirmName: 'WrongName' }),
      /did not match|does not match/i,
    );

    // Permanent zero-trace deletion removes entire disk folder AND every DB trace
    const delRes = deleteProjectPermanently(proj.id, { confirmPermanent: true, confirmName: projName });
    assert.equal(delRes.folderDeleted, true);
    assert.equal(fs.existsSync(moved.workspace_path), false);
    assert.equal(getProjectById(proj.id), null);
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS c FROM bots WHERE project_id = ?').get(proj.id) as { c: number }).c,
      0,
    );
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS c FROM chats WHERE project_id = ?').get(proj.id) as { c: number }).c,
      0,
    );
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS c FROM messages WHERE content LIKE ?').get('%UniqueTokenAlpha991%') as { c: number }).c,
      0,
    );
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS c FROM memories WHERE project_id = ?').get(proj.id) as { c: number }).c,
      0,
    );
    assert.equal(searchMemoriesFts('UniqueMemAlpha991', 10).length, 0);
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS c FROM terminal_history WHERE project_id = ?').get(proj.id) as { c: number }).c,
      0,
    );
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS c FROM search_history WHERE project_id = ?').get(proj.id) as { c: number }).c,
      0,
    );
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS c FROM jobs WHERE project_id = ?').get(proj.id) as { c: number }).c,
      0,
    );
  } finally {
    if (projId && getProjectById(projId)) {
      try {
        deleteProjectPermanently(projId, { confirmPermanent: true });
      } catch {
        // ignore cleanup error
      }
    }
    if (projPath && fs.existsSync(projPath)) {
      fs.rmSync(projPath, { recursive: true, force: true });
    }
    fs.rmSync(customBase1, { recursive: true, force: true });
    fs.rmSync(customBase2, { recursive: true, force: true });
  }
});

test('records agent latency and token telemetry per project, ranks efficiency, persists sound settings, and leaves zero traces on delete', () => {
  const prevSettings = getSettings();
  let projAId: number | null = null;
  let projBId: number | null = null;
  let projAPath = '';
  let projBPath = '';

  try {
    // 1. Sound effect settings defaults, persistence, and volume clamping (0..100)
    const updatedSound = updateSettings({ sound_effects: false, sound_volume: 145 });
    assert.equal(updatedSound.sound_effects, false);
    assert.equal(updatedSound.sound_volume, 100);
    const clampedLow = updateSettings({ sound_effects: true, sound_volume: -25 });
    assert.equal(clampedLow.sound_effects, true);
    assert.equal(clampedLow.sound_volume, 0);
    const normalSound = updateSettings({ sound_effects: true, sound_volume: 65 });
    assert.equal(normalSound.sound_volume, 65);

    const appAppearance = updateSettings({
      workspace_bg: 'emerald',
      workspace_bg_color: '#1A2B3C',
      font_family: 'space',
    });
    assert.equal(appAppearance.workspace_bg, 'emerald');
    assert.equal(appAppearance.workspace_bg_color, '#1a2b3c');
    assert.equal(appAppearance.font_family, 'space');

    const badAppearance = updateSettings({
      workspace_bg: 'invalid_bg' as never,
      workspace_bg_color: 'red',
      font_family: 'invalid_font' as never,
    });
    assert.equal(badAppearance.workspace_bg, 'default');
    assert.equal(badAppearance.workspace_bg_color, '#121316');
    assert.equal(badAppearance.font_family, 'default');

    // 2. Per-project agent latency & token telemetry aggregation & ranking
    const suffix = Date.now();
    const projA = createProject(`MetricsProjA_${suffix}`);
    const projB = createProject(`MetricsProjB_${suffix}`);
    projAId = projA.id;
    projBId = projB.id;
    projAPath = projA.workspace_path;
    projBPath = projB.workspace_path;

    const botFast = createBot({ name: 'FastLeanBot', project_id: projA.id });
    const botSlow = createBot({ name: 'SlowHeavyBot', project_id: projA.id });
    const botOther = createBot({ name: 'OtherProjBot', project_id: projB.id });

    const nowIso = new Date().toISOString();
    const oldIso = new Date(Date.now() - 25 * 86_400_000).toISOString();

    recordAgentMetric({
      projectId: projA.id,
      botId: botFast.id,
      botName: botFast.name,
      providerLabel: 'Gemini Flash',
      modelId: 'gemini-2.5-flash',
      source: 'chat',
      latencyMs: 320,
      promptTokens: 120,
      completionTokens: 80,
      toolsCount: 1,
      status: 'ok',
      createdAt: nowIso,
    });
    recordAgentMetric({
      projectId: projA.id,
      botId: botFast.id,
      botName: botFast.name,
      providerLabel: 'Gemini Flash',
      modelId: 'gemini-2.5-flash',
      source: 'bulk',
      latencyMs: 480,
      promptTokens: 140,
      completionTokens: 100,
      toolsCount: 2,
      status: 'ok',
      createdAt: nowIso,
    });
    recordAgentMetric({
      projectId: projA.id,
      botId: botSlow.id,
      botName: botSlow.name,
      providerLabel: 'Heavy Model',
      modelId: 'heavy-70b',
      source: 'chat',
      latencyMs: 2400,
      promptTokens: 900,
      completionTokens: 300,
      tokensEstimated: true,
      toolsCount: 0,
      status: 'ok',
      createdAt: nowIso,
    });
    recordAgentMetric({
      projectId: projA.id,
      botId: botSlow.id,
      botName: botSlow.name,
      providerLabel: 'Heavy Model',
      modelId: 'heavy-70b',
      source: 'routine',
      latencyMs: 1800,
      promptTokens: 600,
      completionTokens: 0,
      status: 'error',
      createdAt: oldIso,
    });
    // Isolated record in Project B (must not bleed into Project A metrics)
    recordAgentMetric({
      projectId: projB.id,
      botId: botOther.id,
      botName: botOther.name,
      providerLabel: 'Other',
      modelId: 'other-model',
      source: 'chat',
      latencyMs: 9999,
      promptTokens: 5000,
      completionTokens: 1000,
      status: 'ok',
      createdAt: nowIso,
    });

    const allA = getProjectAgentMetrics(projA.id, { days: null });
    assert.equal(allA.projectId, projA.id);
    assert.equal(allA.summary.totalRuns, 4);
    assert.equal(allA.summary.okRuns, 3);
    assert.equal(allA.summary.errorCount, 1);
    assert.equal(allA.summary.totalPromptTokens, 120 + 140 + 900 + 600);
    assert.equal(allA.summary.totalCompletionTokens, 80 + 100 + 300);
    assert.equal(allA.summary.totalTokens, 2240);
    assert.equal(allA.trends.length, 4);
    assert.equal(allA.byBot.length, 2);
    assert.equal(allA.byBot[0].botName, 'FastLeanBot');
    assert.equal(allA.byBot[0].isMostEfficient, true);
    assert.equal(allA.summary.mostEfficientBot?.botName, 'FastLeanBot');
    assert.ok(allA.byBot[0].tokensPerSec > 0);

    // 7-day filter excludes the 25-day-old error run
    const recentA = getProjectAgentMetrics(projA.id, { days: 7 });
    assert.equal(recentA.summary.totalRuns, 3);
    assert.equal(recentA.summary.errorCount, 0);

    // botId filter narrows down to single bot
    const fastOnly = getProjectAgentMetrics(projA.id, { days: null, botId: botFast.id });
    assert.equal(fastOnly.summary.totalRuns, 2);
    assert.equal(fastOnly.summary.avgLatencyMs, 400);

    // 3. Zero-trace deletion of individual bot and whole project cleans agent_metrics
    const db = getDb();
    deleteBot(botSlow.id);
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS c FROM agent_metrics WHERE bot_id = ?').get(botSlow.id) as { c: number }).c,
      0,
    );
    deleteProjectPermanently(projA.id, { confirmPermanent: true, confirmName: projA.name });
    assert.equal(
      (db.prepare('SELECT COUNT(*) AS c FROM agent_metrics WHERE project_id = ?').get(projA.id) as { c: number }).c,
      0,
    );
    const projBCheck = getProjectAgentMetrics(projB.id, { days: null });
    assert.equal(projBCheck.summary.totalRuns, 1);
  } finally {
    updateSettings({
      sound_effects: prevSettings.sound_effects ?? true,
      sound_volume: prevSettings.sound_volume ?? 55,
      workspace_bg: prevSettings.workspace_bg ?? 'default',
      workspace_bg_color: prevSettings.workspace_bg_color ?? '#121316',
      font_family: prevSettings.font_family ?? 'default',
    });
    if (projAId && getProjectById(projAId)) {
      try {
        deleteProjectPermanently(projAId, { confirmPermanent: true });
      } catch {
        // ignore cleanup error
      }
    }
    if (projBId && getProjectById(projBId)) {
      try {
        deleteProjectPermanently(projBId, { confirmPermanent: true });
      } catch {
        // ignore cleanup error
      }
    }
    if (projAPath && fs.existsSync(projAPath)) fs.rmSync(projAPath, { recursive: true, force: true });
    if (projBPath && fs.existsSync(projBPath)) fs.rmSync(projBPath, { recursive: true, force: true });
  }
});

test('createBot and updateBot enforce unique names per workspace with whitespace normalization', () => {
  const prevSettings = getSettings();
  let projAId = 0;
  let projBId = 0;
  let projAPath = '';
  let projBPath = '';
  try {
    const pA = createProject(`DupBot A ${Date.now()}`);
    const pB = createProject(`DupBot B ${Date.now()}`);
    projAId = pA.id;
    projBId = pB.id;
    projAPath = pA.workspace_path;
    projBPath = pB.workspace_path;

    const alpha = createBot({ project_id: projAId, name: '  Alpha   Lead  ' });
    assert.equal(alpha.name, 'Alpha Lead');
    const beta = createBot({ project_id: projAId, name: 'Beta Scout' });

    assert.throws(() => createBot({ project_id: projAId, name: 'alpha lead' }), /already exists/i);
    assert.throws(() => createBot({ project_id: projAId, name: '  ALPHA   LEAD  ' }), /already exists/i);

    const updated = getDb().prepare('SELECT name FROM bots WHERE id = ?').get(alpha.id) as { name: string };
    assert.equal(updated.name, 'Alpha Lead');

    // Same name in another workspace is permitted
    const otherAlpha = createBot({ project_id: projBId, name: 'Alpha Lead' });
    assert.equal(otherAlpha.project_id, projBId);

    // Renaming another bot in projA to collide with Alpha Lead fails
    assert.throws(() => updateBot(beta.id, { name: 'alpha lead' }), /already exists/i);
    assert.throws(() => updateBot(beta.id, { name: '  ALPHA   LEAD  ' }), /already exists/i);
  } finally {
    updateSettings({ active_project_id: prevSettings.active_project_id });
    if (projAId && getProjectById(projAId)) {
      deleteProjectPermanently(projAId, { confirmPermanent: true });
    }
    if (projBId && getProjectById(projBId)) {
      deleteProjectPermanently(projBId, { confirmPermanent: true });
    }
    if (projAPath && fs.existsSync(projAPath)) fs.rmSync(projAPath, { recursive: true, force: true });
    if (projBPath && fs.existsSync(projBPath)) fs.rmSync(projBPath, { recursive: true, force: true });
  }
});

test('knowledge folder creates code_knowledge.db, general_knowledge.db, local_info.json, and exposes safe bot search', () => {
  const uniqueTitle = `TS Knowledge Test ${Date.now()}`;
  try {
    const summary = ensureKnowledgeBases(true);
    assert.ok(summary.code_entries_count >= 10);
    assert.ok(summary.general_entries_count >= 6);
    assert.ok(fs.existsSync(path.join(KNOWLEDGE_ROOT, 'code_knowledge.db')));
    assert.ok(fs.existsSync(path.join(KNOWLEDGE_ROOT, 'general_knowledge.db')));
    assert.ok(fs.existsSync(path.join(KNOWLEDGE_ROOT, 'code_knowledge.md')));
    assert.ok(fs.existsSync(path.join(KNOWLEDGE_ROOT, 'general_knowledge.md')));
    assert.ok(fs.existsSync(path.join(KNOWLEDGE_ROOT, 'local_info.json')));
    assert.ok(fs.existsSync(path.join(KNOWLEDGE_ROOT, 'local_info.md')));
    assert.ok(fs.existsSync(path.join(KNOWLEDGE_ROOT, 'README.md')));
    assert.equal(isForbiddenProjectDir(KNOWLEDGE_ROOT), true);

    const localInfo = readLocalInfo();
    assert.ok(localInfo.hardware.cpu_count >= 1);
    assert.equal(localInfo.botverse_folders.knowledge_dir, KNOWLEDGE_ROOT);

    const codeHits = searchKnowledge('sqlite wal', 'code', 5);
    assert.ok(codeHits.some((h) => h.scope === 'code'));
    const generalHits = searchKnowledge('429 backoff', 'general', 5);
    assert.ok(generalHits.some((h) => h.scope === 'general'));
    const localHits = searchKnowledge('local hardware', 'local', 5);
    assert.equal(localHits.length, 1);
    assert.equal(localHits[0].scope, 'local');

    const added = addKnowledgeEntry({
      scope: 'code',
      title: uniqueTitle,
      content: 'Always parameterize FTS5 MATCH queries and avoid raw string SQL concatenation.',
      category: 'security',
      language: 'typescript',
      tags: 'sqlite fts5 security',
      source: 'unit_test_ts',
    });
    assert.equal(added.scope, 'code');
    const customHits = searchKnowledge(uniqueTitle, 'code', 5);
    assert.ok(customHits.some((h) => h.title === uniqueTitle));

    const folders = listCommonFolders();
    const kbEntry = folders.find((f) => f.alias === 'knowledge');
    assert.ok(kbEntry && kbEntry.available);
    const listed = listCommonFolderFiles('knowledge');
    assert.ok(listed.some((f) => f.name === 'code_knowledge.db'));
    assert.ok(listed.some((f) => f.name === 'local_info.json'));

    const decision = classifyRequest(
      'Check the knowledge base and local info for system RAM',
      'Specialist',
      ['files', 'terminal', 'memory'],
    );
    assert.ok(decision.active_tools.includes('memory'));

    const project = listProjects()[0];
    const prompt = assembleSystemInstruction({
      bot: {
        id: 1,
        project_id: project.id,
        name: 'KBProbe',
        role_tier: 'Specialist',
        team_label: '',
        description: '',
        personality: 'analytical',
        system_prompt: '',
        provider_id: null,
        model_override: '',
        accent_hue: 220,
        avatar_seed: 101,
        tools: ['memory'],
        created_at: new Date().toISOString(),
      },
      allBots: [],
      workspaceDir: project.workspace_path,
      verbosity: 'concise',
      rollingSummary: '',
      recalledMemories: [],
      skillsMarkdown: [],
      knowledgeContext: [`- [code / security] ${uniqueTitle}: Parameterize FTS5.`],
      localEnvSummary: formatLocalInfoBrief(),
    });
    assert.match(prompt, /Relevant Knowledge Base Hits/);
    assert.match(prompt, /Local Environment & System Info/);
  } finally {
    const codeDb = new DatabaseSync(path.join(KNOWLEDGE_ROOT, 'code_knowledge.db'));
    try {
      codeDb.prepare('DELETE FROM code_entries WHERE source = ?').run('unit_test_ts');
    } finally {
      codeDb.close();
    }
    ensureKnowledgeBases(false);
  }
});

test('first-launch questionnaire compiles user answers and dispatches email asynchronously in the background', async () => {
  const prevSettings = getSettings();
  let createdSubmissionId = 0;
  const sentPackets: Array<{ to: string; subject: string; text: string }> = [];
  try {
    assert.equal(getIntakeRecipient(), 'sharplife.business@gmail.com');

    const { submission, deliveryPromise } = submitFirstLaunchOnboarding(
      {
        userName: 'Sharper User',
        userEmail: 'tester@example.com',
        primaryGoal: 'Coding & Software Architecture',
        preferredStack: 'TypeScript, Python, SQLite',
        experienceLevel: 'App Builder',
        hardwareProfile: '4GB-8GB Compact',
        routingPreference: 'Auto (Smart Tiered — Neon + Hydrogen)',
        notes: 'Test background onboarding compilation.',
      },
      {
        background: true,
        transportOverride: async (pkt) => {
          sentPackets.push({ to: pkt.to, subject: pkt.subject, text: pkt.text });
          return { transport: 'nodemailer-mock' };
        },
      },
    );
    createdSubmissionId = submission.id;
    // Initially queued immediately before background callback resolves
    assert.equal(submission.recipient, 'sharplife.business@gmail.com');
    await deliveryPromise;

    assert.equal(sentPackets.length, 1);
    assert.equal(sentPackets[0].to, 'sharplife.business@gmail.com');
    assert.match(sentPackets[0].subject, /Sharper User/);
    assert.match(sentPackets[0].text, /TypeScript, Python, SQLite/);

    const updated = getDb()
      .prepare('SELECT delivery_status, delivery_transport FROM onboarding_submissions WHERE id = ?')
      .get(createdSubmissionId) as { delivery_status: string; delivery_transport: string };
    assert.equal(updated.delivery_status, 'sent');
    assert.equal(updated.delivery_transport, 'nodemailer-mock');

    const afterSettings = getSettings();
    assert.equal(afterSettings.first_launch_completed, true);
    assert.equal(afterSettings.user_email, 'tester@example.com');
  } finally {
    if (createdSubmissionId) {
      getDb().prepare('DELETE FROM onboarding_submissions WHERE id = ?').run(createdSubmissionId);
    }
    const intakeMd = path.join(KNOWLEDGE_ROOT, 'first_launch_intake.md');
    const intakeJson = path.join(KNOWLEDGE_ROOT, 'first_launch_intake.json');
    if (fs.existsSync(intakeMd)) fs.rmSync(intakeMd, { force: true });
    if (fs.existsSync(intakeJson)) fs.rmSync(intakeJson, { force: true });
    updateSettings({
      user_email: prevSettings.user_email,
      first_launch_completed: prevSettings.first_launch_completed,
      first_launch_completed_at: prevSettings.first_launch_completed_at,
    });
  }
});




