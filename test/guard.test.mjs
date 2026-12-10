import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { estimateRequest } from '../budget.mjs';

const pkg = process.env.PI_PACKAGE_DIR;
if (!pkg) throw new Error('Set PI_PACKAGE_DIR to installed Pi 1.7.0');
assert.equal(JSON.parse(readFileSync(resolve(pkg, 'package.json'), 'utf8')).version, '1.7.0');
const root = resolve(import.meta.dirname, '..');
// Paired-integrity check on a serialized request body (Pi's OpenAI-completions serializer output).
function assertAdjacency(messages) {
  let pending = null;
  for (const m of messages) {
    if (m.role === 'tool') {
      assert.ok(pending?.has(m.tool_call_id), `orphan tool result ${m.tool_call_id}`);
      pending.delete(m.tool_call_id);
      continue;
    }
    assert.ok(!pending || pending.size === 0, 'assistant tool calls must be answered immediately');
    pending = m.role === 'assistant' && m.tool_calls ? new Set(m.tool_calls.map(c => c.id)) : null;
  }
  assert.ok(!pending || pending.size === 0, 'trailing tool calls lack results');
}

function run({ strategy = 'model-hard', budget = 10000, prompt = 'Complete the task.', load = true, scenario = '', size = 4000, pad = 0,
  nativeAuto = false, model = 'openai/gpt-6-luna', combined = false, routePin = false, agentConfig, flags = [], cacheWarm = 'off' }) {
  const dir = mkdtempSync(resolve(import.meta.dirname, '.offline-'));
  try {
    const agent = resolve(dir, 'agent'), sessions = resolve(dir, 'sessions'), trace = resolve(dir, 'fetch.jsonl'), events = resolve(dir, 'events.jsonl');
    mkdirSync(agent); mkdirSync(sessions);
    if (agentConfig) writeFileSync(resolve(agent, 'context-compaction.json'), JSON.stringify(agentConfig));
    writeFileSync(resolve(agent, 'settings.json'), JSON.stringify({
      extensions: load ? [resolve(import.meta.dirname, 'guard-fixture.ts')] : [], cacheWarming: cacheWarm, retry: { enabled: false }, compaction: { enabled: nativeAuto, keepRecentTokens: 20 },
    }));
    // Even an unexpected native-provider fallback has only a local, closed endpoint.
    writeFileSync(resolve(agent, 'models.json'), JSON.stringify({ providers: { openrouter: { baseUrl: 'http://127.0.0.1:9/v1',
      ...(routePin ? { compat: { openRouterRouting: { only: ['synthetic-upstream'], allow_fallbacks: false } } } : {}) } } }));
    const result = spawnSync(process.execPath, [resolve(pkg, 'dist/bundle/cli.js'), '--offline', '--no-approve',
      '--no-context-files', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-builtin-tools',
      ...(combined ? ['--model', `guarded-openrouter/${model}`] : ['--provider', 'guarded-openrouter', '--model', model]),
      '--thinking', 'high', '--print', '--mode', 'json', '--session-dir', sessions, ...flags], {
      cwd: dir, input: prompt, encoding: 'utf8', timeout: 20000,
      env: { PATH: process.env.PATH, HOME: dir, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1',
        PI_SKIP_VERSION_CHECK: '1', PI_TELEMETRY: '0', OPENROUTER_API_KEY: 'synthetic-only',
        TEST_FETCH_TRACE: trace, TEST_PROVIDER_EVENTS: events,
        PI_CONTEXT_STRATEGY: strategy, PI_CONTEXT_BUDGET_TOKENS: String(budget), TEST_SCENARIO: scenario,
        TEST_SIZE: String(size), TEST_SUMMARY_PADDING: String(pad) },
    });
    const file = readdirSync(sessions)[0];
    return { status: result.status, stderr: result.stderr, stdout: result.stdout,
      entries: file ? readFileSync(resolve(sessions, file), 'utf8').trim().split('\n').map(JSON.parse) : [],
      events: existsSync(events) ? readFileSync(events, 'utf8').trim().split('\n').map(JSON.parse) : [],
      fetch: existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse) : [] };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('guarded route sends literal OpenRouter model and auth only when local budget fits', () => {
  for (const strategy of ['model-hard', 'auto-hard']) {
    const result = run({ strategy });
    assert.equal(result.status, 0, result.stderr);
    assert.equal(result.fetch.length, 1, `${result.stderr}\n${result.stdout}`);
    assert.equal(result.fetch[0].body.model, 'openai/gpt-6-luna');
    assert.equal(result.fetch[0].url, 'http://127.0.0.1:9/v1/chat/completions');
    assert.equal(result.fetch[0].auth, true);
    assert.ok(estimateRequest(result.fetch[0].body) <= 10000);
  }
});

test('all frozen route model IDs reach the native serializer unchanged', () => {
  for (const model of ['openai/gpt-6-luna', 'thinkingmachines/inkling-2-mini', 'deepseek/deepseek-v4.1-flash-1017', 'z-ai/glm-5.3-flash']) {
    const result = run({ model });
    assert.equal(result.fetch.length, 1, result.stderr);
    assert.equal(result.fetch[0].body.model, model);
    assert.equal(result.fetch[0].auth, true);
  }
});

test('Harbor combined model spelling retains native OpenRouter routing pin', () => {
  const result = run({ combined: true, routePin: true });
  assert.equal(result.fetch.length, 1, `${result.stderr}\n${result.stdout}`);
  assert.equal(result.fetch[0].body.model, 'openai/gpt-6-luna');
  assert.deepEqual(result.fetch[0].body.provider, { only: ['synthetic-upstream'], allow_fallbacks: false });
  assert.equal(result.fetch[0].auth, true);
});

test('Pi CLI config resolves flags over env and agent file and records sources', () => {
  const result = run({ budget: 12000, agentConfig: { budgetTokens: 2000 }, flags: ['--compaction-budget', '24000'] });
  assert.equal(result.fetch.length, 1, result.stderr);
  const record = result.entries.find(e => e.type === 'custom' && e.customType === 'context-compaction-config');
  assert.equal(record.data.budgetTokens, 24000);
  assert.equal(record.data.sources.budgetTokens, 'cli');
  assert.equal(record.data.sources.strategy, 'env');
});

test('guard absent, invalid strategy or over-budget input never dispatches', () => {
  const missing = run({ load: false });
  assert.notEqual(missing.status, 0);
  assert.equal(missing.fetch.length, 0);
  const bad = run({ strategy: 'typo' });
  assert.equal(bad.fetch.length, 0);
  const warming = run({ cacheWarm: 'idle' });
  assert.equal(warming.fetch.length, 0, 'capped route requires cache warming off');
  const conflicting = run({ nativeAuto: true });
  assert.equal(conflicting.fetch.length, 0);
  assert.ok(conflicting.entries.some(e => e.type === 'custom' && e.customType === 'context-compaction-config' && e.data.guardReady === false));
  const large = run({ budget: 50, prompt: 'large input '.repeat(500) });
  assert.equal(large.fetch.length, 0);
  assert.match(large.stdout + large.stderr, /CONTEXT_BUDGET/);
  const unknown = run({ scenario: 'unknown-image' });
  assert.equal(unknown.fetch.length, 0);
  assert.match(unknown.stdout + unknown.stderr, /CONTEXT_BUDGET unsupported/);
  const rewritten = run({ scenario: 'rewritten-model' });
  assert.equal(rewritten.fetch.length, 0, 'request hook cannot substitute the literal model');
  assert.match(rewritten.stdout + rewritten.stderr, /CONTEXT_BUDGET unsupported/);
});

test('a mid-run switch away from the guarded provider aborts before any unguarded model request', () => {
  const result = run({ scenario: 'switch' });
  assert.equal(result.fetch.length, 1);
  assert.ok(result.entries.some(e => e.type === 'model_change' && e.provider === 'openrouter'));
  assert.ok(!result.events.some(e => e.provider === 'openrouter'), 'no native provider request reached its payload hook');
  assert.ok(result.entries.filter(e => e.type === 'message' && e.message?.role === 'assistant' && e.message.provider === 'openrouter').every(e => e.message.stopReason === 'aborted'));
});

test('a mid-run switch to another guarded model is also stopped', () => {
  const result = run({ scenario: 'switch-alias' });
  assert.equal(result.fetch.length, 1, 'no second request is dispatched');
  assert.ok(result.entries.some(e => e.type === 'model_change' && e.provider === 'guarded-openrouter' && e.modelId === 'deepseek/deepseek-v4.1-flash-1017'));
});

test('model can collapse a paired event range and retrieve its original archived result', () => {
  const result = run({ budget: 20000, scenario: 'selective' });
  assert.equal(result.fetch.length, 4, `${result.stderr}\n${result.stdout}`);
  const collapsed = result.entries.find(e => e.type === 'custom' && e.customType === 'context-collapse');
  assert.ok(collapsed && collapsed.data.targets.length === 2);
  assert.equal(result.entries.filter(e => e.type === 'context_edit' && collapsed.data.targets.includes(e.targetId)).length, 2);
  assert.ok(result.entries.some(e => e.type === 'message' && e.message?.role === 'toolResult' &&
    e.message.content?.some(c => c.text?.startsWith('data data'))), 'raw original remains in the session');
  const postCollapse = JSON.stringify(result.fetch[2].body.messages);
  assert.match(postCollapse, /Recovered summary/);
  assert.doesNotMatch(postCollapse, /(?:data ){40}/, 'the full old result leaves the projected context');
  assert.match(JSON.stringify(result.fetch[3].body.messages), /(?:data ){40}/, 'retrieval returns original content');
});

test('an oversize task evicts oldest events and resumes with initial and recent context intact', () => {
  const baseline = run({ budget: 100000, scenario: 'fallback', size: 600 });
  assert.equal(baseline.fetch.length, 12);
  const units = estimateRequest(baseline.fetch.at(-1).body);
  const budget = units - 60;
  assert.ok(estimateRequest(baseline.fetch.at(-2).body) < budget);
  const result = run({ budget, scenario: 'fallback', size: 600 });
  assert.equal(result.fetch.length, 12, `${result.stderr}\n${result.stdout}`);
  const eviction = result.entries.find(e => e.type === 'custom' && e.customType === 'context-cap-eviction');
  assert.ok(eviction);
  const before = result.entries.slice(0, result.entries.findIndex(e => e.type === 'message' && e.message?.role === 'assistant' && e.message.stopReason === 'error'));
  const newest = before.filter(e => e.type === 'message' && e.message?.role !== 'system').at(-1).id;
  assert.ok(!eviction.data.targets.includes(newest), 'the newest active event is protected');
  assert.ok(eviction.data.targets.length > 0 && eviction.data.targets.every(id => id !== before[0].id), 'the initial instruction is protected');
  for (const row of result.fetch) assertAdjacency(row.body.messages);
  assert.ok(result.fetch.every(row => JSON.stringify(row.body.messages).includes('Complete the task.')), 'initial instruction stays in every dispatched request');
  assert.ok(!result.entries.some(e => e.type === 'custom' && e.customType === 'context-cap-exhausted'));
  const last = result.fetch.at(-1).body;
  const calls = last.messages.flatMap(m => m.tool_calls?.map(c => c.id) ?? []).sort();
  const answers = last.messages.filter(m => m.role === 'tool').map(m => m.tool_call_id).sort();
  assert.deepEqual(calls, answers);
  assert.ok(estimateRequest(last) <= budget);
});

for (const oversized of [false, true]) test(`native ${oversized ? 'oversize' : 'legal'} summary passes through the production guard`, () => {
  const result = run({ budget: 6000, scenario: 'summary', pad: oversized ? 30000 : 0 });
  const summaries = result.fetch.filter(r => JSON.stringify(r.body.messages).includes('You are a context summarization assistant'));
  assert.equal(summaries.length, oversized ? 0 : 1, `${result.stderr}\n${result.stdout}`);
  assert.equal(result.entries.filter(e => e.type === 'compaction').length, oversized ? 0 : 1);
  if (oversized) assert.ok(result.entries.some(e => e.type === 'custom' && e.customType === 'context-cap-exhausted' && e.data.reason === 'summary-oversize'));
});

test('three failed fits in either capped strategy terminate with a native marker and no dispatch', () => {
  for (const strategy of ['model-hard', 'auto-hard']) {
    const result = run({ strategy, budget: 3000, prompt: 'Initial instruction: solve the task.', scenario: 'fallback' });
    const marker = result.entries.find(e => e.type === 'custom' && e.customType === 'context-cap-exhausted');
    assert.ok(marker, `missing marker: ${result.stderr}\n${result.stdout}`);
    assert.equal(marker.data.failedFits, 3);
    assert.equal(result.fetch.length, 11, 'only legal task requests dispatched');
    assert.ok(result.entries.filter(e => e.type === 'context_edit').length >= 6);
    assert.ok(result.entries.some(e => e.type === 'message' && e.message?.role === 'user' && JSON.stringify(e.message.content).includes('Initial instruction')));
    for (const record of result.fetch) {
      assert.ok(estimateRequest(record.body) <= 3000);
      assertAdjacency(record.body.messages);
    }
  }
});

test('retired strategy names warn in the config entry; the guarded route then has no cap, so it does not dispatch', () => {
  for (const old of ['Ext-A', 'Ext-B', 'Int-A', 'Int-B-Soft', 'Int-B-Hard']) {
    const result = run({ strategy: old });
    assert.equal(result.fetch.length, 0, old);
    const record = result.entries.find(e => e.type === 'custom' && e.customType === 'context-compaction-config');
    assert.equal(record?.data.strategy, 'off', old);
    assert.match(String(record?.data.warnings), /Invalid context strategy/, old);
    assert.equal(record?.data.schemaVersion, 1, old);
  }
});

test('a config file with an unknown key and a bad value warns, and the session still runs a turn', () => {
  const result = run({ strategy: 'model-hard', budget: 12000, agentConfig: { bogus: 1, warningTokens: 'many', keepRecentEvents: 3 } });
  assert.equal(result.fetch.length, 1, result.stderr);
  const record = result.entries.find(e => e.type === 'custom' && e.customType === 'context-compaction-config');
  assert.equal(record.data.warnings.length, 2);
  assert.match(record.data.warnings[0], /Unknown agent setting "bogus"/);
  assert.match(record.data.warnings[1], /agent setting warningTokens/);
  assert.equal(record.data.keepRecentEvents, 3, 'valid keys keep their values');
  assert.match(result.stderr, /context-compaction: Unknown agent setting "bogus"/);
});
