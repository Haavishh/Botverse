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
