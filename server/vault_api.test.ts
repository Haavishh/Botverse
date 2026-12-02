import assert from 'node:assert/strict';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { Type } from '@google/genai';
import {
  clearVaultCredential,
  getVaultStatus,
  parseApiKeysMarkdown,
  resolveVaultFamilySecret,
  serializeApiKeysMarkdown,
  setVaultCredential,
} from './vault';
import {
  buildOpenAiChatCompletionsUrl,
  callOpenAiCompatible,
  extractOpenAiMessageText,
} from './orchestrator';
import { browseWithVirtualBrowser, findLightpandaBinary, getBrowserStatus } from './browser';
import type { ProviderProfile, ToolExecutionRecord } from '../src/types/botverse';

test('api_keys.md parses and serializes all 4 providers plus hand-edited formats', () => {
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'botverse-keys-md-'));
  const prevEnv = process.env.BOTVERSE_API_KEYS_FILE;
  process.env.BOTVERSE_API_KEYS_FILE = path.join(tmpDir, 'api_keys.md');

  try {
    setVaultCredential('gemini', { api_key: 'AIzaTestNodeKey1234' });
    setVaultCredential('openrouter', { api_key: 'sk-or-v1-node-5678' });
    setVaultCredential('groq', { api_key: 'gsk_node_9012' });
    setVaultCredential('ollama', { base_url: 'http://127.0.0.1:11434', api_key: 'tok-3456' });

    const disk = fs.readFileSync(process.env.BOTVERSE_API_KEYS_FILE, 'utf8');
    assert.match(disk, /^# Botverse API Keys/m);
    assert.match(disk, /- gemini: AIzaTestNodeKey1234/);
    assert.match(disk, /- openrouter: sk-or-v1-node-5678/);
    assert.match(disk, /- groq: gsk_node_9012/);
    assert.match(disk, /- ollama_url: http:\/\/127\.0\.0\.1:11434/);
    assert.match(disk, /- ollama_token: tok-3456/);

    // UI status never leaks raw keys
    const status = getVaultStatus();
    const serializedStatus = JSON.stringify(status);
    assert.equal(serializedStatus.includes('AIzaTestNodeKey1234'), false);
    assert.equal(serializedStatus.includes('gsk_node_9012'), false);
    assert.equal(status.find((s) => s.provider === 'gemini')?.masked_hint, '••••1234');

    // Hand-edited Markdown variations are parsed reliably
    const parsed = parseApiKeysMarkdown([
      '# My Keys',
      '- **gemini**: `AIzaCustomBacktick`',
      'OPENROUTER_API_KEY="sk-or-quoted"',
      'groq = gsk_equals_form',
      'ollama_url: http://localhost:11434/v1',
      '- route_42: override-secret',
    ].join('\n'));
    assert.equal(parsed.providers.gemini, 'AIzaCustomBacktick');
    assert.equal(parsed.providers.openrouter, 'sk-or-quoted');
    assert.equal(parsed.providers.groq, 'gsk_equals_form');
    assert.equal(parsed.providers.ollama_url, 'http://localhost:11434/v1');
    assert.equal(parsed.overrides['42'], 'override-secret');

    const roundTrip = parseApiKeysMarkdown(serializeApiKeysMarkdown(parsed));
    assert.deepEqual(roundTrip, parsed);

    clearVaultCredential('gemini');
    assert.equal(resolveVaultFamilySecret('gemini'), '');
  } finally {
    if (prevEnv === undefined) delete process.env.BOTVERSE_API_KEYS_FILE;
    else process.env.BOTVERSE_API_KEYS_FILE = prevEnv;
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});

