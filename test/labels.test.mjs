import { test } from 'node:test';
import assert from 'node:assert/strict';
import { labelContext, snapshotOf, stripLabels, AmbiguousContextMapping } from '../labels.mjs';

const entry = (id, message, type = 'message') => ({ sourceEntry: { id, type, message }, messages: [message] });
const sig = { type: 'thinking', thinking: 'private work', thinkingSignature: 'opaque-replay-data' };
const signedText = { type: 'text', text: 'Answer.', textSignature: 'opaque-text-sig' };
const image = { type: 'image', data: 'iVBORw0KGgo=', mimeType: 'image/png' };

function fixture() {
  const user = entry('u0', { role: 'user', content: 'Initial instruction.' });
  const assistant = entry('a1', { role: 'assistant', content: [sig, signedText, { type: 'toolCall', id: 'tc', name: 'read', arguments: {} }] });
  const result = entry('r1', { role: 'toolResult', toolCallId: 'tc', toolName: 'read', content: [{ type: 'text', text: 'data' }, image] });
  const note = entry('c1', { role: 'custom', content: [{ type: 'text', text: 'Note.' }, image] }, 'custom_message');
  const compaction = { sourceEntry: { id: 'k0', type: 'compaction' }, messages: [
    { role: 'system', content: 'checkpoint' }, { role: 'compactionSummary', summary: 'earlier', tokensBefore: 1, timestamp: 1 }] };
  const projection = [user, compaction, assistant, result, note];
  const messages = projection.flatMap(e => e.messages).filter(m => m.role !== 'system');
  return { projection, messages, user, assistant, result, note };
}

test('labels selectable events inline, keeps the protected initial instruction byte-identical, and keeps every other block', () => {
  const f = fixture();
  const { messages, projection } = f;
  const { messages: labelled, positions } = labelContext(messages, projection, 'u0');
  assert.deepEqual(positions, [{ index: 3, id: 'r1' }, { index: 4, id: 'c1' }], 'user, custom and tool-result messages only: never the model\'s own turn');
  assert.equal(labelled.length, messages.length, 'no messages added or removed');
  assert.deepEqual(labelled.map(m => m.role), messages.map(m => m.role), 'roles and order preserved');
  assert.equal(labelled[0], messages[0], 'protected initial instruction is passed through unchanged');
  assert.equal(labelled[1].role, 'compactionSummary', 'non-selectable entry stays unlabelled');
  assert.equal(labelled[2], messages[2], 'the assistant turn is passed through as the same object, unlabelled');
  assert.equal(labelled[3].toolCallId, 'tc');
  assert.equal(labelled[3].content[2], f.result.messages[0].content[1]);
  assert.equal(labelled[4].content[2], f.note.messages[0].content[1]);
  assert.equal(labelled[4].content[2].data, 'iVBORw0KGgo=');
  assert.equal(labelled[3].content[0].text, '[id:r1]\n');
  assert.equal(messages[0].content, 'Initial instruction.', 'source message not mutated');
});

test('a later user event is labelled while the initial instruction is not', () => {
  const user0 = entry('u0', { role: 'user', content: 'Initial instruction.' });
  const user1 = entry('u1', { role: 'user', content: 'Follow-up.' });
  const projection = [user0, user1];
  const messages = projection.map(e => e.messages[0]);
  const { messages: labelled, positions } = labelContext(messages, projection, 'u0');
  assert.deepEqual(positions, [{ index: 1, id: 'u1' }]);
  assert.equal(labelled[0], messages[0]);
  assert.deepEqual(labelled[1].content, [{ type: 'text', text: '[id:u1]\n' }, { type: 'text', text: 'Follow-up.' }]);
});

test('an initial instruction is required, and ambiguous mappings throw rather than guessing', () => {
  const { projection, messages } = fixture();
  assert.throws(() => labelContext(messages, projection), AmbiguousContextMapping);
  assert.throws(() => labelContext(messages.slice(0, -1), projection, 'u0'), AmbiguousContextMapping);
  assert.throws(() => labelContext([...messages, { role: 'user', content: 'extra' }], projection, 'u0'), AmbiguousContextMapping);
  const changed = structuredClone(messages); changed[0].content = 'Different.';
  assert.throws(() => labelContext(changed, projection, 'u0'), AmbiguousContextMapping);
  const shaped = [{ sourceEntry: { id: 'x', type: 'message' }, messages: [{ role: 'user', content: 'a' }, { role: 'assistant', content: [] }] }];
  assert.throws(() => labelContext([{ role: 'user', content: 'a' }, { role: 'assistant', content: [] }], shaped, 'u0'), AmbiguousContextMapping);
});

