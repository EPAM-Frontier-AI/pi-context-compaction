import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { resolve } from 'node:path';

const root = resolve(import.meta.dirname, '..');
const sources = readdirSync(root).filter(name => /\.(?:mjs|ts)$/.test(name));

test('no provider or model allow-list, provider wrapper or request-size check remains in the source', () => {
  assert.ok(sources.includes('context.ts') && sources.length >= 5, sources.join());
  const forbidden = [/guarded-openrouter/, /\bIDS\b/, /allowedModel/, /getBuiltinModel/, /registerProvider/, /openrouter/i, /openai\/|deepseek|z-ai\/|inkling|gpt-6|claude-/i,
    /api\s*(?:===|!==|==)\s*['"]/, /\bmodel\??\.(?:id|provider)\b/, /estimateRequest/, /CONTEXT_BUDGET/];
  for (const name of sources) {
    const text = readFileSync(resolve(root, name), 'utf8');
    // The event log records which model a role ran; it reads the name and never decides anything by it.
    const checked = name === 'eventlog.mjs' ? forbidden.filter(p => String(p) !== String(/\bmodel\??\.(?:id|provider)\b/)) : forbidden;
    for (const pattern of checked) assert.doesNotMatch(text, pattern, `${name} contains ${pattern}`);
  }
});

test('the legacy timing mode and the hard-cap names are gone from the source and the package', () => {
  for (const name of sources) {
    const text = readFileSync(resolve(root, name), 'utf8');
    assert.doesNotMatch(text, /compact_context|auto-hard|model-hard|PI_CONTEXT_MODE/, name);
  }
  assert.ok(!sources.includes('index.ts') && !sources.includes('guard.ts'));
});