test('OpenAI-compatible URL normalization, multimodal extraction, and live tool-calling loop work end-to-end', async () => {
  assert.equal(
    buildOpenAiChatCompletionsUrl('http://127.0.0.1:11434', true),
    'http://127.0.0.1:11434/v1/chat/completions',
  );
  assert.equal(
    buildOpenAiChatCompletionsUrl('http://127.0.0.1:11434/v1', true),
    'http://127.0.0.1:11434/v1/chat/completions',
  );
  assert.equal(
    buildOpenAiChatCompletionsUrl('https://api.groq.com/openai/v1/chat/completions', false),
    'https://api.groq.com/openai/v1/chat/completions',
  );
  assert.equal(
    extractOpenAiMessageText([{ type: 'text', text: 'Alpha' }, { type: 'text', text: 'Beta' }]),
    'Alpha\nBeta',
  );

  // Spin up a local mock OpenAI-compatible server that exercises a 2-round tool loop
  let requestCount = 0;
  let capturedUrl = '';
  const server = http.createServer((req, res) => {
    requestCount += 1;
    capturedUrl = req.url || '';
    const chunks: Buffer[] = [];
    req.on('data', (c) => chunks.push(c));
    req.on('end', () => {
      const body = JSON.parse(Buffer.concat(chunks).toString('utf8')) as {
        messages: Array<{ role: string; content?: string }>;
        tools?: unknown[];
      };
      res.setHeader('Content-Type', 'application/json');
      if (requestCount === 1) {
        assert.ok(Array.isArray(body.tools) && body.tools.length === 1);
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: '',
                  tool_calls: [
                    {
                      id: 'call_math_1',
                      type: 'function',
                      function: { name: 'evaluate_math_logic', arguments: '{"expression":"6*7"}' },
                    },
                  ],
                },
              },
            ],
          }),
        );
      } else {
        const toolMsg = body.messages.find((m) => m.role === 'tool');
        assert.ok(toolMsg && toolMsg.content?.includes('42'));
        res.end(
          JSON.stringify({
            choices: [
              {
                message: {
                  role: 'assistant',
                  content: [{ type: 'text', text: 'The answer is 42.' }],
                },
              },
            ],
          }),
        );
      }
    });
  });

  await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', () => resolve()));
  const addr = server.address();
  assert.ok(addr && typeof addr === 'object');

  try {
    const provider: ProviderProfile = {
      id: 999,
      label: 'Mock Ollama',
      provider_type: 'local',
      env_var_name: '',
      base_url: `http://127.0.0.1:${addr.port}`, // intentionally omit /v1 to test normalization!
      model_id: 'llama3.2:3b',
      daily_cap: 1000,
      used_today: 0,
      last_reset_date: '2026-11-28',
      cooldown_until: 0,
      is_free: true,
      priority: 1,
      enabled: true,
      created_at: new Date().toISOString(),
    };
    const toolsUsed: ToolExecutionRecord[] = [];
    const reply = await callOpenAiCompatible(
      provider,
      'You are a concise calculator.',
      [],
      'Compute 6*7.',
      0,
      { maxRamMb: 4096, maxConcurrent: 2 },
      {
        functionDeclarations: [
          {
            name: 'evaluate_math_logic',
            description: 'Compute math expression.',
            parameters: {
              type: Type.OBJECT,
              properties: { expression: { type: Type.STRING } },
              required: ['expression'],
            },
          },
        ],
        executeTool: async (name, args) => ({
          tool: name,
          args,
          result: 'Result: 42',
          status: 'ok',
          duration_ms: 1,
        }),
        toolsUsedOut: toolsUsed,
      },
    );

    assert.equal(capturedUrl, '/v1/chat/completions');
    assert.equal(requestCount, 2);
    assert.equal(reply, 'The answer is 42.');
    assert.equal(toolsUsed.length, 1);
    assert.equal(toolsUsed[0].result, 'Result: 42');
  } finally {
    await new Promise<void>((resolve) => server.close(() => resolve()));
  }
});

