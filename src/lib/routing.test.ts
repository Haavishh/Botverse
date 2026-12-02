import test from 'node:test';
import assert from 'node:assert/strict';
import {
  detectProviderConfig,
  evaluateSafeExpression,
  needsRollingCompaction,
  parseMentionTarget,
  selectEligibleProvider,
  validatePublicUrl,
} from './routing';
import { resolveSandboxedPath } from '../../server/sandbox';
import { assembleSystemInstruction } from '../../server/orchestrator';
import {
  AGENT_PERSONALITIES,
  getHiddenPersonalityPrompt,
  getPersonalityLabel,
  normalizePersonality,
} from './personalities';
import type { Bot, ProviderProfile } from '../types/botverse';

const sampleBots: Bot[] = [
  {
    id: 1,
    project_id: 1,
    name: 'Architect',
    description: 'Systems design',
    system_prompt: 'Design clean systems.',
    provider_id: 1,
    tools: ['files', 'delegate'],
    role_tier: 'Leader',
    team_label: 'Core',
    accent_hue: 215,
    avatar_seed: 11,
    created_at: '2026-01-01T00:00:00Z',
  },
  {
    id: 2,
    project_id: 1,
    name: 'Code Reviewer',
    description: 'Reviews diffs',
    system_prompt: 'Review carefully.',
    provider_id: 1,
    tools: ['files'],
    role_tier: 'Specialist',
    team_label: 'Core',
    accent_hue: 160,
    avatar_seed: 22,
    created_at: '2026-01-01T00:00:00Z',
  },
];

test('parseMentionTarget matches leading and inline @BotName case-insensitively', () => {
  const m1 = parseMentionTarget('@architect draft the schema', sampleBots);
  assert.equal(m1.targetBot?.id, 1);
  assert.equal(m1.cleanedPrompt, 'draft the schema');

  const m2 = parseMentionTarget('please ask @Code Reviewer to check utils.ts', sampleBots);
  assert.equal(m2.targetBot?.id, 2);
  assert.equal(m2.mentionToken, '@Code Reviewer');

  const m3 = parseMentionTarget('normal message without mention', sampleBots);
  assert.equal(m3.targetBot, null);
});

test('detectProviderConfig identifies Gemini, Groq, OpenRouter, and local endpoints', () => {
  assert.equal(detectProviderConfig('AIzaSyExampleHint').provider_type, 'gemini');
  assert.equal(detectProviderConfig('gsk_example').suggested_base_url, 'https://api.groq.com/openai/v1');
  assert.equal(detectProviderConfig('sk-or-v1-example').suggested_env_var, 'OPENROUTER_API_KEY');
  assert.equal(detectProviderConfig('sk-or-v1-example').suggested_model_id, 'openrouter/free');
  assert.equal(detectProviderConfig('http://127.0.0.1:11434/v1').provider_type, 'local');
  assert.equal(detectProviderConfig('gemini-4-neon').is_free, false);
});

test('selectEligibleProvider enforces strict_free_only, daily_cap, and 60s cooldown failover', () => {
  const now = 1_700_000_000_000;
  const providers: ProviderProfile[] = [
    {
      id: 1,
      label: 'Gemini Hydrogen',
      provider_type: 'gemini',
      env_var_name: 'GEMINI_API_KEY',
      base_url: 'https://generativelanguage.googleapis.com',
      model_id: 'gemini-4-hydrogen',
      daily_cap: 100,
      used_today: 100, // exhausted!
      last_reset_date: '2026-11-27',
      cooldown_until: 0,
      is_free: true,
      priority: 1,
      enabled: true,
      created_at: '2026-01-01T00:00:00Z',
    },
    {
      id: 2,
      label: 'Gemini Neon',
      provider_type: 'gemini',
      env_var_name: 'GEMINI_API_KEY',
      base_url: 'https://generativelanguage.googleapis.com',
      model_id: 'gemini-4-neon',
      daily_cap: 100,
      used_today: 0,
      last_reset_date: '2026-11-27',
      cooldown_until: 0,
      is_free: false, // paid!
      priority: 2,
      enabled: true,
      created_at: '2026-01-01T00:00:00Z',
    },
    {
      id: 3,
      label: 'Gemini Flash Lite',
      provider_type: 'gemini',
      env_var_name: 'GEMINI_API_KEY',
      base_url: 'https://generativelanguage.googleapis.com',
      model_id: 'gemini-3.1-flash-lite',
      daily_cap: 500,
      used_today: 10,
      last_reset_date: '2026-11-27',
      cooldown_until: 0,
      is_free: true,
      priority: 3,
      enabled: true,
      created_at: '2026-01-01T00:00:00Z',
    },
  ];

  // Strict free only: skips exhausted #1 and paid #2 -> selects #3
  const r1 = selectEligibleProvider(providers, 1, true, now);
  assert.equal(r1.provider?.id, 3);
  assert.equal(r1.failoverApplied, true);

  // Cooldown active on #3 too -> no free provider left
  providers[2].cooldown_until = now + 45_000;
  const r2 = selectEligibleProvider(providers, 1, true, now);
  assert.equal(r2.provider, null);

  // With strict free-only disabled -> paid #2 becomes eligible
  const r3 = selectEligibleProvider(providers, 2, false, now);
  assert.equal(r3.provider?.id, 2);
});

