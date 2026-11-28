import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  deleteSkillFile,
  importSkillFilesPayload,
  importSkillPackage,
  importSkillPackages,
  listSkillFiles,
  listSkillFolderEntries,
  normalizeSkillSlug,
  parseSkillFrontmatter,
  readSkillFolderFile,
} from './sandbox';
import {
  appendTaskInboxNote,
  createActiveTask,
  createBot,
  deleteBot,
  drainTaskInbox,
  finishActiveTask,
  getActiveTask,
  getOrCreateChat,
  getRunningTaskForChat,
  listProjects,
  requestTaskStop,
  updateTaskProgress,
} from './db';
import { buildZipFromEntries } from './zip';
import { computeLocalNumCtx, evaluateLocalAiGuard, isBackgroundWorthy } from './orchestrator';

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
