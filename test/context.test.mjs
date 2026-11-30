import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const pkg = process.env.PI_PACKAGE_DIR;
if (!pkg) throw new Error('Set PI_PACKAGE_DIR to installed Pi 1.7.0');
assert.equal(JSON.parse(readFileSync(resolve(pkg, 'package.json'), 'utf8')).version, '1.7.0');
function run(strategy, { warning = 1, scenario = '', budget = 20000 } = {}) {
  const dir = mkdtempSync(resolve(import.meta.dirname, '.offline-'));
  try {
    const agent = resolve(dir, 'agent'), sessions = resolve(dir, 'sessions'), trace = resolve(dir, 'fetch.jsonl');
    mkdirSync(agent); mkdirSync(sessions);
    writeFileSync(resolve(agent, 'settings.json'), JSON.stringify({ extensions: [resolve(import.meta.dirname, 'context-fixture.ts')],
      cacheWarming: 'off', retry: { enabled: false }, compaction: { enabled: false, keepRecentTokens: 20 } }));
    writeFileSync(resolve(agent, 'models.json'), JSON.stringify({ providers: { openrouter: { baseUrl: 'http://127.0.0.1:9/v1' } } }));
    const capped = ['Ext-B', 'Int-B-Hard'].includes(strategy);
    const provider = capped ? 'guarded-openrouter' : 'openrouter';
    const result = spawnSync(process.execPath, [resolve(pkg, 'dist/bundle/cli.js'), '--offline', '--no-approve',
      '--no-context-files', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-builtin-tools',
      '--model', `${provider}/openai/gpt-6-luna`, '--print', '--mode', 'json', '--session-dir', sessions], {
      cwd: dir, input: 'Complete the task.', encoding: 'utf8', timeout: 20000,
      env: { PATH: process.env.PATH, HOME: dir, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1',
        PI_SKIP_VERSION_CHECK: '1', PI_TELEMETRY: '0', OPENROUTER_API_KEY: 'synthetic-only', TEST_FETCH_TRACE: trace,
        PI_CONTEXT_STRATEGY: strategy, PI_CONTEXT_BUDGET_TOKENS: String(budget), PI_CONTEXT_WARNING_TOKENS: String(warning), TEST_SCENARIO: scenario },
    });
    const file = readdirSync(sessions)[0];
    return { status: result.status, stderr: result.stderr, stdout: result.stdout,
      entries: file ? readFileSync(resolve(sessions, file), 'utf8').trim().split('\n').map(JSON.parse) : [],
      fetch: existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse) : [] };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('uncapped Int-A exposes selective tools and a neutral meter, no threshold advice', () => {
  const result = run('Int-A');
  assert.equal(result.fetch.length, 1, result.stderr);
  const payload = result.fetch[0].body;
  const names = payload.tools.map(t => t.function.name);
  assert.ok(['context_catalog', 'collapse_context', 'retrieve_context'].every(name => names.includes(name)));
  assert.match(JSON.stringify(payload.messages), /local context estimate/i);
  assert.doesNotMatch(JSON.stringify(payload.messages), /warning|85%|threshold/i);
});

test('unfinished capped modes fail closed rather than running mislabeled conditions', () => {
  for (const strategy of ['Ext-B', 'Int-B-Hard']) {
    const result = run(strategy);
    assert.equal(result.fetch.length, 0);
    assert.ok(result.entries.some(e => e.type === 'custom' && e.customType === 'context-strategy-unavailable'));
  }
});

test('soft mode adds a threshold warning without a hard cap', () => {
  const result = run('Int-B-Soft', { warning: 1, budget: 1 });
  assert.equal(result.fetch.length, 1, result.stderr);
  assert.match(JSON.stringify(result.fetch[0].body.messages), /warning/i);
  const below = run('Int-B-Soft', { warning: 100000 });
  assert.equal(below.fetch.length, 1);
  assert.doesNotMatch(JSON.stringify(below.fetch[0].body.messages), /warning/i);
});

test('uncapped mode cannot silently switch to the guarded alias', () => {
  const result = run('Int-A', { scenario: 'switch' });
  assert.equal(result.fetch.length, 1);
  assert.ok(result.entries.some(e => e.type === 'model_change' && e.provider === 'guarded-openrouter'));
  assert.ok(result.entries.filter(e => e.type === 'message' && e.message?.role === 'assistant' && e.message.provider === 'guarded-openrouter').every(e => e.message.stopReason === 'aborted'));
});

test('passthrough has no selective tools or meter and timing keeps v1 tool', () => {
  for (const strategy of ['off', 'Ext-A']) {
    const result = run(strategy);
    assert.equal(result.fetch.length, 1, result.stderr);
    assert.ok(!(result.fetch[0].body.tools ?? []).some(t => t.function.name === 'collapse_context'));
    assert.doesNotMatch(JSON.stringify(result.fetch[0].body.messages), /local context estimate/i);
  }
  const timing = run('timing');
  assert.equal(timing.fetch.length, 1, timing.stderr);
  assert.ok(timing.fetch[0].body.tools.some(t => t.function.name === 'compact_context'));
});

test('Int-A can collapse and retrieve under a native non-aliased provider', () => {
  const result = run('Int-A', { scenario: 'selective' });
  assert.equal(result.fetch.length, 5, `${result.stderr}\n${result.stdout}`);
  assert.ok(result.entries.some(e => e.type === 'custom' && e.customType === 'context-collapse'));
  assert.match(JSON.stringify(result.fetch[4].body.messages), /(?:data ){40}/);
});
