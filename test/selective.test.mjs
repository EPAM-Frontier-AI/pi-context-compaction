import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectRange } from '../selective.mjs';

const e = (id, message) => ({ sourceEntry: { id, type: 'message', message }, messages: [message] });
const entries = [e('u0', { role: 'user', content: 'original' }),
  e('a1', { role: 'assistant', content: [{ type: 'toolCall', id: 'tc', name: 'read', arguments: {} }] }),
  e('r1', { role: 'toolResult', toolCallId: 'tc', content: [{ type: 'text', text: 'data' }] }),
  e('a2', { role: 'assistant', content: [{ type: 'text', text: 'next' }] })];

test('range selection preserves initial instruction and complete tool pairs', () => {
  assert.deepEqual(selectRange(entries, 'a1', 'r1', 'u0'), ['a1', 'r1']);
  for (const [start, end] of [['u0', 'r1'], ['a1', 'a1'], ['r1', 'a2'], ['a2', 'a1'], ['missing', 'a2']]) {
    assert.throws(() => selectRange(entries, start, end, 'u0'));
  }
});
