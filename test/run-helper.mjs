import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync, existsSync, readdirSync } from 'node:fs';
import { resolve } from 'node:path';
import { spawnSync } from 'node:child_process';
import assert from 'node:assert/strict';

export const pkg = process.env.PI_PACKAGE_DIR;
if (!pkg) throw new Error('Set PI_PACKAGE_DIR to the installed Pi package directory (…/node_modules/@earendil-works/pi-coding-agent)');
export const piVersion = JSON.parse(readFileSync(resolve(pkg, 'package.json'), 'utf8')).version;
assert.match(piVersion, /^1\.(?:8|9)\.\d+$/, `tests run on Pi 1.8.x or newer; found ${piVersion}`);

export const MODELS = { openai: 'openrouter/openai/gpt-6-luna', anthropic: 'fake-anthropic/claude-fixture' };

// Runs real Pi (print mode, offline) with the fixture extension against the in-process fake providers.
export function run(strategy, { plan = 'f', scenario = '', warn, cap, provider = 'openai', size = 70, mutate = '', stock = false,
  failSummary = false, otherSummary = false, input = 'Complete the task.', systemPadding, followup = false, approve = false, env = {}, projectConfig, agentConfig, keepTokens = 20, piCompaction, name, logFile } = {}) {
  const dir = mkdtempSync(resolve(import.meta.dirname, '.offline-'));
  try {
    const agent = resolve(dir, 'agent'), sessions = resolve(dir, 'sessions'), trace = resolve(dir, 'fetch.jsonl');
    mkdirSync(agent); mkdirSync(sessions);
    writeFileSync(resolve(agent, 'settings.json'), JSON.stringify({ extensions: [resolve(import.meta.dirname, 'context-fixture.ts')],
      cacheWarming: 'off', retry: { enabled: false }, compaction: { enabled: false, keepRecentTokens: keepTokens, ...piCompaction } }));
    writeFileSync(resolve(agent, 'models.json'), JSON.stringify({ providers: { openrouter: { baseUrl: 'http://127.0.0.1:9/v1' } } }));
    if (agentConfig) writeFileSync(resolve(agent, 'context-compaction.json'), JSON.stringify(agentConfig));
    if (projectConfig) { mkdirSync(resolve(dir, '.pi')); writeFileSync(resolve(dir, '.pi', 'context-compaction.json'), JSON.stringify(projectConfig)); }
    const result = spawnSync(process.execPath, [resolve(pkg, 'dist/bundle/cli.js'), '--offline', approve ? '--approve' : '--no-approve',
      '--no-context-files', '--no-skills', '--no-prompt-templates', '--no-themes',
      '--model', MODELS[provider], ...(name ? ['--name', name] : []), '--print', '--mode', 'json', '--session-dir', sessions], {
      cwd: dir, input, encoding: 'utf8', timeout: 30000,
      env: { PATH: process.env.PATH, HOME: dir, PI_CODING_AGENT_DIR: agent, PI_OFFLINE: '1',
        PI_SKIP_VERSION_CHECK: '1', PI_TELEMETRY: '0', OPENROUTER_API_KEY: 'synthetic-only', TEST_FETCH_TRACE: trace,
        ...(strategy === undefined ? {} : { PI_CONTEXT_STRATEGY: strategy }), ...(stock ? { TEST_STOCK: '1' } : {}), TEST_MUTATE: mutate,
        ...(warn === undefined ? {} : { PI_CONTEXT_WARN_AT_TOKENS: String(warn) }), ...(cap === undefined ? {} : { PI_CONTEXT_CAP_AT_TOKENS: String(cap) }),
        TEST_PLAN: plan, TEST_SCENARIO: scenario, TEST_SIZE: String(size), ...(failSummary ? { TEST_FAIL_SUMMARY: '1' } : {}),
        ...(otherSummary ? { TEST_OTHER_SUMMARY: '1' } : {}), ...(followup ? { TEST_FOLLOWUP: '1' } : {}),
        ...(systemPadding ? { TEST_SYSTEM_PADDING: String(systemPadding) } : {}),
        ...(logFile === undefined ? {} : { PI_CONTEXT_LOG_FILE: logFile }), ...env },
    });
    const files = readdirSync(sessions).sort();
    const read = file => readFileSync(resolve(sessions, file), 'utf8').trim().split('\n').map(JSON.parse);
    return { status: result.status, stderr: result.stderr, stdout: result.stdout,
      entries: files.length ? read(files[0]) : [], sessions: files.map(read),
      log: logFile && existsSync(resolve(dir, logFile)) ? readFileSync(resolve(dir, logFile), 'utf8').trim().split('\n').map(JSON.parse) : null,
      fetch: existsSync(trace) ? readFileSync(trace, 'utf8').trim().split('\n').map(JSON.parse) : [] };
  } finally { rmSync(dir, { recursive: true, force: true }); }
}

export const custom = (result, name) => result.entries.filter(e => e.type === 'custom' && e.customType === name).map(e => e.data);
export const isSummaryRequest = row => JSON.stringify(row.body).includes('You are a context summarization assistant');
export const taskRequests = result => result.fetch.filter(row => !isSummaryRequest(row));