test('Lightpanda virtual browser enforces SSRF protection, switches selector modes, and falls back cleanly', async () => {
  const prevLp = process.env.LIGHTPANDA_PATH;

  try {
    // 1. Default status returns valid engine state on any host (installed or http-fallback)
    delete process.env.LIGHTPANDA_PATH;
    const hostStatus = getBrowserStatus();
    if (hostStatus.installed) {
      assert.equal(hostStatus.engine, 'lightpanda');
      assert.ok(hostStatus.binaryPath.endsWith('lightpanda'));
      assert.ok(hostStatus.version.length > 0);
    } else {
      assert.equal(hostStatus.engine, 'http-fallback');
      assert.equal(hostStatus.binaryPath, '');
    }

    // 2. SSRF guard rejects private/loopback/non-HTTP URLs BEFORE spawning Lightpanda
    await assert.rejects(() => browseWithVirtualBrowser({ url: 'http://127.0.0.1:3000/api' }));
    await assert.rejects(() => browseWithVirtualBrowser({ url: 'http://169.254.169.254/latest/meta-data/' }));
    await assert.rejects(() => browseWithVirtualBrowser({ url: 'file:///etc/passwd' }));

    // 3. Mock Lightpanda CLI verifies status detection, flags, selector auto-switching, and post-navigation redirect SSRF guard
    const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'botverse-lp-test-'));
    try {
      const argsLog = path.join(tmpDir, 'args.json');
      const mockBin = path.join(tmpDir, 'mock-lightpanda');
      fs.writeFileSync(
        mockBin,
        `#!/usr/bin/env node
const fs = require('fs');
const args = process.argv.slice(2);
if (args[0] === 'version') { console.log('1.1.0-mock'); process.exit(0); }
fs.writeFileSync(${JSON.stringify(argsLog)}, JSON.stringify(args));
const target = args[args.length - 1];
if (target.includes('redirect-ssrf')) {
  console.log(JSON.stringify({ url: 'http://127.0.0.1/internal', http_status: 200, dump: 'markdown', content: 'blocked' }));
} else {
  console.log(JSON.stringify({ url: target, http_status: 200, dump: 'markdown', content: '# Rendered Title\\nHello JS' }));
}
`,
        { mode: 0o755 },
      );

      process.env.LIGHTPANDA_PATH = mockBin;
      assert.equal(findLightpandaBinary(), mockBin);
      const mockStatus = getBrowserStatus();
      assert.equal(mockStatus.installed, true);
      assert.equal(mockStatus.engine, 'lightpanda');
      assert.equal(mockStatus.binaryPath, mockBin);
      assert.equal(mockStatus.version, '1.1.0-mock');

      const mdOut = await browseWithVirtualBrowser({ url: 'https://example.com/app', mode: 'markdown' });
      assert.match(mdOut, /\[lightpanda\/markdown\]/);
      assert.match(mdOut, /Rendered Title/);
      const args1 = JSON.parse(fs.readFileSync(argsLog, 'utf8')) as string[];
      assert.ok(args1.includes('--strip-mode'));
      assert.ok(args1.includes('markdown'));

      // When waitSelector or extractSelector is set with markdown, auto-switch to semantic_tree_text
      await browseWithVirtualBrowser({
        url: 'https://example.com/spa',
        mode: 'markdown',
        waitSelector: '#ready',
        extractSelector: 'main',
      });
      const args2 = JSON.parse(fs.readFileSync(argsLog, 'utf8')) as string[];
      assert.ok(args2.includes('semantic_tree_text'));
      assert.ok(args2.includes('--wait-selector'));
      assert.ok(args2.includes('#ready'));
      assert.ok(args2.includes('--dump-selector'));
      assert.ok(args2.includes('main'));
      assert.equal(args2.includes('--strip-mode'), false);

      // Post-navigation redirect to loopback IP is blocked
      await assert.rejects(() => browseWithVirtualBrowser({ url: 'https://example.com/redirect-ssrf' }));

      // Missing binary cleanly falls back to HTTP fetch
      process.env.LIGHTPANDA_PATH = path.join(tmpDir, 'does-not-exist');
      assert.equal(findLightpandaBinary(), null);
      const originalFetch = globalThis.fetch;
      globalThis.fetch = (async () =>
        new Response('<html><body><h1>Static Fallback</h1><script>bad()</script></body></html>', {
          status: 200,
        })) as typeof fetch;
      try {
        const fbOut = await browseWithVirtualBrowser({ url: 'https://example.com/fallback' });
        assert.match(fbOut, /\[http-fallback\]/);
        assert.match(fbOut, /Static Fallback/);
        assert.equal(fbOut.includes('bad()'), false);
      } finally {
        globalThis.fetch = originalFetch;
      }
    } finally {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    }
  } finally {
    if (prevLp === undefined) delete process.env.LIGHTPANDA_PATH;
    else process.env.LIGHTPANDA_PATH = prevLp;
  }
});

