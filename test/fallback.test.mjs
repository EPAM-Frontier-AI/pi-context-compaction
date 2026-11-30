import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oldestEviction } from '../fallback.mjs';

const entry = (id, message) => ({ sourceEntry: { id, type: 'message', message }, messages: [message] });
const user = id => entry(id, { role: 'user', content: id });
const assistant = (id, calls = []) => entry(id, { role: 'assistant', content: calls.map(x => ({ type: 'toolCall', id: x })) });
const result = (id, call) => entry(id, { role: 'toolResult', toolCallId: call, content: [{ type: 'text', text: id }] });

test('evicts the oldest complete tool batch without dropping the initial instruction or recent events', () => {
  const entries = [user('initial'), assistant('a', ['x', 'y']), result('x-result', 'x'), result('y-result', 'y'),
    ...Array.from({ length: 10 }, (_, n) => user(`recent-${n}`))];
  assert.deepEqual(oldestEviction(entries, 'initial', 10), ['a', 'x-result', 'y-result']);
});

test('refuses partial or protected tool batches and selects another safe old event', () => {
  const entries = [user('initial'), assistant('a', ['x', 'y']), result('x-result', 'x'), user('old'),
    ...Array.from({ length: 10 }, (_, n) => user(`recent-${n}`))];
  assert.deepEqual(oldestEviction(entries, 'initial', 10), ['old']);
  assert.equal(oldestEviction([user('initial'), assistant('a', ['x']), result('r', 'x')], 'initial', 2), null);
});