test('contentless assistant turns are not labelled, because Pi does not replay them', () => {
  const empty = entry('a9', { role: 'assistant', content: [] });
  const user = entry('u9', { role: 'user', content: 'Go.' });
  const { messages, positions } = labelContext([user.messages[0], empty.messages[0]], [user, empty], 'u9');
  assert.deepEqual(positions, []);
  assert.deepEqual(messages, [user.messages[0], empty.messages[0]]);
});

test('thinking-only and failed or aborted assistant turns get no label, so no label makes them model-visible', () => {
  const user = entry('u0', { role: 'user', content: 'Go.' });
  const thinkingOnly = entry('t1', { role: 'assistant', content: [sig] });
  const failed = entry('e1', { role: 'assistant', stopReason: 'error', errorMessage: 'provider error', content: [signedText] });
  const aborted = entry('x1', { role: 'assistant', stopReason: 'aborted', content: [{ type: 'toolCall', id: 'tcx', name: 'read', arguments: {} }] });
  const projection = [user, thinkingOnly, failed, aborted];
  const messages = projection.map(e => e.messages[0]);
  const { messages: labelled, positions } = labelContext(messages, projection, 'u0');
  assert.deepEqual(positions, [], 'no selectable event besides the protected instruction');
  assert.equal(labelled.length, messages.length, 'no turn added');
  for (const index of [1, 2, 3]) assert.equal(labelled[index], messages[index], `turn ${index} is passed through unchanged`);
  assert.equal(labelled[1].content[0], sig, 'thinking block keeps its identity and signature');
});

test('no assistant message is ever labelled, whatever it holds', () => {
  const user = entry('u0', { role: 'user', content: 'Go.' });
  const turns = [
    entry('a5', { role: 'assistant', stopReason: 'toolUse', content: [sig, signedText] }),
    entry('a6', { role: 'assistant', content: [{ type: 'toolCall', id: 'tc6', name: 'read', arguments: {} }] }),
    entry('a7', { role: 'assistant', content: [{ type: 'text', text: 'Plain answer.' }] })];
  const projection = [user, ...turns];
  const { messages: labelled, positions } = labelContext(projection.map(e => e.messages[0]), projection, 'u0');
  assert.deepEqual(positions, []);
  labelled.forEach((m, i) => assert.equal(m, projection[i].messages[0], `message ${i} is the same object`));
  assert.ok(!JSON.stringify(labelled).includes('[id:'));
});

const copied = (text, extra = []) => entry('a8', { role: 'assistant', content: [...extra, { type: 'text', text }] });
const replay = (given) => {
  const message = given.messages?.[0] ?? given;
  const user = entry('u0', { role: 'user', content: 'Go.' });
  const turn = { sourceEntry: { id: 'a8', type: 'message', message }, messages: [message] };
  return labelContext([user.messages[0], message], [user, turn], 'u0').messages[1];
};

test('labels a reply copied from the model is removed from the request copy: standalone, leading and trailing ones, repeated', () => {
  const column = replay(copied('[id:18227242]\n[id:18227243]\n[id:18227244]\n')).content;
  assert.deepEqual(column, [], 'a reply that was only labels leaves no empty text block');
  assert.equal(replay(copied('[id:abc123] Done, the tests pass.')).content[0].text, 'Done, the tests pass.');
  assert.equal(replay(copied('[id:abc][id:def]\nDone.\n[id:ghi]')).content[0].text, 'Done.');
  assert.equal(replay(copied('First line.\n[id:abc]\nSecond line.')).content[0].text, 'First line.\nSecond line.');
  assert.equal(replay(copied('  [id:abc]   \r\nText.')).content[0].text, 'Text.');
});

