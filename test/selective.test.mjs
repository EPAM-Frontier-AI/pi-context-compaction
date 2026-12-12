import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectRange } from '../selective.mjs';

const e = (id, message) => ({ sourceEntry: { id, type: 'message', message }, messages: [message] });
const entries = [e('u0', { role: 'user', content: 'original' }),
  e('a1', { role: 'assistant', content: [{ type: 'toolCall', id: 'tc', name: 'read', arguments: {} }] }),
  e('r1', { role: 'toolResult', toolCallId: 'tc', content: [{ type: 'text', text: 'data' }] }),
  e('a2', { role: 'assistant', content: [{ type: 'text', text: 'next' }] }),
  e('u1', { role: 'user', content: 'follow-up' }),
  e('a3', { role: 'assistant', content: [{ type: 'toolCall', id: 'tc3', name: 'read', arguments: {} }, { type: 'toolCall', id: 'tc4', name: 'read', arguments: {} }] }),
  e('r3', { role: 'toolResult', toolCallId: 'tc3', content: [{ type: 'text', text: 'one' }] }),
  e('r4', { role: 'toolResult', toolCallId: 'tc4', content: [{ type: 'text', text: 'two' }] }),
  e('a4', { role: 'assistant', content: [{ type: 'text', text: 'done' }] })];

test('a range is bounded by labelled messages and covers the model\'s own turns between them', () => {
  assert.deepEqual(selectRange(entries, 'r1', 'u1', 'u0'), ['a1', 'r1', 'a2', 'u1'], 'the call of a starting tool result comes with it, and the turn in between');
  assert.deepEqual(selectRange(entries, 'u1', 'r4', 'u0'), ['u1', 'a3', 'r3', 'r4']);
  assert.deepEqual(selectRange(entries, 'r1', 'r1', 'u0'), ['a1', 'r1'], 'a tool result alone is its whole pair');
});

test('endpoints must be labelled messages: a model turn is never an endpoint, the initial instruction stays, tool pairs stay whole', () => {
  for (const [start, end] of [['a1', 'r1'], ['r1', 'a2'], ['u1', 'a4'], ['u0', 'r1'], ['u1', 'r1'], ['missing', 'u1'], ['r3', 'r3']]) {
    assert.throws(() => selectRange(entries, start, end, 'u0'), undefined, `${start}..${end}`);
  }
  assert.deepEqual(selectRange(entries, 'r3', 'r4', 'u0'), ['a3', 'r3', 'r4'], 'both results of one turn selected');
  assert.deepEqual(selectRange(entries, 'r4', 'r4', 'u0'), ['a3', 'r3', 'r4'], 'the last result reaches back to its call, which brings the whole turn');
});
