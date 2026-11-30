import { test } from 'node:test';
import assert from 'node:assert/strict';
import { estimateRequest } from '../budget.mjs';

const base = { model: 'openai/gpt-6-luna', messages: [{ role: 'system', content: 'Keep instructions.' },
  { role: 'user', content: 'Do the task.' }], tools: [{ type: 'function', function: { name: 'read', parameters: { type: 'object' } } }] };

test('count the complete serialized request including schemas and replay, using UTF-8 bytes / 4', () => {
  const payload = structuredClone(base);
  payload.messages.push({ role: 'assistant', content: 'ü漢🙂', reasoning_content: 'private work', tool_calls: [
    { id: 'tc', type: 'function', function: { name: 'read', arguments: '{"path":"/x"}' } }] });
  assert.equal(estimateRequest(payload), Math.ceil(Buffer.byteLength(JSON.stringify(payload), 'utf8') / 4));
  const more = structuredClone(payload); more.tools[0].function.description = 'x'.repeat(100);
  assert.ok(estimateRequest(more) > estimateRequest(payload));
});

test('strip only image base64 data and add a fixed 1600-unit reserve per image', () => {
  const image = 'data:image/png;base64,iVBORw0KGgo=';
  const input = { ...base, messages: [...base.messages, { role: 'user', content: [
    { type: 'text', text: 'Describe' }, { type: 'image_url', image_url: { url: image, detail: 'high' } },
    { type: 'image_url', image_url: { url: image } },
  ] }] };
  const stripped = structuredClone(input);
  for (const part of stripped.messages.at(-1).content) if (part.type === 'image_url') part.image_url.url = 'data:image/png;base64,';
  assert.equal(estimateRequest(input), Math.ceil(Buffer.byteLength(JSON.stringify(stripped), 'utf8') / 4) + 3200);
});

test('unknown image transport and unsupported multimodal content fail closed', () => {
  for (const part of [
    { type: 'image_url', image_url: { url: 'https://example.invalid/a.png' } },
    { type: 'image_url', image_url: { url: 'data:image/svg+xml;base64,PHN2Zz4=' } },
    { type: 'image_url', image_url: { url: 'data:image/png;base64,***' } },
    { type: 'input_audio', input_audio: { data: 'abc' } },
    { type: 'image_url', image_url: {} },
  ]) assert.throws(() => estimateRequest({ ...base, messages: [{ role: 'user', content: [part] }] }));
});
