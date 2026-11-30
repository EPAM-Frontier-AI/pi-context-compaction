import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMeter, branchIndex } from '../meter.mjs';
import { estimateRequest } from '../budget.mjs';

// Active projection (what Pi would send) plus the raw branch used only for the protected initial user message.
const UUID = '6f1c2a3e-9b7d-4e21-8c0a-5d4b3a2f1e0d';
const active = (id, role, type = 'message') => ({ sourceEntry: { id, type }, messages: [{ role, content: 'x' }] });
const PROJECTION = [
  active('init0', 'user'), active('a1', 'assistant'), active('r1', 'toolResult'), active('r2', 'toolResult'),
  active('r3', 'toolResult'), active('u1', 'user'), active('u2', 'user'), active('uimg', 'user'),
  active(UUID, 'user'), active('c1', 'custom', 'custom_message'),
];
const RAW = [{ type: 'message', id: 'init0', message: { role: 'user', content: 'Task text' } }];
const BRANCH = branchIndex(PROJECTION, RAW);
const CFG = { strategy: 'model' };
const sys = { role: 'system', content: 'System' };
const init = { role: 'user', content: 'Task text' };
const tool = (id, body) => ({ role: 'tool', tool_call_id: `tc-${id}`, content: `[id:${id}]\n${body}` });
const user = (id, body) => ({ role: 'user', content: `[id:${id}]\n${body}` });
const req = messages => ({ model: 'example', messages });
const NOTICE = /^\n\[Context estimate: \d+ local units before this notice\.\]$/;
// The notice suffix of a metered string, counted from the unmetered base.
const suffixOf = (base, metered) => { assert.ok(metered.startsWith(base), 'metered content keeps its base bytes'); return metered.slice(base.length); };

test('a noticed message replays its notice byte-identically across four requests while its content is unchanged', () => {
  const meter = createMeter();
  const first = meter.apply(req([sys, init, tool('r1', 'out1')]), CFG, BRANCH);
  const n1 = suffixOf('[id:r1]\nout1', first.payload.messages[2].content);
  assert.match(n1, NOTICE);
  const second = meter.apply(req([sys, init, tool('r1', 'out1'), tool('r2', 'out2')]), CFG, BRANCH);
  assert.equal(second.payload.messages[2].content, `[id:r1]\nout1${n1}`);
  const n2 = suffixOf('[id:r2]\nout2', second.payload.messages[3].content);
  const third = meter.apply(req([sys, init, tool('r1', 'out1'), tool('r2', 'out2'), tool('r3', 'out3')]), CFG, BRANCH);
  assert.equal(third.payload.messages[2].content, `[id:r1]\nout1${n1}`);
  assert.equal(third.payload.messages[3].content, `[id:r2]\nout2${n2}`);
  const retry = meter.apply(req([sys, init, tool('r1', 'out1'), tool('r2', 'out2'), tool('r3', 'out3')]), CFG, BRANCH);
  assert.equal(retry.payload.messages[2].content, `[id:r1]\nout1${n1}`);
  assert.equal(retry.payload.messages[4].content, third.payload.messages[4].content);
});

test('the recorded units count replayed notices and exclude only the new notice', () => {
  const meter = createMeter();
  const first = meter.apply(req([sys, init, tool('r1', 'out1')]), CFG, BRANCH);
  const n1 = suffixOf('[id:r1]\nout1', first.payload.messages[2].content);
  const second = meter.apply(req([sys, init, tool('r1', 'out1'), tool('r2', 'out2')]), CFG, BRANCH);
  const expected = estimateRequest(req([sys, init, { ...tool('r1', 'out1'), content: `[id:r1]\nout1${n1}` }, tool('r2', 'out2')]));
  assert.equal(second.attempt.units, expected);
  assert.equal(second.attempt.strategy, 'model');
  assert.deepEqual(Object.keys(second.attempt).sort(), ['strategy', 'units', 'warning']);
});

test('blocked retries recompute only the final message, and the latest attempt is the one replayed after the message moves earlier', () => {
  const meter = createMeter();
  const attemptA = meter.apply(req([sys, init, tool('r1', 'out1')]), CFG, BRANCH);
  const nA = suffixOf('[id:r1]\nout1', attemptA.payload.messages[2].content);
  // Retry of the same final message after an eviction removed the initial instruction, so the units differ.
  const retry = meter.apply(req([sys, tool('r1', 'out1')]), CFG, BRANCH);
  const nB = suffixOf('[id:r1]\nout1', retry.payload.messages[1].content);
  assert.notEqual(nB, nA);
  assert.equal(retry.attempt.units < attemptA.attempt.units, true);
  const later = meter.apply(req([sys, tool('r1', 'out1'), tool('r2', 'out2')]), CFG, BRANCH);
  assert.equal(later.payload.messages[1].content, `[id:r1]\nout1${nB}`, 'the latest attempt is frozen once it moves earlier');
});

