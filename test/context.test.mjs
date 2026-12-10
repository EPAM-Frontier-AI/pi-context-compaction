import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import { estimateRequest } from '../budget.mjs';

const pkg = process.env.PI_PACKAGE_DIR;
if (!pkg) throw new Error('Set PI_PACKAGE_DIR to installed Pi 1.7.0');
assert.equal(JSON.parse(readFileSync(resolve(pkg, 'package.json'), 'utf8')).version, '1.7.0');
function run(strategy, { warning = 1, scenario = '', budget = 20000, size = 1000, summaryPadding = 0, keepTokens, legacyMode, stock = false, mutate = '', autoRatio } = {}) {
  const dir = mkdtempSync(resolve(import.meta.dirname, '.offline-'));
  try {
    const agent = resolve(dir, 'agent'), sessions = resolve(dir, 'sessions'), trace = resolve(dir, 'fetch.jsonl');
    mkdirSync(agent); mkdirSync(sessions);
    writeFileSync(resolve(agent, 'settings.json'), JSON.stringify({ extensions: [resolve(import.meta.dirname, 'context-fixture.ts')],
      cacheWarming: 'off', retry: { enabled: false }, compaction: { enabled: false, keepRecentTokens: keepTokens ?? (['auto-hard', 'model-hard'].includes(strategy) ? 0 : 20) } }));
    writeFileSync(resolve(agent, 'models.json'), JSON.stringify({ providers: { openrouter: { baseUrl: 'http://127.0.0.1:9/v1' } } }));
    const capped = ['auto-hard', 'model-hard'].includes(strategy);
    const provider = capped ? 'guarded-openrouter' : 'openrouter';
    const result = spawnSync(process.execPath, [resolve(pkg, 'dist/bundle/cli.js'), '--offline', '--no-approve',
      '--no-context-files', '--no-skills', '--no-prompt-templates', '--no-themes',
      '--model', `${provider}/openai/gpt-6-luna`, '--print', '--mode', 'json', '--session-dir', sessions], {
      cwd: dir, input: 'Complete the task.', encoding: 'utf8', timeout: 20000,
      env: { PATH: process.env.PATH, HOME: dir, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1',
        PI_SKIP_VERSION_CHECK: '1', PI_TELEMETRY: '0', OPENROUTER_API_KEY: 'synthetic-only', TEST_FETCH_TRACE: trace,
        ...(strategy === undefined ? {} : { PI_CONTEXT_STRATEGY: strategy }), ...(stock ? { TEST_STOCK: '1' } : {}), TEST_MUTATE: mutate,
        ...(autoRatio === undefined ? {} : { PI_CONTEXT_AUTO_TRIGGER_RATIO: String(autoRatio) }),
        PI_CONTEXT_BUDGET_TOKENS: String(budget), PI_CONTEXT_WARNING_TOKENS: String(warning), TEST_SCENARIO: scenario,
        TEST_SIZE: String(size), TEST_SUMMARY_PADDING: String(summaryPadding), ...(legacyMode ? { PI_CONTEXT_MODE: legacyMode } : {}) },
    });
    const file = readdirSync(sessions)[0];
    return { status: result.status, stderr: result.stderr, stdout: result.stdout,
      entries: file ? readFileSync(resolve(sessions, file), 'utf8').trim().split('\n').map(JSON.parse) : [],
      fetch: existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse) : [] };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('provider tool sets match stock plus only the selected strategy tools', () => {
  const names = result => {
    assert.equal(result.fetch.length, 1, result.stderr);
    return (result.fetch[0].body.tools ?? []).map(t => t.function.name).sort();
  };
  const stock = names(run(undefined, { stock: true }));
  assert.ok(stock.includes('unrelated_dummy'));
  for (const strategy of [undefined, 'off', 'off', 'auto-hard', 'model', 'model-hard', 'model-soft', 'timing']) {
    const expected = [...stock, ...(['model', 'model-hard', 'model-soft'].includes(strategy)
      ? ['collapse_context', 'retrieve_context'] : strategy === 'timing' ? ['compact_context'] : [])].sort();
    assert.deepEqual(names(run(strategy)), expected, `strategy ${strategy ?? 'default'}`);
  }
});

test('uncapped model exposes selective tools and a neutral meter, no threshold advice', () => {
  const result = run('model');
  assert.equal(result.fetch.length, 1, result.stderr);
  const payload = result.fetch[0].body;
  const names = payload.tools.map(t => t.function.name);
  assert.ok(['collapse_context', 'retrieve_context'].every(name => names.includes(name)));
  assert.ok(!names.includes('context_catalog'));
  assert.match(JSON.stringify(payload.messages), /Context estimate/);
  assert.doesNotMatch(JSON.stringify(payload.messages), /\[id:/, 'the protected initial instruction has no label');
  assert.doesNotMatch(JSON.stringify(payload.messages), /warning|85%|threshold/i);
});

test('capped strategies require Pi retention setup needed for the native summary hook', () => {
  for (const strategy of ['auto-hard', 'model-hard']) {
    const result = run(strategy, { keepTokens: 20 });
    assert.equal(result.fetch.length, 0);
    assert.ok(result.entries.some(e => e.type === 'custom' && e.customType === 'context-compaction-config' && e.data.guardReady === false));
  }
});

test('hard selective mode exposes the same tools with an 85-percent guideline', () => {
  const result = run('model-hard');
  assert.equal(result.fetch.length, 1, result.stderr);
  assert.ok(result.fetch[0].body.tools.some(t => t.function.name === 'collapse_context'));
  const collapse = result.fetch[0].body.tools.find(t => t.function.name === 'collapse_context');
  assert.match(collapse.function.description, /85% of the 20000 local-unit budget/);
});

test('auto-hard triggers at the local threshold and preserves the initial instruction and ten paired events', () => {
  const baseline = run('off', { scenario: 'auto', budget: 100000 });
  assert.equal(baseline.fetch.length, 12, baseline.stderr);
  const finalUnits = estimateRequest(baseline.fetch.at(-1).body);
  const budget = Math.ceil(finalUnits / 0.9);
  assert.ok(estimateRequest(baseline.fetch.at(-2).body) < budget * 0.8, 'threshold is crossed only after history grows');
  const result = run('auto-hard', { scenario: 'auto', budget });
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

test('auto-hard defers at the trigger when nothing older can be summarized: no halt, and an over-budget request still fails closed', () => {
  const result = run('auto-hard', { budget: 100 });
  assert.equal(result.fetch.length, 0);
  assert.ok(result.entries.some(e => e.type === 'custom' && e.customType === 'context-auto-deferred'));
  assert.ok(!result.entries.some(e => e.type === 'custom' && e.customType === 'context-auto-failed'), 'no premature halt');
  assert.ok(result.entries.some(e => e.type === 'custom' && e.customType === 'context-cap-exhausted'));
});

test('auto-hard sends a deferred request that is above the trigger but within budget, without summarizing', () => {
  const baseline = run('off', { budget: 100000 });
  const first = estimateRequest(baseline.fetch[0].body);
  const budget = Math.ceil(first / 0.9);
  assert.ok(first >= Math.ceil(budget * 0.8) && first <= budget, 'first request sits between the trigger and the budget');
  const result = run('auto-hard', { budget });
  assert.equal(result.fetch.length, 1, `${result.stderr}\n${result.stdout}`);
  assert.ok(result.entries.some(e => e.type === 'custom' && e.customType === 'context-auto-deferred'));
  assert.ok(!result.entries.some(e => e.type === 'compaction'), 'nothing was summarized');
  assert.ok(!result.entries.some(e => e.type === 'custom' && e.customType === 'context-auto-failed'));
});

test('native request-check rows match local task/summary dispatches and blocked attempts without payload data', () => {
  const baseline = run('off', { scenario: 'auto', budget: 100000 });
  const budget = Math.ceil(estimateRequest(baseline.fetch.at(-1).body) / 0.9);
  const result = run('auto-hard', { scenario: 'auto', budget });
  const checks = result.entries.filter(e => e.type === 'custom' && e.customType === 'context-request-check').map(e => e.data);
  const allowed = checks.filter(row => row.outcome === 'allowed');
  assert.equal(allowed.length, result.fetch.length, 'one allowed check for each local dispatch');
  assert.deepEqual(allowed.map(row => row.units), result.fetch.map(row => estimateRequest(row.body)));
  assert.ok(allowed.some(row => row.kind === 'task'));
  assert.ok(allowed.some(row => row.kind === 'summary'));
  assert.ok(checks.some(row => row.kind === 'task' && row.outcome === 'auto-trigger'));
  assert.ok(checks.every(row => row.budget === budget && Object.keys(row).sort().join(',') === 'budget,kind,outcome,schemaVersion,units'));
  const taskBlocked = run('model-hard', { budget: 1 });
  assert.equal(taskBlocked.fetch.length, 0);
  assert.ok(taskBlocked.entries.some(e => e.type === 'custom' && e.customType === 'context-request-check' &&
    e.data.kind === 'task' && e.data.outcome === 'blocked' && e.data.units > e.data.budget));

  const blocked = run('model-hard', { scenario: 'manual-hard', budget: 20000, summaryPadding: 100000 });
  const failed = blocked.entries.filter(e => e.type === 'custom' && e.customType === 'context-request-check' && e.data.outcome === 'blocked');
  assert.equal(failed.length, 3);
  assert.ok(failed.every(e => e.data.kind === 'summary' && e.data.units > e.data.budget));
  assert.equal(blocked.fetch.filter(r => JSON.stringify(r.body.messages).includes('You are a context summarization assistant')).length, 0);
});

test('auto-hard can rearm and carry an earlier native checkpoint into a second compaction', () => {
  const baseline = run('off', { scenario: 'auto', budget: 100000 });
  const budget = Math.ceil(estimateRequest(baseline.fetch.at(-1).body) / 0.9);
  const result = run('auto-hard', { scenario: 'auto-two', budget });
  const entries = result.entries.filter(e => e.type === 'compaction');
  assert.ok(entries.length >= 2, `${result.stderr}\n${result.stdout}`);
  assert.ok(entries.every(e => e.summary.includes('Complete the task.') && e.details.retained.length >= 10));
  const summaries = result.fetch.filter(r => JSON.stringify(r.body.messages).includes('You are a context summarization assistant'));
  assert.ok(summaries.length >= 2);
  assert.match(JSON.stringify(summaries[1].body.messages), /Original instruction \(preserved verbatim\)/);
  assert.ok(result.fetch.every(r => estimateRequest(r.body) <= budget));
});

test('auto-hard recovers an oversized summary by evicting an oldest complete event group', () => {
  const baseline = run('off', { scenario: 'auto', budget: 100000 });
  const budget = Math.ceil(estimateRequest(baseline.fetch.at(-1).body) / 0.9);
  const ordinary = run('auto-hard', { scenario: 'auto', budget });
  const summary = ordinary.fetch.find(r => JSON.stringify(r.body.messages).includes('You are a context summarization assistant'));
  assert.ok(summary);
  const pad = (budget - estimateRequest(summary.body) + 35) * 4;
  assert.ok(pad > 0);
  const recovered = run('auto-hard', { scenario: 'auto', budget, summaryPadding: pad });
  const compact = recovered.entries.find(e => e.type === 'compaction');
  assert.ok(compact, `${recovered.stderr}\n${recovered.stdout}`);
  assert.ok(compact.details.summaryAttempts > 1 && compact.details.summaryAttempts <= 3);
  assert.ok(compact.details.droppedForFit.length >= 2);
  assert.ok(recovered.fetch.every(r => estimateRequest(r.body) <= budget));
});

test('auto-hard retries oversized summary fits by dropping complete oldest events, then terminates after three', () => {
  const baseline = run('off', { scenario: 'auto', budget: 100000 });
  const budget = Math.ceil(estimateRequest(baseline.fetch.at(-1).body) / 0.9);
  const failed = run('auto-hard', { scenario: 'auto', budget, summaryPadding: 30000 });
  assert.equal(failed.fetch.filter(r => JSON.stringify(r.body.messages).includes('You are a context summarization assistant')).length, 0);
  assert.equal(failed.entries.filter(e => e.type === 'compaction').length, 0);
  const marker = failed.entries.find(e => e.type === 'custom' && e.customType === 'context-cap-exhausted');
  assert.equal(marker?.data.reason, 'summary-oversize');
  assert.equal(marker?.data.failedFits, 3);
});

test('model-hard uses the same bounded native summary retry and terminal marker', () => {
  const legal = run('model-hard', { scenario: 'manual-hard', budget: 20000 });
  const compact = legal.entries.find(e => e.type === 'compaction');
  assert.ok(compact && compact.usage && compact.details.strategy === 'model-hard');
  assert.ok(compact.summary.includes('Complete the task.') && compact.details.retained.length >= 10);
  assert.ok(legal.fetch.every(r => estimateRequest(r.body) <= 20000));
  const result = run('model-hard', { scenario: 'manual-hard', budget: 20000, summaryPadding: 100000 });
  assert.equal(result.fetch.filter(r => JSON.stringify(r.body.messages).includes('You are a context summarization assistant')).length, 0);
  const marker = result.entries.find(e => e.type === 'custom' && e.customType === 'context-cap-exhausted');
  assert.equal(marker?.data.reason, 'summary-oversize');
  assert.equal(marker?.data.failedFits, 3);
  assert.equal(result.entries.filter(e => e.type === 'compaction').length, 0);
});

test('soft mode adds a threshold warning without a hard cap', () => {
  const result = run('model-soft', { warning: 1, budget: 1 });
  assert.equal(result.fetch.length, 1, result.stderr);
  assert.match(JSON.stringify(result.fetch[0].body.messages), /warning/i);
  assert.match(JSON.stringify(result.fetch[0].body.messages), /collapse_context/);
  const below = run('model-soft', { warning: 100000 });
  assert.equal(below.fetch.length, 1);
  assert.doesNotMatch(JSON.stringify(below.fetch[0].body.messages), /warning/i);
});

test('uncapped mode cannot silently switch to the guarded alias', () => {
  const result = run('model', { scenario: 'switch' });
  assert.equal(result.fetch.length, 1);
  assert.ok(result.entries.some(e => e.type === 'model_change' && e.provider === 'guarded-openrouter'));
  assert.ok(result.entries.filter(e => e.type === 'message' && e.message?.role === 'assistant' && e.message.provider === 'guarded-openrouter').every(e => e.message.stopReason === 'aborted'));
});

test('passthrough has no selective tools or meter and timing keeps v1 tool', () => {
  for (const strategy of ['off', 'off']) {
    const result = run(strategy);
    assert.equal(result.fetch.length, 1, result.stderr);
    assert.ok(!(result.fetch[0].body.tools ?? []).some(t => t.function.name === 'collapse_context'));
    assert.doesNotMatch(JSON.stringify(result.fetch[0].body.messages), /Context estimate/);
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

test('model can collapse and retrieve under a native non-aliased provider', () => {
  const result = run('model', { scenario: 'selective' });
  assert.equal(result.fetch.length, 4, `${result.stderr}\n${result.stdout}`);
  assert.ok(result.entries.some(e => e.type === 'custom' && e.customType === 'context-collapse'));
  assert.match(JSON.stringify(result.fetch[3].body.messages), /(?:data ){40}/);
  assert.ok(!result.entries.some(e => e.type === 'custom' && e.customType === 'context-dispatch-blocked'));
});

test('labels appear only for selective strategies and never change the stock tool set', () => {
  for (const strategy of [undefined, 'off', 'off', 'timing']) {
    const result = run(strategy);
    assert.equal(result.fetch.length, 1, result.stderr);
    assert.doesNotMatch(JSON.stringify(result.fetch[0].body.messages), /\[id:/, `strategy ${strategy ?? 'default'}`);
  }
  const labelled = run('model-soft', { warning: 100000, scenario: 'selective' });
  assert.doesNotMatch(JSON.stringify(labelled.fetch[0].body.messages), /\[id:/, 'protected initial instruction stays unlabelled');
  assert.match(JSON.stringify(labelled.fetch[1].body.messages), /\[id:[0-9a-f]+\]/, 'later selectable events are labelled');
});

// A request whose labels cannot be matched is sent unlabelled, without a meter notice; the session continues and
// records `context-labels-skipped` with a fixed reason code instead of blocking dispatch.
function assertSentUnlabelled(result, reason, note) {
  assert.equal(result.fetch.length, 1, `${note}\n${result.stderr}\n${result.stdout}`);
  assert.doesNotMatch(JSON.stringify(result.fetch[0].body.messages), /\[id:|Context estimate/, note);
  const skipped = result.entries.filter(e => e.type === 'custom' && e.customType === 'context-labels-skipped');
  assert.equal(skipped.length, 1, note);
  assert.match(skipped[0].data.reason, reason, note);
  assert.deepEqual(Object.keys(skipped[0].data), ['schemaVersion', 'reason'], note);
  assert.equal(skipped[0].data.schemaVersion, 1);
  assert.ok(!result.entries.some(e => e.type === 'custom' && e.customType === 'context-dispatch-blocked'), note);
  assert.ok(!result.entries.some(e => e.type === 'message' && e.message?.role === 'assistant' && e.message.stopReason === 'aborted'), note);
}

test('ambiguous projection sends the request unlabelled and continues', () => {
  assertSentUnlabelled(run('model', { mutate: 'context' }), /^projection-/, 'context');
});

test('a context_with_system transform that runs before the snapshot check sends the request unlabelled and continues', () => {
  assertSentUnlabelled(run('model-soft', { mutate: 'context_with_system', warning: 100000 }), /^label-mismatch$/, 'context_with_system');
});

test('hard guard counts the labelled final payload, and a disturbed label on the capped route aborts before dispatch', () => {
  const legal = run('model-hard', { scenario: 'selective', budget: 20000 });
  assert.ok(legal.fetch.some(r => /\[id:/.test(JSON.stringify(r.body.messages))));
  const allowed = legal.entries.filter(e => e.type === 'custom' && e.customType === 'context-request-check' && e.data.outcome === 'allowed').map(e => e.data.units);
  assert.deepEqual(allowed, legal.fetch.map(r => estimateRequest(r.body)));
  const disturbed = run('model-hard', { mutate: 'context_with_system', budget: 20000 });
  assertSentUnlabelled(disturbed, /^label-mismatch$/, 'capped route');
  assert.ok(disturbed.entries.some(e => e.type === 'custom' && e.customType === 'context-request-check' && e.data.outcome === 'allowed'), 'the cap still checks the request');
});

test('labelled snapshot is checked at the visible boundary: in-place label forgery, content change and copy send the request unlabelled', () => {
  for (const strategy of ['model-soft', 'model-hard']) {
    for (const mutate of ['late-label-text', 'late-content', 'late-copy']) {
      assertSentUnlabelled(run(strategy, { mutate, budget: 20000 }), /^label-mismatch$/, `${strategy} ${mutate}`);
    }
  }
});

test('a context transform that breaks the session projection sends the request unlabelled with a fixed reason code', () => {
  assertSentUnlabelled(run('model', { mutate: 'context-content' }), /^projection-content$/, 'context-content');
});

test('a snapshot that cannot be serialized sends the request unlabelled with a fixed label-error code', () => {
  for (const strategy of ['model-soft', 'model-hard']) {
    for (const mutate of ['context_with_system-cycle', 'context_with_system-bigint']) {
      const result = run(strategy, { mutate, budget: 20000 });
      assertSentUnlabelled(result, /^label-error$/, `${strategy} ${mutate}`);
    }
  }
});

test('the next request tries labelling again after a skipped one', () => {
  const result = run('model-soft', { mutate: 'context-content-once', scenario: 'selective', warning: 100000 });
  assert.ok(result.fetch.length >= 2, `${result.stderr}\n${result.stdout}`);
  assert.doesNotMatch(JSON.stringify(result.fetch[0].body.messages), /\[id:|Context estimate/, 'the first request is unlabelled, without a notice');
  assert.match(JSON.stringify(result.fetch[1].body.messages), /\[id:[0-9a-f]+\]/, 'the next request is labelled');
  assert.match(JSON.stringify(result.fetch[1].body.messages), /Context estimate/, 'and carries the notice again');
  assert.equal(result.entries.filter(e => e.type === 'custom' && e.customType === 'context-labels-skipped').length, 1);
  assert.ok(result.entries.some(e => e.type === 'custom' && e.customType === 'context-collapse'), 'the model can still collapse');
});

test('every entry the plugin writes carries schemaVersion 1', () => {
  const seen = new Set();
  for (const [strategy, options] of [['model-soft', { scenario: 'selective', warning: 1 }], ['model-hard', { scenario: 'selective', budget: 20000 }],
    ['auto-hard', { scenario: 'auto', budget: 6000 }], ['timing', {}], ['model', { mutate: 'context' }]]) {
    for (const e of run(strategy, options).entries) {
      if (e.type === 'custom' && /^context-/.test(e.customType)) { assert.equal(e.data?.schemaVersion, 1, `${strategy} ${e.customType}`); seen.add(e.customType); }
      if (e.type === 'custom_message' && /^context-/.test(e.customType)) { assert.equal(e.details?.schemaVersion, 1, `${strategy} ${e.customType}`); seen.add(e.customType); }
      if (e.type === 'compaction' && e.fromHook && e.details?.strategy) { assert.equal(e.details.schemaVersion, 1, `${strategy} compaction details`); seen.add('compaction'); }
    }
  }
  for (const name of ['context-compaction-config', 'context-meter-attempt', 'context-collapse', 'context-request-check', 'context-labels-skipped']) {
    assert.ok(seen.has(name), `${name} was exercised`);
  }
});


// Slice 1 helpers: real serialized request bodies (Pi's OpenAI-completions serializer), read-only.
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
const chronological = result => result.entries.filter(e => e.type === 'message' && ['user', 'assistant', 'toolResult'].includes(e.message?.role)).map(e => e.id);
const collapses = result => result.entries.filter(e => e.type === 'custom' && e.customType === 'context-collapse').map(e => e.data);

test('middle collapse replaces the first selected event in place, keeps chronology and lists archived IDs', () => {
  const result = run('model', { scenario: 'middle' });
  assert.equal(result.fetch.length, 6, `${result.stderr}\n${result.stdout}`);
  const [u0, a1, r1, a2, r2, a3] = chronological(result);
  const audits = collapses(result);
  assert.equal(audits.length, 1);
  assert.equal(audits[0].holder, a2);
  assert.deepEqual(audits[0].targets, [a2, r2]);
  assert.equal(result.entries.some(e => e.customType === 'context-collapse-summary'), false, 'no trailing summary entry');
  const edits = result.entries.filter(e => e.type === 'context_edit');
  assert.deepEqual(edits.map(e => [e.targetId, e.replacement === null]), [[a2, false], [r2, true]]);
  const after = JSON.stringify(result.fetch[4].body.messages);
  const at = id => after.indexOf(`[id:${id}]`);
  assert.ok(after.indexOf('Complete the task.') >= 0 && after.indexOf('Complete the task.') < at(a1) && at(a1) < at(r1) && at(r1) < at(a2) && at(a2) < at(a3), 'summary keeps the middle position');
  assert.ok(after.includes(`[archived ids: ${a2}, ${r2}]`), 'holder and archived peer IDs are visible');
  assert.equal(at(r2), -1, 'omitted event is not projected');
  assert.ok(after.includes('Recovered summary'));
  assert.equal(after.includes('"tool_call_id":"tc-2"'), false, 'no orphan result for the replaced tool call');
  for (const row of result.fetch) assertAdjacency(row.body.messages);
  assert.match(JSON.stringify(result.fetch[5].body.messages), /(?:data ){40}/, 'retrieval returns the original archived result');
  assert.ok(result.entries.some(e => e.id === r2 && e.type === 'message'), 'original branch is preserved');
});

test('two collapses in a run keep both archives retrievable and each summary in place', () => {
  const result = run('model', { scenario: 'two' });
  assert.equal(result.fetch.length, 7, `${result.stderr}\n${result.stdout}`);
  const [u0, a1, r1, a2, r2, a3, r3] = chronological(result);
  const audits = collapses(result);
  assert.deepEqual(audits.map(a => a.holder), [a2, a3]);
  const second = JSON.stringify(result.fetch[5].body.messages);
  assert.ok(second.includes(`[archived ids: ${a2}, ${r2}]`) && second.includes(`[archived ids: ${a3}, ${r3}]`), 'both summaries list their holder and archive');
  assert.ok(second.indexOf(`[id:${a2}]`) < second.indexOf(`[id:${a3}]`), 'first summary precedes the second in chronology');
  const after2 = JSON.stringify(result.fetch[6].body.messages);
  assert.match(after2, /(?:data ){40}/, 'retrieval of the first archive returns original content');
  for (const row of result.fetch) assertAdjacency(row.body.messages);
  assert.ok(result.entries.some(e => e.id === r2 && e.type === 'message') && result.entries.some(e => e.id === r3 && e.type === 'message'));
});

test('a later collapse that reuses an earlier summary carries its archived IDs forward', () => {
  const result = run('model', { scenario: 'carry' });
  assert.equal(result.fetch.length, 7, `${result.stderr}\n${result.stdout}`);
  const [, , , a2, r2, a3, r3] = chronological(result);
  const audits = collapses(result);
  assert.equal(audits.length, 2);
  assert.equal(audits[1].holder, a2);
  assert.deepEqual(audits[1].targets, [a2, a3, r3]);
  assert.deepEqual(audits[1].archived.slice().sort(), [a2, r2, a3, r3].sort(), 'earlier holder and archive are carried into the new header, deduplicated');
  const latest = JSON.stringify(result.fetch[5].body.messages);
  assert.ok(latest.includes(`[archived ids: ${a2}, ${r2}, ${a3}, ${r3}]`), 'all archived IDs visible in the single holder');
  assert.equal(latest.split(`[id:${a2}]`).length - 1, 1, 'one visible holder');
  assert.match(JSON.stringify(result.fetch[6].body.messages), /(?:data ){40}/, 'earlier archive stays retrievable');
  for (const row of result.fetch) assertAdjacency(row.body.messages);
});

// Meter slice: the notice is appended to the existing final user/tool message; these helpers only read payloads.
const collapseDescription = body => body.tools.find(t => t.function.name === 'collapse_context').function.description;
const NOTICE = /\n\[Context estimate: (\d+) local units before this notice\.\]/;
function withoutNotice(body) {
  const copy = structuredClone(body);
  copy.messages = copy.messages.map(message => {
    if (typeof message.content === 'string') return { ...message, content: message.content.replace(/\n\[Context estimate: \d+ local units before this notice\.\]/, '').replace(/\n\[Warning: [^\]]*\]/g, '') };
    if (Array.isArray(message.content)) return { ...message, content: message.content.filter(part => !(part.type === 'text' && /^\n\[(Context estimate|Warning)/.test(part.text))) };
    return message;
  });
  return copy;
}

test('timing guidance is hard-only: model-hard names the 85% budget point, model and model-soft do not', () => {
  const hard = run('model-hard', { budget: 20000 });
  const hardText = collapseDescription(hard.fetch[0].body);
  assert.match(hardText, /Consider collapsing only once context usage reaches about 85% of the 20000 local-unit budget\./);
  assert.doesNotMatch(hardText, /before/i, 'the hard arm must not tell the model to collapse before the 85% point');
  for (const strategy of ['model', 'model-soft']) {
    const result = run(strategy, { warning: 100000, budget: 20000 });
    assert.doesNotMatch(collapseDescription(result.fetch[0].body), /85%|budget|threshold|warning/i, strategy);
  }
});

test('integration: a notice on an earlier serialized message replays byte-identically in every later body', () => {
  const result = run('model', { scenario: 'selective' });
  assert.ok(result.fetch.length >= 3, `expected at least three requests, got ${result.fetch.length}`);
  let replayed = 0;
  for (let i = 1; i < result.fetch.length; i++) {
    const prev = result.fetch[i - 1].body.messages;
    const cur = result.fetch[i].body.messages;
    prev.slice(0, -1).forEach((message, j) => {
      const bytes = JSON.stringify(message.content);
      if (!/Context estimate/.test(bytes)) return;
      assert.equal(JSON.stringify(cur[j].content), bytes, `request ${i} message ${j}`);
      replayed++;
    });
  }
  assert.ok(replayed >= 1, 'at least one earlier notice was replayed');
});

test('all three model strategies carry the same snapshot sentence in the native payload; model adds no timing or threshold advice', () => {
  const sentence = 'Context estimates are snapshots from each request attempt; treat only the newest notice as the latest available estimate.';
  const text = {};
  for (const strategy of ['model', 'model-soft', 'model-hard']) {
    const result = run(strategy, { warning: 100000, budget: 20000 });
    text[strategy] = collapseDescription(result.fetch[0].body);
    assert.ok(text[strategy].includes(sentence), `${strategy} carries the snapshot sentence`);
  }
  assert.equal(text.model, text['model-soft'], 'model and model-soft share the description exactly');
  assert.ok(text['model-hard'].startsWith(text.model), 'model-hard differs only by its appended hard-only timing sentence');
  assert.doesNotMatch(text.model, /85%|budget|threshold|warning|before|timing|compact/i, 'model has no timing or threshold advice');
  assert.match(text['model-hard'], /Consider collapsing only once context usage reaches about 85% of the 20000 local-unit budget\./);
});

test('the meter keeps the native role shape: no synthetic user turn, notice on the existing final message', () => {
  const first = run('model', { scenario: 'selective' });
  assert.deepEqual(first.fetch[0].body.messages.map(m => m.role), ['system', 'user']);
  assert.match(JSON.stringify(first.fetch[0].body.messages.at(-1)), /Context estimate: \d+ local units before this notice/);
  const afterTool = run('model', { scenario: 'selective' }).fetch[1].body;
  assert.deepEqual(afterTool.messages.map(m => m.role), ['system', 'user', 'assistant', 'tool']);
  assert.equal(afterTool.messages.at(-1).role, 'tool');
  assert.match(afterTool.messages.at(-1).content, NOTICE);
  assert.equal(afterTool.messages.filter(m => m.role === 'user').length, 1);
  assert.deepEqual(withoutNotice(afterTool).messages.map(m => m.role), afterTool.messages.map(m => m.role));
});

// Removes only the final message's new notice; replayed notices on earlier messages remain, as they are counted.
function withoutFinalNotice(body) {
  const copy = structuredClone(body);
  const last = copy.messages.at(-1);
  if (typeof last.content === 'string') last.content = last.content.replace(/\n\[Context estimate[\s\S]*$/, '');
  else if (Array.isArray(last.content)) last.content = last.content.filter(part => !(part.type === 'text' && /^\n\[(Context estimate|Warning)/.test(part.text)));
  return copy;
}

test('hard cap ledger equals the exact final dispatched body, and the stated meter number matches the body before the notice', () => {
  const result = run('model-hard', { scenario: 'selective', budget: 20000 });
  const allowed = result.entries.filter(e => e.type === 'custom' && e.customType === 'context-request-check' && e.data.outcome === 'allowed').map(e => e.data.units);
  assert.deepEqual(allowed, result.fetch.map(r => estimateRequest(r.body)), 'ledger counts the final body, including the notice');
  for (const row of result.fetch) {
    const stated = [...JSON.stringify(row.body.messages).matchAll(/Context estimate: (\d+) local units/g)].at(-1)?.[1];
    assert.equal(Number(stated), estimateRequest(withoutFinalNotice(row.body)), 'stated number is the estimate before this notice, replays included');
  }
});

test('holder and omitted peer originals stay retrievable after a second collapse; the initial instruction stays protected', () => {
  const result = run('model', { scenario: 'holder' });
  assert.equal(result.fetch.length, 8, `${result.stderr}\n${result.stdout}`);
  const [u0, , , a2, r2] = chronological(result);
  const audits = collapses(result);
  assert.equal(audits.length, 2);
  assert.ok(audits.every(a => !a.targets.includes(u0) && a.holder !== u0), 'initial instruction is never selected');
  assert.ok(result.fetch.every(row => JSON.stringify(row.body.messages).includes('Complete the task.')), 'initial instruction stays in every request');
  assert.ok(result.fetch.every(row => !JSON.stringify(row.body.messages).includes(`[id:${u0}]`)), 'initial instruction is never labelled');
  assert.ok(JSON.stringify(result.fetch[5].body.messages).includes(`[archived ids: ${a2}, ${r2}]`), 'holder still lists its archive after the second collapse');
  const toolText = (body, id) => body.messages.find(m => m.role === 'tool' && m.tool_call_id === id)?.content ?? '';
  const holderOriginal = toolText(result.fetch[6].body, 'tc-6');
  assert.ok(holderOriginal.includes(`"id":"${a2}"`) && holderOriginal.includes('tc-2'), 'holder original is retrievable');
  assert.match(toolText(result.fetch[7].body, 'tc-7'), /(?:data ){40}/, 'omitted peer original is retrievable');
  for (const row of result.fetch) assertAdjacency(row.body.messages);
});

test('auto-hard rearms as history grows: deferred above the trigger, then summarized while still above it, within budget', () => {
  const baseline = run('off', { scenario: 'auto', budget: 100000 });
  const first = estimateRequest(baseline.fetch[0].body);
  const budget = 2 * first;
  const threshold = Math.ceil(budget * 0.5);
  assert.ok(first >= threshold, 'the first request is already at the trigger');
  const result = run('auto-hard', { scenario: 'auto', budget, autoRatio: 0.5 });
  const deferred = result.entries.findIndex(e => e.type === 'custom' && e.customType === 'context-auto-deferred');
  const trigger = result.entries.findIndex(e => e.type === 'custom' && e.customType === 'context-auto-trigger');
  assert.ok(deferred >= 0, `${result.stderr}\n${result.stdout}`);
  assert.ok(trigger > deferred, 'the trigger fires only after deferrals, once older events exist');
  assert.ok(result.entries.find(e => e.type === 'custom' && e.customType === 'context-auto-trigger').data.units >= threshold, 'still above the trigger');
  assert.ok(result.entries.some(e => e.type === 'compaction'), 'the summary was written');
  assert.ok(!result.entries.some(e => e.type === 'custom' && e.customType === 'context-auto-failed'), 'no halt');
  assert.ok(result.fetch.every(r => estimateRequest(r.body) <= budget), 'hard dispatch bound');
  for (const row of result.fetch) assertAdjacency(row.body.messages);
});

test('an unpaired native projection is refused before dispatch with a fixed marker and a classified error, in both hard arms', () => {
  for (const strategy of ['auto-hard', 'model-hard']) {
    const result = run(strategy, { scenario: 'auto', budget: 20000, mutate: 'omit-result' });
    assert.equal(result.fetch.length, 2, `${strategy}\n${result.stderr}\n${result.stdout}`);
    for (const row of result.fetch) assertAdjacency(row.body.messages);
    const marker = result.entries.find(e => e.type === 'custom' && e.customType === 'context-projection-unsafe');
    assert.equal(marker?.data.reason, 'unanswered-call', strategy);
    assert.deepEqual(Object.keys(marker.data), ['schemaVersion', 'reason']);
    assert.ok(result.entries.some(e => e.type === 'message' && e.message?.role === 'assistant' && e.message.stopReason === 'error' &&
      /CONTEXT_BUDGET unsafe projection: unanswered-call/.test(e.message.errorMessage ?? '')), `${strategy}: classified error`);
  }
});

test('the hard arm states its numeric budget at 8K and 32K; model and model-soft give no budget or timing advice at either size', () => {
  for (const budget of [8000, 32000]) {
    const hard = collapseDescription(run('model-hard', { budget }).fetch[0].body);
    assert.match(hard, new RegExp(`Consider collapsing only once context usage reaches about 85% of the ${budget} local-unit budget\\.`));
    assert.doesNotMatch(hard, /before/i);
    for (const strategy of ['model', 'model-soft']) {
      const plain = collapseDescription(run(strategy, { warning: 100000, budget }).fetch[0].body);
      assert.doesNotMatch(plain, /Consider collapsing|85%|budget|threshold|warning|timing/i, `${strategy} at ${budget}`);
    }
  }
});
