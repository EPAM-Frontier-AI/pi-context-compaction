import { test } from 'node:test';
import assert from 'node:assert/strict';
import { compactionKind, identity } from '../eventlog.mjs';
import { run } from './run-helper.mjs';

const LOG = 'logs/compaction.jsonl';
const GROW = { size: 200, cap: 2000, plan: 'b,b,b,b,f' };
const COMMON = ['v', 'ts', 'event', 'team', 'member', 'session', 'model'];

test('a session name pi/dev is team pi, member dev; a plain name is a member with no team', () => {
  assert.deepEqual(identity('pi/dev'), { team: 'pi', member: 'dev' });
  assert.deepEqual(identity('pi/r&d'), { team: 'pi', member: 'r&d' });
  assert.deepEqual(identity('solo'), { team: null, member: 'solo' });
  assert.deepEqual(identity(undefined), { team: null, member: null });
});

test('only a manual compaction while the cap is compacting is the cap; Pi reasons pass through', () => {
  assert.equal(compactionKind('manual', true), 'cap');
  assert.equal(compactionKind('manual', false), 'manual');
  assert.equal(compactionKind('threshold', true), 'threshold');
  assert.equal(compactionKind('overflow', false), 'overflow');
});

test('no logFile, no log', () => {
  const result = run('off', { ...GROW, logFile: undefined });
  assert.equal(result.log, null);
});

test('the cap\'s compaction is logged as cap, with the role, team, model, and tokens before and after', () => {
  const result = run('off', { ...GROW, name: 'pi/dev', logFile: LOG });
  assert.ok(result.log, result.stderr);
  const [start] = result.log.filter(r => r.event === 'start');
  assert.deepEqual(Object.keys(start), [...COMMON, 'strategy', 'warnAtTokens', 'capAtTokens', 'warnings']);
  assert.equal(start.capAtTokens, 2000);
  const compactions = result.log.filter(r => r.event === 'compaction');
  assert.equal(compactions.length, 1, JSON.stringify(result.log));
  const [c] = compactions;
  assert.deepEqual(Object.keys(c), [...COMMON, 'kind', 'tokensBefore', 'tokensAfter']);
  assert.equal(c.kind, 'cap');
  assert.equal(c.team, 'pi');
  assert.equal(c.member, 'dev');
  assert.equal(c.model, 'openrouter/openai/gpt-6-luna');
  assert.equal(c.v, 1);
  assert.ok(!Number.isNaN(Date.parse(c.ts)));
  const piEntry = result.entries.find(e => e.type === 'compaction');
  assert.equal(c.tokensBefore, piEntry.tokensBefore, 'the number Pi reports');
  assert.ok(Number.isInteger(c.tokensAfter) && c.tokensAfter < c.tokensBefore, `${c.tokensAfter} < ${c.tokensBefore}`);
  assert.equal(c.session, result.entries.find(e => e.type === 'session').id);
});

test('Pi\'s own threshold compaction is logged as threshold, not cap', () => {
  // The fake Anthropic model has a 200000-token window; a large reserve makes Pi compact on its own.
  const result = run('off', { size: 200, plan: 'b,b,b,b,f', provider: 'anthropic', logFile: LOG,
    piCompaction: { enabled: true, reserveTokens: 199000 } });
  const kinds = (result.log ?? []).filter(r => r.event === 'compaction').map(r => r.kind);
  assert.ok(kinds.length >= 1, `${result.stderr}\n${JSON.stringify(result.log)}`);
  assert.ok(kinds.every(k => k === 'threshold'), kinds.join(','));
});

test('a collapse and a retrieval by the model are logged', () => {
  const result = run('model', { scenario: 'selective', plan: 'b,c,r', name: 'pi/qa', logFile: LOG });
  const events = (result.log ?? []).map(r => r.event);
  assert.deepEqual(events.filter(e => e !== 'start'), ['collapse', 'retrieve'], `${result.stderr}\n${JSON.stringify(result.log)}`);
  const collapse = result.log.find(r => r.event === 'collapse');
  assert.ok(collapse.targets >= 1);
  assert.equal(collapse.member, 'qa');
  assert.equal(typeof result.log.find(r => r.event === 'retrieve').id, 'string');
});

test('a log that cannot be written is reported once and the session carries on', () => {
  const result = run('off', { ...GROW, logFile: 'agent/settings.json/log.jsonl' });
  assert.equal(result.status, 0, result.stderr);
  assert.equal((result.stderr.match(/Could not write the event log/g) ?? []).length, 1, result.stderr);
  assert.equal(result.entries.filter(e => e.type === 'compaction').length, 1, 'the cap still compacted');
});

test('a refused retrieval is logged as retrieve-failed with the error, and the model still gets the error', () => {
  const result = run('model', { plan: 'b,r,f', logFile: LOG });
  const failed = (result.log ?? []).filter(r => r.event === 'retrieve-failed');
  assert.equal(failed.length, 1, `${result.stderr}\n${JSON.stringify(result.log)}`);
  assert.match(failed[0].error, /not found|not enabled|Archived/);
  assert.ok(failed[0].error.length <= 301);
  assert.equal((result.log ?? []).filter(r => r.event === 'retrieve').length, 0);
});

test('tokensAfter keeps the system-prompt overhead that tokensBefore includes', () => {
  // Same plan and cap, so both runs compact at the same point; only the system prompt differs. With the overhead carried
  // over, the padding appears in both before and after, and what the compaction freed stays about the same.
  const at = (padding) => run('off', { ...GROW, systemPadding: padding, logFile: LOG }).log.find(r => r.event === 'compaction');
  const plain = at(1), padded = at(3000);
  assert.ok(plain && padded, 'both runs compacted');
  assert.ok(padded.tokensBefore > plain.tokensBefore + 500, 'the padding is in Pi\'s context size');
  const freed = (c) => c.tokensBefore - c.tokensAfter;
  assert.ok(Math.abs(freed(padded) - freed(plain)) < 0.1 * freed(plain), `freed ${freed(plain)} vs ${freed(padded)}`);
});
