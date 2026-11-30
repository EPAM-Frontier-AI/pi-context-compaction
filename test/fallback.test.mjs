import { test } from 'node:test';
import assert from 'node:assert/strict';
import { oldestEviction, newestActiveGroupSize, pairingProblem } from '../fallback.mjs';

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

test('the protected newest group is the last event, or the last assistant call batch with all its results', () => {
  const batch = [user('initial'), assistant('a', ['x', 'y']), result('x-result', 'x'), result('y-result', 'y')];
  assert.equal(newestActiveGroupSize([...batch, user('latest')]), 4, 'the batch and the later non-tool message are protected together');
  assert.equal(newestActiveGroupSize(batch), 3, 'the assistant call batch and its two results');
  assert.equal(newestActiveGroupSize([user('initial'), assistant('text-only')]), 1);
  assert.equal(newestActiveGroupSize([]), 0);
});

test('overflow eviction protects the initial instruction and the newest group rather than the last ten events', () => {
  const entries = [user('initial'), user('u1'), user('u2'), user('u3')];
  assert.equal(oldestEviction(entries, 'initial', 10), null, 'the retained-ten rule would protect every event');
  assert.deepEqual(oldestEviction(entries, 'initial', newestActiveGroupSize(entries)), ['u1']);
  const batch = [user('initial'), assistant('a', ['x']), result('x-result', 'x')];
  assert.equal(oldestEviction(batch, 'initial', newestActiveGroupSize(batch)), null, 'the only older event is the protected instruction');
});

test('a later non-tool message never leaves the newest batch unprotected, including results that are not adjacent', () => {
  const mixed = [user('initial'), assistant('a', ['x', 'y']), result('x-result', 'x'), entry('note', { role: 'custom', content: 'note' }, 'custom_message'), result('y-result', 'y')];
  assert.equal(newestActiveGroupSize(mixed), 4, 'every result of the batch is inside the protected group');
  assert.equal(oldestEviction(mixed, 'initial', newestActiveGroupSize(mixed)), null);
});

test('native pairing is strict: an unanswered call, orphan result or duplicate id is an unsafe projection', () => {
  assert.equal(pairingProblem([user('initial'), assistant('a', ['x']), result('x-result', 'x')]), null);
  assert.equal(pairingProblem([user('initial'), assistant('a', ['x'])]), 'unanswered-call');
  assert.equal(pairingProblem([user('initial'), result('orphan', 'x')]), 'orphan-result');
  assert.equal(pairingProblem([user('initial'), assistant('a', ['x']), assistant('b', ['x'])]), 'duplicate-call');
  assert.equal(pairingProblem([user('initial'), assistant('a', ['x']), result('r1', 'x'), result('r2', 'x')]), 'duplicate-result');
});
