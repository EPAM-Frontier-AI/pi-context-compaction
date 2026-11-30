import { test } from 'node:test';
import assert from 'node:assert/strict';
import { pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { readFile } from 'node:fs/promises';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, readdirSync } from 'node:fs';
import { spawnSync } from 'node:child_process';

const pkg = process.env.PI_PACKAGE_DIR;
if (!pkg) throw new Error('Set PI_PACKAGE_DIR to the installed Pi 1.7.0 package directory');
const version = JSON.parse(await readFile(resolve(pkg, 'package.json'), 'utf8')).version;
assert.equal(version, '1.7.0');
const { loadExtensions } = await import(pathToFileURL(resolve(pkg, 'dist/core/extensions/index.js')));
const extensionPath = resolve(import.meta.dirname, '../index.ts');

async function load(mode = 'model', warning = '0') {
  process.env.PI_CONTEXT_MODE = mode;
  process.env.PI_CONTEXT_WARNING_TOKENS = warning;
  const loaded = await loadExtensions([extensionPath], process.cwd());
  assert.deepEqual(loaded.errors, []);
  assert.equal(loaded.extensions.length, 1);
  return { ext: loaded.extensions[0], runtime: loaded.runtime };
}

test('model request schedules exactly one native compaction after the run settles', async () => {
  const { ext, runtime } = await load();
  const tool = ext.tools.get('compact_context').definition;
  const sent = [];
  runtime.sendMessage = (...args) => sent.push(args);
  runtime.getSettings = () => ({ compaction: { enabled: false } });
  let calls = 0;
  const ctx = { sessionManager: { getBranch: () => [{ type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'one' }] } }] },
    compact(opts) { calls++; opts.onComplete({}); } };
  const first = await tool.execute('one', {}, undefined, undefined, ctx);
  const duplicate = await tool.execute('two', {}, undefined, undefined, ctx);
  assert.equal(calls, 0, 'tool cannot compact while the run is active');
  assert.equal(first.terminate, true);
  assert.match(first.content[0].text, /schedul/i);
  assert.match(duplicate.content[0].text, /already/i);
  await ext.handlers.get('agent_settled')[0]({ aborted: false }, ctx);
  assert.equal(calls, 1);
  assert.equal(sent.length, 1);
  assert.equal(sent[0][1].triggerTurn, true);
});

test('failed compaction reports failure and continues; cancelled run does not compact', async () => {
  const { ext, runtime } = await load();
  runtime.getSettings = () => ({ compaction: { enabled: false } });
  const sent = []; runtime.sendMessage = (...args) => sent.push(args);
  const tool = ext.tools.get('compact_context').definition;
  let calls = 0;
  const ctx = { sessionManager: { getBranch: () => [{ type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: calls ? 'two' : 'one' }] } }] },
    compact(opts) { calls++; opts.onError(new Error('Nothing to compact')); } };
  await tool.execute('one', {}, undefined, undefined, ctx);
  await ext.handlers.get('agent_settled')[0]({ aborted: false }, ctx);
  assert.equal(calls, 1);
  assert.match(sent[0][0].content, /failed.*Nothing to compact/i);
  await tool.execute('two', {}, undefined, undefined, ctx);
  await ext.handlers.get('agent_settled')[0]({ aborted: true }, ctx);
  assert.equal(calls, 1);
  assert.equal(sent.length, 1);
});

test('model mode rejects enabled automatic compaction; auto mode exposes no tool', async () => {
  const { ext, runtime } = await load();
  runtime.getSettings = () => ({ compaction: { enabled: true } });
  const result = await ext.tools.get('compact_context').definition.execute('one', {}, undefined, undefined, {});
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /enabled.*false/i);
  const auto = await load('auto');
  assert.equal(auto.ext.tools.has('compact_context'), false);
});

test('misconfigured model mode reports effective automatic setting at startup', async () => {
  const { ext, runtime } = await load();
  const recorded = [];
  runtime.getSettings = () => ({ compaction: { enabled: true } });
  runtime.appendEntry = (...args) => recorded.push(args);
  const original = console.error, notices = [];
  try { console.error = (...args) => notices.push(args.join(' ')); await ext.handlers.get('session_start')[0]({}, {}); }
  finally { console.error = original; }
  assert.equal(recorded[0][1].automaticCompactionEnabled, true);
  assert.match(notices.join(' '), /compaction.*enabled.*false/i);
});

test('aborted native compaction does not start a fresh task request', async () => {
  const { ext, runtime } = await load();
  runtime.getSettings = () => ({ compaction: { enabled: false } });
  const sent = []; runtime.sendMessage = (...args) => sent.push(args);
  const ctx = { sessionManager: { getBranch: () => [{ type: 'message', message: { role: 'assistant', content: [{ type: 'toolCall', id: 'one' }] } }] },
    async compact(opts) {
      await ext.handlers.get('session_compact_failed')[0]({ reason: 'manual', aborted: true }, ctx);
      opts.onError(new Error('cancelled'));
    } };
  await ext.tools.get('compact_context').definition.execute('one', {}, undefined, undefined, ctx);
  await ext.handlers.get('agent_settled')[0]({ aborted: false }, ctx);
  assert.equal(sent.length, 0);
});