test('needsRollingCompaction triggers strictly above 14 messages', () => {
  assert.equal(needsRollingCompaction(14, 0), false);
  assert.equal(needsRollingCompaction(15, 0), true);
  assert.equal(needsRollingCompaction(18, 10), false);
});

test('resolveSandboxedPath confines files inside workspace and blocks traversal', () => {
  const base = '/tmp/botverse_test_workspace';
  const ok = resolveSandboxedPath(base, 'notes/plan.md');
  assert.equal(ok, '/tmp/botverse_test_workspace/notes/plan.md');

  assert.throws(() => resolveSandboxedPath(base, '../../etc/passwd'), /Path traversal blocked/);
  assert.throws(() => resolveSandboxedPath(base, '../other_workspace/secret.txt'), /Path traversal blocked/);
});

test('validatePublicUrl blocks loopback, private subnets, metadata IPs, and non-http schemes', () => {
  assert.equal(validatePublicUrl('https://example.com/docs').hostname, 'example.com');
  assert.throws(() => validatePublicUrl('http://127.0.0.1:3000/api'));
  assert.throws(() => validatePublicUrl('http://169.254.169.254/latest/meta-data/'));
  assert.throws(() => validatePublicUrl('http://192.168.1.5/admin'));
  assert.throws(() => validatePublicUrl('javascript:alert(1)'));
});

test('evaluateSafeExpression computes math/stats safely and blocks dangerous keywords', () => {
  assert.equal(evaluateSafeExpression('(12 + 8) * 3 / 4').result, 15);
  assert.equal(evaluateSafeExpression('round(mean(10, 20, 35), 2)').result, 21.67);
  assert.equal(evaluateSafeExpression('2 ** 10 == 1024').result, true);
  assert.throws(() => evaluateSafeExpression('__import__("os").system("ls")'), /Blocked unsafe identifier/);
  assert.throws(() => evaluateSafeExpression('10 / 0'), /Division by zero/);
});

test('personality helpers normalize IDs and map to hidden system prompts', () => {
  assert.ok(AGENT_PERSONALITIES.some((p) => p.id === 'sarcastic'));
  assert.ok(AGENT_PERSONALITIES.some((p) => p.id === 'stoic'));
  assert.ok(AGENT_PERSONALITIES.some((p) => p.id === 'enthusiastic'));

  assert.equal(normalizePersonality('  SARCASTIC  '), 'sarcastic');
  assert.equal(normalizePersonality('unknown-tone'), 'neutral');
  assert.equal(getHiddenPersonalityPrompt('neutral'), '');
  assert.match(getHiddenPersonalityPrompt('sarcastic'), /Tone & Persona \(Internal/i);
  assert.match(getHiddenPersonalityPrompt('stoic'), /stoic composure.*measured clarity/i);
  assert.match(getHiddenPersonalityPrompt('enthusiastic'), /high-energy enthusiasm.*upbeat clarity/i);
  assert.equal(getPersonalityLabel('direct'), 'Direct / Blunt');
});

test('assembleSystemInstruction injects hidden personality prompt without modifying visible system_prompt', () => {
  const sarcasticBot: Bot = {
    ...sampleBots[0],
    personality: 'sarcastic',
  };
  const prompt = assembleSystemInstruction({
    bot: sarcasticBot,
    allBots: sampleBots,
    workspaceDir: '/tmp/botverse_test_workspace',
    verbosity: 'concise',
    rollingSummary: '',
    recalledMemories: [],
    skillsMarkdown: [],
  });
  assert.match(prompt, /Specialist Instructions:\nDesign clean systems\./);
  assert.match(prompt, /Tone & Persona \(Internal.*deadpan sarcastic wit/i);
  assert.equal(sarcasticBot.system_prompt, 'Design clean systems.');

  const neutralPrompt = assembleSystemInstruction({
    bot: { ...sampleBots[0], personality: 'neutral' },
    allBots: sampleBots,
    workspaceDir: '/tmp/botverse_test_workspace',
    verbosity: 'concise',
    rollingSummary: '',
    recalledMemories: [],
    skillsMarkdown: [],
  });
  assert.doesNotMatch(neutralPrompt, /Tone & Persona \(Internal/);
});

