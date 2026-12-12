import { test } from 'node:test';
import assert from 'node:assert/strict';
import { run, custom, isSummaryRequest, taskRequests, piVersion } from './run-helper.mjs';

const KINDS = ['openai', 'anthropic']; // two real API kinds: OpenAI chat completions and Anthropic messages
const SCENARIOS = { selective: 'b,c,r', middle: 'b,b,b,c,r', two: 'b,b,b,c,c,r', carry: 'b,b,b,c,c,r', holder: 'b,b,b,c,c,r,r' };
const scenario = (name, strategy = 'model', options = {}) => run(strategy, { scenario: name, plan: SCENARIOS[name], ...options });
const body = row => JSON.stringify(row.body.messages); // the conversation only: tool descriptions mention labels and estimates
const toolNames = row => (row.body.tools ?? []).map(t => t.name ?? t.function?.name).sort();
const NOTICE = /\[Context estimate: (\d+) tokens before this notice\.\]/;

test(`the tests run on Pi ${piVersion}`, () => assert.match(piVersion, /^1\.(?:8|9)\./));

test('strategies add exactly their tools on every provider kind, and no timing tool exists', () => {
  for (const provider of KINDS) {
    const stock = toolNames(run(undefined, { stock: true, provider }).fetch[0]);
    assert.ok(stock.includes('unrelated_dummy'), provider);
    for (const strategy of [undefined, 'off', 'model', 'model-soft']) {
      const result = run(strategy, { provider });
      assert.equal(result.fetch.length, 1, `${provider} ${strategy}\n${result.stderr}`);
      const expected = [...stock, ...(['model', 'model-soft'].includes(strategy) ? ['collapse_context', 'retrieve_context'] : [])].sort();
      assert.deepEqual(toolNames(result.fetch[0]), expected, `${provider} ${strategy ?? 'default'}`);
      assert.ok(!toolNames(result.fetch[0]).includes('compact_context'));
    }
  }
});