test('Phase 1-3: Deferred mid-task API switch handover, Leader Governance, Scoped Helper self-assist guard, and Global Search', () => {
  return import('./db').then((dbMod) => {
    const stale = dbMod.listProjects().find((p) => p.name.startsWith('TS Governance'));
    if (stale) {
      dbMod.deleteProjectPermanently(stale.id, { confirmPermanent: true, confirmName: stale.name });
    }
    const project = dbMod.createProject(`TS Governance Lab ${Date.now()}`);
    const pid = project.id;

    const leader = dbMod.createBot({
      name: 'LeaderPrime',
      description: 'Project Leader',
      role_tier: 'Leader',
      project_id: pid,
      model_override: 'gemini-2.5-pro',
    });
    const worker = dbMod.createBot({
      name: 'WorkerOne',
      description: 'Code Implementer',
      role_tier: 'Specialist',
      project_id: pid,
    });
    const helper = dbMod.createBot({
      name: 'HelperOne',
      description: 'QA Helper',
      role_tier: 'Specialist',
      project_id: pid,
    });

    assert.equal(leader.model_override, 'gemini-2.5-pro');

    // 1. Test deferred mid-task API switching & handover summary
    const chat = dbMod.getOrCreateChat(worker.id, pid, true);
    dbMod.insertMessage({
      chat_id: chat.id,
      role: 'user',
      content: 'Build the telemetry pipeline.',
    });
    dbMod.insertMessage({
      chat_id: chat.id,
      role: 'assistant',
      content: 'Telemetry pipeline initialized with ring buffers.',
      sender_bot_id: worker.id,
      model_trace: 'Gemini 2.5 Flash',
    });

    const queuedRes = dbMod.updateBot(worker.id, {
      provider_id: null,
      model_override: 'qwen/qwen-2.5-coder-32b-instruct:free',
      chat_id: chat.id,
      simulate_busy: true,
    })!;
    assert.equal(queuedRes.switch_status, 'queued');
    assert.equal(queuedRes.has_pending_switch, true);
    assert.equal(queuedRes.pending_model_override, 'qwen/qwen-2.5-coder-32b-instruct:free');
    assert.equal(queuedRes.model_override, '');

    const appliedRes = dbMod.finalizePendingBotApiSwitch(worker.id, chat.id);
    assert.equal(appliedRes.applied, true);
    assert.equal(appliedRes.bot?.has_pending_switch, false);
    assert.equal(appliedRes.bot?.model_override, 'qwen/qwen-2.5-coder-32b-instruct:free');
    assert.match(appliedRes.handover_summary, /Handover Summary/);

    // 2. Test Leader Governance & Scoped Helper Bot self-assist prevention
    const gov = dbMod.updateProjectGovernance(pid, {
      leader_bot_id: leader.id,
      governance_mode: 'leader_controlled',
      leader_rules: 'Enforce strict type checking.',
      helper_bot_id: helper.id,
      helper_scope_mode: 'specific_range',
      helper_range_bot_ids: [worker.id, helper.id],
    });
    assert.equal(gov.leader_bot_id, leader.id);
    assert.equal(gov.helper_bot_id, helper.id);
    // Helper bot cannot be in its own range list
    assert.equal(gov.helper_range_bot_ids.includes(helper.id), false);
    assert.equal(gov.helper_range_bot_ids.includes(worker.id), true);

    const selfCheck = dbMod.isBotEligibleForHelper(pid, helper.id);
    assert.equal(selfCheck.eligible, false);
    assert.match(selfCheck.reason, /cannot assist itself/i);

    const workerCheck = dbMod.isBotEligibleForHelper(pid, worker.id);
    assert.equal(workerCheck.eligible, true);
    assert.equal(workerCheck.helperBot?.id, helper.id);

    // 3. Test Global Workspace Search
    dbMod.addMemory('Always validate ring buffer watermarks in telemetry_pipeline_v2', 'architecture', pid, worker.id);
    const searchRes = dbMod.globalSearchWorkspace('telemetry', pid);
    assert.ok(searchRes.messages.length >= 1);
    assert.ok(searchRes.memories.length >= 1);

    // Clean up test project
    dbMod.deleteProjectPermanently(pid, { confirmPermanent: true, confirmName: project.name });
  });
});