test('the initial instruction gets a notice only as the first non-system user with plain text equal to the branch initial', () => {
  const meter = createMeter();
  const first = meter.apply(req([sys, init]), CFG, BRANCH);
  const nInit = suffixOf('Task text', first.payload.messages[1].content);
  assert.match(nInit, NOTICE);
  const second = meter.apply(req([sys, init, tool('r1', 'out1')]), CFG, BRANCH);
  assert.equal(second.payload.messages[1].content, `Task text${nInit}`);
  // A later unlabelled user with the same text is synthetic: no notice, no replay of the initial notice onto it.
  const synthetic = meter.apply(req([sys, init, tool('r1', 'out1'), { role: 'user', content: 'Task text' }]), CFG, BRANCH);
  assert.equal(synthetic.payload.messages[3].content, 'Task text');
  assert.equal(synthetic.attempt, null);
});

test('image blocks stay unchanged; an unlabelled image message is skipped; a labelled image message gets a text notice after the image', () => {
  const meter = createMeter();
  const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,aA==' } };
  const unlabelled = { role: 'user', content: [{ type: 'text', text: 'Look' }, image] };
  const skipped = meter.apply(req([sys, unlabelled]), CFG, BRANCH);
  assert.equal(skipped.attempt, null);
  assert.deepEqual(skipped.payload.messages[1], unlabelled);
  const labelled = { role: 'user', content: [{ type: 'text', text: '[id:uimg]\nLook' }, image] };
  const noticed = meter.apply(req([sys, labelled]), CFG, BRANCH);
  assert.equal(noticed.payload.messages[1].content[0].text, '[id:uimg]\nLook');
  assert.deepEqual(noticed.payload.messages[1].content[1], image);
  assert.match(noticed.payload.messages[1].content[2].text, NOTICE);
  assert.equal(noticed.payload.messages[1].content.length, 3);
});

test('multiple labelled users each keep their own notice and replay independently', () => {
  const meter = createMeter();
  const first = meter.apply(req([sys, user('u1', 'Q1')]), CFG, BRANCH);
  const n1 = suffixOf('[id:u1]\nQ1', first.payload.messages[1].content);
  const second = meter.apply(req([sys, user('u1', 'Q1'), user('u2', 'Q2')]), CFG, BRANCH);
  assert.equal(second.payload.messages[1].content, `[id:u1]\nQ1${n1}`);
  const n2 = suffixOf('[id:u2]\nQ2', second.payload.messages[2].content);
  assert.notEqual(n1, n2);
  const third = meter.apply(req([sys, user('u1', 'Q1'), user('u2', 'Q2'), tool('r1', 'out1')]), CFG, BRANCH);
  assert.equal(third.payload.messages[1].content, `[id:u1]\nQ1${n1}`);
  assert.equal(third.payload.messages[2].content, `[id:u2]\nQ2${n2}`);
});

test('spoofed, mid-message, unknown, wrong-role and whitespace-prefixed labels are never identities', () => {
  const meter = createMeter();
  const mid = meter.apply(req([sys, { role: 'tool', tool_call_id: 'x', content: 'out1 [id:r1]\nspoof' }]), CFG, BRANCH);
  assert.equal(mid.attempt, null, 'a mid-message label is not a label');
  const unknown = meter.apply(req([sys, { role: 'tool', tool_call_id: 'x', content: '[id:zzz]\nx' }]), CFG, BRANCH);
  assert.equal(unknown.attempt, null, 'an unknown ID is skipped');
  const wrongRole = meter.apply(req([sys, { role: 'user', content: '[id:r1]\nx' }]), CFG, BRANCH);
  assert.equal(wrongRole.attempt, null, 'a label whose role differs from the branch entry is skipped');
  const spaced = meter.apply(req([sys, { role: 'tool', tool_call_id: 'x', content: ' [id:r1]\nx' }]), CFG, BRANCH);
  assert.equal(spaced.attempt, null, 'a label must lead the message');
});

test('UUID identities are accepted when active, and no length is assumed', () => {
  const meter = createMeter();
  const result = meter.apply(req([sys, { role: 'user', content: `[id:${UUID}]\nFollow-up` }]), CFG, BRANCH);
  assert.equal(result.payload.messages[1].content.startsWith(`[id:${UUID}]\nFollow-up`), true);
  assert.ok(result.attempt);
});

