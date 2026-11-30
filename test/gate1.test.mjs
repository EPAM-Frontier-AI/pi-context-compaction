import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';

const pkg = process.env.PI_PACKAGE_DIR;
if (!pkg) throw new Error('Set PI_PACKAGE_DIR to the installed Pi 1.7.0 package');
const version = JSON.parse(readFileSync(resolve(pkg, 'package.json'), 'utf8')).version;
assert.equal(version, '1.7.0');
const driver = resolve(import.meta.dirname, 'gate1-driver.ts');

function run({ limit, prompt, guard = '1', scenario = 'task', summaryPadding = 0, mutate = false }) {
  const dir = mkdtempSync(resolve(import.meta.dirname, '.offline-'));
  try {
    const agent = resolve(dir, 'agent'), sessions = resolve(dir, 'sessions'), trace = resolve(dir, 'trace.jsonl');
    mkdirSync(agent); mkdirSync(sessions);
    writeFileSync(resolve(agent, 'settings.json'), JSON.stringify({
      extensions: [driver], cacheWarming: 'off', retry: { enabled: false }, compaction: { enabled: false, keepRecentTokens: 200 },
    }));
    const result = spawnSync(process.execPath, [resolve(pkg, 'dist/bundle/cli.js'), '--offline',
      '--no-approve', '--no-context-files', '--no-skills', '--no-prompt-templates', '--no-themes',
      '--no-builtin-tools', '--provider', 'gate1-fixture', '--model', 'scripted',
      '--print', '--mode', 'json', '--session-dir', sessions], {
      cwd: dir, input: prompt, encoding: 'utf8', timeout: 20000,
      env: { PATH: process.env.PATH, HOME: dir, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1',
        PI_SKIP_VERSION_CHECK: '1', PI_TELEMETRY: '0', GATE1_TRACE: trace,
        GATE1_LIMIT: String(limit), GATE1_GUARD: guard, GATE1_SCENARIO: scenario,
        GATE1_SUMMARY_PADDING: String(summaryPadding), GATE1_MUTATE: mutate ? '1' : '0' },
    });
    const sessionFile = readdirSync(sessions)[0];
    return { status: result.status, stderr: result.stderr, stdout: result.stdout,
      entries: sessionFile ? readFileSync(resolve(sessions, sessionFile), 'utf8').trim().split('\n').map(JSON.parse) : [],
      trace: existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse) : [] };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

test('native serializer: legal task dispatches; oversized task does not', () => {
  const legal = run({ limit: 50000, prompt: 'A short legal task.' });
  assert.equal(legal.status, 0, legal.stderr);
  const gate = legal.trace.find(x => x.event === 'gate');
  const sent = legal.trace.find(x => x.event === 'fetch');
  assert.ok(gate && sent, `guard and native fetch must run: ${legal.stderr}`);
  assert.deepEqual(sent.body, gate.body, 'native SDK sent the payload checked by the guard');
  assert.equal(sent.bytes, gate.bytes, 'the checked UTF-8 byte count matches the serialized dispatch');
  assert.ok(JSON.stringify(sent.body).includes('A short legal task.'));

  const blocked = run({ limit: 100, prompt: 'An oversized task '.repeat(100) });
  assert.equal(blocked.trace.filter(x => x.event === 'fetch').length, 0, 'must stop before dispatch');
  assert.ok(blocked.trace.some(x => x.event === 'blocked'));
  assert.match(blocked.stdout + blocked.stderr, /GATE1_OVERSIZE/);
});

test('provider absence and registration failure do not silently dispatch', () => {
  for (const guard of ['0', 'broken']) {
    const result = run({ limit: 50000, prompt: 'Legal task.', guard });
    assert.notEqual(result.status, 0);
    assert.equal(result.trace.filter(x => x.event === 'fetch').length, 0);
    if (guard === '0') assert.match(result.stderr, /Unknown provider/);
    else assert.match(result.stderr, /Extension .*error.*baseUrl/is);
  }
});

test('guard sees changes made by Pi request handlers before native dispatch', () => {
  const result = run({ limit: 4000, prompt: 'Short task.', mutate: true });
  assert.ok(result.trace.some(x => x.event === 'blocked'));
  assert.equal(result.trace.filter(x => x.event === 'fetch').length, 0);
});

for (const oversized of [false, true]) test(`native ${oversized ? 'oversize' : 'legal'} summary is guarded before dispatch`, () => {
  const result = run({ limit: 20000, prompt: 'Task evidence. ' + 'important '.repeat(400),
    scenario: 'summary', summaryPadding: oversized ? 30000 : 0 });
  assert.equal(result.status, 0, result.stderr);
  const summaryGate = result.trace.filter(x => x.event === 'gate' && x.kind === 'summary');
  const summaryFetch = result.trace.filter(x => x.event === 'fetch' && x.kind === 'summary');
  assert.equal(summaryGate.length, 1, JSON.stringify(result.trace.map(x => [x.event,x.kind,x.bytes])));
  assert.equal(summaryFetch.length, oversized ? 0 : 1);
  if (!oversized) {
    assert.deepEqual(summaryFetch[0].body, summaryGate[0].body);
    assert.equal(summaryFetch[0].bytes, summaryGate[0].bytes);
  }
  assert.equal(result.entries.filter(x => x.type === 'compaction').length, oversized ? 0 : 1);
  assert.ok(result.entries.some(x => x.type === 'message' && x.message?.role === 'assistant' &&
    x.message.content?.some(c => c.text === 'Task continued.')), 'task resumes after summary outcome');
  if (oversized) assert.match(result.stdout, /GATE1_OVERSIZE/);
});

test('oversize task evicts an old complete tool pair as native context edits before retry', () => {
  const result = run({ limit: 6000, prompt: 'Initial instruction: solve the task.', scenario: 'fallback' });
  assert.equal(result.status, 0, result.stderr);
  const gates = result.trace.filter(x => x.event === 'gate' && x.kind === 'task');
  const sent = result.trace.filter(x => x.event === 'fetch' && x.kind === 'task');
  assert.equal(gates.length, 3, JSON.stringify(result.trace.map(x => [x.event,x.kind,x.bytes])));
  assert.equal(sent.length, 2);
  assert.ok(result.trace.some(x => x.event === 'blocked'));
  assert.ok(result.entries.some(x => x.type === 'context_edit'), 'native branch edit persisted');
  assert.ok(result.entries.some(x => x.type === 'message' && x.message?.role === 'toolResult' &&
    x.message.content?.some(c => c.text?.startsWith('data data'))), 'raw tool output is retained');
  const last = sent.at(-1).body;
  assert.match(JSON.stringify(last.messages), /Initial instruction: solve the task/);
  assert.ok(!last.messages.some(m => m.role === 'tool'), 'no orphaned tool result');
  assert.ok(!last.messages.some(m => m.tool_calls?.length), 'no orphaned assistant tool call');
  assert.ok(result.entries.some(x => x.type === 'message' && x.message?.role === 'assistant' &&
    x.message.content?.some(c => c.text === 'Task continued.')));
});

test('three consecutive failed fits terminate without a fifth dispatch', () => {
  const result = run({ limit: 6000, prompt: 'Initial instruction: solve the task.', scenario: 'fallback3' });
  const attempts = result.trace.filter(x => x.event === 'blocked' && x.kind === 'task');
  const sent = result.trace.filter(x => x.event === 'fetch' && x.kind === 'task');
  assert.equal(result.status, 0, 'Pi JSON print mode does not turn the model error into a non-zero process exit');
  assert.equal(sent.length, 4, JSON.stringify(result.trace.map(x => [x.event,x.kind,x.bytes])));
  assert.equal(attempts.length, 3, 'three rejected fits, none sent to fetch');
  assert.ok(attempts.every(x => x.bytes > 6000));
  assert.equal(result.trace.filter(x => x.event === 'evict').length, 2, 'no fourth fit after third failure');
  assert.equal(result.trace.filter(x => x.event === 'terminal')[0]?.failedFits, 3);
  assert.ok(result.entries.some(x => x.type === 'custom' && x.customType === 'gate1-cap-exhausted' && x.data?.failedFits === 3), 'machine-readable terminal record');
  const blockedGates = result.trace.filter(x => x.event === 'gate' && x.kind === 'task' && x.bytes > 6000);
  assert.deepEqual(blockedGates.map(x => x.body.messages.filter(m => m.role === 'tool').length), [4, 3, 2]);
  for (const gate of blockedGates) {
    const messages = gate.body.messages;
    assert.match(JSON.stringify(messages), /Initial instruction: solve the task/);
    const calls = messages.flatMap(m => m.tool_calls?.map(c => c.id) ?? []).sort();
    const results = messages.filter(m => m.role === 'tool').map(m => m.tool_call_id).sort();
    assert.deepEqual(calls, results, 'each remaining tool call has exactly one result');
  }
  assert.ok(result.entries.some(x => x.type === 'message' && x.message?.role === 'assistant' &&
    x.message.stopReason === 'error' && x.message.errorMessage?.includes('GATE1_OVERSIZE')));
  assert.ok(result.entries.some(x => x.type === 'message' && x.message?.role === 'user' &&
    JSON.stringify(x.message.content).includes('Initial instruction: solve the task.')));
});
