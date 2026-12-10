import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Configuration never stops a session: a problem becomes an entry in `warnings` and the affected setting (or file) is
// ignored, so the remaining sources and defaults apply. To add a setting, add it to `defaults`, `envKeys` and `flagKeys`.
const defaults = { strategy: 'off', budgetTokens: 16000, warningTokens: 16000, autoTriggerRatio: 0.8,
  keepRecentEvents: 10, maxOverflowRetries: 3 };
const envKeys = { strategy: 'PI_CONTEXT_STRATEGY', budgetTokens: 'PI_CONTEXT_BUDGET_TOKENS', warningTokens: 'PI_CONTEXT_WARNING_TOKENS',
  autoTriggerRatio: 'PI_CONTEXT_AUTO_TRIGGER_RATIO', keepRecentEvents: 'PI_CONTEXT_KEEP_RECENT_EVENTS', maxOverflowRetries: 'PI_CONTEXT_MAX_OVERFLOW_RETRIES' };
const flagKeys = { strategy: 'compaction-strategy', budgetTokens: 'compaction-budget', warningTokens: 'compaction-warning',
  autoTriggerRatio: 'compaction-auto-ratio', keepRecentEvents: 'compaction-keep-recent', maxOverflowRetries: 'compaction-max-retries' };
const strategies = ['off', 'auto-hard', 'model', 'model-hard', 'model-soft', 'timing'];

// Returns the validated value; throws a short message for an invalid one (the caller turns it into a warning).
function parseValue(key, value, fromText) {
  if (key === 'strategy') {
    if (!strategies.includes(value)) throw new Error(`Invalid context strategy (expected one of ${strategies.join(', ')})`);
    return value;
  }
  if (fromText) {
    const pattern = key === 'autoTriggerRatio' ? /^(?:0(?:\.\d+)?|1(?:\.0+)?)$/ : /^\d+$/;
    if (typeof value !== 'string' || !pattern.test(value)) throw new Error(`Invalid ${key}`);
    value = Number(value);
  }
  if (key === 'autoTriggerRatio') {
    if (typeof value !== 'number' || !(value > 0 && value <= 1)) throw new Error(`Invalid ${key} (expected a number above 0 and up to 1)`);
  } else {
    const min = key === 'budgetTokens' || key === 'maxOverflowRetries' ? 1 : 0;
    if (!Number.isSafeInteger(value) || value < min) throw new Error(`Invalid ${key} (expected an integer of at least ${min})`);
  }
  return value;
}

// `agent` and `project` are parsed JSON objects. Returns { values, sources, warnings }; never throws.
export function resolveConfig({ agent = {}, project = {}, projectTrusted = false, env = {}, flags = {}, warnings: earlier = [] } = {}) {
  const values = { ...defaults }, sources = Object.fromEntries(Object.keys(defaults).map(key => [key, 'default']));
  const warnings = [...earlier];
  // A bad value is skipped, so the next lower source (or the default) still applies to that key.
  function set(key, raw, source, fromText) {
    try { values[key] = parseValue(key, raw, fromText); sources[key] = source; }
    catch (error) { warnings.push(`${source} setting ${key}: ${error.message}; ignored (using ${sources[key]} value)`); }
  }
  function apply(file, name) {
    if (!file || typeof file !== 'object' || Array.isArray(file)) {
      warnings.push(`${name} configuration must be a JSON object; ignored`);
      return;
    }
    for (const [key, value] of Object.entries(file)) {
      if (!(key in defaults)) warnings.push(`Unknown ${name} setting "${key}"; ignored`);
      else set(key, value, name, false);
    }
  }
  apply(agent, 'agent');
  if (projectTrusted) apply(project, 'project');
  for (const [key, name] of Object.entries(envKeys)) if (env[name] !== undefined) set(key, env[name], 'env', key !== 'strategy');
  for (const [key, name] of Object.entries(flagKeys)) if (flags[name] !== undefined) set(key, flags[name], 'cli', key !== 'strategy');
  return { values, sources, warnings };
}

// A missing file is normal. An unreadable or invalid one is a warning and counts as absent.
function readConfig(path, name, warnings) {
  try { return JSON.parse(readFileSync(path, 'utf8')); }
  catch (error) {
    if (error?.code !== 'ENOENT') warnings.push(`${name} configuration ${path} is unreadable or invalid (${error?.message ?? error}); ignored`);
    return {};
  }
}
export function loadConfig({ agentDir, projectDir, projectTrusted, env, flags }) {
  const warnings = [];
  const agent = readConfig(join(agentDir, 'context-compaction.json'), 'agent', warnings);
  const project = projectTrusted ? readConfig(join(projectDir, 'context-compaction.json'), 'project', warnings) : {};
  return resolveConfig({ agent, project, projectTrusted, env, flags, warnings });
}
export { flagKeys };