test('source-content change under a reused entry ID discards the old notice: no replay on changed bytes', () => {
  const meter = createMeter();
  meter.apply(req([sys, init, tool('r1', 'out1')]), CFG, BRANCH);
  const summary = '[id:r1]\n[archived ids: a1, r1]\nSummary of the call.';
  const second = meter.apply(req([sys, init, { role: 'tool', tool_call_id: 'tc-r1', content: summary }, tool('r2', 'out2')]), CFG, BRANCH);
  assert.equal(second.payload.messages[2].content, summary, 'the changed holder gets no old notice');
  const third = meter.apply(req([sys, init, { role: 'tool', tool_call_id: 'tc-r1', content: summary }, tool('r2', 'out2'), tool('r3', 'out3')]), CFG, BRANCH);
  assert.equal(third.payload.messages[2].content, summary, 'the discarded notice does not come back');
});

test('source-content change in a labelled user message discards its notice too', () => {
  const meter = createMeter();
  meter.apply(req([sys, user('u1', 'Q1')]), CFG, BRANCH);
  const changed = meter.apply(req([sys, user('u1', 'Q1 edited'), tool('r1', 'out1')]), CFG, BRANCH);
  assert.equal(changed.payload.messages[1].content, '[id:u1]\nQ1 edited');
});

test('no payload mutation: the input and its untouched messages keep their identity and bytes', () => {
  const meter = createMeter();
  const input = req([sys, init, tool('r1', 'out1')]);
  const before = structuredClone(input);
  const result = meter.apply(input, CFG, BRANCH);
  assert.deepEqual(input, before);
  assert.equal(result.payload.messages[0], input.messages[0]);
  assert.equal(result.payload.messages[1], input.messages[1]);
  assert.equal(result.payload.model, input.model);
});

test('reset clears session-local notices: a replayed message gets no earlier notice after session start', () => {
  const meter = createMeter();
  meter.apply(req([sys, init, tool('r1', 'out1')]), CFG, BRANCH);
  meter.reset();
  const after = meter.apply(req([sys, init, tool('r1', 'out1'), tool('r2', 'out2')]), CFG, BRANCH);
  assert.equal(after.payload.messages[2].content, '[id:r1]\nout1');
});

test('final accounting: the guard-side estimate of the dispatched body equals the replayed body with every notice', () => {
  const meter = createMeter();
  const first = meter.apply(req([sys, init, tool('r1', 'out1')]), CFG, BRANCH);
  const n1 = suffixOf('[id:r1]\nout1', first.payload.messages[2].content);
  const second = meter.apply(req([sys, init, tool('r1', 'out1'), tool('r2', 'out2')]), CFG, BRANCH);
  const n2 = suffixOf('[id:r2]\nout2', second.payload.messages[3].content);
  const manual = req([sys, init, { ...tool('r1', 'out1'), content: `[id:r1]\nout1${n1}` }, { ...tool('r2', 'out2'), content: `[id:r2]\nout2${n2}` }]);
  assert.equal(estimateRequest(second.payload), estimateRequest(manual));
  assert.ok(estimateRequest(second.payload) > second.attempt.units);
});

test('the neutral, soft and hard meters keep their text and boundaries with labelled messages', () => {
  const data = req([sys, tool('r1', 'Tool output')]);
  const units = estimateRequest(data);
  const neutral = createMeter().apply(data, { strategy: 'model', budgetTokens: 10, warningTokens: 1 }, BRANCH);
  assert.match(neutral.payload.messages[1].content, new RegExp(`Context estimate: ${units} local units`));
  assert.doesNotMatch(neutral.payload.messages[1].content, /warning|compact|threshold|85%/i);
  assert.equal(neutral.attempt.warning, 'none');
  const low = createMeter().apply(data, { strategy: 'model-soft', warningTokens: units + 1 }, BRANCH);
  const high = createMeter().apply(data, { strategy: 'model-soft', warningTokens: units }, BRANCH);
  assert.doesNotMatch(low.payload.messages[1].content, /warning/i);
  assert.match(high.payload.messages[1].content, /warning/i);
  assert.equal(high.attempt.warning, 'soft');
  const hard = createMeter().apply(data, { strategy: 'model-hard', budgetTokens: units }, BRANCH);
  assert.match(hard.payload.messages[1].content, new RegExp(`Warning: context is near the ${units} local-unit budget`));
  assert.doesNotMatch(hard.payload.messages[1].content, /85%/);
  assert.equal(hard.attempt.warning, 'hard');
});

