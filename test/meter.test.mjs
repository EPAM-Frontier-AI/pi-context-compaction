import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createMeter, stripMeter } from '../meter.mjs';

// The meter works on Pi's own messages and the session entry id of each, so it behaves the same on every provider.
const CFG = { strategy: 'model', warnAtTokens: 1000 };
const SOFT = { strategy: 'model-soft', warnAtTokens: 1000 };
const user = text => ({ role: 'user', content: text });
const result = (id, text) => ({ role: 'toolResult', toolCallId: `tc-${id}`, content: [{ type: 'text', text }] });
const NOTICE = /^\n\[Context estimate: (\d+) tokens before this notice\.\]$/;
const last = message => message.content.at(-1).text;

test('the final message gets a notice in tokens; earlier ones get none until they have a successor', () => {
  const meter = createMeter();
  const { messages, attempt } = meter.apply([user('task'), result('r1', 'out1')], ['u0', 'r1'], CFG, 500);
  assert.match(last(messages[1]), NOTICE);
  assert.equal(last(messages[1]).match(NOTICE)[1], '500');
  assert.deepEqual(messages[0], user('task'), 'only the final message changes');
  assert.deepEqual(attempt, { strategy: 'model', tokens: 500, unit: 'tokens', warning: 'none' });
});

test('a noticed message replays its notice byte-identically while its content is unchanged', () => {
  const meter = createMeter();
  const first = meter.apply([user('task'), result('r1', 'out1')], ['u0', 'r1'], CFG, 500).messages;
  const second = meter.apply([user('task'), result('r1', 'out1'), result('r2', 'out2')], ['u0', 'r1', 'r2'], CFG, 700).messages;
  assert.deepEqual(second[1], first[1]);
  assert.equal(last(second[2]).match(NOTICE)[1], '700');
  const third = meter.apply([user('task'), result('r1', 'out1'), result('r2', 'out2'), result('r3', 'out3')], ['u0', 'r1', 'r2', 'r3'], CFG, 900).messages;
  assert.deepEqual(third[1], first[1]);
  assert.deepEqual(third[2], second[2]);
});

test('a changed message or an id that left the context loses its notice', () => {
  const meter = createMeter();
  meter.apply([user('task'), result('r1', 'out1')], ['u0', 'r1'], CFG, 500);
  const changed = meter.apply([user('task'), result('r1', 'EDITED'), result('r2', 'out2')], ['u0', 'r1', 'r2'], CFG, 600).messages;
  assert.deepEqual(changed[1], result('r1', 'EDITED'), 'no replay on changed bytes');
  const gone = meter.apply([user('task'), result('r2', 'out2'), result('r3', 'out3')], ['u0', 'r2', 'r3'], CFG, 650).messages;
  assert.ok(!NOTICE.test(last(gone[0])) && gone[0].role === 'user');
});

test('string content gets the notice as a second text block; image and other blocks stay as they are', () => {
  const meter = createMeter();
  const image = { type: 'image', data: 'AAAA', mimeType: 'image/png' };
  const out = meter.apply([user('task'), { role: 'toolResult', toolCallId: 'x', content: [image, { type: 'text', text: 'caption' }] }], ['u0', 'r1'], CFG, 10).messages;
  assert.deepEqual(out[1].content.slice(0, 2), [image, { type: 'text', text: 'caption' }]);
  assert.match(last(out[1]), NOTICE);
  const first = createMeter().apply([user('only the task')], ['u0'], CFG, 10).messages[0];
  assert.deepEqual(first.content[0], { type: 'text', text: 'only the task' });
  assert.match(last(first), NOTICE);
});

test('model-soft warns at warnAtTokens and model never does; both name the unit', () => {
  const at = (config, tokens) => createMeter().apply([user('task')], ['u0'], config, tokens);
  assert.equal(at(SOFT, 999).attempt.warning, 'none');
  assert.equal(at(SOFT, 1000).attempt.warning, 'soft');
  assert.match(last(at(SOFT, 1000).messages[0]), /Warning: context passed the 1000-token warning level; consider collapse_context/);
  assert.equal(at(CFG, 5000).attempt.warning, 'none');
  assert.doesNotMatch(last(at(CFG, 5000).messages[0]), /Warning/);
  assert.equal(at({ ...SOFT, warnAtTokens: 0 }, 5000).attempt.warning, 'none', '0 switches the warning off');
});

test('an unknown size adds no new notice but still replays earlier ones; other strategies and roles change nothing', () => {
  const meter = createMeter();
  const first = meter.apply([user('task'), result('r1', 'out1')], ['u0', 'r1'], CFG, 500).messages;
  const next = meter.apply([user('task'), result('r1', 'out1'), result('r2', 'out2')], ['u0', 'r1', 'r2'], CFG, null);
  assert.deepEqual(next.messages[1], first[1]);
  assert.equal(next.attempt, null);
  assert.deepEqual(next.messages[2], result('r2', 'out2'));
  const input = [user('task')];
  assert.equal(createMeter().apply(input, ['u0'], { strategy: 'off' }, 10).messages, input);
  const assistant = [user('task'), { role: 'assistant', content: [{ type: 'text', text: 'hi' }] }];
  assert.equal(createMeter().apply(assistant, ['u0', 'a1'], CFG, 10).attempt, null);
});

test('the input is never mutated, and reset forgets every notice', () => {
  const meter = createMeter();
  const input = [user('task'), result('r1', 'out1')];
  const before = JSON.stringify(input);
  meter.apply(input, ['u0', 'r1'], CFG, 500);
  assert.equal(JSON.stringify(input), before);
  meter.reset();
  const out = meter.apply([...input, result('r2', 'out2')], ['u0', 'r1', 'r2'], CFG, 600).messages;
  assert.deepEqual(out[1], input[1], 'nothing to replay after reset');
});

test('stripMeter removes only a trailing notice block', () => {
  const meter = createMeter();
  const noticed = meter.apply([user('task'), result('r1', 'out1')], ['u0', 'r1'], CFG, 500).messages;
  assert.deepEqual(stripMeter(noticed)[1], result('r1', 'out1'));
  const lookalike = { role: 'user', content: [{ type: 'text', text: 'keep' }, { type: 'text', text: 'not a notice [Context estimate: 5 tokens before this notice.]' }] };
  assert.deepEqual(stripMeter([lookalike])[0], lookalike);
});