test('Transcript serialization defers cross-bot turn payloads and getMessageTraceDetails loads them on demand', () => {
  return import('./db').then((dbMod) => {
    const project = dbMod.createProject(`Trace Test Lab ${Date.now()}`);
    const pid = project.id;

    try {
      const manager = dbMod.createBot({
        name: 'ManagerBot',
        description: 'Coordinates builds',
        role_tier: 'Leader',
        project_id: pid,
      });
      const worker = dbMod.createBot({
        name: 'WorkerBot',
        description: 'Executes builds',
        role_tier: 'Specialist',
        project_id: pid,
      });

      const chat = dbMod.getOrCreateChat(manager.id, pid, true);
      const run = dbMod.createTeamWorkRun({
        projectId: pid,
        chatId: chat.id,
        goal: 'Ship release package cleanly',
        maxTurns: 4,
      });

      const turn1 = dbMod.insertMessage({
        chat_id: chat.id,
        role: 'assistant',
        sender_bot_id: manager.id,
        sender_bot_name: manager.name,
        content: 'Detailed manager plan secret body text that must NOT preload.',
        model_trace: 'Team Work · Turn 1/4 · Gemini 4 Neon',
        tools_used: [
          {
            tool: 'delegate_to_bot',
            args: { bot_name: 'WorkerBot', task: 'Run packaging check' },
            status: 'ok',
            duration_ms: 42,
            result: '[Response from @WorkerBot via Gemini 4 Hydrogen]:\nPackaging check queued',
          },
        ],
      });

      const turn2 = dbMod.insertMessage({
        chat_id: chat.id,
        role: 'assistant',
        sender_bot_id: worker.id,
        sender_bot_name: worker.name,
        content: 'Detailed worker verification output that must only load when clicked.',
        model_trace: 'Team Work · Turn 2/4 · Gemini 4 Hydrogen',
        tools_used: [
          {
            tool: 'read_file',
            args: { path: 'package.json' },
            status: 'ok',
            duration_ms: 15,
            result: '{"name":"botverse"}',
          },
        ],
      });

      dbMod.updateTeamWorkRun(run.id, {
        status: 'done',
        current_turn: 2,
        turns: [
          {
            turn: 1,
            max_turns: 4,
            speaker_bot_id: manager.id,
            speaker_bot_name: manager.name,
            role_tier: 'Leader',
            delegated_to_bot_name: 'WorkerBot',
            message_id: turn1.id,
            created_at: turn1.created_at,
          },
          {
            turn: 2,
            max_turns: 4,
            speaker_bot_id: worker.id,
            speaker_bot_name: worker.name,
            role_tier: 'Specialist',
            message_id: turn2.id,
            created_at: turn2.created_at,
          },
        ],
      });

      const raw = dbMod.listMessages(chat.id);
      assert.equal(raw.length, 2);
      assert.match(raw[0].content, /must NOT preload/);
      assert.match(raw[1].content, /only load when clicked/);

      const serialized = dbMod.serializeTranscriptMessages(raw, manager.id);
      assert.equal(serialized.length, 2);
      // Both team-work turns have deferred content and stripped heavy payloads
      assert.equal(serialized[0].content, '');
      assert.equal(serialized[0].content_deferred, true);
      assert.equal(serialized[0].team_turn_summary?.turn, 1);
      assert.equal(serialized[0].team_turn_summary?.max_turns, 4);
      assert.equal(serialized[0].team_turn_summary?.delegated_to_bot_name, 'WorkerBot');
      assert.equal(serialized[0].tools_used[0].deferred, true);
      assert.equal(serialized[0].tools_used[0].result, '');
      assert.equal(serialized[0].tools_used[0].args.bot_name, 'WorkerBot');
      assert.equal(serialized[0].tools_used[0].args.task, undefined);

      assert.equal(serialized[1].content, '');
      assert.equal(serialized[1].content_deferred, true);
      assert.equal(serialized[1].team_turn_summary?.turn, 2);
      assert.equal(serialized[1].tools_used[0].deferred, true);

      // Clicking turn 2 dynamically fetches full content + previous/next handoffs + run context
      const trace2 = dbMod.getMessageTraceDetails(turn2.id);
      assert.ok(trace2);
      assert.equal(trace2.message.id, turn2.id);
      assert.match(trace2.message.content, /only load when clicked/);
      assert.equal(trace2.message.content_deferred, false);
      assert.equal(trace2.message.tools_used[0].result, '{"name":"botverse"}');
      assert.equal(trace2.teamWorkContext?.runId, run.id);
      assert.equal(trace2.teamWorkContext?.goal, 'Ship release package cleanly');
      assert.equal(trace2.teamWorkContext?.turn, 2);
      assert.equal(trace2.teamWorkContext?.previousTurn?.turn, 1);
      assert.equal(trace2.teamWorkContext?.previousTurn?.speaker_bot_name, 'ManagerBot');

      // Clicking "Messaged WorkerBot" loads peer exchanges dynamically
      const peerTrace = dbMod.getMessageTraceDetails(turn1.id, 'WorkerBot');
      assert.ok(peerTrace);
      assert.equal(peerTrace.peerExchanges.length, 1);
      assert.equal(peerTrace.peerExchanges[0].senderBotName, 'ManagerBot');
      assert.equal(peerTrace.peerExchanges[0].peerBotName, 'WorkerBot');
      assert.match(peerTrace.peerExchanges[0].taskText, /Run packaging check/);
      assert.match(peerTrace.peerExchanges[0].replyText, /Packaging check queued/);
      assert.equal(peerTrace.peerExchanges[0].peerModelTrace, 'Gemini 4 Hydrogen');
    } finally {
      dbMod.deleteProjectPermanently(pid, { confirmPermanent: true, confirmName: project.name });
    }
  });
});

