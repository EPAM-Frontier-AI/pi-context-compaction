import { test } from 'node:test';
import assert from 'node:assert/strict';
import { addMeter } from '../meter.mjs';

const payload = () => ({ model: 'example', messages: [
  { role: 'system', content: 'System' },
  { role: 'assistant', content: null, tool_calls: [{ id: 'tc', type: 'function', function: { name: 'read', arguments: '{}' } }] },
  { role: 'tool', tool_call_id: 'tc', content: 'Tool output' },
] });

test('adds a neutral meter to the final tool result without adding a user turn or mutating the input', () => {
  const original = payload(); const before = structuredClone(original);
  const expectedUnits = Math.ceil(Buffer.byteLength(JSON.stringify(original), 'utf8') / 4);
  const result = addMeter(original, { strategy: 'model', budgetTokens: 10, warningTokens: 1 });
  assert.deepEqual(original, before);
  assert.deepEqual(result.messages.map(m => m.role), ['system', 'assistant', 'tool']);
  assert.deepEqual(result.messages.slice(0, -1), before.messages.slice(0, -1));
  assert.equal(result.messages.at(-1).tool_call_id, 'tc');
  assert.match(result.messages.at(-1).content, new RegExp(`Context estimate: ${expectedUnits} local units`));
  assert.doesNotMatch(result.messages.at(-1).content, /warning|compact|threshold|85%/i);
});

test('adds only strategy-specific warning at its configured boundary', () => {
  const data = payload(); const units = Math.ceil(Buffer.byteLength(JSON.stringify(data), 'utf8') / 4);
  const low = addMeter(data, { strategy: 'model-soft', warningTokens: units + 1 }).messages.at(-1).content;
  const high = addMeter(data, { strategy: 'model-soft', warningTokens: units }).messages.at(-1).content;
  const hard = addMeter(data, { strategy: 'model-hard', budgetTokens: units }).messages.at(-1).content;
  assert.doesNotMatch(low, /warning/i);
  assert.match(high, /warning/i);
  assert.match(hard, new RegExp(`Warning: context is near the ${units} local-unit budget`));
  assert.doesNotMatch(hard, /85%/);
});

test('preserves image blocks and avoids modifying an earlier message when the last is not user or tool', () => {
  const image = { type: 'image_url', image_url: { url: 'data:image/png;base64,aA==' } };
  const input = { model: 'example', messages: [{ role: 'user', content: [{ type: 'text', text: 'Task' }, image] }] };
  const result = addMeter(input, { strategy: 'model' });
  assert.deepEqual(result.messages[0].content.slice(0, 2), input.messages[0].content);
  assert.equal(input.messages[0].content.length, 2);
  const noTarget = { model: 'example', messages: [{ role: 'user', content: 'Task' }, { role: 'assistant', content: 'Partial' }] };
  assert.equal(addMeter(noTarget, { strategy: 'model' }), noTarget);
});
