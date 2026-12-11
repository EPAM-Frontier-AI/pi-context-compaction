import { readFileSync } from 'node:fs';
import { join } from 'node:path';

// Configuration never stops a session: a problem becomes an entry in `warnings` and the affected setting (or file) is
// ignored, so the remaining sources and defaults apply. To add a setting, add it to `defaults`, `envKeys`, `flagKeys` and
// `parseValue`. Every size is in Pi's context tokens (`ctx.getContextUsage().tokens`); 0 switches a size off.
const defaults = { strategy: 'off', warnAtTokens: 16000, capAtTokens: 0, logFile: '' };
const envKeys = { strategy: 'PI_CONTEXT_STRATEGY', warnAtTokens: 'PI_CONTEXT_WARN_AT_TOKENS', capAtTokens: 'PI_CONTEXT_CAP_AT_TOKENS', logFile: 'PI_CONTEXT_LOG_FILE' };
const flagKeys = { strategy: 'compaction-strategy', warnAtTokens: 'compaction-warn-at', capAtTokens: 'compaction-cap-at', logFile: 'compaction-log-file' };
const strategies = ['off', 'model', 'model-soft'];
// Names from before 0.2.0 get a pointer instead of a bare "unknown".
const retired = { budgetTokens: 'capAtTokens', warningTokens: 'warnAtTokens', autoTriggerRatio: null, keepRecentEvents: null, maxOverflowRetries: null };

// Returns the validated value; throws a short message for an invalid one (the caller turns it into a warning).
function parseValue(key, value, fromText) {
  if (key === 'strategy') {
    if (!strategies.includes(value)) throw new Error(`Invalid context strategy (expected one of ${strategies.join(', ')})`);
    return value;
  }
  if (key === 'logFile') {
    // A path for the event log; relative paths are taken from the session's working directory. Empty switches it off.
    if (typeof value !== 'string') throw new Error('Invalid logFile (expected a path, or "" for off)');
    return value;
  }
  if (fromText) {
    if (typeof value !== 'string' || !/^\d+$/.test(value)) throw new Error(`Invalid ${key}`);
    value = Number(value);
  }
  if (!Number.isSafeInteger(value) || value < 0) throw new Error(`Invalid ${key} (expected a whole number of tokens, 0 or more)`);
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
      if (key in retired) warnings.push(`${name} setting "${key}" was removed in 0.2.0${retired[key] ? `; use ${retired[key]} (Pi's tokens)` : ''}; ignored`);
      else if (!(key in defaults)) warnings.push(`Unknown ${name} setting "${key}"; ignored`);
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