test('selector: 3-tier classification, safe local math, tool pruning, and manual override', async () => {
    const selectorMod = await import('./selector');
    const allTools = ['files', 'web_search', 'fetch_url', 'browser', 'python_eval', 'terminal', 'memory', 'delegate'];

    const greeting = selectorMod.classifyRequest('yo bro', 'Specialist', allTools);
    assert.equal(greeting.selected_tier, 'trivial');
    assert.equal(greeting.recommended_model, selectorMod.MODEL_HYDROGEN);
    assert.equal(greeting.minimal_system_prompt, true);
    assert.deepEqual(greeting.active_tools, []);

    const math = selectorMod.classifyRequest('sqrt(144) * 3', 'Specialist', allTools, { localFastAnswer: true });
    assert.equal(math.selected_tier, 'trivial');
    assert.equal(math.local_handled, true);
    assert.equal(math.local_answer, '36');
    assert.deepEqual(math.active_tools, []);
    assert.equal(selectorMod.evaluateSafeLocalMath('__import__("os").system("id")'), null);

    const std = selectorMod.classifyRequest('Edit src/App.tsx to fix button spacing', 'Specialist', allTools);
    assert.equal(std.selected_tier, 'standard');
    assert.equal(std.recommended_model, selectorMod.MODEL_HYDROGEN);
    assert.deepEqual(std.active_tools, ['files']);

    const leader = selectorMod.classifyRequest('Coordinate the cross-file release workflow', 'Leader', allTools, {
      teamWork: true,
    });
    assert.equal(leader.selected_tier, 'deep');
    assert.equal(leader.recommended_model, selectorMod.MODEL_NEON);
    assert.deepEqual(leader.active_tools, allTools);

    assert.equal(selectorMod.isAutoModelSelection('Auto (Smart Tiered)', null), true);
    assert.equal(selectorMod.isAutoModelSelection('gemini-2.5-pro', null), false);

    const sampleProviders = [
      {
        id: 1,
        label: 'Gemini Hydrogen',
        provider_type: 'gemini' as const,
        env_var_name: 'GEMINI_API_KEY',
        base_url: 'https://generativelanguage.googleapis.com',
        model_id: 'gemini-4-hydrogen',
        daily_cap: 100,
        used_today: 0,
        last_reset_date: '2026-11-30',
        cooldown_until: 0,
        is_free: true,
        priority: 1,
        enabled: true,
        configured_on_server: true,
        created_at: '2026-01-01T00:00:00Z',
      },
      {
        id: 2,
        label: 'Gemini Neon',
        provider_type: 'gemini' as const,
        env_var_name: 'GEMINI_API_KEY',
        base_url: 'https://generativelanguage.googleapis.com',
        model_id: 'gemini-4-neon',
        daily_cap: 100,
        used_today: 0,
        last_reset_date: '2026-11-30',
        cooldown_until: 0,
        is_free: false,
        priority: 2,
        enabled: true,
        configured_on_server: true,
        created_at: '2026-01-01T00:00:00Z',
      },
    ];
    const autoLeader = selectorMod.selectTieredProvider({
      providers: sampleProviders,
      preferredId: null,
      strictFreeOnly: false,
      modelOverride: 'Auto (Smart Tiered)',
      decision: leader,
    });
    assert.equal(autoLeader.provider?.model_id, 'gemini-4-neon');

    const pinned = selectorMod.selectTieredProvider({
      providers: sampleProviders,
      preferredId: 1,
      strictFreeOnly: false,
      modelOverride: 'gemini-2.5-pro',
      decision: std,
    });
    assert.equal(pinned.provider?.model_id, 'gemini-2.5-pro');
});
