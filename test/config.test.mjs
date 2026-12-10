import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { resolveConfig, loadConfig } from '../config.mjs';

test('CLI overrides env, trusted project, agent config and defaults independently', () => {
  const result = resolveConfig({ agent: { strategy: 'auto-hard', budgetTokens: 8000, warningTokens: 100 },
    project: { budgetTokens: 16000, warningTokens: 200 }, projectTrusted: true,
    env: { PI_CONTEXT_BUDGET_TOKENS: '32000', PI_CONTEXT_WARNING_TOKENS: '300' },
    flags: { 'compaction-budget': '64000' } });
  assert.equal(result.values.budgetTokens, 64000);
  assert.equal(result.values.warningTokens, 300);
  assert.equal(result.values.strategy, 'auto-hard');
  assert.deepEqual([result.sources.budgetTokens, result.sources.warningTokens, result.sources.strategy], ['cli', 'env', 'agent']);
});

test('untrusted project configuration is ignored without reading its invalid file', () => {
  const dir = mkdtempSync(resolve(import.meta.dirname, '.offline-'));
  try {
    const agent = resolve(dir, 'agent'), project = resolve(dir, 'project');
    mkdirSync(agent); mkdirSync(project);
    writeFileSync(resolve(agent, 'context-compaction.json'), '{"strategy":"model"}');
    writeFileSync(resolve(project, 'context-compaction.json'), '{malformed');
    const untrusted = loadConfig({ agentDir: agent, projectDir: project, projectTrusted: false, env: {}, flags: {} });
    assert.equal(untrusted.values.strategy, 'model');
    assert.deepEqual(untrusted.warnings, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('an unknown key warns, is ignored, and the other keys keep their values', () => {
  for (const [name, input] of [['agent', { agent: { typo: true, budgetTokens: 8000 } }],
    ['project', { project: { typo: true, budgetTokens: 8000 }, projectTrusted: true }]]) {
    const result = resolveConfig({ ...input, env: {}, flags: {} });
    assert.deepEqual(result.warnings, [`Unknown ${name} setting "typo"; ignored`]);
    assert.equal(result.values.budgetTokens, 8000);
    assert.ok(!('typo' in result.values));
  }
});

test('a bad value warns and that key does not take it; the other keys keep their configured values', () => {
  for (const agent of [{ strategy: 'bad' }, { budgetTokens: 0 }, { warningTokens: -1 }, { autoTriggerRatio: 1.1 },
    { keepRecentEvents: 1.5 }, { maxOverflowRetries: 0 }]) {
    const [key] = Object.keys(agent);
    const result = resolveConfig({ agent: { ...agent, keepRecentEvents: key === 'keepRecentEvents' ? 1.5 : 7 }, env: {}, flags: {} });
    assert.equal(result.warnings.length, 1, key);
    assert.match(result.warnings[0], new RegExp(`agent setting ${key}: .*ignored`), key);
    assert.equal(result.values[key], resolveConfig({ env: {}, flags: {} }).values[key], `${key} falls back to its default`);
    assert.equal(result.sources[key], 'default');
    if (key !== 'keepRecentEvents') assert.equal(result.values.keepRecentEvents, 7, 'other keys keep their values');
  }
  const text = resolveConfig({ env: { PI_CONTEXT_BUDGET_TOKENS: '1e4' }, flags: { 'compaction-warning': 'abc' } });
  assert.equal(text.warnings.length, 2);
  assert.equal(text.values.budgetTokens, 16000);
});

test('a bad value in a higher source leaves the next lower source in force', () => {
  const result = resolveConfig({ agent: { budgetTokens: 5000 }, env: { PI_CONTEXT_BUDGET_TOKENS: 'nope' }, flags: {} });
  assert.equal(result.values.budgetTokens, 5000);
  assert.equal(result.sources.budgetTokens, 'agent');
  assert.match(result.warnings[0], /env setting budgetTokens/);
});

test('an unreadable or invalid file warns, then the other sources apply as if it were absent', () => {
  const dir = mkdtempSync(resolve(import.meta.dirname, '.offline-'));
  try {
    const agent = resolve(dir, 'agent'), project = resolve(dir, 'project');
    mkdirSync(agent); mkdirSync(project);
    writeFileSync(resolve(agent, 'context-compaction.json'), '{"budgetTokens":9000}');
    writeFileSync(resolve(project, 'context-compaction.json'), '{malformed');
    const env = { PI_CONTEXT_STRATEGY: 'model-soft' };
    const malformed = loadConfig({ agentDir: agent, projectDir: project, projectTrusted: true, env, flags: {} });
    assert.equal(malformed.warnings.length, 1);
    assert.match(malformed.warnings[0], /project configuration .*unreadable or invalid/);
    assert.deepEqual([malformed.values.budgetTokens, malformed.values.strategy], [9000, 'model-soft']);
    // Valid JSON that is not an object, and a path that cannot be read as a file.
    writeFileSync(resolve(project, 'context-compaction.json'), '[1]');
    assert.match(loadConfig({ agentDir: agent, projectDir: project, projectTrusted: true, env, flags: {} }).warnings[0], /must be a JSON object/);
    rmSync(resolve(project, 'context-compaction.json'));
    mkdirSync(resolve(project, 'context-compaction.json'));
    assert.match(loadConfig({ agentDir: agent, projectDir: project, projectTrusted: true, env, flags: {} }).warnings[0], /unreadable or invalid/);
    // A missing file is normal and silent.
    assert.deepEqual(loadConfig({ agentDir: agent, projectDir: resolve(dir, 'none'), projectTrusted: true, env, flags: {} }).warnings, []);
  } finally { rmSync(dir, { recursive: true, force: true }); }
});

test('strategy defaults to off: no selective tools, labels, meter or native compaction change', () => {
  assert.equal(resolveConfig({ env: {}, flags: {} }).values.strategy, 'off');
  assert.equal(resolveConfig({ env: {}, flags: {} }).sources.strategy, 'default');
});

test('strategy names are canonical: new names load, retired names warn and the default applies in every source', () => {
  for (const name of ['off', 'auto-hard', 'model', 'model-soft', 'model-hard', 'timing']) {
    assert.equal(resolveConfig({ agent: { strategy: name }, env: {}, flags: {} }).values.strategy, name);
    assert.equal(resolveConfig({ env: { PI_CONTEXT_STRATEGY: name }, flags: {} }).values.strategy, name);
    assert.equal(resolveConfig({ env: {}, flags: { 'compaction-strategy': name } }).values.strategy, name);
  }
  for (const old of ['Ext-A', 'Ext-B', 'Int-A', 'Int-B-Soft', 'Int-B-Hard']) {
    for (const input of [{ agent: { strategy: old } }, { env: { PI_CONTEXT_STRATEGY: old } }, { flags: { 'compaction-strategy': old } },
      { project: { strategy: old }, projectTrusted: true }]) {
      const result = resolveConfig({ env: {}, flags: {}, ...input });
      assert.match(result.warnings[0], /Invalid context strategy/, old);
      assert.equal(result.values.strategy, 'off', old);
    }
  }
});
