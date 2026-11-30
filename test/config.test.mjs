import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { resolveConfig, loadConfig } from '../config.mjs';

test('CLI overrides env, trusted project, agent config and defaults independently', () => {
  const result = resolveConfig({ agent: { strategy: 'Ext-B', budgetTokens: 8000, warningTokens: 100 },
    project: { budgetTokens: 16000, warningTokens: 200 }, projectTrusted: true,
    env: { PI_CONTEXT_BUDGET_TOKENS: '32000', PI_CONTEXT_WARNING_TOKENS: '300' },
    flags: { 'compaction-budget': '64000' } });
  assert.equal(result.values.budgetTokens, 64000);
  assert.equal(result.values.warningTokens, 300);
  assert.equal(result.values.strategy, 'Ext-B');
  assert.deepEqual([result.sources.budgetTokens, result.sources.warningTokens, result.sources.strategy], ['cli', 'env', 'agent']);
});

test('untrusted project configuration is ignored without reading its invalid file', () => {
  const dir = mkdtempSync(resolve(import.meta.dirname, '.offline-'));
  try {
    const agent = resolve(dir, 'agent'), project = resolve(dir, 'project');
    mkdirSync(agent); mkdirSync(project);
    writeFileSync(resolve(agent, 'context-compaction.json'), '{"strategy":"Int-A"}');
    writeFileSync(resolve(project, 'context-compaction.json'), '{malformed');
    assert.equal(loadConfig({ agentDir: agent, projectDir: project, projectTrusted: false, env: {}, flags: {} }).values.strategy, 'Int-A');
    assert.throws(() => loadConfig({ agentDir: agent, projectDir: project, projectTrusted: true, env: {}, flags: {} }));
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('invalid strategies, numbers and unknown keys do not silently fall back', () => {
  for (const agent of [{ strategy: 'bad' }, { budgetTokens: 0 }, { warningTokens: -1 }, { autoTriggerRatio: 1.1 },
    { keepRecentEvents: 1.5 }, { maxOverflowRetries: 0 }, { typo: true }]) {
    assert.throws(() => resolveConfig({ agent, env: {}, flags: {} }));
  }
  assert.throws(() => resolveConfig({ env: { PI_CONTEXT_BUDGET_TOKENS: '1e4' }, flags: {} }));
});