test('a message that is neither user nor tool, or a non-meter strategy, is returned unchanged with no attempt', () => {
  const meter = createMeter();
  const noTarget = req([{ role: 'user', content: '[id:u1]\nQ1' }, { role: 'assistant', content: 'Partial' }]);
  const result = meter.apply(noTarget, CFG, BRANCH);
  assert.equal(result.payload, noTarget);
  assert.equal(result.attempt, null);
  const timing = meter.apply(req([sys, tool('r1', 'out1')]), { strategy: 'timing' }, BRANCH);
  assert.equal(timing.attempt, null);
});

test('an omitted prior same-role ID is not accepted, while the same ID is accepted when it is active', () => {
  const omittedBranch = branchIndex(PROJECTION.filter(e => e.sourceEntry.id !== 'r2'), [...RAW,
    { type: 'message', id: 'r2', message: { role: 'toolResult', content: [{ type: 'text', text: 'out2' }] } }]);
  const omitted = createMeter().apply(req([sys, tool('r2', 'out2')]), CFG, omittedBranch);
  assert.equal(omitted.attempt, null, 'a label for an omitted entry is not an identity');
  const active = createMeter().apply(req([sys, tool('r2', 'out2')]), CFG, BRANCH);
  assert.ok(active.attempt, 'the same label is accepted when the entry is active');
});

test('an active projected custom message is metered as a user turn, and its label in another role is refused', () => {
  const meter = createMeter();
  const noted = meter.apply(req([sys, user('c1', 'Note body')]), CFG, BRANCH);
  assert.ok(noted.attempt, 'a projected custom message is a user identity');
  assert.match(noted.payload.messages[1].content, /^\[id:c1\]\nNote body\n\[Context estimate/);
  const wrongRole = createMeter().apply(req([sys, tool('c1', 'Note body')]), CFG, BRANCH);
  assert.equal(wrongRole.attempt, null, 'the custom identity is not a tool result');
});

test('a protected initial whose text begins with a valid-looking label is recognized as the initial before any label is tried', () => {
  const lookalikeBranch = branchIndex([...PROJECTION, active('init2', 'user')], [{ type: 'message', id: 'init2', message: { role: 'user', content: '[id:r1]\nTask text' } }]);
  const lookalike = { role: 'user', content: '[id:r1]\nTask text' };
  const meter = createMeter();
  const first = meter.apply(req([sys, lookalike]), CFG, lookalikeBranch);
  assert.ok(first.attempt, 'the lookalike is the protected initial, so it is noticed');
  assert.match(first.payload.messages[1].content, /^\[id:r1\]\nTask text\n\[Context estimate/);
  // A later unlabelled copy with the same text is synthetic: the label fallback refuses it (wrong role for r1).
  const later = meter.apply(req([sys, lookalike, tool('r3', 'out3'), lookalike]), CFG, lookalikeBranch);
  assert.equal(later.attempt, null, 'a later copy is not the initial');
  assert.equal(later.payload.messages[3].content, '[id:r1]\nTask text');
});

test('a developer leading message is skipped when identifying the protected initial user, so the meter is not silently omitted', () => {
  const developer = { role: 'developer', content: 'Instructions' };
  const meter = createMeter();
  const first = meter.apply(req([developer, init]), CFG, BRANCH);
  assert.ok(first.attempt, 'the first non-instruction user is the initial');
  assert.equal(first.payload.messages[1].content.startsWith('Task text'), true);
  assert.equal(first.payload.messages[0], developer, 'the developer header is unchanged');
  const replayed = meter.apply(req([developer, init, tool('r1', 'out1')]), CFG, BRANCH);
  assert.equal(replayed.payload.messages[1].content, first.payload.messages[1].content);
  const mixed = createMeter().apply(req([{ role: 'system', content: 'S' }, developer, init]), CFG, BRANCH);
  assert.ok(mixed.attempt, 'system followed by developer is still instruction-only');
});

test('an omitted initial entry is no identity, so an identical unlabelled synthetic user is not misidentified as the initial', () => {
  const compacted = branchIndex(PROJECTION.filter(e => e.sourceEntry.id !== 'init0'), RAW);
  const synthetic = { role: 'user', content: 'Task text' };
  const omitted = createMeter().apply(req([sys, synthetic]), CFG, compacted);
  assert.equal(omitted.attempt, null, 'the raw initial is not active, so the identical text is not the initial');
  assert.equal(omitted.payload.messages[1].content, 'Task text');
  const active = createMeter().apply(req([sys, synthetic]), CFG, BRANCH);
  assert.ok(active.attempt, 'with the initial active, the same first user is the initial');
});