test('a request sharing a tool batch is rejected so the model can retry it alone', async () => {
  const { ext, runtime } = await load();
  runtime.getSettings = () => ({ compaction: { enabled: false } });
  const tool = ext.tools.get('compact_context').definition;
  const ctx = { sessionManager: { getBranch: () => [{ type: 'message', message: { role: 'assistant', content: [
    { type: 'toolCall', id: 'one', name: 'compact_context' }, { type: 'toolCall', id: 'two', name: 'read' },
  ] } }] } };
  const result = await tool.execute('one', {}, undefined, undefined, ctx);
  assert.equal(result.isError, true);
  assert.match(result.content[0].text, /alone/i);
  let calls = 0;
  await ext.handlers.get('agent_settled')[0]({ aborted: false }, { compact() { calls++; } });
  assert.equal(calls, 0);
});

test('warning applies equally to both modes at the configured token threshold', async () => {
  for (const mode of ['model', 'auto']) {
    const { ext } = await load(mode, '8000');
    const end = ext.handlers.get('turn_end')[0];
    const ctx = { getContextUsage: () => ({ tokens: 7999 }) };
    assert.equal(await end({ entries: [], outcome: 'completed' }, ctx), undefined);
    ctx.getContextUsage = () => ({ tokens: 8000 });
    const warning = await end({ entries: [], outcome: 'completed' }, ctx);
    assert.match(warning.entries[0].content, /8,?000/);
    assert.equal(await end({ entries: [], outcome: 'completed' }, ctx), undefined);
    ctx.getContextUsage = () => ({ tokens: 10 });
    await end({ entries: [], outcome: 'completed' }, ctx);
    ctx.getContextUsage = () => ({ tokens: 8000 });
    assert.ok((await end({ entries: [], outcome: 'completed' }, ctx)).entries.length);
    await ext.handlers.get('model_select')[0]({}, ctx);
    assert.ok((await end({ entries: [], outcome: 'completed' }, ctx)).entries.length, 'new model gets a fresh warning');
  }
});

test('invalid mode or warning threshold is rejected during extension load', async () => {
  for (const [mode, warning] of [['bad', '0'], ['model', '-1'], ['auto', 'nope']]) {
    process.env.PI_CONTEXT_MODE = mode;
    process.env.PI_CONTEXT_WARNING_TOKENS = warning;
    const result = await loadExtensions([extensionPath], process.cwd());
    assert.equal(result.errors.length, 1);
  }
});

for (const failSummary of [false, true]) test(`Pi 1.7 JSON print mode continues after ${failSummary ? 'failed' : 'successful'} native summary`, () => {
  const dir = mkdtempSync(resolve(import.meta.dirname, '.offline-'));
  try {
    const agentDir = resolve(dir, 'agent'), sessions = resolve(dir, 'sessions');
    mkdirSync(agentDir); mkdirSync(sessions);
    const trace = resolve(dir, 'trace.jsonl');
    writeFileSync(resolve(agentDir, 'settings.json'), JSON.stringify({
      extensions: [extensionPath, resolve(import.meta.dirname, 'scripted-provider.ts')],
      compaction: { enabled: false, keepRecentTokens: 20 }, cacheWarming: 'off', retry: { enabled: false },
    }));
    const result = spawnSync(process.execPath, [resolve(pkg, 'dist/bundle/cli.js'), '--offline',
      '--no-approve', '--no-context-files', '--no-skills', '--no-prompt-templates', '--no-themes',
      '--provider', 'offline-fixture', '--model', 'scripted', '--print', '--mode', 'json',
      '--session-dir', sessions], {
      cwd: dir, input: 'Task evidence: ' + 'important details '.repeat(400), encoding: 'utf8', timeout: 20000,
      env: { PATH: process.env.PATH, HOME: dir, PI_CODING_AGENT_DIR: agentDir, PI_OFFLINE: '1',
        PI_SKIP_VERSION_CHECK: '1', PI_TELEMETRY: '0', PI_CONTEXT_MODE: 'model', TEST_TRACE: trace,
        TEST_FAIL_SUMMARY: failSummary ? '1' : '0' },
    });
    assert.equal(result.status, 0, `status=${result.status} error=${result.error}\n${result.stderr}\n${result.stdout}`);
    const traceRows = readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse);
    assert.deepEqual(traceRows.map(x => `${x.event}${x.n}`), ['start1', 'finish1', 'start2', 'finish2', 'start3', 'finish3', 'start4', 'finish4'], `${result.stderr}\n${result.stdout}`);
    const entries = readFileSync(resolve(sessions, readdirSync(sessions)[0]), 'utf8').trim().split('\n').map(JSON.parse);
    assert.ok(entries.some(x => x.type === 'message' && x.message?.toolCallId === 'compact-1' && x.message.isError), 'mixed batch rejected');
    assert.equal(entries.some(x => x.type === 'compaction' && x.usage), !failSummary, 'native compaction persists only on success');
    assert.ok(entries.some(x => x.type === 'message' && x.message?.role === 'assistant' && x.message.content?.some(c => c.text === 'Task continued.')));
    const after = JSON.stringify(traceRows.find(x => x.event === 'start' && x.n === 4).context);
    if (failSummary) assert.match(after, /Compaction failed/);
    else {
      assert.match(after, /Checkpoint summary/);
      assert.ok(after.length < JSON.stringify(traceRows[0].context).length, 'next request is smaller in this fixture');
    }
  } finally { rmSync(dir, { recursive: true, force: true }); }
});
