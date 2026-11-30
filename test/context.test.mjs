import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { estimateRequest } from '../budget.mjs';

const pkg = process.env.PI_PACKAGE_DIR;
if (!pkg) throw new Error('Set PI_PACKAGE_DIR to installed Pi 1.7.0');
assert.equal(JSON.parse(readFileSync(resolve(pkg, 'package.json'), 'utf8')).version, '1.7.0');
function run(strategy, { warning = 1, scenario = '', budget = 20000, size = 1000, summaryPadding = 0, keepTokens, legacyMode } = {}) {
  const dir = mkdtempSync(resolve(import.meta.dirname, '.offline-'));
  try {
    const agent = resolve(dir, 'agent'), sessions = resolve(dir, 'sessions'), trace = resolve(dir, 'fetch.jsonl');
    mkdirSync(agent); mkdirSync(sessions);
    writeFileSync(resolve(agent, 'settings.json'), JSON.stringify({ extensions: [resolve(import.meta.dirname, 'context-fixture.ts')],
      cacheWarming: 'off', retry: { enabled: false }, compaction: { enabled: false, keepRecentTokens: keepTokens ?? (['Ext-B', 'Int-B-Hard'].includes(strategy) ? 0 : 20) } }));
    writeFileSync(resolve(agent, 'models.json'), JSON.stringify({ providers: { openrouter: { baseUrl: 'http://127.0.0.1:9/v1' } } }));
    const capped = ['Ext-B', 'Int-B-Hard'].includes(strategy);
    const provider = capped ? 'guarded-openrouter' : 'openrouter';
    const result = spawnSync(process.execPath, [resolve(pkg, 'dist/bundle/cli.js'), '--offline', '--no-approve',
      '--no-context-files', '--no-skills', '--no-prompt-templates', '--no-themes', '--no-builtin-tools',
      '--model', `${provider}/openai/gpt-6-luna`, '--print', '--mode', 'json', '--session-dir', sessions], {
      cwd: dir, input: 'Complete the task.', encoding: 'utf8', timeout: 20000,
      env: { PATH: process.env.PATH, HOME: dir, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1',
        PI_SKIP_VERSION_CHECK: '1', PI_TELEMETRY: '0', OPENROUTER_API_KEY: 'synthetic-only', TEST_FETCH_TRACE: trace,
        PI_CONTEXT_STRATEGY: strategy, PI_CONTEXT_BUDGET_TOKENS: String(budget), PI_CONTEXT_WARNING_TOKENS: String(warning), TEST_SCENARIO: scenario,
        TEST_SIZE: String(size), TEST_SUMMARY_PADDING: String(summaryPadding), ...(legacyMode ? { PI_CONTEXT_MODE: legacyMode } : {}) },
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

test('capped strategies require Pi retention setup needed for the native summary hook', () => {
  for (const strategy of ['Ext-B', 'Int-B-Hard']) {
    const result = run(strategy, { keepTokens: 20 });
    assert.equal(result.fetch.length, 0);
    assert.ok(result.entries.some(e => e.type === 'custom' && e.customType === 'context-compaction-config' && e.data.guardReady === false));
  }
});

test('hard selective mode exposes the same tools with an 85-percent guideline', () => {
  const result = run('Int-B-Hard');
  assert.equal(result.fetch.length, 1, result.stderr);
  assert.ok(result.fetch[0].body.tools.some(t => t.function.name === 'collapse_context'));
  assert.match(JSON.stringify(result.fetch[0].body.messages), /85%/);
});

test('Ext-B triggers at the local threshold and preserves the initial instruction and ten paired events', () => {
  const baseline = run('Ext-A', { scenario: 'auto', budget: 100000 });
  assert.equal(baseline.fetch.length, 12, baseline.stderr);
  const finalUnits = estimateRequest(baseline.fetch.at(-1).body);
  const budget = Math.ceil(finalUnits / 0.9);
  assert.ok(estimateRequest(baseline.fetch.at(-2).body) < budget * 0.8, 'threshold is crossed only after history grows');
  const result = run('Ext-B', { scenario: 'auto', budget });
  assert.ok(result.entries.some(e => e.type === 'custom' && e.customType === 'context-auto-trigger'), `${result.stderr}\n${result.stdout}`);
  const compact = result.entries.find(e => e.type === 'compaction');
  assert.ok(compact && compact.usage);
  assert.ok(compact.details.retained.length >= 10);
  const errorIndex = result.entries.findIndex(e => e.type === 'message' && e.message?.role === 'assistant' && e.message.errorMessage?.includes('CONTEXT_AUTO_COMPACT'));
  const prior = result.entries.slice(0, errorIndex).filter(e => e.type === 'message' && ['user', 'assistant', 'toolResult'].includes(e.message?.role));
  assert.ok(prior.slice(-10).every(e => compact.details.retained.includes(e.id)), 'last ten completed events are retained');
  assert.match(compact.summary, /Complete the task\./);
  const last = result.fetch.at(-1).body;
  assert.match(JSON.stringify(last.messages), /Complete the task\./);
  const calls = last.messages.flatMap(m => m.tool_calls?.map(c => c.id) ?? []).sort();
  const answers = last.messages.filter(m => m.role === 'tool').map(m => m.tool_call_id).sort();
  assert.deepEqual(calls, answers);
  assert.ok(result.fetch.every(r => estimateRequest(r.body) <= budget));
});

test('Ext-B stops explicitly when the first request crosses the trigger and no history can be compacted', () => {
  const result = run('Ext-B', { budget: 100 });
  assert.equal(result.fetch.length, 0);
  assert.ok(result.entries.some(e => e.type === 'custom' && e.customType === 'context-auto-failed'));
});

test('native request-check rows match local task/summary dispatches and blocked attempts without payload data', () => {
  const baseline = run('Ext-A', { scenario: 'auto', budget: 100000 });
  const budget = Math.ceil(estimateRequest(baseline.fetch.at(-1).body) / 0.9);
  const result = run('Ext-B', { scenario: 'auto', budget });
  const checks = result.entries.filter(e => e.type === 'custom' && e.customType === 'context-request-check').map(e => e.data);
  const allowed = checks.filter(row => row.outcome === 'allowed');
  assert.equal(allowed.length, result.fetch.length, 'one allowed check for each local dispatch');
  assert.deepEqual(allowed.map(row => row.units), result.fetch.map(row => estimateRequest(row.body)));
  assert.ok(allowed.some(row => row.kind === 'task'));
  assert.ok(allowed.some(row => row.kind === 'summary'));
  assert.ok(checks.some(row => row.kind === 'task' && row.outcome === 'auto-trigger'));
  assert.ok(checks.every(row => row.budget === budget && Object.keys(row).sort().join(',') === 'budget,kind,outcome,units'));
  const taskBlocked = run('Int-B-Hard', { budget: 1 });
  assert.equal(taskBlocked.fetch.length, 0);
  assert.ok(taskBlocked.entries.some(e => e.type === 'custom' && e.customType === 'context-request-check' &&
    e.data.kind === 'task' && e.data.outcome === 'blocked' && e.data.units > e.data.budget));

  const blocked = run('Int-B-Hard', { scenario: 'manual-hard', budget: 20000, summaryPadding: 100000 });
  const failed = blocked.entries.filter(e => e.type === 'custom' && e.customType === 'context-request-check' && e.data.outcome === 'blocked');
  assert.equal(failed.length, 3);
  assert.ok(failed.every(e => e.data.kind === 'summary' && e.data.units > e.data.budget));
  assert.equal(blocked.fetch.filter(r => JSON.stringify(r.body.messages).includes('You are a context summarization assistant')).length, 0);
});

test('Ext-B can rearm and carry an earlier native checkpoint into a second compaction', () => {
  const baseline = run('Ext-A', { scenario: 'auto', budget: 100000 });
  const budget = Math.ceil(estimateRequest(baseline.fetch.at(-1).body) / 0.9);
  const result = run('Ext-B', { scenario: 'auto-two', budget });
  const entries = result.entries.filter(e => e.type === 'compaction');
  assert.ok(entries.length >= 2, `${result.stderr}\n${result.stdout}`);
  assert.ok(entries.every(e => e.summary.includes('Complete the task.') && e.details.retained.length >= 10));
  const summaries = result.fetch.filter(r => JSON.stringify(r.body.messages).includes('You are a context summarization assistant'));
  assert.ok(summaries.length >= 2);
  assert.match(JSON.stringify(summaries[1].body.messages), /Original instruction \(preserved verbatim\)/);
  assert.ok(result.fetch.every(r => estimateRequest(r.body) <= budget));
});

test('Ext-B recovers an oversized summary by evicting an oldest complete event group', () => {
  const baseline = run('Ext-A', { scenario: 'auto', budget: 100000 });
  const budget = Math.ceil(estimateRequest(baseline.fetch.at(-1).body) / 0.9);
  const ordinary = run('Ext-B', { scenario: 'auto', budget });
  const summary = ordinary.fetch.find(r => JSON.stringify(r.body.messages).includes('You are a context summarization assistant'));
  assert.ok(summary);
  const pad = (budget - estimateRequest(summary.body) + 35) * 4;
  assert.ok(pad > 0);
  const recovered = run('Ext-B', { scenario: 'auto', budget, summaryPadding: pad });
  const compact = recovered.entries.find(e => e.type === 'compaction');
  assert.ok(compact, `${recovered.stderr}\n${recovered.stdout}`);
  assert.ok(compact.details.summaryAttempts > 1 && compact.details.summaryAttempts <= 3);
  assert.ok(compact.details.droppedForFit.length >= 2);
  assert.ok(recovered.fetch.every(r => estimateRequest(r.body) <= budget));
});

test('Ext-B retries oversized summary fits by dropping complete oldest events, then terminates after three', () => {
  const baseline = run('Ext-A', { scenario: 'auto', budget: 100000 });
  const budget = Math.ceil(estimateRequest(baseline.fetch.at(-1).body) / 0.9);
  const failed = run('Ext-B', { scenario: 'auto', budget, summaryPadding: 30000 });
  assert.equal(failed.fetch.filter(r => JSON.stringify(r.body.messages).includes('You are a context summarization assistant')).length, 0);
  assert.equal(failed.entries.filter(e => e.type === 'compaction').length, 0);
  const marker = failed.entries.find(e => e.type === 'custom' && e.customType === 'context-cap-exhausted');
  assert.equal(marker?.data.reason, 'summary-oversize');
  assert.equal(marker?.data.failedFits, 3);
});

test('Int-B-Hard uses the same bounded native summary retry and terminal marker', () => {
  const legal = run('Int-B-Hard', { scenario: 'manual-hard', budget: 20000 });
  const compact = legal.entries.find(e => e.type === 'compaction');
  assert.ok(compact && compact.usage && compact.details.strategy === 'Int-B-Hard');
  assert.ok(compact.summary.includes('Complete the task.') && compact.details.retained.length >= 10);
  assert.ok(legal.fetch.every(r => estimateRequest(r.body) <= 20000));
  const result = run('Int-B-Hard', { scenario: 'manual-hard', budget: 20000, summaryPadding: 100000 });
  assert.equal(result.fetch.filter(r => JSON.stringify(r.body.messages).includes('You are a context summarization assistant')).length, 0);
  const marker = result.entries.find(e => e.type === 'custom' && e.customType === 'context-cap-exhausted');
  assert.equal(marker?.data.reason, 'summary-oversize');
  assert.equal(marker?.data.failedFits, 3);
  assert.equal(result.entries.filter(e => e.type === 'compaction').length, 0);
});

test('soft mode adds a threshold warning without a hard cap', () => {
  const result = run('Int-B-Soft', { warning: 1, budget: 1 });
  assert.equal(result.fetch.length, 1, result.stderr);
  assert.match(JSON.stringify(result.fetch[0].body.messages), /warning/i);
  assert.match(JSON.stringify(result.fetch[0].body.messages), /collapse_context/);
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

test('invalid v1 timing mode does not silently run without the v1 tool', () => {
  const result = run('timing', { legacyMode: 'invalid' });
  assert.equal(result.fetch.length, 0);
  assert.ok(result.entries.some(e => e.type === 'custom' && e.customType === 'context-strategy-invalid'));
});

test('Int-A can collapse and retrieve under a native non-aliased provider', () => {
  const result = run('Int-A', { scenario: 'selective' });
  assert.equal(result.fetch.length, 5, `${result.stderr}\n${result.stdout}`);
  assert.ok(result.entries.some(e => e.type === 'custom' && e.customType === 'context-collapse'));
  assert.match(JSON.stringify(result.fetch[4].body.messages), /(?:data ){40}/);
});