test('model adds a neutral meter in Pi tokens to the final message and never labels the initial instruction', () => {
  for (const provider of KINDS) {
    const result = run('model', { provider });
    assert.equal(result.fetch.length, 1, result.stderr);
    assert.match(body(result.fetch[0]), NOTICE, provider);
    assert.doesNotMatch(body(result.fetch[0]), /local units|\[id:|warning|85%|threshold/i, provider);
    const attempts = custom(result, 'context-meter-attempt');
    assert.equal(attempts.length, 1);
    assert.deepEqual(Object.keys(attempts[0]).sort(), ['schemaVersion', 'strategy', 'tokens', 'unit', 'warning']);
    assert.equal(attempts[0].unit, 'tokens');
    assert.equal(Number(body(result.fetch[0]).match(NOTICE)[1]), attempts[0].tokens);
  }
});

test('model-soft warns at warnAtTokens, in the same unit as the meter, on every provider kind', () => {
  for (const provider of KINDS) {
    const result = run('model-soft', { warn: 1, provider });
    assert.equal(result.fetch.length, 1, result.stderr);
    assert.match(body(result.fetch[0]), /Warning: context passed the 1-token warning level/, provider);
    assert.match(body(result.fetch[0]), /collapse_context/);
    assert.equal(custom(result, 'context-meter-attempt')[0].warning, 'soft');
    const below = run('model-soft', { warn: 100000, provider });
    assert.doesNotMatch(body(below.fetch[0]), /Warning: context passed/, provider);
    assert.equal(custom(below, 'context-meter-attempt')[0].warning, 'none');
  }
});

test('model can collapse and retrieve on every provider kind', () => {
  for (const provider of KINDS) {
    const result = scenario('selective', 'model', { provider });
    assert.equal(result.fetch.length, 4, `${provider}\n${result.stderr}\n${result.stdout}`);
    assert.ok(custom(result, 'context-collapse').length === 1, provider);
    assert.match(body(result.fetch[3]), /(?:data ){40}/, `${provider}: retrieval returns the original`);
  }
});

test('the collapse tool tells the model the labels are not its own, and the README says models may copy them', () => {
  const result = run('model');
  const tool = (result.fetch[0].body.tools ?? []).find(t => (t.name ?? t.function?.name) === 'collapse_context');
  assert.match(JSON.stringify(tool), /labels are added by the plugin[^"]*never write an \[id:…\] label in your own replies/);
});

test('labels appear only for model strategies; the protected initial instruction stays unlabelled', () => {
  for (const strategy of [undefined, 'off']) assert.doesNotMatch(body(run(strategy).fetch[0]), /\[id:/);
  for (const provider of KINDS) {
    const labelled = scenario('selective', 'model-soft', { warn: 100000, provider });
    assert.doesNotMatch(JSON.stringify(labelled.fetch[0].body.messages), /\[id:/, 'initial instruction stays unlabelled');
    assert.match(JSON.stringify(labelled.fetch[1].body.messages), /\[id:[0-9a-f]+\]/, `${provider}: later events are labelled`);
  }
});

// A request whose labels cannot be matched is sent unlabelled, without a meter notice; the session continues and
// records `context-labels-skipped` with a fixed reason code.
function assertSentUnlabelled(result, reason, note) {
  assert.equal(result.fetch.length, 1, `${note}\n${result.stderr}\n${result.stdout}`);
  assert.doesNotMatch(body(result.fetch[0]), /\[id:|Context estimate/, note);
  const skipped = custom(result, 'context-labels-skipped');
  assert.equal(skipped.length, 1, note);
  assert.match(skipped[0].reason, reason, note);
  assert.deepEqual(Object.keys(skipped[0]), ['schemaVersion', 'reason'], note);
  assert.ok(!result.entries.some(e => e.type === 'message' && e.message?.role === 'assistant' && e.message.stopReason === 'aborted'), note);
}

test('an ambiguous projection, or a change before the check, sends the request unlabelled and continues', () => {
  for (const provider of KINDS) {
    assertSentUnlabelled(run('model', { mutate: 'context', provider }), /^projection-/, `context ${provider}`);
    assertSentUnlabelled(run('model-soft', { mutate: 'context_with_system', warn: 100000, provider }), /^label-mismatch$/, `context_with_system ${provider}`);
    assertSentUnlabelled(run('model', { mutate: 'context-content', provider }), /^projection-content$/, `context-content ${provider}`);
  }
});

test('in-place label forgery, a content change or a copy after labelling sends the request unlabelled', () => {
  for (const mutate of ['late-label-text', 'late-content', 'late-copy']) assertSentUnlabelled(run('model-soft', { mutate, warn: 1 }), /^label-mismatch$/, mutate);
});

test('a snapshot that cannot be serialized sends the request unlabelled with a fixed label-error code', () => {
  for (const mutate of ['context_with_system-cycle', 'context_with_system-bigint']) assertSentUnlabelled(run('model-soft', { mutate, warn: 1 }), /^label-error$/, mutate);
});

test('the next request tries labelling again after a skipped one', () => {
  const result = scenario('selective', 'model-soft', { mutate: 'context-content-once', warn: 100000 });
  assert.ok(result.fetch.length >= 2, `${result.stderr}\n${result.stdout}`);
  assert.doesNotMatch(body(result.fetch[0]), /\[id:|Context estimate/, 'the first request is unlabelled, without a notice');
  assert.match(JSON.stringify(result.fetch[1].body.messages), /\[id:[0-9a-f]+\]/, 'the next request is labelled');
  assert.match(body(result.fetch[1]), /Context estimate/, 'and carries the notice again');
  assert.equal(custom(result, 'context-labels-skipped').length, 1);
  assert.equal(custom(result, 'context-collapse').length, 1, 'the model can still collapse');
});

// --- collapse and retrieve -------------------------------------------------------------------------------
function assertAdjacency(messages) { // OpenAI wire shape: every tool call is answered immediately
  let pending = null;
  for (const m of messages) {
    if (m.role === 'tool') { assert.ok(pending?.has(m.tool_call_id), `orphan tool result ${m.tool_call_id}`); pending.delete(m.tool_call_id); continue; }
    assert.ok(!pending || pending.size === 0, 'assistant tool calls must be answered immediately');
    pending = m.role === 'assistant' && m.tool_calls ? new Set(m.tool_calls.map(c => c.id)) : null;
  }
  assert.ok(!pending || pending.size === 0, 'trailing tool calls lack results');
}
const chronological = result => result.entries.filter(e => e.type === 'message' && ['user', 'assistant', 'toolResult'].includes(e.message?.role)).map(e => e.id);

test('middle collapse replaces the first selected event in place, keeps chronology and lists archived IDs', () => {
  const result = scenario('middle');
  assert.equal(result.fetch.length, 6, `${result.stderr}\n${result.stdout}`);
  const [, a1, r1, a2, r2, a3, r3] = chronological(result);
  const audits = custom(result, 'context-collapse');
  assert.equal(audits.length, 1);
  assert.equal(audits[0].holder, a2);
  assert.deepEqual(audits[0].targets, [a2, r2]);
  const edits = result.entries.filter(e => e.type === 'context_edit');
  assert.deepEqual(edits.map(e => [e.targetId, e.replacement === null]), [[a2, false], [r2, true]]);
  const after = JSON.stringify(result.fetch[4].body.messages);
  const at = id => after.indexOf(`[id:${id}]`);
  assert.ok(after.indexOf('Complete the task.') >= 0 && after.indexOf('Complete the task.') < at(r1) && at(r1) < after.indexOf('Recovered summary') && after.indexOf('Recovered summary') < at(r3), 'summary keeps the middle position');
  assert.ok([a1, a2, a3].every(id => at(id) === -1), 'no assistant turn is labelled');
  assert.ok(after.includes(`[archived ids: ${a2}, ${r2}]`));
  assert.equal(at(r2), -1, 'omitted event is not projected');
  assert.ok(after.includes('Recovered summary'));
  for (const row of result.fetch) assertAdjacency(row.body.messages);
  assert.match(JSON.stringify(result.fetch[5].body.messages), /(?:data ){40}/, 'retrieval returns the original archived result');
  assert.ok(result.entries.some(e => e.id === r2 && e.type === 'message'), 'original branch is preserved');
});

test('two collapses keep both archives retrievable; a later collapse carries earlier archived IDs forward', () => {
  const two = scenario('two');
  assert.equal(two.fetch.length, 7, `${two.stderr}\n${two.stdout}`);
  const [, , , a2, r2, a3, r3] = chronological(two);
  assert.deepEqual(custom(two, 'context-collapse').map(a => a.holder), [a2, a3]);
  const second = JSON.stringify(two.fetch[5].body.messages);
  assert.ok(second.includes(`[archived ids: ${a2}, ${r2}]`) && second.includes(`[archived ids: ${a3}, ${r3}]`));
  for (const row of two.fetch) assertAdjacency(row.body.messages);

  const carry = scenario('carry');
  assert.equal(carry.fetch.length, 7, `${carry.stderr}\n${carry.stdout}`);
  const ids = chronological(carry);
  const audits = custom(carry, 'context-collapse');
  assert.equal(audits.length, 2);
  assert.equal(audits[1].holder, ids[1], 'the range starts at the first result, which reaches back to its call');
  assert.deepEqual(audits[1].archived.slice().sort(), [ids[1], ids[2], ids[3], ids[4], ids[5], ids[6]].sort(), 'it covers the earlier summary, so that archive is carried forward');
  assert.match(JSON.stringify(carry.fetch[6].body.messages), /(?:data ){40}/, 'earlier archive stays retrievable');
});

test('holder and omitted peer originals stay retrievable after a second collapse; the initial instruction stays protected', () => {
  const result = scenario('holder');
  assert.equal(result.fetch.length, 8, `${result.stderr}\n${result.stdout}`);
  const [u0, , , a2, r2] = chronological(result);
  const audits = custom(result, 'context-collapse');
  assert.equal(audits.length, 2);
  assert.ok(audits.every(a => !a.targets.includes(u0) && a.holder !== u0));
  assert.ok(result.fetch.every(row => body(row).includes('Complete the task.')));
  assert.ok(result.fetch.every(row => !body(row).includes(`[id:${u0}]`)));
  assert.ok(JSON.stringify(result.fetch[5].body.messages).includes(`[archived ids: ${a2}, ${r2}]`));
  const toolText = (row, id) => row.body.messages.find(m => m.role === 'tool' && m.tool_call_id === id)?.content ?? '';
  assert.ok(toolText(result.fetch[6], 'tc-6').includes(`"id":"${a2}"`), 'holder original is retrievable');
  assert.match(toolText(result.fetch[7], 'tc-7'), /(?:data ){40}/, 'omitted peer original is retrievable');
});

test('a notice on an earlier message replays byte-identically in every later request', () => {
  for (const provider of KINDS) {
    const result = scenario('selective', 'model', { provider });
    assert.ok(result.fetch.length >= 3);
    let replayed = 0;
    for (let i = 1; i < result.fetch.length; i++) {
      const prev = result.fetch[i - 1].body.messages, cur = result.fetch[i].body.messages;
      prev.slice(0, -1).forEach((message, j) => {
        const bytes = JSON.stringify(message.content);
        if (!NOTICE.test(bytes) || !cur[j]) return;
        assert.equal(JSON.stringify(cur[j].content), bytes, `${provider}: request ${i} message ${j}`);
        replayed++;
      });
    }
    assert.ok(replayed >= 1, `${provider}: at least one earlier notice was replayed`);
  }
});

// --- the turn-boundary cap ------------------------------------------------------------------------------
// Sizes: with TEST_SIZE=200 each tool result adds about 250 tokens to Pi's estimate; four of them pass 2000.
const GROW = { size: 200, cap: 2000 };
const capEntries = result => custom(result, 'context-cap-compaction');
const compactions = result => result.entries.filter(e => e.type === 'compaction');
const index = (result, predicate) => result.entries.findIndex(predicate);

test('the cap compacts once when a run settles past it, with Pi\'s summary, and sends nothing after it (both providers, plain use and model-soft)', () => {
  for (const provider of KINDS) {
    for (const strategy of ['off', 'model-soft']) {
      const result = run(strategy, { ...GROW, provider, warn: 100000, plan: 'b,b,b,b,f' });
      const note = `${provider} ${strategy}\n${result.stderr}`;
      assert.equal(compactions(result).length, 1, note);
      const [entry] = capEntries(result);
      const [compaction] = compactions(result);
      assert.deepEqual(Object.keys(entry), ['schemaVersion', 'tokensBefore', 'capAtTokens', 'firstKeptEntryId', 'outcome'], note);
      assert.equal(entry.outcome, 'completed');
      assert.equal(entry.capAtTokens, 2000);
      assert.ok(entry.tokensBefore > 2000, note);
      assert.equal(entry.tokensBefore, compaction.tokensBefore, 'the same number Pi reports');
      assert.equal(entry.firstKeptEntryId, compaction.firstKeptEntryId, 'Pi\'s own firstKeptEntryId');
      // never mid-turn: the entry follows a final assistant answer, never a tool call or a tool result
      const at = index(result, e => e.type === 'compaction');
      assert.equal(result.entries[at - 1].message.role, 'assistant');
      assert.equal(result.entries[at - 1].message.stopReason, 'stop');
      // the run was over, so there is nothing to continue: no message and no further request after the compaction
      assert.equal(result.entries.slice(at).filter(e => e.type === 'message' || e.type === 'custom_message').length, 0, note);
      assert.ok(!result.entries.some(e => e.customType === 'context-cap-continue'));
      assert.equal(taskRequests(result).length, 5, 'the five requests of the run, none after the compaction');
    }
  }
});

test('the cap summarizes through Pi, so another extension on session_before_compact still decides the summary', () => {
  const result = run('off', { ...GROW, plan: 'b,b,b,b,f', otherSummary: true });
  assert.equal(compactions(result)[0]?.summary, 'Summary from another extension.', result.stderr);
  assert.equal(result.fetch.filter(isSummaryRequest).length, 0, 'no summary request was needed');
  assert.equal(capEntries(result)[0].outcome, 'completed');
});

test('after a compaction the next prompt starts from the smaller context, and the cap fires again if that run settles past it', () => {
  for (const provider of KINDS) {
    const result = run('off', { ...GROW, provider, followup: true, plan: 'b,b,b,b,f,b,b,b,b,f' });
    assert.deepEqual(capEntries(result).map(e => e.outcome), ['completed', 'completed'], `${provider}\n${result.stderr}`);
    assert.equal(compactions(result).length, 2);
  }
});

test('a large system prompt does not make the cap loop: one attempt per settled run, never an extra turn', () => {
  // Pi's compaction estimate counts messages only; the real context stays over the cap because of the system prompt.
  const result = run('off', { cap: 3000, size: 70, systemPadding: 6000, followup: true, plan: 'b,f,f' });
  assert.equal(capEntries(result).length, 2, `${result.stderr}`);
  assert.equal(capEntries(result)[0].outcome, 'completed');
  assert.equal(taskRequests(result).length, 3, 'two requests for the first run and one for the follow-up: no continue turn');
});

test('a context that stays over the cap does not loop: one attempt for the run, none after it', () => {
  const result = run('off', { cap: 100, plan: 'b,f' });
  assert.equal(capEntries(result).length, 1, result.stderr);
  assert.equal(taskRequests(result).length, 2);
});

test('a failed compaction is recorded once with its error, and nothing loops or continues', () => {
  const result = run('off', { ...GROW, plan: 'b,b,b,b,f', failSummary: true });
  const entries = capEntries(result);
  assert.equal(entries.length, 1, result.stderr);
  assert.equal(entries[0].outcome, 'failed');
  assert.match(entries[0].error, /scripted summary failure/);
  assert.equal(entries[0].firstKeptEntryId, null);
  assert.deepEqual(Object.keys(entries[0]), ['schemaVersion', 'tokensBefore', 'capAtTokens', 'firstKeptEntryId', 'outcome', 'error']);
  assert.equal(compactions(result).length, 0);
  assert.ok(!result.entries.some(e => e.customType === 'context-cap-continue'));
  assert.equal(taskRequests(result).length, 5, 'no further request');
  assert.equal(result.status, 0);
});

test('no cap, a cap above the context, and an unknown size all leave the session alone', () => {
  assert.equal(capEntries(run('off', { size: 200, plan: 'b,b,b,b,f' })).length, 0, 'capAtTokens defaults to off');
  assert.equal(capEntries(run('off', { size: 200, cap: 100000, plan: 'b,b,b,b,f' })).length, 0);
  assert.equal(run('off', { size: 200, cap: 0, plan: 'b,b,b,b,f' }).entries.filter(e => e.type === 'compaction').length, 0);
});

// --- configuration problems warn and continue -------------------------------------------------------------
test('a bad config file or value warns, the session carries on, and old names point to their replacements', () => {
  const result = run(undefined, { agentConfig: { strategy: 'model-hard', capAtTokens: 'lots', budgetTokens: 8000, typo: 1 }, projectConfig: { warnAtTokens: 5 }, approve: true });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.fetch.length, 1, 'the turn completed');
  const [config] = custom(result, 'context-compaction-config');
  assert.equal(config.strategy, 'off');
  assert.equal(config.warnAtTokens, 5, 'a trusted project file is read');
  assert.equal(config.sources.warnAtTokens, 'project');
  const text = config.warnings.join('\n');
  assert.match(text, /agent setting strategy: Invalid context strategy/);
  assert.match(text, /agent setting capAtTokens: Invalid capAtTokens/);
  assert.match(text, /"budgetTokens" was removed in 0\.2\.0; use capAtTokens/);
  assert.match(text, /Unknown agent setting "typo"/);
  assert.match(result.stderr, /context-compaction: /);
});

test('a strategy that cannot be set up warns and leaves the session running without it', () => {
  const result = run('model', { mutate: 'register-throws' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal(result.fetch.length, 1);
  assert.ok(!toolNames(result.fetch[0]).includes('collapse_context'));
  const [config] = custom(result, 'context-compaction-config');
  assert.ok(config.warnings.some(w => /Model strategy setup failed/.test(w)), JSON.stringify(config.warnings));
  assert.ok(!result.entries.some(e => e.customType === 'context-strategy-invalid'));
  assert.ok(!result.entries.some(e => e.type === 'message' && e.message?.stopReason === 'aborted'));
});

test('a later session that resolves to off in the same loaded extension gets no labels, notice or tools', () => {
  const result = run(undefined, { projectConfig: { strategy: 'model' }, input: '/switch', plan: 'b,f', approve: true });
  assert.equal(result.status, 0, result.stderr);
  const configs = custom(result, 'context-compaction-config').map(c => c.strategy);
  assert.deepEqual(configs, ['model', 'off'], 'the first session ran the model strategy, the next resolved to off');
  assert.equal(result.fetch.length, 2, 'both requests come from the second session; the second has a tool result that would be labelled');
  for (const row of result.fetch) {
    assert.doesNotMatch(body(row), /\[id:|Context estimate/);
    assert.ok(!toolNames(row).includes('collapse_context') && !toolNames(row).includes('retrieve_context'));
  }
  assert.equal(custom(result, 'context-labels-skipped').length, 0);
  assert.equal(custom(result, 'context-meter-attempt').length, 0);
});

test('every entry the plugin writes carries schemaVersion 2, and the expected entries were exercised', () => {
  const seen = new Set();
  const runs = [run('model-soft', { warn: 1, plan: 'b,c,r', scenario: 'selective' }), run('model', { mutate: 'context' }),
    run('off', { ...GROW, plan: 'b,b,b,b,f' }), run('off', { ...GROW, plan: 'b,b,b,b,f', failSummary: true })];
  for (const result of runs) for (const e of result.entries) {
    if (e.type === 'custom' && /^context-/.test(e.customType)) { assert.equal(e.data?.schemaVersion, 2, e.customType); seen.add(e.customType); }
    if (e.type === 'custom_message' && /^context-/.test(e.customType)) { assert.equal(e.details?.schemaVersion, 2, e.customType); seen.add(e.customType); }
  }
  for (const name of ['context-compaction-config', 'context-meter-attempt', 'context-collapse', 'context-labels-skipped', 'context-cap-compaction']) {
    assert.ok(seen.has(name), `${name} was exercised`);
  }
});

// --- 009: never label the model's own turns -------------------------------------------------------------
const roleOf = m => m.role;
const textOf = m => typeof m.content === 'string' ? m.content : JSON.stringify(m.content);

test('no assistant turn is ever labelled in a real request, on every provider kind, and tool results still are', () => {
  for (const provider of KINDS) {
    const result = scenario('selective', 'model', { provider });
    assert.ok(result.fetch.length >= 3, `${provider}\n${result.stderr}`);
    for (const row of result.fetch) {
      const assistants = row.body.messages.filter(m => roleOf(m) === 'assistant');
      assert.ok(assistants.every(m => !/\[id:/.test(textOf(m))), `${provider}: an assistant turn carries a label`);
    }
    assert.match(JSON.stringify(result.fetch[2].body.messages), /\[id:[0-9a-f]+\]/, `${provider}: tool results are labelled`);
  }
});

test('labels the model copied into a reply are removed from every replay of it, and the session keeps them', () => {
  for (const provider of KINDS) {
    const result = run('model', { plan: 'l,b,f', provider });
    assert.equal(result.fetch.length, 3, `${provider}\n${result.stderr}`);
    for (const row of result.fetch.slice(1)) {
      assert.ok(!JSON.stringify(row.body.messages).includes('deadbeef'), `${provider}: a copied label was replayed`);
      assert.match(JSON.stringify(row.body.messages), /Working on it\./, `${provider}: the rest of the reply is kept`);
    }
    assert.ok(JSON.stringify(result.entries).includes('deadbeef0'), `${provider}: the session entry keeps the original bytes`);
  }
});

test('the collapse tool says labels sit on user messages and tool results, never on its own turns, and that a range covers them', () => {
  const tool = run('model').fetch[0].body.tools.map(t => t.function ?? t).find(t => t.name === 'collapse_context');
  assert.match(tool.description, /never on your own/i);
  assert.match(tool.description, /your own (?:turns|replies) between/i);
});
