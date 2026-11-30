import { test } from 'node:test';
import assert from 'node:assert/strict';
import { selectRange, catalogPage } from '../selective.mjs';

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

test('catalog pages reach older events without overlaps and reject unknown cursors', () => {
  const all = Array.from({ length: 7 }, (_, i) => e(`u${i}`, { role: 'user', content: `${i}` }));
  const first = catalogPage(all, undefined, 3);
  assert.deepEqual(first.items.map(x => x.sourceEntry.id), ['u4', 'u5', 'u6']);
  const second = catalogPage(all, first.nextBefore, 3);
  assert.deepEqual(second.items.map(x => x.sourceEntry.id), ['u1', 'u2', 'u3']);
  assert.deepEqual(catalogPage(all, second.nextBefore, 3).items.map(x => x.sourceEntry.id), ['u0']);
  assert.throws(() => catalogPage(all, 'missing', 3));
});
