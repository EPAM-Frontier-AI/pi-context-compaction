import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { resolve } from 'node:path';
import { resolveConfig, loadConfig } from '../config.mjs';

test('CLI overrides env, trusted project, agent config and defaults independently', () => {
  const result = resolveConfig({ agent: { strategy: 'model-soft', capAtTokens: 8000, warnAtTokens: 100 },
    project: { capAtTokens: 16000, warnAtTokens: 200 }, projectTrusted: true,
    env: { PI_CONTEXT_CAP_AT_TOKENS: '32000', PI_CONTEXT_WARN_AT_TOKENS: '300' },
    flags: { 'compaction-cap-at': '64000' } });
  assert.equal(result.values.capAtTokens, 64000);
  assert.equal(result.values.warnAtTokens, 300);
  assert.equal(result.values.strategy, 'model-soft');
  assert.deepEqual([result.sources.capAtTokens, result.sources.warnAtTokens, result.sources.strategy], ['cli', 'env', 'agent']);
  assert.deepEqual(Object.keys(result.values).sort(), ['capAtTokens', 'logFile', 'strategy', 'warnAtTokens']);
});

test('defaults: strategy off, a 16000-token warning level, no cap', () => {
  const { values } = resolveConfig({ env: {}, flags: {} });
  assert.deepEqual(values, { strategy: 'off', warnAtTokens: 16000, capAtTokens: 0, logFile: '' });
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
  for (const [name, input] of [['agent', { agent: { typo: true, capAtTokens: 8000 } }],
    ['project', { project: { typo: true, capAtTokens: 8000 }, projectTrusted: true }]]) {
    const result = resolveConfig({ ...input, env: {}, flags: {} });
    assert.deepEqual(result.warnings, [`Unknown ${name} setting "typo"; ignored`]);
    assert.equal(result.values.capAtTokens, 8000);
    assert.ok(!('typo' in result.values));
  }
});

test('names from before 0.2.0 warn with their replacement and are ignored', () => {
  const result = resolveConfig({ agent: { budgetTokens: 8000, warningTokens: 100, autoTriggerRatio: 0.5, keepRecentEvents: 3, maxOverflowRetries: 2 }, env: {}, flags: {} });
  assert.equal(result.warnings.length, 5);
  assert.match(result.warnings[0], /"budgetTokens" was removed in 0\.2\.0; use capAtTokens/);
  assert.match(result.warnings[1], /"warningTokens" was removed in 0\.2\.0; use warnAtTokens/);
  assert.doesNotMatch(result.warnings[2], /use /);
  assert.deepEqual(result.values, { strategy: 'off', warnAtTokens: 16000, capAtTokens: 0, logFile: '' });
});

test('a bad value warns and that key does not take it; the other keys keep their configured values', () => {
  for (const agent of [{ strategy: 'bad' }, { capAtTokens: -1 }, { warnAtTokens: 1.5 }, { capAtTokens: '8000' }, { warnAtTokens: null }]) {
    const [key] = Object.keys(agent);
    const result = resolveConfig({ agent: { ...agent, ...(key === 'capAtTokens' ? { warnAtTokens: 7 } : { capAtTokens: 7 }) }, env: {}, flags: {} });
    assert.equal(result.warnings.length, 1, key);
    assert.match(result.warnings[0], new RegExp(`agent setting ${key}: .*ignored`), key);
    assert.equal(result.values[key], resolveConfig({ env: {}, flags: {} }).values[key], `${key} falls back to its default`);
    assert.equal(result.sources[key], 'default');
    assert.equal(result.values[key === 'capAtTokens' ? 'warnAtTokens' : 'capAtTokens'], 7, 'other keys keep their values');
  }
  const text = resolveConfig({ env: { PI_CONTEXT_CAP_AT_TOKENS: '1e4' }, flags: { 'compaction-warn-at': 'abc' } });
  assert.equal(text.warnings.length, 2);
  assert.equal(text.values.capAtTokens, 0);
});

test('a bad value in a higher source leaves the next lower source in force', () => {
  const result = resolveConfig({ agent: { capAtTokens: 5000 }, env: { PI_CONTEXT_CAP_AT_TOKENS: 'nope' }, flags: {} });
  assert.equal(result.values.capAtTokens, 5000);
  assert.equal(result.sources.capAtTokens, 'agent');
  assert.match(result.warnings[0], /env setting capAtTokens/);
});

test('an unreadable or invalid file warns, then the other sources apply as if it were absent', () => {
  const dir = mkdtempSync(resolve(import.meta.dirname, '.offline-'));
  try {
    const agent = resolve(dir, 'agent'), project = resolve(dir, 'project');
    mkdirSync(agent); mkdirSync(project);
    writeFileSync(resolve(agent, 'context-compaction.json'), '{"capAtTokens":9000}');
    writeFileSync(resolve(project, 'context-compaction.json'), '{malformed');
    const env = { PI_CONTEXT_STRATEGY: 'model-soft' };
    const malformed = loadConfig({ agentDir: agent, projectDir: project, projectTrusted: true, env, flags: {} });
    assert.equal(malformed.warnings.length, 1);
    assert.match(malformed.warnings[0], /project configuration .*unreadable or invalid/);
    assert.deepEqual([malformed.values.capAtTokens, malformed.values.strategy], [9000, 'model-soft']);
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

test('strategy names: off, model and model-soft load from every source; every other name warns and the default applies', () => {
  for (const name of ['off', 'model', 'model-soft']) {
    assert.equal(resolveConfig({ agent: { strategy: name }, env: {}, flags: {} }).values.strategy, name);
    assert.equal(resolveConfig({ env: { PI_CONTEXT_STRATEGY: name }, flags: {} }).values.strategy, name);
    assert.equal(resolveConfig({ env: {}, flags: { 'compaction-strategy': name } }).values.strategy, name);
  }
  for (const old of ['auto-hard', 'model-hard', 'timing', 'Ext-A', 'Int-B-Soft']) {
    for (const input of [{ agent: { strategy: old } }, { env: { PI_CONTEXT_STRATEGY: old } }, { flags: { 'compaction-strategy': old } },
      { project: { strategy: old }, projectTrusted: true }]) {
      const result = resolveConfig({ env: {}, flags: {}, ...input });
      assert.match(result.warnings[0], /Invalid context strategy/, old);
      assert.equal(result.values.strategy, 'off', old);
    }
  }
});

test('logFile is a path from any source, empty by default (off); a non-string is a warning', () => {
  assert.equal(resolveConfig({ project: { logFile: '.team/log.jsonl' }, projectTrusted: true }).values.logFile, '.team/log.jsonl');
  assert.equal(resolveConfig({ env: { PI_CONTEXT_LOG_FILE: '/tmp/a.jsonl' } }).values.logFile, '/tmp/a.jsonl');
  const bad = resolveConfig({ project: { logFile: 5 }, projectTrusted: true });
  assert.equal(bad.values.logFile, '');
  assert.match(bad.warnings.join(), /logFile/);
});
