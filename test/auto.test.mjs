import { test } from 'node:test';
import assert from 'node:assert/strict';
import { planAutoCompaction } from '../auto.mjs';
const e = (id, message) => ({ sourceEntry: { id, type: 'message', message }, messages: [message] });
const user = id => e(id, { role: 'user', content: id });
const assistant = (id, calls = []) => e(id, { role: 'assistant', content: calls.map(x => ({ type: 'toolCall', id: x })) });
const result = (id, call) => e(id, { role: 'toolResult', toolCallId: call, content: [{ type: 'text', text: id }] });

test('auto summary keeps the last ten events and expands to keep a complete split tool batch', () => {
  const entries = [user('initial'), user('old'), assistant('a', ['x', 'y']), result('rx', 'x'), result('ry', 'y'),
    ...Array.from({ length: 9 }, (_, i) => user(`new-${i}`))];
  const plan = planAutoCompaction(entries, 'initial', 10);
  assert.equal(plan.firstKeptEntryId, 'a');
  assert.deepEqual(plan.prefix.map(e => e.sourceEntry.id), ['old']);
  assert.ok(plan.retained.includes('a') && plan.retained.includes('rx') && plan.retained.includes('ry'));
});

test('an earlier compaction checkpoint remains part of the next summary prefix', () => {
  const checkpoint = { sourceEntry: { id: 'old-compact', type: 'compaction' }, messages: [
    { role: 'system', content: 'system' }, { role: 'compactionSummary', summary: 'prior state' },
  ] };
  const entries = [checkpoint, user('old'), ...Array.from({ length: 10 }, (_, i) => user(`new-${i}`))];
  const plan = planAutoCompaction(entries, 'initial-outside-projection', 10);
  assert.ok(plan.prefix.some(x => x.sourceEntry.id === 'old-compact'));
  assert.equal(plan.firstKeptEntryId, 'new-0');
});

test('auto summary refuses missing call pairs and insufficient eligible history', () => {
  const orphan = [user('initial'), user('old'), result('orphan', 'x'), ...Array.from({ length: 9 }, (_, i) => user(`new-${i}`))];
  assert.throws(() => planAutoCompaction(orphan, 'initial', 10));
  assert.equal(planAutoCompaction([user('initial'), user('new')], 'initial', 10), null);
});