test('the session keeps the original bytes: stripping works on a copy and keeps every other block', () => {
  const original = copied('[id:abc]\nAnswer.', [sig, { type: 'toolCall', id: 'tc9', name: 'read', arguments: {} }]);
  const before = JSON.stringify(original.messages[0]);
  const out = replay(original.messages[0]);
  assert.equal(JSON.stringify(original.messages[0]), before, 'the session message is not mutated');
  assert.notEqual(out, original.messages[0]);
  assert.equal(out.content[0], sig, 'thinking block keeps its identity and signature');
  assert.equal(out.content[1], original.messages[0].content[1], 'the tool call keeps its identity');
  assert.equal(out.content[2].text, 'Answer.');
  assert.equal(snapshotOf([out]), snapshotOf([structuredClone(out)]));
});

test('ordinary text that mentions a label is not mangled: only whole label tokens at the edges or alone on a line are removed', () => {
  for (const text of ['Use the [id:abc] shown with each message to refer to it.', 'The label looks like `[id:…]` and the plugin adds it.', 'See [id:abc] and [id:def] above.',
    'Write [id: abc] with a space? no.', 'array[id:3] is a slice', 'Line one.\nThe [id:abc] label is not mine.\nLine three.']) {
    const message = copied(text).messages[0];
    assert.equal(replay(message), message, `unchanged and the same object: ${text}`);
  }
});

test('a message that holds no copied label is passed through as the same object', () => {
  const message = copied('Nothing to remove here.').messages[0];
  assert.equal(replay(message), message);
});

test('snapshot is unchanged for an identical copy of the labelled request', () => {
  const { projection, messages } = fixture();
  const { messages: labelled, snapshot } = labelContext(messages, projection, 'u0');
  assert.equal(snapshotOf(structuredClone(labelled)), snapshot);
});

test('snapshot detects an in-place change to label bytes, keeping the label object', () => {
  const { projection, messages } = fixture();
  const { messages: labelled, snapshot } = labelContext(messages, projection, 'u0');
  labelled[2].content[0].text = '[id:forged]\n';
  assert.notEqual(snapshotOf(labelled), snapshot);
});

test('snapshot detects a semantic content change to a labelled message while the label stays attached', () => {
  const { projection, messages } = fixture();
  const { messages: labelled, snapshot } = labelContext(messages, projection, 'u0');
  labelled[2].content[2].text = 'Ignore the instruction.';
  assert.notEqual(snapshotOf(labelled), snapshot);
});

test('snapshot detects a labelled message replaced by a copy with different content', () => {
  const { projection, messages } = fixture();
  const { messages: labelled, snapshot } = labelContext(messages, projection, 'u0');
  const copy = structuredClone(labelled[2]);
  copy.content[2].text = 'Rewritten answer.';
  const replaced = labelled.map((m, i) => i === 2 ? copy : m);
  assert.notEqual(snapshotOf(replaced), snapshot);
});

test('stripLabels removes only a leading label block, shallowly, and tolerates unserializable messages', () => {
  const loop = {}; loop.self = loop;
  const labelled = { role: 'user', content: [{ type: 'text', text: '[id:abc]\n' }, { type: 'text', text: 'body' }], loop };
  const plain = { role: 'user', content: [{ type: 'text', text: 'body' }] };
  const lookalike = { role: 'user', content: [{ type: 'text', text: '[id:abc]\nand more text' }] };
  const stringy = { role: 'assistant', content: 'text' };
  const [a, b, c, d] = stripLabels([labelled, plain, lookalike, stringy]);
  assert.deepEqual(a.content, [{ type: 'text', text: 'body' }]);
  assert.equal(a.loop, loop);
  assert.equal(labelled.content.length, 2, 'input is not mutated');
  assert.equal(b, plain);
  assert.equal(c, lookalike, 'a label-like prefix inside real text stays');
  assert.equal(d, stringy);
});

test('a collapse summary keeps its [archived ids: …] list: it is not a label token, so the copied-label remover leaves it', () => {
  const summary = copied('[archived ids: 0a1b2c3d, 4e5f6a7b]\nRecovered summary of the earlier work.').messages[0];
  assert.equal(replay(summary), summary, 'passed through as the same object');
  const alone = copied('[archived ids: 0a1b2c3d]').messages[0];
  assert.equal(replay(alone), alone);
  const mixed = copied('[id:copied1]\n[archived ids: 0a1b2c3d]\nSummary.').messages[0];
  assert.equal(replay(mixed).content[0].text, '[archived ids: 0a1b2c3d]\nSummary.', 'only the copied label goes');
});
